package relay

import (
	"errors"
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/samber/lo"
)

// PrepareRequestBilling estimates and reserves one request's charge. Transports
// provide the current request body through BodyStorage or BillingRequestInput;
// channel retries retain the resulting billing session and pricing snapshot.
func PrepareRequestBilling(c *gin.Context, info *relaycommon.RelayInfo) *types.NewAPIError {
	estimateStarted := time.Now()
	meta := &types.TokenCountMeta{TokenType: types.TokenTypeTokenizer}
	if info.Request != nil && constant.CountToken {
		if request, ok := info.Request.(*dto.OpenAIResponsesRequest); ok {
			// Channel attempts edit clones. The original input stays read-only
			// through token estimation and request-scoped media cache cleanup.
			meta = request.GetTokenCountMetaNoCopy()
		} else {
			meta = info.Request.GetTokenCountMeta()
		}
	} else {
		// Avoid building CombineText when only the pricing quantities are needed.
		switch request := info.Request.(type) {
		case *dto.GeneralOpenAIRequest:
			meta.MaxTokens = int(max(lo.FromPtr(request.MaxTokens), lo.FromPtr(request.MaxCompletionTokens)))
		case *dto.OpenAIResponsesRequest:
			meta.MaxTokens = int(lo.FromPtr(request.MaxOutputTokens))
		case *dto.ClaudeRequest:
			meta.MaxTokens = int(lo.FromPtr(request.MaxTokens))
		case *dto.ImageRequest:
			meta = request.GetTokenCountMeta()
		}
	}

	tokens, err := service.EstimateRequestToken(c, meta, info)
	info.RecordTokenEstimate(time.Since(estimateStarted))
	if err != nil {
		if service.IsMediaInputError(err) {
			return types.NewError(err, types.ErrorCodeCountTokenFailed, types.ErrOptionWithStatusCode(http.StatusBadRequest), types.ErrOptionWithSkipRetry())
		}
		return types.NewError(err, types.ErrorCodeCountTokenFailed)
	}
	info.SetEstimatePromptTokens(tokens)
	if apiErr := service.LoadFreeGroupSetting(c); apiErr != nil {
		return apiErr
	}
	if err := helper.PrepareSubscriptionRequest(c, info); err != nil {
		return types.NewErrorWithStatusCode(
			err,
			types.ErrorCodeInvalidRequest,
			http.StatusBadRequest,
			types.ErrOptionWithSkipRetry(),
		)
	}
	if common.GetContextKeyBool(c, constant.ContextKeyIsPublicAccess) {
		if maxPrompt := common.GetContextKeyInt(c, constant.ContextKeyPublicMaxPromptTokens); maxPrompt > 0 && tokens > maxPrompt {
			return types.NewErrorWithStatusCode(
				errors.New(i18n.T(c, i18n.MsgRelayPublicContextLimitExceeded, map[string]any{
					"Tokens": tokens,
					"Max":    maxPrompt,
				})),
				types.ErrorCodeInvalidRequest,
				http.StatusBadRequest,
				types.ErrOptionWithSkipRetry(),
			)
		}
	}

	return reserveRequestBilling(c, info, tokens, meta)
}

// PrepareSelectedGroupBilling reconciles the package/wallet funding source
// after an Auto-group retry. The previous reservation is refunded before the
// selected group is repriced and its new source is reserved.
func PrepareSelectedGroupBilling(c *gin.Context, info *relaycommon.RelayInfo) *types.NewAPIError {
	if group := common.GetContextKeyString(c, constant.ContextKeyAutoGroup); group != "" {
		info.UsingGroup = group
	}
	if info.BillingGroup == info.UsingGroup {
		return nil
	}
	if apiErr := cancelPreviousGroupBilling(info); apiErr != nil {
		return apiErr
	}
	if err := helper.PrepareSubscriptionRequest(c, info); err != nil {
		return types.NewErrorWithStatusCode(err, types.ErrorCodeInvalidRequest, http.StatusBadRequest, types.ErrOptionWithSkipRetry())
	}
	meta := &types.TokenCountMeta{}
	if request, ok := info.Request.(*dto.OpenAIResponsesRequest); ok {
		meta.MaxTokens = int(lo.FromPtr(request.MaxOutputTokens))
	} else if info.Request != nil {
		meta = info.Request.GetTokenCountMeta()
	}
	return reserveRequestBilling(c, info, info.GetEstimatePromptTokens(), meta)
}

