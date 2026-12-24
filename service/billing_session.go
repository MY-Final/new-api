package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"sync"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"

	"github.com/bytedance/gopkg/util/gopool"
	"github.com/gin-gonic/gin"
)

// A handler that outlives the drain deadline can still submit a refund.
// Each non-empty period has its own completion signal, so a late submission
// can never race a WaitGroup being reused by a previous waiter.
var billingRefunds struct {
	mu     sync.Mutex
	active int
	idle   chan struct{}
}

// WaitBillingRefunds joins accepted refunds after their producers stop.
func WaitBillingRefunds(ctx context.Context) error {
	for {
		billingRefunds.mu.Lock()
		idle := billingRefunds.idle
		billingRefunds.mu.Unlock()
		if idle == nil {
			return nil
		}
		if err := common.WaitForShutdown(ctx, idle); err != nil {
			return err
		}
	}
}

// ---------------------------------------------------------------------------
// BillingSession — 统一计费会话
// ---------------------------------------------------------------------------

// BillingSession 封装单次请求的预扣费/结算/退款生命周期。
// 实现 relaycommon.BillingSettler 接口。
type BillingSession struct {
	billingID          string
	relayInfo          *relaycommon.RelayInfo
	funding            FundingSource
	preConsumedQuota   int    // 实际预扣额度（信任用户可能为 0）
	tokenConsumed      int    // 令牌额度实际扣减量
	extraReserved      int    // 发送前补充预扣的额度（订阅退款时需要单独回滚）
	trusted            bool   // 是否命中信任额度旁路
	settlementDelta    int    // 开始结算后固定差额，不能再追加预扣或退回预扣
	commitErr          error  // 提交结果不明时禁止重放非幂等增量
	settled            bool   // Settle 全部完成（资金 + 令牌）
	refunded           bool   // Refund 已调用
	lang               string // 请求声明的语言，为空表示未声明
	realtimeAllocation model.QuotaAllocation
	realtimeTokenQuota int
	mu                 sync.Mutex
}

// Settle 根据实际消耗额度进行结算。
// 事务回滚后可重试相同的差额。已交付的请求不能再按失败请求退款。
func (s *BillingSession) Settle(actualQuota int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.settled || s.refunded {
		return nil
	}
	if s.relayInfo.RealtimeCommitUnknown {
		return model.ErrSettlementCommitUnknown
	}
	if s.commitErr != nil {
		return s.commitErr
	}
	if actualQuota < 0 {
		return errors.New("actual quota cannot be negative")
	}
	delta := actualQuota - s.GetPreConsumedQuota()
	if s.settlementDelta != 0 && delta != s.settlementDelta {
		return errors.New("cannot change quota during settlement retry")
	}
	if delta == 0 {
		s.settled = true
		return nil
	}
	s.settlementDelta = delta
	if err := s.funding.Settle(delta, settlementToken(s.relayInfo)); err != nil {
		if errors.Is(err, model.ErrSettlementCommitUnknown) {
			s.commitErr = err
		}
		return err
	}
	if !s.relayInfo.IsPlayground {
		s.tokenConsumed += delta
	}
	if sub, ok := s.funding.(*SubscriptionFunding); ok {
		s.relayInfo.SubscriptionPostDelta += sub.settledDelta
	}
	s.settled = true
	return nil
}

