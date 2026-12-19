package controller

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/model_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

func TestGroupProbeFailover(t *testing.T) {
	t.Setenv("GROUP_PROBES_ENABLED", "true")
	t.Setenv("TEST_CHANNEL_SQL_DSN", "")
	userID := setupChannelCreateTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}))
	configureTokenAutoGroupsTest(t, "5", `["default"]`)
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1}`))
	client, err := service.GetHttpClientWithProxySettings("", dto.ChannelSettings{})
	require.NoError(t, err)
	old, timeout := client.Transport, constant.StreamingTimeout
	oldHistory, oldVersion := groupHistory.rows, groupHistory.version
	groupHistory.rows, groupHistory.version = nil, 0
	t.Cleanup(func() {
		client.Transport, constant.StreamingTimeout = old, timeout
		groupHistory.rows, groupHistory.version = oldHistory, oldVersion
	})
	constant.StreamingTimeout = 30
	const name = "gpt-4o-mini"
	pair := statusPair{"default", name}
	for i, host := range []string{"primary.invalid", "backup.invalid"} {
		ch := model.Channel{Id: i + 1, Name: host, BaseURL: common.GetPointer("https://" + host), Key: "dummy", Group: pair.Group, Models: name, Status: common.ChannelStatusEnabled, Type: constant.ChannelTypeOpenAI, Priority: common.GetPointer(int64(10 - i))}
		require.NoError(t, model.DB.Create(&ch).Error)
		require.NoError(t, model.DB.Create(&model.Ability{Group: pair.Group, Model: name, ChannelId: ch.Id, Enabled: true, Priority: ch.Priority}).Error)
	}
	var calls []string
	client.Transport = emailHTTPTransport(func(r *http.Request) (*http.Response, error) {
		calls = append(calls, r.URL.Host)
		if r.URL.Host == "primary.invalid" {
			return &http.Response{StatusCode: 503, Body: io.NopCloser(strings.NewReader("private upstream message"))}, nil
		}
		body := `data: {"id":"chatcmpl-1","model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"hi"}}]}` + "\n\ndata: [DONE]\n\n"
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	ctx := t.Context()
	_, err = runGroupProbe(ctx, pair, userID, nil)
	require.ErrorIs(t, err, errGroupProbeUnavailable)
	require.NoError(t, changeGroupProbes(ctx, func(s *groupProbeState) error {
		s.Settings.Targets = []statusPair{pair}
		s.Settings.Limit = 2
		return nil
	}))
	result, err := runGroupProbe(ctx, pair, userID, nil)
	require.NoError(t, err)
	assert.True(t, result.OK)
	require.Len(t, result.Attempts, 2)
	assert.False(t, result.Attempts[0].OK)
	assert.True(t, result.Attempts[1].OK)
	assert.Equal(t, []string{"primary.invalid", "backup.invalid"}, calls)
	state, _, err := readGroupProbes(ctx)
	require.NoError(t, err)
	assert.Equal(t, 2, state.Used)
	_, err = reserveGroupAttempt(ctx, state.Generation, false)
	assert.ErrorIs(t, err, errGroupProbeLimit)
	var logs int64
	require.NoError(t, model.LOG_DB.Model(&model.Log{}).Count(&logs).Error)
	assert.Zero(t, logs)
	now := time.Now().Unix()
	data := channelStatus{Now: now, Targets: []statusTarget{{Group: pair.Group, Model: name, Requests: []statusBucket{{At: now - 60, Total: 2, Failed: 1}}, Probes: []statusBucket{{At: now - 60}}}, {Group: "other", Model: name, Requests: []statusBucket{{At: now - 60}}, Probes: []statusBucket{{At: now - 60}}}}}
	data.applyGroupProbes(ctx, 60)
	assert.Equal(t, 1, data.Targets[0].Probes[0].Total)
	assert.Zero(t, data.Targets[0].Probes[0].Failed)
	assert.Equal(t, 1, data.Targets[0].Requests[0].Failed)
	assert.Nil(t, data.Targets[1].GroupCheck)
	encoded, err := common.Marshal(data)
	require.NoError(t, err)
	assert.NotContains(t, string(encoded), "attempts")
	assert.NotContains(t, string(encoded), "private")
	setupProbeHistoryRedis(t)
	storeGroupProbe(state.HistoryVersion, result)
	groupHistory.rows = nil
	rows := groupProbeRecords(ctx, state.HistoryVersion, now-60, 100)
	require.Len(t, rows, 1)
	assert.Equal(t, result, rows[0])
	c, w := newAuthenticatedContext(t, http.MethodPost, "/api/channel-status/group-probes/clear", map[string]bool{"confirm": true}, userID)
	ClearGroupProbes(c)
	require.True(t, decodeAPIResponse(t, w).Success)
	storeGroupProbe(state.HistoryVersion, result)
	assert.Empty(t, groupProbeRecords(ctx, state.HistoryVersion+1, 0, 100))
	previous, errorsEnabled := common.LogConsumeEnabled, constant.ErrorLogEnabled
	common.LogConsumeEnabled, constant.ErrorLogEnabled = true, true
	t.Cleanup(func() { common.LogConsumeEnabled, constant.ErrorLogEnabled = previous, errorsEnabled })
	policy, err := readStatusPolicy(ctx)
	require.NoError(t, err)
	policy.SmartMinSamples = 1
	assert.False(t, skipGroupProbe(ctx, pair, policy))
	log := model.Log{Group: pair.Group, ModelName: pair.Model, ChannelId: 1, CreatedAt: now, Type: model.LogTypeConsume, RequestId: "a", IsStream: true, Other: `{"frt":500}`}
	require.NoError(t, model.DB.Create(&log).Error)
	assert.True(t, skipGroupProbe(ctx, pair, policy))
	log.Id, log.RequestId, log.Type = 0, "b", model.LogTypeError
	require.NoError(t, model.DB.Create(&log).Error)
	assert.False(t, skipGroupProbe(ctx, pair, policy))
}

