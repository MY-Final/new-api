package service

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/setting/model_setting"

	"github.com/shopspring/decimal"

	"github.com/gin-gonic/gin"
)

const (
	ViolationFeeCodePrefix     = "violation_fee."
	CSAMViolationMarker        = "Failed check: SAFETY_CHECK_TYPE"
	ContentViolatesUsageMarker = "Content violates usage guidelines"
)

func IsViolationFeeCode(code types.ErrorCode) bool {
	return strings.HasPrefix(string(code), ViolationFeeCodePrefix)
}

func HasCSAMViolationMarker(err *types.NewAPIError) bool {
	if err == nil {
		return false
	}
	errText := err.Error()
	oai := err.ToOpenAIError()
	msg := oai.Message
	for _, marker := range []string{CSAMViolationMarker, ContentViolatesUsageMarker} {
		if strings.Contains(errText, marker) || strings.Contains(msg, marker) {
			return true
		}
	}

	// The configurable status codes and keywords describe how a provider
	// reports a violation. The gateway also answers 403 for quota, group and
	// token failures, so only a provider response may be billed.
	if !isUpstreamResponseError(err) {
		return false
	}

	settings := model_setting.GetGrokSettings()
	if settings == nil {
		return false
	}
	if slices.Contains(settings.ViolationStatusCodes, err.StatusCode) {
		return true
	}
	if len(settings.ViolationErrorKeywords) == 0 {
		return false
	}
	errCode := string(err.GetErrorCode())
	oaiCode := fmt.Sprintf("%v", oai.Code)
	for _, kw := range settings.ViolationErrorKeywords {
		kw = strings.TrimSpace(kw)
		if kw == "" {
			continue
		}
		if strings.Contains(errText, kw) ||
			strings.Contains(msg, kw) ||
			strings.Contains(errCode, kw) ||
			strings.Contains(oai.Type, kw) ||
			strings.Contains(oaiCode, kw) {
			return true
		}
	}
	return false
}

func WrapAsViolationFeeGrokCSAM(err *types.NewAPIError) *types.NewAPIError {
	if err == nil {
		return nil
	}
	oai := err.ToOpenAIError()
	oai.Type = string(types.ErrorCodeViolationFeeGrokCSAM)
	oai.Code = string(types.ErrorCodeViolationFeeGrokCSAM)
	return types.WithOpenAIError(oai, err.StatusCode, types.ErrOptionWithSkipRetry())
}

// isUpstreamResponseError reports whether err came from a provider response
// instead of the gateway itself. Gateway errors keep ErrorTypeNewAPIError.
func isUpstreamResponseError(err *types.NewAPIError) bool {
	switch err.GetErrorType() {
	case types.ErrorTypeOpenAIError, types.ErrorTypeClaudeError, types.ErrorTypeGeminiError, types.ErrorTypeRerankError, types.ErrorTypeUpstreamError:
		return true
	default:
		return false
	}
}

func isGrokModelName(modelName string) bool {
	return strings.Contains(strings.ToLower(strings.TrimSpace(modelName)), "grok")
}

// isGrokViolationScope reports whether the request is for a Grok model. A
// request for another provider's model must never be billed a Grok violation
// fee, even when a channel of the xAI type serves it.
func isGrokViolationScope(relayInfo *relaycommon.RelayInfo) bool {
	if relayInfo == nil {
		return false
	}
	if isGrokModelName(relayInfo.OriginModelName) || isGrokModelName(relayInfo.BillingModelName) {
		return true
	}
	// A channel may map a client alias to a Grok model; the upstream model
	// name then identifies the model that actually served the request.
	return relayInfo.ChannelMeta != nil && isGrokModelName(relayInfo.UpstreamModelName)
}