// Refund 退还所有预扣费，幂等安全，异步执行。
func (s *BillingSession) Refund(c *gin.Context) {
	s.mu.Lock()
	if s.settled || s.refunded || !s.needsRefundLocked() {
		s.mu.Unlock()
		return
	}
	s.refunded = true
	s.mu.Unlock()

	logger.LogInfo(c, common.LogText("user %d request failed, refunding the pre-consumed quota (token_quota=%s, funding=%s)",
		s.relayInfo.UserId,
		logger.FormatQuota(s.tokenConsumed),
		s.funding.Source(),
	))

	// 复制需要的值到闭包中
	tokenId := s.relayInfo.TokenId
	tokenKey := s.relayInfo.TokenKey
	isPlayground := s.relayInfo.IsPlayground
	tokenConsumed := s.tokenConsumed
	funding := s.funding

	billingRefunds.mu.Lock()
	if billingRefunds.active == 0 {
		billingRefunds.idle = make(chan struct{})
	}
	billingRefunds.active++
	billingRefunds.mu.Unlock()
	gopool.Go(func() {
		defer func() {
			billingRefunds.mu.Lock()
			billingRefunds.active--
			if billingRefunds.active == 0 {
				close(billingRefunds.idle)
				billingRefunds.idle = nil
			}
			billingRefunds.mu.Unlock()
		}()
		// 1) 退还资金来源
		if err := funding.Refund(); err != nil {
			common.SysLog(common.LogText("error refunding billing source: %s", err.Error()))
		}
		// 2) 退还令牌额度
		if tokenConsumed > 0 && !isPlayground {
			if err := model.IncreaseTokenQuota(tokenId, tokenKey, tokenConsumed); err != nil {
				common.SysLog(common.LogText("error refunding token quota: %s", err.Error()))
			}
		}
	})
}

// NeedsRefund 返回是否存在需要退还的预扣状态。
func (s *BillingSession) NeedsRefund() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.needsRefundLocked()
}

func (s *BillingSession) needsRefundLocked() bool {
	if s.settled || s.refunded || s.settlementDelta != 0 || s.relayInfo.RealtimeCommitUnknown {
		return false
	}
	if s.tokenConsumed > 0 {
		return true
	}
	// 订阅可能在 tokenConsumed=0 时仍预扣了额度
	if sub, ok := s.funding.(*SubscriptionFunding); ok && sub.preConsumed > 0 {
		return true
	}
	return false
}

// GetPreConsumedQuota 返回实际预扣的额度。
func (s *BillingSession) GetPreConsumedQuota() int {
	return s.preConsumedQuota + s.relayInfo.RealtimeChargedQuota
}

// SubscriptionID returns the package currently funding this session.
func (s *BillingSession) SubscriptionID() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if funding, ok := s.funding.(*SubscriptionFunding); ok {
		return funding.subscriptionId
	}
	return 0
}

// SubscriptionUsageRequestID identifies the rolling-usage record for the
// currently active subscription reservation. It differs from the public
// request ID after a routing retry refunds one package and reserves another.
func (s *BillingSession) SubscriptionUsageRequestID() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if funding, ok := s.funding.(*SubscriptionFunding); ok {
		return funding.requestId
	}
	return ""
}

// CancelReservation releases a billing session that has not settled. Routing
// retries use it when the selected group changes between wallet and package
// funding, so the next attempt cannot inherit the previous group's source.
func (s *BillingSession) CancelReservation() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.settled || s.settlementDelta != 0 {
		return errors.New("billing session has already settled")
	}
	if s.refunded {
		return nil
	}
	var err error
	if sub, ok := s.funding.(*SubscriptionFunding); ok {
		err = refundWithRetry(func() error {
			return model.CancelSubscriptionRouteReservation(sub.requestId, sub.reservationId)
		})
	} else {
		err = s.funding.Refund()
	}
	if err != nil {
		return fmt.Errorf("refund previous billing source: %w", err)
	}
	if s.tokenConsumed > 0 && !s.relayInfo.IsPlayground {
		if err := model.IncreaseTokenQuota(s.relayInfo.TokenId, s.relayInfo.TokenKey, s.tokenConsumed); err != nil {
			return fmt.Errorf("refund previous token reservation: %w", err)
		}
	}
	s.refunded = true
	s.preConsumedQuota = 0
	s.tokenConsumed = 0
	s.extraReserved = 0
	s.syncRelayInfo()
	return nil
}

func (s *BillingSession) Reserve(targetQuota int) error {
	return s.reserve(targetQuota, false)
}