func TestGroupProbeCompatible(t *testing.T) {
	ch := model.Channel{Id: 12, Status: common.ChannelStatusEnabled, Type: constant.ChannelTypeOpenAI, Models: "gpt-4o,gpt-5-codex,o3-pro,gpt-image-1", Key: "dummy"}
	for _, name := range []string{"gpt-5-codex", "o3-pro", "gpt-image-1", "gpt-4o-mini"} {
		_, reason := groupProbeCompatible(&ch, name)
		assert.Equal(t, "unsupported_model", reason, name)
	}
	for _, mapping := range []string{`{`, `null`, `{"gpt-4o":"o3-pro"}`, `{"gpt-4o":"alias","alias":"gpt-image-1"}`, `{"gpt-4o":"alias","alias":"gpt-4o"}`} {
		ch.ModelMapping = &mapping
		_, reason := groupProbeCompatible(&ch, "gpt-4o")
		assert.Equal(t, "unsafe_mapping", reason, mapping)
	}
	ch.ModelMapping = nil
	for _, raw := range []string{`{`, `null`, `{"max_tokens":17}`, `{"n":2}`, `{"parameters":{"max_tokens":50}}`, `{"operations":[{"mode":"set","path":"model","value":"gpt-image-1"}]}`, `{"temperature":"1"}`, `{"top_p":1.1}`} {
		ch.ParamOverride = &raw
		_, reason := groupProbeCompatible(&ch, "gpt-4o")
		assert.Equal(t, "unsafe_override", reason, raw)
	}
	ch.ParamOverride = nil
	ch.HeaderOverride = common.GetPointer(`{"Authorization":"override"}`)
	_, reason := groupProbeCompatible(&ch, "gpt-4o")
	assert.Equal(t, "unsafe_headers", reason)
	ch.HeaderOverride = nil
	ch.Setting = common.GetPointer(`{`)
	_, reason = groupProbeCompatible(&ch, "gpt-4o")
	assert.Equal(t, "unsafe_settings", reason)
	assert.Equal(t, "{", *ch.Setting)
	ch.Setting = nil
	ch.Type = constant.ChannelTypeTaskPlugin
	_, reason = groupProbeCompatible(&ch, "gpt-4o")
	assert.Equal(t, "unsupported_channel", reason)
	ch.Type = constant.ChannelTypeOpenAI
	policy := &model_setting.GetGlobalSettings().ChatCompletionsToResponsesPolicy
	old := *policy
	t.Cleanup(func() { *policy = old })
	*policy = model_setting.ChatCompletionsToResponsesPolicy{Enabled: true, AllChannels: true, ModelPatterns: []string{`^gpt-4o-mini$`}}
	ch.ModelMapping = common.GetPointer(`{"gpt-4o":"gpt-4o-mini"}`)
	_, reason = groupProbeCompatible(&ch, "gpt-4o")
	assert.Equal(t, "unsafe_mapping", reason)
}

