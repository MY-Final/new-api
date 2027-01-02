package service

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
)

const freeGroupSettingContextKey = "free_group_setting"
const freeGroupReservedContextKey = "free_group_reserved"
const freeGroupDayContextKey = "free_group_day"
const FreeGroupDailyLimitError types.ErrorCode = "free_group_daily_limit_reached"
const FreeGroupRechargeRequiredError types.ErrorCode = "free_group_recharge_required"

var freeGroupLocation = time.FixedZone("UTC+8", 8*60*60)

// LoadFreeGroupSetting snapshots the authoritative settings for one request.
func LoadFreeGroupSetting(c *gin.Context) *types.NewAPIError {
	if _, exists := c.Get(freeGroupSettingContextKey); exists {
		return nil
	}
	setting, err := model.LoadFreeGroupSetting()
	if err != nil {
		return types.NewErrorWithStatusCode(err, types.ErrorCodeQueryDataError, http.StatusServiceUnavailable, types.ErrOptionWithSkipRetry())
	}
	c.Set(freeGroupSettingContextKey, model.ResolveFreeGroupSetting(setting, time.Now()))
	return nil
}

func IsFreeGroup(c *gin.Context, group string) bool {
	value, exists := c.Get(freeGroupSettingContextKey)
	if !exists {
		return false
	}
	setting, ok := value.(model.FreeGroupSetting)
	return ok && setting.Enabled && setting.Group == group
}

// ReserveFreeGroupCall reserves once per client request, even across retries.
func ReserveFreeGroupCall(c *gin.Context, group string, userID int) *types.NewAPIError {
	if !IsFreeGroup(c, group) || c.GetBool(freeGroupReservedContextKey) {
		return nil
	}
	value, _ := c.Get(freeGroupSettingContextKey)
	setting := value.(model.FreeGroupSetting)
	now := time.Now()
	entitlement, err := model.ResolveFreeGroupUserEntitlement(setting, userID, now)
	if err != nil {
		return types.NewErrorWithStatusCode(err, types.ErrorCodeQueryDataError, http.StatusServiceUnavailable, types.ErrOptionWithSkipRetry())
	}
	if entitlement.Locked {
		if err := model.RecordFreeGroupRejection(now, userID); err != nil {
			common.SysError("failed to record free group rejection: " + err.Error())
		}
		var message string
		if entitlement.NextTier != nil {
			args := map[string]any{
				"Required":  logger.FormatQuota(int(min(entitlement.NextTier.MinRechargeQuota, int64(common.MaxWalletQuota)))),
				"Current":   logger.FormatQuota(int(min(entitlement.PaidRechargeQuota, int64(common.MaxWalletQuota)))),
				"Remaining": logger.FormatQuota(int(min(entitlement.NextTier.RemainingQuota, int64(common.MaxWalletQuota)))),
				"Days":      entitlement.RechargeWindowDays,
			}
			if entitlement.RechargeWindowDays > 0 {
				message = i18n.T(c, i18n.MsgFreeGroupRechargeWindowRequired, args)
			} else {
				message = i18n.T(c, i18n.MsgFreeGroupRechargeRequired, args)
			}
		} else {
			message = i18n.T(c, i18n.MsgFreeGroupAccessLocked)
		}
		return types.NewErrorWithStatusCode(errors.New(message), FreeGroupRechargeRequiredError, http.StatusForbidden, types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
	}
	allowed, err := model.ReserveFreeGroupDailyUsage(
		now,
		userID,
		setting.DailyLimit,
		entitlement.EffectiveLimit,
		setting.DailyTokenLimit,
		entitlement.EffectiveTokenLimit,
	)
	if err != nil {
		return types.NewErrorWithStatusCode(err, types.ErrorCodeQueryDataError, http.StatusServiceUnavailable, types.ErrOptionWithSkipRetry())
	}
	if !allowed {
		if err := model.RecordFreeGroupRejection(now, userID); err != nil {
			common.SysError("failed to record free group rejection: " + err.Error())
		}
		local := now.In(freeGroupLocation)
		reset := time.Date(local.Year(), local.Month(), local.Day()+1, 0, 0, 0, 0, local.Location())
		seconds := int64((reset.Sub(now) + time.Second - 1) / time.Second)
		c.Header("Retry-After", strconv.FormatInt(seconds, 10))
		msgKey := i18n.MsgFreeGroupLimitReached
		if setting.DailyLimit == 0 && entitlement.EffectiveLimit == 0 &&
			(setting.DailyTokenLimit > 0 || entitlement.EffectiveTokenLimit > 0) {
			msgKey = i18n.MsgFreeGroupTokenLimitReached
		}
		message := i18n.T(c, msgKey, map[string]any{"Reset": reset.Format(time.RFC3339)})
		return types.NewErrorWithStatusCode(errors.New(message), FreeGroupDailyLimitError, http.StatusTooManyRequests, types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
	}
	c.Set(freeGroupReservedContextKey, true)
	c.Set(freeGroupDayContextKey, now.In(freeGroupLocation).Format("2006-01-02"))
	return nil
}

// RecordFreeGroupTokens adds settled request tokens (prompt + completion) to
// the daily free-group counters. Called after upstream settlement.
func RecordFreeGroupTokens(ctx *gin.Context, info *relaycommon.RelayInfo, usage *dto.Usage) {
	if ctx == nil || info == nil || usage == nil || info.UserId <= 0 || !IsFreeGroup(ctx, info.UsingGroup) {
		return
	}
	prompt := max(int64(usage.PromptTokens), 0)
	completion := max(int64(usage.CompletionTokens), 0)
	total := max(int64(usage.TotalTokens), prompt+completion)
	if total <= 0 {
		return
	}
	day := ctx.GetString(freeGroupDayContextKey)
	if day == "" {
		day = time.Now().In(freeGroupLocation).Format("2006-01-02")
	}
	if err := model.AddFreeGroupDailyTokens(day, info.UserId, total); err != nil {
		common.SysError("failed to record free group tokens: " + err.Error())
	}
}
