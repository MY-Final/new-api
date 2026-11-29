package service

import (
	"net/http"
	"testing"

	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/setting/model_setting"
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

	normalized := NormalizeViolationFeeError(raw)
	require.NotNil(t, normalized)
	assert.Equal(t, types.ErrorCodeViolationFeeGrokCSAM, normalized.GetErrorCode())
	assert.Equal(t, string(types.ErrorCodeViolationFeeGrokCSAM), normalized.ToOpenAIError().Type)
	assert.Equal(t, http.StatusForbidden, normalized.StatusCode)
	assert.True(t, types.IsSkipRetryError(normalized))
	assert.True(t, shouldChargeViolationFee(normalized))
}