func TestSub2APIStatusProbes(t *testing.T) {
	t.Setenv("TEST_CHANNEL_SQL_DSN", "")
	t.Setenv("STATUS_PROBE_CHANNEL_TYPES", "1, 59")
	userID := setupChannelCreateTest(t)
	client, err := service.GetHttpClientWithProxySettings("", dto.ChannelSettings{})
	require.NoError(t, err)
	old, timeout := client.Transport, constant.StreamingTimeout
	t.Cleanup(func() { client.Transport, constant.StreamingTimeout = old, timeout })
	constant.StreamingTimeout = 30
	for _, name := range []string{"gpt-6.2-sol", "gpt-6.3-astra", "grok-4.7"} {
		t.Run(name, func(t *testing.T) {
			ch := &model.Channel{Id: 310, Type: constant.ChannelTypeSub2API, Status: common.ChannelStatusEnabled, Models: name, Key: "dummy", BaseURL: common.GetPointer("https://probe.invalid"), Group: "blue"}
			target := statusProbeTarget{ChannelID: ch.Id, Model: name}
			require.True(t, target.supported(ch))
			_, reason := groupProbeCompatible(ch, name)
			require.Empty(t, reason)
			calls := 0
			client.Transport = emailHTTPTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				assert.Equal(t, "/v1/chat/completions", r.URL.Path)
				assert.Equal(t, "Bearer dummy", r.Header.Get("Authorization"))
				var req dto.GeneralOpenAIRequest
				require.NoError(t, common.DecodeJson(r.Body, &req))
				assert.Equal(t, name, req.Model)
				assert.Equal(t, common.GetPointer(true), req.Stream)
				if strings.HasPrefix(name, "gpt-") {
					assert.Equal(t, common.GetPointer(uint(16)), req.MaxCompletionTokens)
					assert.Nil(t, req.MaxTokens)
				} else {
					assert.Equal(t, common.GetPointer(uint(16)), req.MaxTokens)
					assert.Nil(t, req.MaxCompletionTokens)
				}
				body := `data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"hi"}}]}` + "\n\ndata: [DONE]\n\n"
				return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			require.True(t, target.run(t.Context(), ch, userID).OK)
			require.True(t, executeGroupProbe(t.Context(), ch, "blue", name, userID).OK)
			unsafe := *ch
			unsafe.Setting = common.GetPointer(`{"pass_through_body_enabled":true}`)
			assert.False(t, target.supported(&unsafe))
			assert.False(t, executeGroupProbe(t.Context(), &unsafe, "blue", name, userID).OK)
			unsafe = *ch
			unsafe.ParamOverride = common.GetPointer(`{"max_completion_tokens":1000}`)
			assert.False(t, target.supported(&unsafe))
			assert.False(t, executeGroupProbe(t.Context(), &unsafe, "blue", name, userID).OK)
			unsafe = *ch
			unsafe.HeaderOverride = common.GetPointer(`{"Authorization":"override"}`)
			assert.False(t, target.supported(&unsafe))
			assert.False(t, executeGroupProbe(t.Context(), &unsafe, "blue", name, userID).OK)
			t.Setenv("STATUS_PROBE_CHANNEL_TYPES", "1,999")
			assert.False(t, target.supported(ch))
			assert.False(t, executeGroupProbe(t.Context(), ch, "blue", name, userID).OK)
			assert.False(t, probeTypeAllowed(999, name))
			assert.Equal(t, 2, calls)
		})
	}
	var count int64
	require.NoError(t, model.LOG_DB.Model(&model.Log{}).Count(&count).Error)
	assert.Zero(t, count)
}

