package model

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/tidwall/gjson"
)

func TestPublicStatusAttribution(t *testing.T) {
	for _, tc := range []struct{ name, raw, want string }{
		{"invalid limit", `{"status_code":400,"error_code":"integer_below_min_value"}`, "client"},
		{"message shape", `{"status_code":400,"error_code":"invalid_messages"}`, "client"},
		{"policy", `{"status_code":400,"error_code":"content_filter_error"}`, "policy"},
		{"local limit", `{"status_code":429,"error_code":"rate_limit_exceeded","error_type":"new_api_error","admin_info":{"request_policy":[{"status":429,"error_code":"rate_limit_exceeded","error_source":"local"}]}}`, "client"},
		{"different attempt", `{"status_code":429,"error_code":"rate_limit_exceeded","error_type":"new_api_error","admin_info":{"request_policy":[{"status":429,"error_code":"rate_limit_exceeded","error_source":"local"},{"status":429,"error_code":"rate_limit_exceeded","error_source":"upstream"}]}}`, "rate_limit"},
		{"upstream balance", `{"status_code":403,"error_code":"insufficient_user_quota","error_type":"openai_error"}`, "auth"},
		{"transport", `{"status_code":400,"error_code":"invalid_messages","admin_info":{"request_policy":[{"status":400,"error_code":"invalid_messages","error_source":"transport"}]}}`, "upstream"},
		{"server error", `{"status_code":502,"error_code":"content_filter"}`, "upstream"},
		{"timeout", `{"status_code":504,"error_code":"invalid_json"}`, "timeout"},
		{"mapping", `{"status_code":400,"error_code":"channel:model_mapped_error"}`, "upstream"},
		{"ambiguous parameter", `{"status_code":400,"error_code":"unsupported_parameter"}`, "other"},
		{"unknown validation", `{"status_code":422}`, "other"},
		{"agent alone", `{"status_code":400,"user_agent":"probe","message":"invalid_json"}`, "other"},
		{"empty", `{"status_code":400,"error_code":"invalid_json","empty_failure":true}`, "empty"},
		{"cancelled", `{"stream_status":{"end_reason":"client_gone"}}`, "cancelled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			meta := gjson.Parse(tc.raw)
			assert.Equal(t, tc.want, StatusAttribution(true).Category(LogTypeError, meta))
			assert.Equal(t, ChannelStatusCategory(LogTypeError, meta), StatusAttribution(false).Category(LogTypeError, meta))
		})
	}
}
