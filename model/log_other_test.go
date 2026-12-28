package model

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLogOtherScopesAndMerges(t *testing.T) {
	var other LogOther

	assert.True(t, other.SetPublic("request_path", "/v1/chat/completions"))
	other.MergePublic(map[string]any{
		"zero": 0,
	})
	assert.True(t, other.SetAdmin("use_channel", []string{"channel-a"}))
	other.MergeAdmin(map[string]any{
		"rejected": false,
	})
	assert.True(t, other.SetRoot("upstream_request_id", "upstream-private"))
	other.MergeRoot(map[string]any{
		"generation": 0,
	})
	assert.True(t, other.SetAudit("method", "POST"))
	other.MergeAudit(map[string]any{
		"success": false,
	})

	require.JSONEq(t, `{
		"request_path": "/v1/chat/completions",
		"zero": 0,
		"admin_info": {
			"use_channel": ["channel-a"],
			"rejected": false
		},
		"root_info": {
			"upstream_request_id": "upstream-private",
			"generation": 0
		},
		"audit_info": {
			"method": "POST",
			"success": false
		}
	}`, other.JSONString())
}

func TestLogOtherRejectsSensitivePublicFields(t *testing.T) {
	other := NewLogOther()

	for _, key := range []string{
		"admin_info",
		"root_info",
		"audit_info",
		"channel_id",
		"channel_name",
		"channel_type",
		"reject_reason",
	} {
		assert.False(t, other.SetPublic(key, "must-not-leak"), key)
	}
	other.MergePublic(map[string]any{
		"request_path": "/v1/responses",
		"channel_name": "still-must-not-leak",
		"admin_info":   map[string]any{"secret": true},
	})

	require.JSONEq(t, `{"request_path":"/v1/responses"}`, other.JSONString())
	require.JSONEq(t, `{}`, NewLogOther().JSONString())
}

func TestLogOtherExposesPublicTimingForUsers(t *testing.T) {
	other := NewLogOther()
	require.True(t, other.SetAdmin("timing", map[string]any{
		"offsets_from":             "request_entry",
		"attempt":                  1,
		"channel_id":               9,
		"request_body_ms":          12.0,
		"relay_start_ms":           15.0,
		"upstream_request_ms":      20.0,
		"first_response_ms":        100.0,
		"first_output_received_ms": 95.0,
		"first_output_written_ms":  97.0,
		"response_completed_ms":    200.0,
		"request_body_bytes":       1000,
		"token_estimate_ms":        3.0,
	}))

	formatted := formatLogOtherJSON(other.JSONString(), logOtherVisibilityUser)
	require.JSONEq(t, `{
		"timing": {
			"offsets_from": "request_entry",
			"attempt": 1,
			"request_body_ms": 12.0,
			"relay_start_ms": 15.0,
			"upstream_request_ms": 20.0,
			"first_response_ms": 100.0,
			"first_output_received_ms": 95.0,
			"first_output_written_ms": 97.0,
			"response_completed_ms": 200.0
		}
	}`, formatted)
}

func TestHistoricalTimingProjectionExcludesUploadOnce(t *testing.T) {
	for _, tc := range []struct {
		name, raw, want string
	}{
		{"old personal log with partial public stages", `{"total_time_ms":103778,"timing":{"offsets_from":"request_entry","attempt":1,"request_body_completed_ms":38305},"admin_info":{"timing":{"offsets_from":"request_entry","attempt":1,"request_body_completed_ms":38305,"response_completed_ms":103778,"elapsed_at_log_ms":103805,"channel_id":319}}}`, `{"total_time_ms":65473,"timing":{"offsets_from":"request_entry","attempt":1,"request_body_completed_ms":38305,"response_completed_ms":103778}}`},
		{"disconnect has no completion", `{"total_time_ms":495852,"timing":{"offsets_from":"request_entry","request_body_completed_ms":475885},"admin_info":{"timing":{"offsets_from":"request_entry","request_body_completed_ms":475885,"elapsed_at_log_ms":495852}}}`, `{"total_time_ms":19967,"timing":{"offsets_from":"request_entry","request_body_completed_ms":475885}}`},
		{"already adjusted with fast upload", `{"total_time_ms":19000,"timing":{"offsets_from":"request_entry","request_body_completed_ms":1000},"admin_info":{"timing":{"offsets_from":"request_entry","request_body_completed_ms":1000,"elapsed_at_log_ms":20000}}}`, `{"total_time_ms":19000,"timing":{"offsets_from":"request_entry","request_body_completed_ms":1000}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			personal := formatLogOtherJSON(tc.raw, logOtherVisibilityUser)
			require.JSONEq(t, tc.want, personal)
			assert.JSONEq(t, tc.want, formatLogOtherJSON(personal, logOtherVisibilityUser))
		})
	}
}

func TestLogOtherJSONStringDoesNotMutateReceiver(t *testing.T) {
	other := NewLogOther()
	require.True(t, other.SetPublic("request_path", "/v1/chat/completions"))
	require.True(t, other.SetAdmin("rejected", false))

	before := other.Snapshot()
	first := other.JSONString()
	after := other.Snapshot()
	second := other.JSONString()

	require.Equal(t, before, after)
	require.Equal(t, first, second)
}