// ReserveBeforeSubmit 在发起上游请求前补扣，钱包余额必须覆盖差额。
func (s *BillingSession) ReserveBeforeSubmit(targetQuota int) error {
	return s.reserve(targetQuota, true)
}

func (s *BillingSession) reserve(targetQuota int, requireAvailableQuota bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.relayInfo != nil {
		_, imageRequest := s.relayInfo.Request.(*dto.ImageRequest)
		requireAvailableQuota = requireAvailableQuota || imageRequest || s.relayInfo.ImageRequestCount > 0
	}
	if s.settled || s.refunded || s.settlementDelta != 0 || s.trusted && !requireAvailableQuota || targetQuota <= s.preConsumedQuota {
		return nil
	}

	delta := targetQuota - s.preConsumedQuota
	if delta <= 0 {
		return nil
	}

	if err := s.reserveFunding(delta, requireAvailableQuota); err != nil {
		return err
	}
	if err := s.reserveToken(delta); err != nil {
		s.rollbackFundingReserve(delta)
		return err
	}

	s.preConsumedQuota += delta
	s.tokenConsumed += delta
	s.extraReserved += delta
	if requireAvailableQuota {
		s.trusted = false
	}
	s.syncRelayInfo()
	return nil
}

// ---------------------------------------------------------------------------
// PreConsume — 统一预扣费入口（含信任额度旁路）
// ---------------------------------------------------------------------------

