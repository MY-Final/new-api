package service

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/constant"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/setting/model_setting"
	hosttypes "github.com/QuantumNous/new-api/types"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestHasCSAMViolationMarker(t *testing.T) {
	settings := model_setting.GetGrokSettings()
	origCodes := settings.ViolationStatusCodes
	origKeywords := settings.ViolationErrorKeywords
	t.Cleanup(func() {
		settings.ViolationStatusCodes = origCodes
		settings.ViolationErrorKeywords = origKeywords
	})

	tests := []struct {
		name     string
		codes    []int
		keywords []string
		err      *types.NewAPIError
		want     bool
	}{
		{
			name: "nil error",
			err:  nil,
			want: false,
		},
		{
			name: "builtin csam safety check marker",
			err: types.WithOpenAIError(types.OpenAIError{
				Message: "Failed check: SAFETY_CHECK_TYPE_CSAM",
			}, http.StatusBadRequest),
			want: true,
		},
		{
			name: "builtin content violates usage guidelines marker",
			err: types.WithOpenAIError(types.OpenAIError{
				Message: "Content violates usage guidelines",
			}, http.StatusBadRequest),
			want: true,
		},
		{
			name: "403 does not match when status codes config is empty",
			err: types.WithOpenAIError(types.OpenAIError{
				Message: "I'm sorry, I can't help with that request.",
			}, http.StatusForbidden),
			want: false,
		},
		{
			name:  "configured status code 403 matches",
			codes: []int{http.StatusForbidden},
			err: types.WithOpenAIError(types.OpenAIError{
				Message: "forbidden by upstream",
			}, http.StatusForbidden),
			want: true,
		},
		{
			name:  "configured status code does not match different status",
			codes: []int{http.StatusForbidden, http.StatusUnavailableForLegalReasons},
			err: types.WithOpenAIError(types.OpenAIError{
				Message: "bad request",
			}, http.StatusBadRequest),
			want: false,
		},
		{
			name:  "gateway 403 does not match configured status code",
			codes: []int{http.StatusForbidden},
			err: types.NewErrorWithStatusCode(errors.New("pre-consume quota failed"),
				types.ErrorCodeInsufficientUserQuota, http.StatusForbidden),
			want: false,
		},
		{
			name:     "configured keyword matches message",
			keywords: []string{"I'm sorry, I can't help with that request."},
			err: types.WithOpenAIError(types.OpenAIError{
				Message: "I'm sorry, I can't help with that request.",
			}, http.StatusBadRequest),
			want: true,
		},
		{
			name:     "configured keyword matches upstream error code",
			keywords: []string{"policy_violation_403"},
			err: types.WithOpenAIError(types.OpenAIError{
				Message: "blocked",
				Code:    "policy_violation_403",
			}, http.StatusBadRequest),
			want: true,
		},
		{
			name:     "blank keyword is ignored",
			keywords: []string{"   "},
			err: types.WithOpenAIError(types.OpenAIError{
				Message: "normal error",
			}, http.StatusBadRequest),
			want: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			settings.ViolationStatusCodes = tc.codes
			settings.ViolationErrorKeywords = tc.keywords
			assert.Equal(t, tc.want, HasCSAMViolationMarker(tc.err))
		})
	}
}

func TestNormalizeViolationFeeError_ConfiguredStatusCode(t *testing.T) {
	settings := model_setting.GetGrokSettings()
	origCodes := settings.ViolationStatusCodes
	origKeywords := settings.ViolationErrorKeywords
	t.Cleanup(func() {
		settings.ViolationStatusCodes = origCodes
		settings.ViolationErrorKeywords = origKeywords
	})

	settings.ViolationStatusCodes = []int{http.StatusForbidden}
	settings.ViolationErrorKeywords = nil

	raw := types.WithOpenAIError(types.OpenAIError{
		Message: "I'm sorry, I can't help with that request.",
		Type:    "openai_error",
		Code:    "bad_response_status_code",
	}, http.StatusForbidden)

	normalized := NormalizeViolationFeeError(&relaycommon.RelayInfo{
		OriginModelName: "grok-4",
	}, raw)
	require.NotNil(t, normalized)
	assert.Equal(t, types.ErrorCodeViolationFeeGrokCSAM, normalized.GetErrorCode())
	assert.Equal(t, string(types.ErrorCodeViolationFeeGrokCSAM), normalized.ToOpenAIError().Type)
	assert.Equal(t, http.StatusForbidden, normalized.StatusCode)
	assert.True(t, types.IsSkipRetryError(normalized))
	assert.True(t, shouldChargeViolationFee(normalized))
}