func cancelPreviousGroupBilling(info *relaycommon.RelayInfo) *types.NewAPIError {
	if info.Billing != nil {
		session, ok := info.Billing.(*service.BillingSession)
		if !ok {
			return types.NewError(
				errors.New("cannot switch an unsupported billing session between routing groups"),
				types.ErrorCodeUpdateDataError,
				types.ErrOptionWithSkipRetry(),
			)
		}
		if err := session.CancelReservation(); err != nil {
			return types.NewError(err, types.ErrorCodeUpdateDataError, types.ErrOptionWithSkipRetry())
		}
		info.Billing = nil
	}
	info.BillingSource = ""
	info.WalletAfterExpiry = false
	info.BillingGroup = ""
	info.SubscriptionUsageRequestId = ""
	info.SubscriptionPreConsumed = 0
	info.SubscriptionPostDelta = 0
	info.SubscriptionAmountTotal = 0
	info.SubscriptionAmountUsedAfterPreConsume = 0
	info.SubscriptionPlanId = 0
	info.SubscriptionPlanTitle = ""
	info.BillingSourceTarget = ""
	info.FinalPreConsumedQuota = 0
	info.TieredBillingSnapshot = nil
	info.QuotaClamp = nil

	return nil
}

func reserveRequestBilling(c *gin.Context, info *relaycommon.RelayInfo, tokens int, meta *types.TokenCountMeta) *types.NewAPIError {
	return reserveBillingCandidates(c, info, func() (int, error) {
		info.TieredBillingSnapshot = nil
		priceData, err := helper.ModelPriceHelper(c, info, tokens, meta)
		return priceData.QuotaToPreConsume, err
	})
}

type requestBillingCandidate struct {
	source string
	route  *model.ActiveSubscriptionRoute
}