// preConsume 执行预扣费：信任检查 -> 令牌预扣 -> 资金来源预扣。
// 任一步骤失败时原子回滚已完成的步骤。
func (s *BillingSession) preConsume(c *gin.Context, quota int) *types.NewAPIError {
	effectiveQuota := quota

	// ---- 信任额度旁路 ----
	if s.shouldTrust(c) {
		s.trusted = true
		effectiveQuota = 0
		logger.LogInfo(c, common.LogText("user %d has enough quota, trusted without pre-consume (funding=%s)", s.relayInfo.UserId, s.funding.Source()))
	} else if effectiveQuota > 0 {
		logger.LogInfo(c, common.LogText("user %d needs pre-consume %s (funding=%s)", s.relayInfo.UserId, logger.FormatQuota(effectiveQuota), s.funding.Source()))
	}

	// ---- 1) 预扣令牌额度 ----
	if effectiveQuota > 0 {
		if err := PreConsumeTokenQuota(s.relayInfo, effectiveQuota); err != nil {
			return types.NewErrorWithStatusCode(err, types.ErrorCodePreConsumeTokenQuotaFailed, http.StatusForbidden, types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
		}
		s.tokenConsumed = effectiveQuota
	}

	// ---- 2) 预扣资金来源 ----
	if err := s.funding.PreConsume(effectiveQuota); err != nil {
		// 预扣费失败，回滚令牌额度
		if s.tokenConsumed > 0 && !s.relayInfo.IsPlayground {
			if rollbackErr := model.IncreaseTokenQuota(s.relayInfo.TokenId, s.relayInfo.TokenKey, s.tokenConsumed); rollbackErr != nil {
				common.SysLog(common.LogText("error rolling back token quota (userId=%d, tokenId=%d, amount=%d, fundingErr=%s): %s",
					s.relayInfo.UserId, s.relayInfo.TokenId, s.tokenConsumed, err.Error(), rollbackErr.Error()))
			}
			s.tokenConsumed = 0
		}
		if errors.Is(err, ErrInsufficientWalletQuota) {
			userQuota, quotaErr := model.GetUserQuota(s.relayInfo.UserId, false)
			if quotaErr != nil {
				userQuota = 0
			}
			return insufficientWalletQuotaError(c, userQuota, effectiveQuota, s.relayInfo.WalletAfterExpiry)
		}
		var windowLimitErr *model.SubscriptionWindowLimitError
		if errors.As(err, &windowLimitErr) {
			retryAfter := max(windowLimitErr.RetryAfter, int64(1))
			c.Header("Retry-After", strconv.FormatInt(retryAfter, 10))
			return types.NewErrorWithStatusCode(
				err,
				types.ErrorCodeRateLimitExceeded,
				http.StatusTooManyRequests,
				types.ErrOptionWithSkipRetry(),
				types.ErrOptionWithNoRecordErrorLog(),
			)
		}
		if errors.Is(err, model.ErrSubscriptionGroupNotCovered) {
			return subscriptionRejectedError(c, i18n.MsgQuotaSubscriptionGroup)
		}
		if errors.Is(err, model.ErrSubscriptionQuotaInsufficient) {
			return subscriptionRejectedError(c, i18n.MsgQuotaSubscriptionLimit)
		}
		return types.NewError(err, types.ErrorCodeUpdateDataError, types.ErrOptionWithSkipRetry())
	}

	s.preConsumedQuota = effectiveQuota

	// ---- 同步 RelayInfo 兼容字段 ----
	s.syncRelayInfo()

	return nil
}

func subscriptionRejectedError(c *gin.Context, key string) *types.NewAPIError {
	return types.NewErrorWithStatusCode(
		errors.New(i18n.T(c, key)),
		types.ErrorCodeInsufficientUserQuota, http.StatusForbidden,
		types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
}

func insufficientWalletQuotaError(c *gin.Context, remaining, required int, afterExpiry bool) *types.NewAPIError {
	key := i18n.MsgQuotaUserInsufficient
	if remaining > 0 && remaining < required {
		key = i18n.MsgQuotaPreConsumeInsufficient
	}
	message := i18n.T(c, key, map[string]any{"Remaining": logger.FormatQuota(remaining), "Required": logger.FormatQuota(required)})
	if afterExpiry {
		message = i18n.T(c, i18n.MsgQuotaInsufficientAfterExpiry, map[string]any{"Error": message})
	}
	return types.NewErrorWithStatusCode(errors.New(message), types.ErrorCodeInsufficientUserQuota, http.StatusForbidden,
		types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
}

func (s *BillingSession) reserveFunding(delta int, requireAvailableQuota bool) error {
	switch funding := s.funding.(type) {
	case *WalletFunding:
		if requireAvailableQuota {
			// Image quantities and task retry prices are known before
			// submission. Reserve atomically instead of admitting wallet debt.
			if err := funding.PreConsume(delta); err != nil {
				if errors.Is(err, ErrInsufficientWalletQuota) {
					return types.NewErrorWithStatusCode(err, types.ErrorCodeInsufficientUserQuota, http.StatusForbidden, types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
				}
				return types.NewError(err, types.ErrorCodeUpdateDataError, types.ErrOptionWithSkipRetry())
			}
			return nil
		}
		// 与结算补扣（SettleBilling 正差额 → WalletFunding.Settle）语义一致：
		// 全额无条件扣减，余额不足的部分记为欠费（余额可为负），不中断请求，
		// 保证日志记录的预扣额度与用户余额的实际变动始终对账一致。
		// DecreaseUserQuota 仅在数据库错误时失败。
		if err := funding.ReserveAdditional(delta); err != nil {
			return types.NewError(err, types.ErrorCodeUpdateDataError, types.ErrOptionWithSkipRetry())
		}
		return nil
	case *SubscriptionFunding:
		if err := model.ReserveSubscriptionUsage(funding.requestId, int64(delta)); err != nil {
			var windowLimitErr *model.SubscriptionWindowLimitError
			if errors.As(err, &windowLimitErr) {
				return types.NewErrorWithStatusCode(err, types.ErrorCodeRateLimitExceeded, http.StatusTooManyRequests,
					types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
			}
			return types.NewErrorWithStatusCode(
				errors.New(i18n.Translate(s.lang, i18n.MsgQuotaSubscriptionInsufficient, map[string]any{"Error": err.Error()})),
				types.ErrorCodeInsufficientUserQuota,
				http.StatusForbidden,
				types.ErrOptionWithSkipRetry(),
				types.ErrOptionWithNoRecordErrorLog(),
			)
		}
		return nil
	default:
		return types.NewError(fmt.Errorf("unsupported funding source: %s", s.funding.Source()), types.ErrorCodeUpdateDataError, types.ErrOptionWithSkipRetry())
	}
}

func (s *BillingSession) rollbackFundingReserve(delta int) {
	switch funding := s.funding.(type) {
	case *WalletFunding:
		if err := funding.RollbackLastReservation(); err != nil {
			common.SysLog(common.LogText("error rolling back wallet funding reserve: %s", err.Error()))
		}
	case *SubscriptionFunding:
		if err := model.AdjustSubscriptionUsage(funding.requestId, -int64(delta)); err != nil {
			common.SysLog(common.LogText("error rolling back subscription funding reserve: %s", err.Error()))
		}
	}
}

func (s *BillingSession) reserveToken(delta int) error {
	if delta <= 0 || s.relayInfo.IsPlayground {
		return nil
	}
	if err := PreConsumeTokenQuota(s.relayInfo, delta); err != nil {
		return types.NewErrorWithStatusCode(err, types.ErrorCodePreConsumeTokenQuotaFailed, http.StatusForbidden, types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
	}
	return nil
}

// shouldTrust 保留会话接口，但所有钱包请求必须经过原子预扣。
// 否则缓存中的旧正余额可能绕过检查，导致负余额用户继续消费。
func (s *BillingSession) shouldTrust(_ *gin.Context) bool {
	return false
}

// syncRelayInfo 将 BillingSession 的状态同步到 RelayInfo 的兼容字段上。
func (s *BillingSession) syncRelayInfo() {
	info := s.relayInfo
	info.FinalPreConsumedQuota = s.preConsumedQuota
	info.BillingSource = s.funding.Source()
	info.BillingSourceTarget = info.BillingSource

	if sub, ok := s.funding.(*SubscriptionFunding); ok {
		info.SubscriptionId = sub.subscriptionId
		info.SubscriptionPreConsumed = sub.preConsumed + int64(s.extraReserved)
		info.SubscriptionPostDelta = 0
		info.SubscriptionAmountTotal = sub.AmountTotal
		info.SubscriptionAmountUsedAfterPreConsume = sub.AmountUsedAfter + int64(s.extraReserved)
		info.SubscriptionPlanId = sub.PlanId
		info.SubscriptionPlanTitle = sub.PlanTitle
	} else {
		info.SubscriptionId = 0
		info.SubscriptionPreConsumed = 0
		info.SubscriptionUsageRequestId = ""
		info.SubscriptionOutputLimit = 0
		info.SubscriptionGroupRatio = 0
		info.SubscriptionCostRatio = 0
	}
}

// ---------------------------------------------------------------------------
// NewBillingSession 工厂 — 根据计费偏好创建会话并处理回退
// ---------------------------------------------------------------------------

// NewBillingSession reserves quota from the funding source selected by the
// caller or by the user's billing preference. PrepareRequestBilling reprices
// fallback attempts so subscription and wallet charges use their own ratios.
func NewBillingSession(c *gin.Context, relayInfo *relaycommon.RelayInfo, preConsumedQuota int) (*BillingSession, *types.NewAPIError) {
	if relayInfo == nil {
		return nil, types.NewError(fmt.Errorf("relayInfo is nil"), types.ErrorCodeInvalidRequest, types.ErrOptionWithSkipRetry())
	}
	if relayInfo.UserId <= 0 {
		return nil, types.NewErrorWithStatusCode(
			errors.New("billing requires an authenticated user"),
			types.ErrorCodeInvalidRequest,
			http.StatusBadRequest,
			types.ErrOptionWithSkipRetry(),
			types.ErrOptionWithNoRecordErrorLog(),
		)
	}

	// A debt is a wallet-level restriction and must not be bypassed by a
	// subscription fallback. A non-negative wallet balance still allows users
	// with zero wallet quota to use subscription funding normally.
	if relayInfo.UserId > 0 {
		// Read the authoritative value here so a stale cache cannot bypass the
		// debt restriction or make a subscription fallback available.
		walletQuota, err := model.GetUserQuota(relayInfo.UserId, true)
		if err != nil {
			return nil, types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
		}
		if walletQuota < 0 {
			return nil, types.NewErrorWithStatusCode(
				fmt.Errorf("用户处于欠款状态, 欠款额度: %s", logger.FormatQuota(-walletQuota)),
				types.ErrorCodeInsufficientUserQuota, http.StatusForbidden,
				types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
		}
	}

	pref := common.NormalizeBillingPreference(relayInfo.UserSetting.BillingPreference)
	usingGroup := relayInfo.UsingGroup
	if usingGroup == "auto" {
		if group := common.GetContextKeyString(c, constant.ContextKeyAutoGroup); group != "" {
			usingGroup = group
		}
	}

	walletAllowed := pref == "wallet_only" || pref == "wallet_first"
	walletAfterExpiry := false
	missingPlanKey := i18n.MsgQuotaSubscriptionUnavailable
	if !walletAllowed && relayInfo.SubscriptionId <= 0 && !relayInfo.SubscriptionRouteCovered {
		policy, err := model.SubscriptionWalletPolicyWithContext(c, relayInfo.UserId)
		if err != nil {
			return nil, types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
		}
		walletAllowed = pref == "subscription_first" && policy.AllowsWallet()
		walletAfterExpiry = walletAllowed && policy.WalletAfterExpiry()
		if policy.HasActive {
			missingPlanKey = i18n.MsgQuotaSubscriptionGroup
		} else if pref == "subscription_only" && policy.WalletAfterExpiry() {
			missingPlanKey = i18n.MsgQuotaSubscriptionExpiredOnly
		}
	}

	// 钱包路径需要先检查用户额度
	tryWallet := func() (*BillingSession, *types.NewAPIError) {
		if !walletAllowed {
			return nil, subscriptionRejectedError(c, missingPlanKey)
		}
		userQuota, err := model.GetUserQuota(relayInfo.UserId, false)
		if err != nil {
			return nil, types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
		}
		if userQuota <= 0 || userQuota < preConsumedQuota {
			return nil, insufficientWalletQuotaError(c, userQuota, preConsumedQuota, walletAfterExpiry)
		}
		relayInfo.UserQuota = userQuota

		session := &BillingSession{
			relayInfo: relayInfo,
			funding:   &WalletFunding{userId: relayInfo.UserId},
			lang:      i18n.StatedLang(c),
		}
		relayInfo.WalletAfterExpiry = walletAfterExpiry
		if apiErr := session.preConsume(c, preConsumedQuota); apiErr != nil {
			relayInfo.WalletAfterExpiry = false
			return nil, apiErr
		}
		return session, nil
	}

	trySubscription := func() (*BillingSession, *types.NewAPIError) {
		if relayInfo.BillingSourceTarget == BillingSourceSubscription && relayInfo.SubscriptionId <= 0 {
			return nil, subscriptionRejectedError(c, missingPlanKey)
		}
		subConsume := int64(preConsumedQuota)
		if subConsume <= 0 {
			subConsume = 1
		}
		subscriptionUsageRequestId := relayInfo.SubscriptionUsageRequestId
		if subscriptionUsageRequestId == "" {
			subscriptionUsageRequestId = relayInfo.RequestId
		}
		relayInfo.SubscriptionUsageRequestId = subscriptionUsageRequestId
		session := &BillingSession{
			relayInfo: relayInfo,
			lang:      i18n.StatedLang(c),
			funding: &SubscriptionFunding{
				requestId:      subscriptionUsageRequestId,
				userId:         relayInfo.UserId,
				subscriptionId: relayInfo.SubscriptionId,
				usingGroup:     usingGroup,
				amount:         subConsume,
			},
		}
		// 必须传 subConsume 而非 preConsumedQuota，保证 SubscriptionFunding.amount、
		// preConsume 参数和 FinalPreConsumedQuota 三者一致，避免订阅多扣费。
		if apiErr := session.preConsume(c, int(subConsume)); apiErr != nil {
			relayInfo.SubscriptionUsageRequestId = ""
			if errors.Is(apiErr, model.ErrNoActiveSubscription) {
				if pref == "subscription_first" && walletAllowed && relayInfo.BillingSourceTarget == "" {
					return tryWallet()
				}
				return nil, subscriptionRejectedError(c, missingPlanKey)
			}
			return nil, apiErr
		}
		return session, nil
	}

	clearRetryAfter := func() {
		if c.Writer != nil {
			c.Writer.Header().Del("Retry-After")
		}
	}
	switch relayInfo.BillingSourceTarget {
	case BillingSourceSubscription:
		return trySubscription()
	case BillingSourceWallet:
		return tryWallet()
	}

	switch pref {
	case "subscription_first", "subscription_only":
		return trySubscription()
	case "wallet_first":
		session, apiErr := tryWallet()
		if apiErr == nil {
			return session, nil
		}
		if relayInfo.SubscriptionId > 0 && canFallbackFundingSource(apiErr) {
			clearRetryAfter()
			return trySubscription()
		}
		return nil, apiErr
	default:
		return tryWallet()
	}
}

func canFallbackFundingSource(apiErr *types.NewAPIError) bool {
	if apiErr == nil {
		return false
	}
	switch apiErr.GetErrorCode() {
	case types.ErrorCodeInsufficientUserQuota, types.ErrorCodeRateLimitExceeded:
		return true
	default:
		return false
	}
}

// BillingID identifies a single settlement independently of its request ID.
func (s *BillingSession) BillingID() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.billingID == "" {
		s.billingID = common.NewRequestId()
	}
	return s.billingID
}

func (s *BillingSession) recordRequestBilling(c *gin.Context, quota int) error {
	if quota < 0 || quota == 0 && c.GetString(model.RequestBillingTaskContextKey) == "" {
		return nil
	}
	id := s.BillingID()
	requestId := s.relayInfo.RequestId
	if requestId == "" {
		requestId = c.GetString(common.RequestIdKey)
	}
	if requestId == "" {
		requestId = common.NewRequestId()
	}
	costRatio := 0.0
	if s.funding.Source() == BillingSourceSubscription {
		costRatio = requestBillingCostRatio(s.relayInfo, c.GetString(model.RequestBillingTaskContextKey) == "")
	}
	record := &model.RequestBilling{
		Id: id, RequestId: requestId, UserId: s.relayInfo.UserId, Username: c.GetString("username"),
		ModelName: s.relayInfo.OriginModelName, TokenId: s.relayInfo.TokenId, TokenName: c.GetString("token_name"), ChannelId: s.relayInfo.GetChannelID(),
		Group: s.relayInfo.UsingGroup, CostRatio: costRatio, FundingSource: s.funding.Source(), Quota: quota,
		SubscriptionId: s.relayInfo.SubscriptionId, TaskId: c.GetString(model.RequestBillingTaskContextKey),
	}
	if !s.relayInfo.IsPlayground {
		record.TokenQuota = s.tokenConsumed + s.realtimeTokenQuota
	}
	if sub, ok := s.funding.(*SubscriptionFunding); ok {
		record.PlanId = sub.PlanId
		record.SubscriptionResetAt = sub.ResetAt
	}
	if wallet, ok := s.funding.(*WalletFunding); ok {
		record.BonusQuota = wallet.reserved.Bonus + s.realtimeAllocation.Bonus
		record.PaidQuota = wallet.reserved.Paid + s.realtimeAllocation.Paid
	}
	if err := model.RecordRequestBilling(record); err != nil {
		return err
	}
	c.Set(model.RequestBillingContextKey, record)
	return nil
}

func (s *BillingSession) recordRealtimeCharge(quota int, allocation model.QuotaAllocation) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.realtimeTokenQuota += quota
	s.realtimeAllocation.Bonus += allocation.Bonus
	s.realtimeAllocation.Paid += allocation.Paid
}