func TestGroupProbeIsolatedRequest(t *testing.T) {
	t.Setenv("TEST_CHANNEL_SQL_DSN", "")
	userID := setupChannelCreateTest(t)
	client, err := service.GetHttpClientWithProxySettings("", dto.ChannelSettings{})
	require.NoError(t, err)
	old, timeout := client.Transport, constant.StreamingTimeout
	t.Cleanup(func() { client.Transport, constant.StreamingTimeout = old, timeout })
	constant.StreamingTimeout = 30
	ch := &model.Channel{Id: 12, Type: constant.ChannelTypeOpenAI, Status: common.ChannelStatusEnabled,
		BaseURL: common.GetPointer("https://probe.invalid"), Models: "alias", Group: "blue,green",
		ModelMapping:  common.GetPointer(`{"alias":"gpt-4o","gpt-4o":"gpt-4o-mini"}`),
		ParamOverride: common.GetPointer(`{"temperature":0,"top_p":0.5}`), Key: "disabled\n \nenabled",
		ChannelInfo: model.ChannelInfo{IsMultiKey: true, MultiKeyMode: constant.MultiKeyModePolling, MultiKeyPollingIndex: 1, MultiKeyStatusList: map[int]int{0: common.ChannelStatusManuallyDisabled}},
	}
	before, err := common.Marshal(ch)
	require.NoError(t, err)
	mapped, reason := groupProbeCompatible(ch, "alias")
	require.Empty(t, reason)
	assert.Equal(t, "gpt-4o-mini", mapped)
	calls := 0
	client.Transport = emailHTTPTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		_, bounded := r.Context().Deadline()
		assert.True(t, bounded)
		assert.Equal(t, "/v1/chat/completions", r.URL.Path)
		assert.Equal(t, "Bearer enabled", r.Header.Get("Authorization"))
		var req dto.GeneralOpenAIRequest
		require.NoError(t, common.DecodeJson(r.Body, &req))
		assert.Equal(t, mapped, req.Model)
		assert.Equal(t, common.GetPointer(uint(16)), req.MaxTokens)
		assert.Equal(t, common.GetPointer(true), req.Stream)
		assert.Equal(t, common.GetPointer(0.0), req.Temperature)
		assert.Equal(t, common.GetPointer(0.5), req.TopP)
		if calls > 1 {
			return &http.Response{StatusCode: 401, Body: io.NopCloser(strings.NewReader("private details"))}, nil
		}
		body := `data: {"id":"chatcmpl-1","model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"hi"}}]}` + "\n\ndata: [DONE]\n\n"
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	s := executeGroupProbe(t.Context(), ch, "green", "alias", userID)
	require.True(t, s.OK)
	assert.Equal(t, "alias", s.Model)
	assert.Equal(t, ch.Id, s.ChannelID)
	assert.Positive(t, s.At)
	s = executeGroupProbe(t.Context(), ch, "blue", "alias", userID)
	assert.False(t, s.OK)
	assert.Equal(t, "Operation failed", s.Error)
	after, err := common.Marshal(ch)
	require.NoError(t, err)
	assert.JSONEq(t, string(before), string(after))
	unsafe := *ch
	unsafe.ParamOverride = common.GetPointer(`{"max_completion_tokens":1000}`)
	assert.False(t, executeGroupProbe(t.Context(), &unsafe, "green", "alias", userID).OK)
	ch.ChannelInfo.MultiKeyStatusList[2] = common.ChannelStatusManuallyDisabled
	_, reason = groupProbeCompatible(ch, "alias")
	assert.Equal(t, "no_key", reason)
	assert.False(t, executeGroupProbe(t.Context(), ch, "green", "alias", userID).OK)
	assert.Equal(t, 2, calls)
	for _, tc := range []struct {
		channelType int
		name, limit string
	}{
		{constant.ChannelTypeOpenAI, "gpt-5", "max_completion_tokens"},
		{constant.ChannelTypeGemini, "gemini-2.5-flash", "generationConfig.maxOutputTokens"},
		{constant.ChannelTypeAnthropic, "claude-sonnet-4", "max_tokens"},
		{constant.ChannelTypeDeepSeek, "deepseek-chat", "max_tokens"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			client.Transport = emailHTTPTransport(func(r *http.Request) (*http.Response, error) {
				called = true
				body, err := io.ReadAll(r.Body)
				require.NoError(t, err)
				assert.Equal(t, "16", gjson.GetBytes(body, tc.limit).Raw)
				return &http.Response{StatusCode: 401, Body: http.NoBody}, nil
			})
			provider := &model.Channel{Id: 13, Type: tc.channelType, Status: common.ChannelStatusEnabled, Key: "dummy", BaseURL: ch.BaseURL, Models: tc.name}
			assert.False(t, executeGroupProbe(t.Context(), provider, "green", tc.name, userID).OK)
			assert.True(t, called)
		})
	}
	var count int64
	require.NoError(t, model.LOG_DB.Model(&model.Log{}).Count(&count).Error)
	assert.Zero(t, count)
	var user model.User
	require.NoError(t, model.DB.First(&user, userID).Error)
	assert.Zero(t, user.UsedQuota)
	assert.Zero(t, user.RequestCount)
}
