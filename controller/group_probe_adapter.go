package controller

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/reasoning"
	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
)

var groupProbeAlias = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$`)

func groupProbeCompatible(ch *model.Channel, name string) (mapped string, reason string) {
	_, req, reason := prepareGroupProbe(ch, name)
	if reason != "" {
		return "", reason
	}
	return req.Model, ""
}

func groupProbeChatModel(ch *model.Channel, name string) bool {
	lower := strings.ToLower(name)
	return groupProbeAlias.MatchString(name) && !nonChatModels.MatchString(name) &&
		!strings.Contains(lower, "codex") && !common.IsOpenAIResponseOnlyModel(lower) &&
		!common.IsImageGenerationModel(lower) && reasoning.BaseModelName(name) == name &&
		slices.Contains(common.GetEndpointTypesByChannelType(ch.Type, lower), constant.EndpointTypeOpenAI) &&
		!service.ShouldChatCompletionsUseResponsesGlobal(ch.Id, ch.Type, name)
}

// Resolve once, then pass a single-key channel without any rewrite rules to
// the ordinary probe path. Never call GetNextEnabledKey on a polling channel.
func prepareGroupProbe(ch *model.Channel, name string) (*model.Channel, *dto.GeneralOpenAIRequest, string) {
	if ch == nil || ch.Id <= 0 || ch.Status != common.ChannelStatusEnabled ||
		ch.BaseURL != nil && strings.ContainsAny(*ch.BaseURL, "?#") {
		return nil, nil, "unsupported_channel"
	}
	if !slices.Contains(ch.GetModels(), name) || !groupProbeChatModel(ch, name) {
		return nil, nil, "unsupported_model"
	}
	mapped := name
	if raw := ch.GetModelMapping(); raw != "" {
		// Use the relay's chain resolution, including cycle detection.
		c := &gin.Context{}
		common.SetContextKey(c, constant.ContextKeyChannelModelMapping, raw)
		info := &relaycommon.RelayInfo{OriginModelName: name, ChannelMeta: &relaycommon.ChannelMeta{UpstreamModelName: name}}
		if !strings.HasPrefix(strings.TrimSpace(raw), "{") || helper.ModelMappedHelper(c, info, nil) != nil {
			return nil, nil, "unsafe_mapping"
		}
		mapped = info.UpstreamModelName
	}
	target := statusProbeTarget{ChannelID: ch.Id, Model: mapped}
	if !target.valid() || mapped != name && !groupProbeChatModel(ch, mapped) {
		if mapped != name {
			return nil, nil, "unsafe_mapping"
		}
		return nil, nil, "unsupported_model"
	}
	if !target.supported(&model.Channel{Type: ch.Type, Models: mapped}) {
		return nil, nil, "unsupported_channel"
	}

	// GetSetting and GetOtherSettings repair malformed JSON in storage, even
	// on a copy. Validate before handing the channel to middleware.
	var settings dto.ChannelSettings
	var other dto.ChannelOtherSettings
	if ch.Setting != nil && *ch.Setting != "" && common.UnmarshalJsonStr(*ch.Setting, &settings) != nil ||
		ch.OtherSettings != "" && common.UnmarshalJsonStr(ch.OtherSettings, &other) != nil ||
		settings.PassThroughBodyEnabled || settings.SystemPrompt != "" || len(settings.RequestPlugins) != 0 || other.AdvancedCustom != nil {
		return nil, nil, "unsafe_settings"
	}
	if ch.HeaderOverride != nil && *ch.HeaderOverride != "" {
		var headers map[string]any
		if common.UnmarshalJsonStr(*ch.HeaderOverride, &headers) != nil || headers == nil || len(headers) != 0 {
			return nil, nil, "unsafe_headers"
		}
	}
	req := buildTestRequest(mapped, string(constant.EndpointTypeOpenAI), ch, true).(*dto.GeneralOpenAIRequest)
	if ch.ParamOverride != nil && *ch.ParamOverride != "" {
		var params map[string]any
		if common.UnmarshalJsonStr(*ch.ParamOverride, &params) != nil || params == nil {
			return nil, nil, "unsafe_override"
		}
		for key, value := range params {
			n, ok := value.(float64)
			if !ok || n < 0 {
				return nil, nil, "unsafe_override"
			}
			switch {
			case key == "temperature" && n <= 2:
				req.Temperature = &n
			case key == "top_p" && n <= 1:
				req.TopP = &n
			default:
				return nil, nil, "unsafe_override"
			}
		}
	}
	lock := model.GetChannelPollingLock(ch.Id)
	lock.Lock()
	defer lock.Unlock()
	clone := *ch
	if ch.ChannelInfo.IsMultiKey {
		clone.Key = ""
		for i, key := range ch.GetKeys() {
			if status, set := ch.ChannelInfo.MultiKeyStatusList[i]; set && status != common.ChannelStatusEnabled {
				continue
			}
			if strings.TrimSpace(key) != "" {
				clone.Key = key
				break
			}
		}
	}
	if strings.TrimSpace(clone.Key) == "" || strings.ContainsAny(clone.Key, "\r\n") {
		return nil, nil, "no_key"
	}
	clone.ChannelInfo, clone.Keys = model.ChannelInfo{}, nil
	clone.ModelMapping, clone.ParamOverride, clone.HeaderOverride = nil, nil, nil
	return &clone, req, ""
}

// Check the actual wire limit after provider conversion and parameter injection.
func boundedGroupProbe(info *relaycommon.RelayInfo, group string, body []byte) bool {
	if info.UsingGroup != group || info.RelayMode != relayconstant.RelayModeChatCompletions || !info.IsStream || info.UpstreamModelName != info.OriginModelName {
		return false
	}
	data := gjson.ParseBytes(body)
	if data.Get("parameters").Exists() || data.Get("max_output_tokens").Exists() || data.Get("tools").Exists() {
		return false
	}
	if info.ChannelType == constant.ChannelTypeGemini {
		return data.Get("generationConfig.maxOutputTokens").Raw == "16" && !data.Get("generationConfig.candidateCount").Exists()
	}
	maxTokens, completion := data.Get("max_tokens"), data.Get("max_completion_tokens")
	return data.Get("model").String() == info.OriginModelName && data.Get("stream").Raw == "true" && !data.Get("n").Exists() &&
		(maxTokens.Raw == "16" && !completion.Exists() || completion.Raw == "16" && !maxTokens.Exists())
}

func executeGroupProbe(ctx context.Context, ch *model.Channel, group, name string, userID int) (sample statusProbeSample) {
	sample.Model, sample.Error = name, "Operation failed"
	if ch != nil {
		sample.ChannelID = ch.Id
	}
	defer func() {
		if recover() != nil {
			sample.OK, sample.Error = false, "Operation failed"
		}
		sample.At = time.Now().Unix()
	}()
	if ctx.Err() != nil || userID <= 0 || strings.TrimSpace(group) == "" {
		return sample
	}
	clone, req, reason := prepareGroupProbe(ch, name)
	if reason != "" {
		return sample
	}
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, statusProbeKey{}, true), 20*time.Second)
	defer cancel()
	result := testChannelWithRequest(ctx, clone, userID, req.Model, string(constant.EndpointTypeOpenAI), true, req, group)
	if ctx.Err() == nil && result.localErr == nil && result.newAPIError == nil {
		sample.OK, sample.Error, sample.TtftMs = true, "", result.ttftMs
	}
	return sample
}