// NormalizeViolationFeeError ensures:
//   - if the request is in Grok violation scope and the CSAM/violation marker is present,
//     error.code is set to a stable violation-fee code and skip-retry is enabled.
//   - if error.code already has the violation-fee prefix, skip-retry is enabled.
//
// It must be called before retry decision logic.
func NormalizeViolationFeeError(relayInfo *relaycommon.RelayInfo, err *types.NewAPIError) *types.NewAPIError {
	if err == nil {
		return nil
	}

	if isGrokViolationScope(relayInfo) && HasCSAMViolationMarker(err) {
		return WrapAsViolationFeeGrokCSAM(err)
	}

	if IsViolationFeeCode(err.GetErrorCode()) {
		oai := err.ToOpenAIError()
		return types.WithOpenAIError(oai, err.StatusCode, types.ErrOptionWithSkipRetry())
	}

	return err
}

func shouldChargeViolationFee(err *types.NewAPIError) bool {
	if err == nil {
		return false
	}
	if err.GetErrorCode() == types.ErrorCodeViolationFeeGrokCSAM {
		return true
	}
	// In case some callers didn't normalize, keep a safety net.
	return HasCSAMViolationMarker(err)
}

func calcViolationFeeQuota(amount, groupRatio float64) int {
	if amount <= 0 {
		return 0
	}
	if groupRatio <= 0 {
		return 0
	}
	quota := common.QuotaFromDecimal(decimal.NewFromFloat(amount).
		Mul(decimal.NewFromFloat(common.QuotaPerUnit)).
		Mul(decimal.NewFromFloat(groupRatio)).
		Round(0))
	if quota <= 0 {
		return 0
	}
	return quota
}

// ChargeViolationFeeIfNeeded charges an additional fee after the normal flow finishes (including refund).
// It uses Grok fee settings as the fee policy.
func ChargeViolationFeeIfNeeded(ctx *gin.Context, relayInfo *relaycommon.RelayInfo, apiErr *types.NewAPIError) bool {
	if ctx == nil || relayInfo == nil || apiErr == nil {
		return false
	}
	if !isGrokViolationScope(relayInfo) {
		return false
	}
	//if relayInfo.IsPlayground {
	//	return false
	//}
	if !shouldChargeViolationFee(apiErr) {
		return false
	}

	settings := model_setting.GetGrokSettings()
	if settings == nil || !settings.ViolationDeductionEnabled {
		return false
	}

	groupRatio := relayInfo.PriceData.GroupRatioInfo.GroupRatio
	feeQuota := calcViolationFeeQuota(settings.ViolationDeductionAmount, groupRatio)
	if feeQuota <= 0 {
		return false
	}

	if err := PostConsumeQuota(relayInfo, feeQuota, 0, true); err != nil {
		logger.LogError(ctx, common.LogText("failed to charge violation fee: %s", err.Error()))
		return false
	}

	model.UpdateUserUsedQuotaAndRequestCount(relayInfo.UserId, feeQuota)
	model.UpdateChannelUsedQuota(relayInfo.ChannelId, feeQuota)

	useTimeSeconds := int64(relayInfo.HandlingDuration(time.Now()) / time.Second)
	tokenName := ctx.GetString("token_name")
	oai := apiErr.ToOpenAIError(common.UpstreamAddresses(ctx)...)

	other := model.NewLogOther()
	other.MergePublic(map[string]any{
		"violation_fee":        true,
		"violation_fee_code":   string(types.ErrorCodeViolationFeeGrokCSAM),
		"fee_quota":            feeQuota,
		"base_amount":          settings.ViolationDeductionAmount,
		"group_ratio":          groupRatio,
		"status_code":          apiErr.StatusCode,
		"upstream_error_type":  oai.Type,
		"upstream_error_code":  fmt.Sprintf("%v", oai.Code),
		"violation_fee_marker": CSAMViolationMarker,
	})

	model.RecordConsumeLog(ctx, relayInfo.UserId, model.RecordConsumeLogParams{
		ChannelId:      relayInfo.ChannelId,
		ModelName:      relayInfo.OriginModelName,
		TokenName:      tokenName,
		Quota:          feeQuota,
		Content:        []*common.Message{common.NewMessage("Violation fee charged")},
		TokenId:        relayInfo.TokenId,
		UseTimeSeconds: int(useTimeSeconds),
		IsStream:       relayInfo.IsStream,
		Group:          relayInfo.UsingGroup,
		Other:          other,
	})

	return true
}