func TestNormalizeViolationFeeError_GrokScope(t *testing.T) {
	settings := model_setting.GetGrokSettings()
	origCodes := settings.ViolationStatusCodes
	origKeywords := settings.ViolationErrorKeywords
	origEnabled := settings.ViolationDeductionEnabled
	origAmount := settings.ViolationDeductionAmount
	t.Cleanup(func() {
		settings.ViolationStatusCodes = origCodes
		settings.ViolationErrorKeywords = origKeywords
		settings.ViolationDeductionEnabled = origEnabled
		settings.ViolationDeductionAmount = origAmount
	})

	settings.ViolationStatusCodes = []int{http.StatusForbidden}
	settings.ViolationErrorKeywords = nil
	settings.ViolationDeductionEnabled = true
	settings.ViolationDeductionAmount = 0.05

	tests := []struct {
		name      string
		relayInfo *relaycommon.RelayInfo
		wantMatch bool
	}{
		{
			name:      "nil relayInfo does not trigger grok violation fee",
			relayInfo: nil,
			wantMatch: false,
		},
		{
			name: "non-grok model on non-xai channel does not trigger grok violation fee",
			relayInfo: &relaycommon.RelayInfo{
				ChannelMeta: &relaycommon.ChannelMeta{
					ChannelType:       constant.ChannelTypeOpenAI,
					ApiType:           constant.APITypeOpenAI,
					UpstreamModelName: "gpt-6.2-sol",
				},
				OriginModelName: "gpt-6.2-sol",
			},
			wantMatch: false,
		},
		{
			name: "grok model on openai-compatible channel triggers grok violation fee",
			relayInfo: &relaycommon.RelayInfo{
				ChannelMeta: &relaycommon.ChannelMeta{
					ChannelType:       constant.ChannelTypeOpenAI,
					ApiType:           constant.APITypeOpenAI,
					UpstreamModelName: "x-ai/grok-4",
				},
				OriginModelName: "x-ai/grok-4",
			},
			wantMatch: true,
		},
		{
			name: "mapped upstream grok model triggers grok violation fee",
			relayInfo: &relaycommon.RelayInfo{
				ChannelMeta: &relaycommon.ChannelMeta{
					ChannelType:       constant.ChannelTypeOpenRouter,
					ApiType:           constant.APITypeOpenAI,
					UpstreamModelName: "grok-3",
				},
				OriginModelName: "custom-alias",
			},
			wantMatch: true,
		},
		{
			name: "xai channel triggers grok violation fee for a mapped grok upstream model",
			relayInfo: &relaycommon.RelayInfo{
				ChannelMeta: &relaycommon.ChannelMeta{
					ChannelType:       constant.ChannelTypeXai,
					ApiType:           constant.APITypeXai,
					UpstreamModelName: "grok-4",
				},
				OriginModelName: "custom-alias",
			},
			wantMatch: true,
		},
		{
			name: "non-grok model served by an xai channel does not trigger grok violation fee",
			relayInfo: &relaycommon.RelayInfo{
				ChannelMeta: &relaycommon.ChannelMeta{
					ChannelType:       constant.ChannelTypeXai,
					ApiType:           constant.APITypeXai,
					UpstreamModelName: "gpt-6.2-sol",
				},
				OriginModelName: "gpt-6.2-sol",
			},
			wantMatch: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			raw := types.WithOpenAIError(types.OpenAIError{
				Message: "This group does not allow /v1/messages dispatch",
				Type:    "openai_error",
				Code:    "bad_response_status_code",
			}, http.StatusForbidden)

			normalized := NormalizeViolationFeeError(tc.relayInfo, raw)
			require.NotNil(t, normalized)
			if tc.wantMatch {
				assert.Equal(t, types.ErrorCodeViolationFeeGrokCSAM, normalized.GetErrorCode())
				assert.True(t, types.IsSkipRetryError(normalized))
			} else {
				assert.Equal(t, types.ErrorCode("bad_response_status_code"), normalized.GetErrorCode())
				assert.False(t, types.IsSkipRetryError(normalized))
			}
		})
	}

	t.Run("gateway 403 on a grok request is not billed as a violation", func(t *testing.T) {
		gin.SetMode(gin.TestMode)
		rec := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(rec)
		grokInfo := &relaycommon.RelayInfo{
			ChannelMeta: &relaycommon.ChannelMeta{
				ChannelType:       constant.ChannelTypeXai,
				ApiType:           constant.APITypeXai,
				UpstreamModelName: "grok-4",
			},
			OriginModelName: "grok-4",
			PriceData: hosttypes.PriceData{
				GroupRatioInfo: hosttypes.GroupRatioInfo{GroupRatio: 1},
			},
		}
		raw := types.NewErrorWithStatusCode(errors.New("pre-consume quota failed"),
			types.ErrorCodeInsufficientUserQuota, http.StatusForbidden)

		normalized := NormalizeViolationFeeError(grokInfo, raw)
		assert.Equal(t, types.ErrorCodeInsufficientUserQuota, normalized.GetErrorCode())
		assert.False(t, ChargeViolationFeeIfNeeded(ctx, grokInfo, normalized))
	})

	t.Run("ChargeViolationFeeIfNeeded rejects non-grok request even with violation error code", func(t *testing.T) {
		gin.SetMode(gin.TestMode)
		rec := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(rec)
		nonGrokInfo := &relaycommon.RelayInfo{
			ChannelMeta: &relaycommon.ChannelMeta{
				ChannelType:       constant.ChannelTypeOpenAI,
				ApiType:           constant.APITypeOpenAI,
				UpstreamModelName: "gpt-6.2-sol",
			},
			OriginModelName: "gpt-6.2-sol",
		}
		wrappedErr := WrapAsViolationFeeGrokCSAM(types.WithOpenAIError(types.OpenAIError{
			Message: "This group does not allow /v1/messages dispatch",
		}, http.StatusForbidden))

		assert.False(t, ChargeViolationFeeIfNeeded(ctx, nonGrokInfo, wrappedErr))
	})
}
