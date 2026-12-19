package model

import (
	"regexp"
	"strings"

	"github.com/tidwall/gjson"
)

// StatusAttribution is opt-in per reader. Its zero value keeps the historical
// classifier used by channel diagnostics and probe scheduling.
type StatusAttribution bool

// Match the complete provider diagnostic, including the documented minimum
// and a received integer strictly below it. Generic parameter errors can also
// indicate an incompatible gateway conversion and must stay visible.
var belowOutputMinimum = regexp.MustCompile(`^status_code=400, Invalid 'max_output_tokens': integer below minimum value\. Expected a value >= 16, but got ([0-9]|1[0-5]) instead\.$`)

func (smart StatusAttribution) Category(kind int, meta gjson.Result, content string) string {
	base := ChannelStatusCategory(kind, meta)
	if !smart || kind != LogTypeError || base == "empty" || base == "stream" || base == "timeout" || base == "cancelled" {
		return base
	}

	code := strings.ToLower(strings.TrimSpace(meta.Get("error_code").String()))
	status := meta.Get("status_code").Int()
	// Only use the last event. Previous attempts may have failed on a
	// different provider, and older logs may have no policy events at all.
	events := meta.Get("admin_info.request_policy").Array()
	var source string
	if len(events) > 0 {
		last := events[len(events)-1]
		if last.Get("status").Int() == status && strings.EqualFold(last.Get("error_code").String(), code) {
			source = last.Get("error_source").String()
		}
	}
	// Strong failure evidence takes precedence over generic input labels.
	if status == 408 || status == 504 || status == 524 {
		return "timeout"
	}
	if status >= 500 || source == "channel" || source == "transport" || strings.HasPrefix(code, "channel:") {
		return "upstream"
	}
	local := source == "local" && meta.Get("error_type").String() == "new_api_error"
	if local {
		switch code {
		case "insufficient_user_quota", "free_group_daily_limit_reached", "rate_limit_exceeded":
			return "client"
		case "request_rejected", "response_rejected", "sensitive_words_detected":
			return "policy"
		}
	}
	if status == 401 || status == 403 {
		return "auth"
	}
	if status == 429 {
		return "rate_limit"
	}
	if status != 400 && status != 413 && status != 422 {
		return base
	}
	if status == 400 && code == "unknown_error" && source == "upstream" && meta.Get("error_type").String() == "openai_error" && belowOutputMinimum.MatchString(content) {
		return "client"
	}
	// Do not infer fault from a client name, arbitrary text, or a bare 4xx.
	// In particular, providers can reject a gateway-injected parameter.
	switch code {
	case "invalid_json", "invalid_json_error", "bad_request_body", "read_request_body_failed", "invalid_request_body", "invalid_messages", "invalid_message_format",
		"context_length_exceeded", "prompt_too_long", "input_too_long", "request_too_large", "payload_too_large",
		"string_above_max_length", "string_below_min_length", "integer_below_min_value", "integer_above_max_value",
		"decimal_below_min_value", "decimal_above_max_value", "invalid_max_tokens", "invalid_max_output_tokens":
		return "client"
	case "content_policy_violation", "content_filter", "content_filter_error", "prompt_blocked", "safety_blocked":
		return "policy"
	case "missing_required_parameter", "invalid_type", "invalid_value", "unsupported_parameter":
		if local {
			return "client"
		}
		return "other"
	case "invalid_request", "invalid_request_error":
		if source == "upstream" || meta.Get("error_type").String() == "upstream_error" {
			return "upstream"
		}
	}
	if (status == 422 || status == 413) && base == "client" && !local {
		return "other"
	}
	return base
}