func reserveBillingCandidates(c *gin.Context, info *relaycommon.RelayInfo, price func() (int, error)) *types.NewAPIError {
	candidates, err := requestBillingSourceCandidates(c, info)
	if err != nil {
		return types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
	}
	usageID := info.SubscriptionUsageRequestId
	for index, candidate := range candidates {
		info.BillingSourceTarget = candidate.source
		info.SubscriptionUsageRequestId = usageID
		if err := helper.BindSubscriptionRoute(info, candidate.route); err != nil {
			return types.NewErrorWithStatusCode(err, types.ErrorCodeInvalidRequest, http.StatusBadRequest, types.ErrOptionWithSkipRetry())
		}
		info.QuotaClamp = nil
		quota, err := price()
		if err != nil {
			return types.NewErrorWithStatusCode(
				err,
				types.ErrorCodeModelPriceError,
				http.StatusBadRequest,
				types.ErrOptionWithSkipRetry(),
			)
		}
		if info.PriceData.FreeModel {
			if apiErr := service.CheckGroupRPM(c, info); apiErr != nil {
				return apiErr
			}
			route := candidate.route
			if route == nil {
				route, err = model.GetActiveSubscriptionRouteWithContext(c, info.UserId, info.UsingGroup)
				if err != nil {
					return types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
				}
			}
			logger.LogInfo(c, common.LogText("model %s is free, skipping pre-consume", info.OriginModelName))
			info.BillingGroup = info.UsingGroup
			middleware.BindBillingConcurrency(c, info.UserId, info.UsingGroup, route)
			return nil
		}
		lastErr := service.PreConsumeBilling(c, quota, info)
		if lastErr == nil {
			info.BillingGroup = info.UsingGroup
			middleware.BindBillingConcurrency(c, info.UserId, info.UsingGroup, candidate.route)
			return nil
		}
		if candidate.source == service.BillingSourceWallet &&
			index == len(candidates)-1 &&
			common.NormalizeBillingPreference(info.UserSetting.BillingPreference) == "wallet_first" &&
			info.UsingGroup == "auto" &&
			info.SubscriptionId == 0 &&
			requestBillingCanFallback(lastErr) {
			bound, bindErr := helper.PrepareSubscriptionFallbackForAuto(c, info)
			if bindErr != nil {
				return types.NewError(bindErr, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
			}
			if bound {
				if c.Writer != nil {
					c.Writer.Header().Del("Retry-After")
				}
				return reserveBillingCandidates(c, info, price)
			}
		}
		if index == len(candidates)-1 || !requestBillingCanFallback(lastErr) {
			return lastErr
		}
		if c.Writer != nil {
			c.Writer.Header().Del("Retry-After")
		}
	}
	return nil
}

// requestBillingSourceCandidates keeps the selected source order aligned with
// the user's preference. Each source is repriced before reservation because
// subscription and wallet requests can use different route multipliers.
func requestBillingSourceCandidates(c *gin.Context, info *relaycommon.RelayInfo) ([]requestBillingCandidate, error) {
	preference := common.NormalizeBillingPreference(info.UserSetting.BillingPreference)
	wallet := requestBillingCandidate{source: service.BillingSourceWallet}
	if preference == "wallet_only" || !info.SubscriptionRouteCovered {
		if preference == "subscription_only" {
			return []requestBillingCandidate{{source: service.BillingSourceSubscription}}, nil
		}
		return []requestBillingCandidate{wallet}, nil
	}
	routes, err := model.GetActiveSubscriptionRoutesWithContext(c, info.UserId, info.UsingGroup)
	if err != nil {
		return nil, err
	}
	if len(routes) == 0 {
		return nil, errors.New("missing subscription route snapshot")
	}
	candidates := make([]requestBillingCandidate, 0, len(routes)+1)
	if preference == "wallet_first" {
		candidates = append(candidates, wallet)
	}
	for index := range routes {
		candidates = append(candidates, requestBillingCandidate{source: service.BillingSourceSubscription, route: &routes[index]})
	}
	return candidates, nil
}

func requestBillingCanFallback(apiErr *types.NewAPIError) bool {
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

// FinalizeSubscriptionRequestBilling validates the reservation for the final
// protocol body immediately before it is sent to an upstream provider.
func FinalizeSubscriptionRequestBilling(c *gin.Context, info *relaycommon.RelayInfo, body []byte) ([]byte, *types.NewAPIError) {
	body, err := helper.FinalizeSubscriptionRequestBudget(c, info, body)
	if err != nil {
		return nil, types.NewErrorWithStatusCode(
			err,
			types.ErrorCodeInvalidRequest,
			http.StatusBadRequest,
			types.ErrOptionWithSkipRetry(),
		)
	}
	return body, nil
}

// RefundFailedRequestBilling applies the common final-failure policy after all
// eligible attempts have ended. A settled BillingSession never refunds again.
func RefundFailedRequestBilling(c *gin.Context, info *relaycommon.RelayInfo, apiErr *types.NewAPIError) *types.NewAPIError {
	if apiErr == nil {
		return nil
	}
	apiErr = service.NormalizeViolationFeeError(info, apiErr)
	if info.Billing != nil {
		info.Billing.Refund(c)
	}
	service.ChargeViolationFeeIfNeeded(c, info, apiErr)
	return apiErr
}

// WaiveEmptyStreamFailure 只保留上游一条 SSE 事件都未发送时原有的报错和重试逻辑。
// 收到过事件但无输出的请求仍须正常响应，由 service.settleUsageQuota 判断是否免扣费。
func WaiveEmptyStreamFailure(c *gin.Context, info *relaycommon.RelayInfo) *types.NewAPIError {
	if !info.ChannelSetting.NoChargeEmptyFailure || !info.StreamStatus.EndedWithoutEvent() {
		return nil
	}
	message := i18n.T(c, i18n.MsgRelayUpstreamNoOutput)
	if text := info.StreamStatus.NonEventText(); text != "" {
		detail := text
		var errResponse dto.GeneralErrorResponse
		if common.UnmarshalJsonStr(text, &errResponse) == nil {
			if msg := errResponse.ToMessage(); msg != "" {
				detail = msg
			}
		}
		message += ": " + detail
	}
	var options []types.NewAPIErrorOptions
	if info.StreamStatus.WroteAfterNoEvent(c.Writer.Size()) {
		options = append(options, types.ErrOptionWithSkipRetry())
	}
	return types.NewErrorWithStatusCode(errors.New(message), types.ErrorCodeEmptyResponse, http.StatusBadGateway, options...)
}
