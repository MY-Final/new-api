package common

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/relayconvert"
	"github.com/QuantumNous/new-api/relaykit/relayconvert/convmeta"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRelayTimingSnapshotPreservesStagesAndOmitsUnavailableOutput(t *testing.T) {
	entry := time.Date(2026, time.October, 18, 12, 0, 0, 0, time.UTC)
	info := &RelayInfo{
		IsStream:          true,
		StartTime:         entry.Add(5 * time.Millisecond),
		FirstResponseTime: entry.Add(30 * time.Millisecond),
		timing: &relayTiming{
			entry:               entry,
			entrySource:         "request_entry",
			ingress:             common.RequestTiming{BodyReadCompletedAt: entry.Add(3 * time.Millisecond)},
			relayStarted:        entry.Add(10 * time.Millisecond),
			attempt:             2,
			channelID:           8,
			upstreamRequested:   entry.Add(20 * time.Millisecond),
			upstreamHeaders:     entry.Add(30 * time.Millisecond),
			firstOutputReceived: entry.Add(40 * time.Millisecond),
			firstOutputWritten:  entry.Add(41 * time.Millisecond),
			responseCompleted:   entry.Add(90 * time.Millisecond),
		},
	}
	info.timing.exchange = &exchangeTiming{written: entry.Add(25 * time.Millisecond)}
	info.MarkFirstSSEReceivedAt(entry.Add(31 * time.Millisecond))
	info.MarkFirstSSEReceivedAt(entry.Add(40 * time.Millisecond))
	snapshot := info.TimingSnapshot()
	assert.Equal(t, 6.0, snapshot["upstream_sse_ms"])
	latency, measured := info.StreamResponseLatency()
	require.True(t, measured)
	assert.Equal(t, 6*time.Millisecond, latency)
	assert.Equal(t, 87*time.Millisecond, info.HandlingDuration(entry.Add(time.Second)), "exclude upload and post-response work")
	assert.Equal(t, 50*time.Millisecond, info.GenerationDuration(entry.Add(time.Second)), "generation spans first output to completion")
	assert.Equal(t, 27.0, info.FirstResponseLatencyMS(), "legacy frt excludes upload time once body completed")
	var nilInfo *RelayInfo
	assert.Zero(t, nilInfo.HandlingDuration(entry))
	assert.Zero(t, nilInfo.GenerationDuration(entry))
	unsent := &RelayInfo{StartTime: entry, FirstResponseTime: entry.Add(-time.Second)}
	assert.Equal(t, -1000.0, unsent.FirstResponseLatencyMS(), "preserve unsent sentinel")
	for key, value := range map[string]any{
		"offsets_from": "request_entry", "attempt": 2, "channel_id": 8,
		"relay_start_ms": 10.0, "upstream_request_ms": 20.0, "upstream_headers_ms": 30.0,
		"first_output_received_ms": 40.0, "first_output_written_ms": 41.0, "response_completed_ms": 90.0,
		"request_body_completed_ms": 3.0, "ttft_ms": 37.0,
	} {
		assert.Equal(t, value, snapshot[key], key)
	}
	snapshot["first_output_received_ms"] = -1.0
	assert.Equal(t, 40.0, info.TimingSnapshot()["first_output_received_ms"], "log metadata is a detached snapshot")
	assert.Equal(t, entry.Add(5*time.Millisecond), info.StartTime)
	assert.Equal(t, entry.Add(30*time.Millisecond), info.FirstResponseTime)

	info.beginTimingAttempt(3, 9)
	assert.Equal(t, 97*time.Millisecond, info.HandlingDuration(entry.Add(100*time.Millisecond)), "retries retain the body boundary but reset completion")
	info.MarkFirstOutputReceivedAt(time.Time{})
	info.MarkFirstOutputWritten()
	snapshot = info.TimingSnapshot()
	assert.Equal(t, 3, snapshot["attempt"])
	assert.Equal(t, 9, snapshot["channel_id"])
	assert.Equal(t, 10.0, snapshot["relay_start_ms"])
	assert.NotContains(t, snapshot, "ttft_ms")
	assert.NotContains(t, snapshot, "upstream_sse_ms")
	for _, key := range []string{"upstream_request_ms", "upstream_headers_ms", "first_output_received_ms", "first_output_written_ms", "response_completed_ms"} {
		assert.NotContains(t, snapshot, key, "a retry cannot inherit output or completion from its predecessor")
	}
	info.MarkUpstreamRequestStarted()
	info.MarkUpstreamResponseHeaders()
	snapshot = info.TimingSnapshot()
	assert.Contains(t, snapshot, "upstream_request_ms")
	assert.Contains(t, snapshot, "upstream_headers_ms")
	assert.NotContains(t, snapshot, "first_output_received_ms", "headers do not imply output in an empty or cancelled response")
	assert.NotContains(t, snapshot, "first_output_written_ms")
	assert.NotContains(t, snapshot, "response_completed_ms", "sampling a log cannot complete an unfinished response")
	receivedAt := entry.Add(100 * time.Millisecond)
	info.MarkFirstOutputReceivedAt(receivedAt)
	info.MarkFirstOutputReceivedAt(entry.Add(110 * time.Millisecond))
	info.MarkFirstOutputWritten()
	info.MarkResponseCompleted()
	snapshot = info.TimingSnapshot()
	assert.Equal(t, 100.0, snapshot["first_output_received_ms"], "queued handler time must not replace the scanner receive timestamp")
	assert.Equal(t, 97.0, snapshot["ttft_ms"])
	for _, key := range []string{"first_output_received_ms", "first_output_written_ms", "response_completed_ms"} {
		assert.Greater(t, snapshot[key].(float64), 90.0, "retry reset also reopens the one-time marker")
	}
	info.MarkUpstreamRequestStarted()
	snapshot = info.TimingSnapshot()
	assert.NotContains(t, snapshot, "ttft_ms")
	assert.NotContains(t, snapshot, "first_output_received_ms")
	assert.NotContains(t, snapshot, "first_output_written_ms")
	assert.NotContains(t, snapshot, "response_completed_ms")
}

func TestTimingRetryDropsUpstreamStagesButKeepsRequestMetrics(t *testing.T) {
	entry := time.Now()
	info := &RelayInfo{StartTime: entry, timing: &relayTiming{
		entry: entry, entrySource: "request_entry", relayStarted: entry.Add(time.Second),
		ingress:           common.RequestTiming{BodyStored: true, BodyBytes: 1024, WireBytes: 121, BodyRead: time.Second},
		upstreamRequested: entry.Add(2 * time.Second),
		firstResponse:     entry.Add(9 * time.Second),
		exchange:          &exchangeTiming{connected: entry.Add(3 * time.Second), written: entry.Add(5 * time.Second), firstByte: entry.Add(8 * time.Second)},
	}}
	info.RecordTokenEstimate(100 * time.Millisecond)
	info.RecordRequestBuild(50 * time.Millisecond)
	first := info.TimingSnapshot()
	assert.Equal(t, 1000.0, first["upstream_connect_ms"])
	assert.Equal(t, 2000.0, first["upstream_upload_ms"])
	assert.Equal(t, 3000.0, first["upstream_wait_ms"])
	assert.Equal(t, 50.0, first["request_build_ms"])
	info.beginTimingAttempt(2, 319)
	retry := info.TimingSnapshot()
	assert.Equal(t, 100.0, retry["token_estimate_ms"])
	assert.Equal(t, int64(1024), retry["request_body_bytes"])
	assert.Equal(t, int64(121), retry["request_body_wire_bytes"])
	assert.Equal(t, 1000.0, retry["request_body_ms"])
	for _, field := range []string{"request_build_ms", "upstream_connect_ms", "upstream_upload_ms", "upstream_wait_ms", "first_response_ms"} {
		assert.NotContains(t, retry, field)
	}
}

func TestRelayTimingCapturesEntryAndConcurrentFirstOutputOnce(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
	entry := time.Now().Add(-10 * time.Millisecond)
	relayStart := entry.Add(5 * time.Millisecond)
	start := entry.Add(2 * time.Millisecond)
	common.SetContextKey(ctx, constant.ContextKeyRequestEntryTime, entry)
	common.SetContextKey(ctx, constant.ContextKeyRelayStartTime, relayStart)
	common.SetContextKey(ctx, constant.ContextKeyRequestStartTime, start)
	info, err := GenRelayInfo(ctx, types.RelayFormatOpenAI, &dto.GeneralOpenAIRequest{Model: "gpt-test"}, nil)
	require.NoError(t, err)
	assert.Equal(t, start, info.StartTime)
	assert.Equal(t, 5.0, info.TimingSnapshot()["relay_start_ms"])
	info.InitChannelMeta(ctx)
	info.MarkFirstOutputReceived()
	info.MarkFirstOutputWritten()
	info.MarkResponseCompleted()
	first := info.TimingSnapshot()
	copyInfo := *info

	var wg sync.WaitGroup
	for _, mark := range []func(){info.MarkFirstOutputReceived, info.MarkFirstOutputWritten, info.MarkResponseCompleted} {
		wg.Go(mark)
	}
	wg.Go(func() { _ = info.TimingSnapshot() })
	wg.Go(copyInfo.MarkFirstOutputWritten)
	wg.Go(func() { _ = copyInfo.TimingSnapshot() })
	wg.Wait()
	last := info.TimingSnapshot()
	for _, key := range []string{"first_output_received_ms", "first_output_written_ms", "response_completed_ms"} {
		assert.Equal(t, first[key], last[key], key+" is recorded only once")
	}

	// A directly constructed RelayInfo must also initialize safely when a
	// handler and log sampler are the first concurrent callers.
	lazy := &RelayInfo{}
	wg.Go(lazy.MarkFirstOutputReceived)
	wg.Go(func() { _ = lazy.TimingSnapshot() })
	wg.Wait()
	assert.Contains(t, lazy.TimingSnapshot(), "first_output_received_ms")
	assert.Equal(t, "timing_initialized", lazy.TimingSnapshot()["offsets_from"])
	assert.NotContains(t, lazy.TimingSnapshot(), "relay_start_ms")
}

func TestRelayInfoGetFinalRequestRelayFormatPrefersExplicitFinal(t *testing.T) {
	info := &RelayInfo{
		RelayFormat:             types.RelayFormatOpenAI,
		RequestConversionChain:  []types.RelayFormat{types.RelayFormatOpenAI, types.RelayFormatClaude},
		FinalRequestRelayFormat: types.RelayFormatOpenAIResponses,
	}

	require.Equal(t, types.RelayFormat(types.RelayFormatOpenAIResponses), info.GetFinalRequestRelayFormat())
}

func TestRelayInfoGetFinalRequestRelayFormatFallsBackToConversionChain(t *testing.T) {
	info := &RelayInfo{
		RelayFormat:            types.RelayFormatOpenAI,
		RequestConversionChain: []types.RelayFormat{types.RelayFormatOpenAI, types.RelayFormatClaude},
	}

	require.Equal(t, types.RelayFormat(types.RelayFormatClaude), info.GetFinalRequestRelayFormat())
}

func TestRelayInfoGetFinalRequestRelayFormatFallsBackToRelayFormat(t *testing.T) {
	info := &RelayInfo{
		RelayFormat: types.RelayFormatGemini,
	}

	require.Equal(t, types.RelayFormat(types.RelayFormatGemini), info.GetFinalRequestRelayFormat())
}

func TestRelayInfoGetFinalRequestRelayFormatNilReceiver(t *testing.T) {
	var info *RelayInfo
	require.Equal(t, types.RelayFormat(""), info.GetFinalRequestRelayFormat())
}

func TestAppendRequestConversionFailsClosedForSubscriptionProtocols(t *testing.T) {
	type providerSpecificRequest struct{}

	subscriptionInfo := &RelayInfo{RelayFormat: types.RelayFormatOpenAI, SubscriptionOutputLimit: 4096}
	AppendRequestConversionFromRequest(subscriptionInfo, providerSpecificRequest{})
	require.Equal(t, unsupportedSubscriptionRequestFormat, subscriptionInfo.GetFinalRequestRelayFormat())

	walletInfo := &RelayInfo{RelayFormat: types.RelayFormatOpenAI}
	AppendRequestConversionFromRequest(walletInfo, providerSpecificRequest{})
	assert.Equal(t, types.RelayFormat(types.RelayFormatOpenAI), walletInfo.GetFinalRequestRelayFormat())
}

func TestRelayInfoMetaTypedNilReceiver(t *testing.T) {
	var info *RelayInfo
	var meta convmeta.Meta = info

	assert.Empty(t, meta.GetOriginModelName())
	assert.Empty(t, meta.GetUpstreamModelName())
	assert.False(t, meta.HasChannelMeta())
	assert.Zero(t, meta.GetChannelID())
	assert.Zero(t, meta.GetChannelType())
	assert.False(t, meta.GetIsStream())
	assert.Empty(t, meta.GetReasoningEffort())
	assert.Nil(t, meta.ReasoningState())
	assert.Zero(t, meta.GetEstimatePromptTokens())
	assert.Zero(t, meta.GetSendResponseCount())

	assert.NotPanics(t, func() {
		meta.SetReasoningEffort("high")
		meta.IncrSendResponseCount()
		meta.AppendRequestConversion(types.RelayFormatClaude)
		meta.SetResponsesToolState(&convmeta.ResponsesToolState{})
	})
	assert.Nil(t, meta.ResponsesToolState())

	firstState := meta.EnsureClaudeConvertInfo()
	secondState := meta.EnsureClaudeConvertInfo()
	require.NotNil(t, firstState)
	require.NotNil(t, secondState)
	assert.Equal(t, convmeta.LastMessageTypeNone, firstState.LastMessagesType)
	assert.NotSame(t, firstState, secondState)

	firstOptions := meta.ConvOptions()
	secondOptions := meta.ConvOptions()
	require.NotNil(t, firstOptions)
	require.NotNil(t, secondOptions)
	assert.NotSame(t, firstOptions, secondOptions)
	assert.NotNil(t, firstOptions.Claude.DefaultMaxTokens)
	assert.NotNil(t, firstOptions.Gemini.SupportsImagine)
	assert.NotNil(t, firstOptions.Gemini.SafetySetting)
	assert.NotNil(t, firstOptions.PreserveThinkingSuffix)
	assert.NotNil(t, firstOptions.PreserveEffortTail)
}

func TestRelayInfoResponsesToolStateRoundTrip(t *testing.T) {
	info := &RelayInfo{}
	state := &convmeta.ResponsesToolState{CustomToolNames: map[string]struct{}{"exec": {}}}

	info.SetResponsesToolState(state)
	assert.Same(t, state, info.ResponsesToolState())
	assert.True(t, convmeta.ResponsesToolStateOf(info).IsCustomTool("exec"))

	info.SetResponsesToolState(nil)
	assert.Nil(t, info.ResponsesToolState())
	assert.False(t, convmeta.ResponsesToolStateOf(info).IsCustomTool("exec"))
}

func TestGenRelayInfoCapturesRequestReasoningEffort(t *testing.T) {
	gin.SetMode(gin.TestMode)
	tests := []struct {
		name        string
		path        string
		relayFormat types.RelayFormat
		request     dto.Request
		expected    string
	}{
		{
			name:        "OpenAI chat top-level effort",
			path:        "/v1/chat/completions",
			relayFormat: types.RelayFormatOpenAI,
			request:     &dto.GeneralOpenAIRequest{Model: "gpt-5.6-sol", ReasoningEffort: " high "},
			expected:    "high",
		},
		{
			name:        "OpenRouter nested chat effort",
			path:        "/v1/chat/completions",
			relayFormat: types.RelayFormatOpenAI,
			request:     &dto.GeneralOpenAIRequest{Model: "anthropic/claude", Reasoning: json.RawMessage(`{"effort":"xhigh"}`)},
			expected:    "xhigh",
		},
		{
			name:        "OpenAI Responses effort",
			path:        "/v1/responses",
			relayFormat: types.RelayFormatOpenAIResponses,
			request:     &dto.OpenAIResponsesRequest{Model: "gpt-5.6-sol", Reasoning: &dto.Reasoning{Effort: "max"}},
			expected:    "max",
		},
		{
			name:        "explicit none is preserved",
			path:        "/v1/responses",
			relayFormat: types.RelayFormatOpenAIResponses,
			request:     &dto.OpenAIResponsesRequest{Model: "gpt-5.6-sol", Reasoning: &dto.Reasoning{Effort: "none"}},
			expected:    "none",
		},
		{
			name:        "non-string nested effort is ignored",
			path:        "/v1/chat/completions",
			relayFormat: types.RelayFormatOpenAI,
			request:     &dto.GeneralOpenAIRequest{Model: "anthropic/claude", Reasoning: json.RawMessage(`{"effort":42}`)},
			expected:    "",
		},
		{
			name:        "Claude output config effort",
			path:        "/v1/messages",
			relayFormat: types.RelayFormatClaude,
			request:     &dto.ClaudeRequest{Model: "claude-opus-4-7", OutputConfig: json.RawMessage(`{"effort":"medium"}`)},
			expected:    "medium",
		},
		{
			name:        "Gemini thinking level",
			path:        "/v1beta/models/gemini-3-pro:generateContent",
			relayFormat: types.RelayFormatGemini,
			request: &dto.GeminiChatRequest{GenerationConfig: dto.GeminiChatGenerationConfig{
				ThinkingConfig: &dto.GeminiThinkingConfig{ThinkingLevel: "low"},
			}},
			expected: "low",
		},
		{
			name:        "Gemini uppercase enum thinking level is canonicalized",
			path:        "/v1beta/models/gemini-3.7-flash:generateContent",
			relayFormat: types.RelayFormatGemini,
			request: &dto.GeminiChatRequest{GenerationConfig: dto.GeminiChatGenerationConfig{
				ThinkingConfig: &dto.GeminiThinkingConfig{ThinkingLevel: " MEDIUM "},
			}},
			expected: "medium",
		},
		{
			name:        "Gemini unknown thinking level is recorded as sent",
			path:        "/v1beta/models/gemini-3.7-flash:generateContent",
			relayFormat: types.RelayFormatGemini,
			request: &dto.GeminiChatRequest{GenerationConfig: dto.GeminiChatGenerationConfig{
				ThinkingConfig: &dto.GeminiThinkingConfig{ThinkingLevel: "ULTRA"},
			}},
			expected: "ULTRA",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest("POST", tt.path, nil)

			info, err := GenRelayInfo(ctx, tt.relayFormat, tt.request, nil)
			require.NoError(t, err)
			assert.Equal(t, tt.expected, info.ReasoningEffort)
		})
	}
}

func TestGenRelayInfoKeepsOriginAndLeavesBillingUnset(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
	const model = "qwen3.8-max@thinking:on@temperature:0.2"
	ctx.Set("original_model", model)

	info, err := GenRelayInfo(ctx, types.RelayFormatOpenAI, &dto.GeneralOpenAIRequest{Model: model}, nil)
	require.NoError(t, err)
	assert.Equal(t, model, info.OriginModelName)
	assert.Empty(t, info.BillingModelName)
	assert.Equal(t, model, info.GetBillingModelName())
}

func TestInitChannelMetaRestoresRequestReasoningEffortForRetry(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "/v1/responses", nil)
	request := &dto.OpenAIResponsesRequest{
		Model:     "gpt-5.6-sol",
		Reasoning: &dto.Reasoning{Effort: "max"},
	}
	info, err := GenRelayInfo(ctx, types.RelayFormatOpenAIResponses, request, nil)
	require.NoError(t, err)

	info.SetReasoningEffort("high")
	info.InitChannelMeta(ctx)
	assert.Equal(t, "max", info.ReasoningEffort)

	info.SetReasoningEffort("low")
	info.InitChannelMeta(ctx)
	assert.Equal(t, "max", info.ReasoningEffort)
}

func TestInitChannelMetaAppliesAdvancedCustomRoutePassThrough(t *testing.T) {
	gin.SetMode(gin.TestMode)
	advancedCustom := &dto.AdvancedCustomConfig{
		Routes: []dto.AdvancedCustomRoute{
			{
				IncomingPath:           "/v1/chat/completions",
				UpstreamPath:           "/v1/chat/completions",
				Models:                 []string{"native-model"},
				PassThroughBodyEnabled: true,
			},
			{
				IncomingPath: "/v1/chat/completions",
				UpstreamPath: "/v1/messages",
				Converter:    relayconvert.ConverterOpenAIChatToClaudeMessages,
			},
		},
	}
	require.NoError(t, advancedCustom.Validate())

	tests := []struct {
		name            string
		channelType     int
		channelSetting  dto.ChannelSettings
		model           string
		wantPassThrough bool
		wantEffort      string
	}{
		{
			name:            "matched route enables pass-through and drops reasoning effort",
			channelType:     constant.ChannelTypeAdvancedCustom,
			model:           "native-model",
			wantPassThrough: true,
			wantEffort:      "",
		},
		{
			name:            "fallback converter route keeps conversion",
			channelType:     constant.ChannelTypeAdvancedCustom,
			model:           "other-model",
			wantPassThrough: false,
			wantEffort:      "high",
		},
		{
			name:            "channel-level pass-through still applies to converter route",
			channelType:     constant.ChannelTypeAdvancedCustom,
			channelSetting:  dto.ChannelSettings{PassThroughBodyEnabled: true},
			model:           "other-model",
			wantPassThrough: true,
			wantEffort:      "",
		},
		{
			name:            "route flag is ignored for other channel types",
			channelType:     constant.ChannelTypeOpenAI,
			model:           "native-model",
			wantPassThrough: false,
			wantEffort:      "high",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
			ctx.Set("original_model", tt.model)
			common.SetContextKey(ctx, constant.ContextKeyChannelType, tt.channelType)
			common.SetContextKey(ctx, constant.ContextKeyChannelSetting, tt.channelSetting)
			common.SetContextKey(ctx, constant.ContextKeyChannelOtherSetting, dto.ChannelOtherSettings{AdvancedCustom: advancedCustom})

			info, err := GenRelayInfo(ctx, types.RelayFormatOpenAI, &dto.GeneralOpenAIRequest{Model: tt.model, ReasoningEffort: "high"}, nil)
			require.NoError(t, err)

			info.InitChannelMeta(ctx)

			assert.Equal(t, tt.wantPassThrough, info.ChannelSetting.PassThroughBodyEnabled)
			assert.Equal(t, tt.wantEffort, info.ReasoningEffort)
		})
	}
}

func TestInitChannelMetaResetsPerAttemptStreamStateAndPreservesRequestState(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)

	info, err := GenRelayInfo(ctx, types.RelayFormatOpenAI, &dto.GeneralOpenAIRequest{Model: "gpt-test"}, nil)
	require.NoError(t, err)

	claudeState := relayconvert.NewClaudeToChatStreamState()
	_, err = claudeState.ConvertChunk(&dto.ClaudeResponse{
		Type:  "content_block_start",
		Index: ptr(7),
		ContentBlock: &dto.ClaudeMediaMessage{
			Type: "tool_use",
			Id:   "toolu_1",
			Name: "lookup",
		},
	})
	require.NoError(t, err)
	_, err = claudeState.ConvertChunk(&dto.ClaudeResponse{
		Type:  "content_block_delta",
		Index: ptr(7),
		Delta: &dto.ClaudeMediaMessage{
			Type:        "input_json_delta",
			PartialJson: ptr(`{"q":"x"}`),
		},
	})
	require.NoError(t, err)

	geminiState, err := relayconvert.NewResponseStreamState(types.RelayFormatOpenAI, types.RelayFormatGemini, relayconvert.ResponseStreamOptions{
		ID:    "chatcmpl_1",
		Model: "gpt-test",
	})
	require.NoError(t, err)

	info.SendResponseCount = 3
	info.EnsureClaudeConvertInfo().Done = true
	info.ClaudeToChatStreamState = claudeState
	info.ChatToGeminiStreamState = geminiState
	info.LastError = types.NewError(assert.AnError, types.ErrorCodeBadResponseBody)
	info.StreamStatus = NewStreamStatus()
	info.StreamStatus.RecordError("attempt 1 soft error")
	info.RecordConversionDiagnostics(context.Background(), []types.ConversionDiagnostic{{
		Code:     "test.loss",
		Message:  "attempt 1 conversion loss",
		Severity: types.ConversionDiagnosticWarning,
		From:     types.RelayFormatClaude,
		To:       types.RelayFormatOpenAI,
	}})

	info.InitChannelMeta(ctx)

	assert.Zero(t, info.SendResponseCount)
	assert.Nil(t, info.ClaudeToChatStreamState)
	assert.Nil(t, info.ChatToGeminiStreamState)

	require.NotNil(t, info.StreamStatus)
	assert.True(t, info.StreamStatus.HasErrors())
	assert.Equal(t, 1, info.StreamStatus.TotalErrorCount())
	diagnostics := info.ConversionDiagnostics()
	require.Len(t, diagnostics, 1)
	assert.Equal(t, "test.loss", diagnostics[0].Code)
	require.NotNil(t, info.LastError)

	freshClaude := relayconvert.NewClaudeToChatStreamState()
	_, err = freshClaude.ConvertChunk(&dto.ClaudeResponse{
		Type:  "content_block_delta",
		Index: ptr(7),
		Delta: &dto.ClaudeMediaMessage{
			Type:        "input_json_delta",
			PartialJson: ptr(`{"q":"x"}`),
		},
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "unknown content block index")

	info.IncrSendResponseCount()
	responses := relayconvert.StreamResponseOpenAI2Claude(&dto.ChatCompletionsStreamResponse{
		Id:    "chatcmpl_retry",
		Model: "gpt-test",
		Choices: []dto.ChatCompletionsStreamResponseChoice{{
			Delta: dto.ChatCompletionsStreamResponseChoiceDelta{Content: ptr("hello")},
		}},
	}, info)
	require.NotEmpty(t, responses)
	assert.Equal(t, "message_start", responses[0].Type)
}

func ptr[T any](value T) *T {
	return &value
}

func TestClaudePromptCacheKeyOverride(t *testing.T) {
	const rule = "context:claude_prompt_cache_key"
	run := func(user int, header, metadata, key string, target types.RelayFormat, enabled bool, existing string) string {
		t.Helper()
		raw, err := common.Marshal(map[string]any{
			"model": "gpt-5.4", "messages": []any{map[string]any{"role": "user", "content": "hello"}},
			"metadata": map[string]any{"user_id": metadata}, "prompt_cache_key": key,
		})
		require.NoError(t, err)
		var req dto.ClaudeRequest
		require.NoError(t, common.Unmarshal(raw, &req))
		info := &RelayInfo{
			ChannelMeta: &ChannelMeta{ChannelType: constant.ChannelTypeOpenAI, UpstreamModelName: req.Model},
			RelayFormat: types.RelayFormatClaude, Request: &req, UserId: user,
			RequestHeaders: map[string]string{"X-Claude-Code-Session-Id": header},
		}
		if enabled {
			info.ParamOverride = map[string]any{"operations": []any{map[string]any{
				"mode": "sync_fields", "from": rule, "to": "json:prompt_cache_key",
			}}}
		}
		request, err := common.DeepCopy(&req)
		require.NoError(t, err)
		converted, err := relayconvert.ConvertRequest(t.Context(), info, target, request)
		require.NoError(t, err)
		AppendRequestConversionFromRequest(info, converted.Value)
		if existing != "" {
			converted.Value.(*dto.GeneralOpenAIRequest).PromptCacheKey = existing
		}
		body, err := common.Marshal(converted.Value)
		require.NoError(t, err)
		out, err := ApplyParamOverrideWithRelayInfo(body, info)
		require.NoError(t, err)
		var fields map[string]any
		require.NoError(t, common.Unmarshal(out, &fields))
		got, _ := fields["prompt_cache_key"].(string)
		if got == "" {
			assert.NotContains(t, fields, "prompt_cache_key")
		}
		assert.NotContains(t, fields, "prompt_cache_options")
		assert.NotContains(t, fields, "cache_control")
		assert.Empty(t, GetEffectiveHeaderOverride(info))
		return got
	}
	const chat, responses types.RelayFormat = types.RelayFormatOpenAI, types.RelayFormatOpenAIResponses
	const session = `{"account_uuid":"a","session_id":"s-1"}`
	got := run(37, "", "client@example.test", "", chat, true, "")
	require.Regexp(t, "^[a-f0-9]{64}$", got)
	assert.Equal(t, got, run(37, "", "client@example.test", "", responses, true, ""))
	assert.NotEqual(t, got, run(38, "", "client@example.test", "", chat, true, ""))
	assert.NotEqual(t, got, run(37, "", "another-client", "", chat, true, ""))
	nested := run(37, "", session, "", responses, true, "")
	require.NotEmpty(t, nested)
	assert.Equal(t, nested, run(37, "s-1", "unrelated", "", chat, true, ""))
	assert.NotEqual(t, nested, run(37, "s-2", session, "", chat, true, ""))
	assert.Equal(t, "explicit", run(37, "s-2", session, "explicit", responses, true, ""))
	assert.Equal(t, "outbound", run(37, "s-2", session, "explicit", chat, true, "outbound"))
	assert.Empty(t, run(37, "s-2", session, "", chat, false, ""))
	assert.Empty(t, run(37, "s-2", session, "explicit", types.RelayFormatClaude, true, ""))
	for _, missing := range []string{"", "  ", `{"session_id":`, `{"session_id":""}`, `{"account_uuid":"a"}`} {
		assert.Empty(t, run(37, "", missing, "", chat, true, ""))
	}
}

func TestClaudePromptCacheRuleCannotReadArbitraryContextOrWriteHeaders(t *testing.T) {
	for _, spec := range [][2]string{
		{"context:user_id", "json:prompt_cache_key"},
		{"context:claude_prompt_cache_key", "header:session_id"},
		{"json:prompt_cache_key", "context:claude_prompt_cache_key"},
	} {
		_, err := ApplyParamOverride([]byte(`{}`), map[string]any{"operations": []any{
			map[string]any{"mode": "sync_fields", "from": spec[0], "to": spec[1]},
		}}, map[string]any{"user_id": 37})
		require.Error(t, err)
	}
}

func TestGenBaseRelayInfoRequestURLPathHasNoAuthority(t *testing.T) {
	tests := []struct {
		target string
		want   string
	}{
		{"/v1/chat/completions?a=1&b=%2F", "/v1/chat/completions?a=1&b=%2F"},
		{"/v1/chat/completions?", "/v1/chat/completions?"},
		{"http://localhost/v1/chat/completions?a=1", "/v1/chat/completions?a=1"},
		{"http://localhost/pg/chat/completions?a=1", "/v1/chat/completions?a=1"},
		{"/%70g/chat/completions?a=1&b=%2F", "/v1/chat/completions?a=1&b=%2F"},
		{"a.attacker.test://x/v1/chat/completions", "/v1/chat/completions"},
		{"a.attacker.test:/v1/chat/completions", "/v1/chat/completions"},
		{"a.attacker.test:@evil.test/v1/chat/completions", "/"},
		{"//attacker.test/v1/chat/completions", "/attacker.test/v1/chat/completions"},
	}
	for _, tt := range tests {
		t.Run(tt.target, func(t *testing.T) {
			target, err := url.ParseRequestURI(tt.target)
			require.NoError(t, err)
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest("POST", "/", nil)
			c.Request.URL = target

			assert.Equal(t, tt.want, genBaseRelayInfo(c, nil).RequestURLPath)
		})
	}

	t.Run("opaque_double_slash_and_nil_url", func(t *testing.T) {
		assert.Equal(t, "/", common.RequestRelativeURL(nil))
		assert.Equal(t, "/", common.RequestRelativeURL(&url.URL{Scheme: "a", Opaque: "//attacker.test/v1/chat/completions"}))
		assert.Equal(t, "/v1/chat/completions", common.RequestRelativeURL(&url.URL{Scheme: "https", Host: "attacker.test", Path: "/v1/chat/completions", Fragment: "frag"}))
	})
}

func TestGetFullRequestURLPreservesBaseHost(t *testing.T) {
	tests := []struct {
		name        string
		baseURL     string
		requestURL  string
		channelType int
		wantURL     string
		wantHost    string
	}{
		{
			name:        "standard_openai_path",
			baseURL:     "https://api.openai.com",
			requestURL:  "/v1/chat/completions?stream=true",
			channelType: constant.ChannelTypeOpenAI,
			wantURL:     "https://api.openai.com/v1/chat/completions?stream=true",
			wantHost:    "api.openai.com",
		},
		{
			name:        "non_leading_slash_scheme_cannot_hijack_host",
			baseURL:     "https://api.openai.com",
			requestURL:  "a.attacker.test://x/v1/chat/completions",
			channelType: constant.ChannelTypeOpenAI,
			wantURL:     "https://api.openai.com/a.attacker.test://x/v1/chat/completions",
			wantHost:    "api.openai.com",
		},
		{
			name:        "non_leading_slash_userinfo_cannot_hijack_host",
			baseURL:     "https://api.openai.com",
			requestURL:  "@attacker.test/v1/chat/completions",
			channelType: constant.ChannelTypeOpenAI,
			wantURL:     "https://api.openai.com/@attacker.test/v1/chat/completions",
			wantHost:    "api.openai.com",
		},
		{
			name:        "cloudflare_openai_strips_v1_prefix",
			baseURL:     "https://gateway.ai.cloudflare.com/v1/acct/gw/openai",
			requestURL:  "/v1/chat/completions",
			channelType: constant.ChannelTypeOpenAI,
			wantURL:     "https://gateway.ai.cloudflare.com/v1/acct/gw/openai/chat/completions",
			wantHost:    "gateway.ai.cloudflare.com",
		},
		{
			name:        "cloudflare_openai_keeps_non_segment_v1beta_prefix",
			baseURL:     "https://gateway.ai.cloudflare.com/v1/acct/gw/openai",
			requestURL:  "/v1beta/models/gemini:generateContent",
			channelType: constant.ChannelTypeOpenAI,
			wantURL:     "https://gateway.ai.cloudflare.com/v1/acct/gw/openai/v1beta/models/gemini:generateContent",
			wantHost:    "gateway.ai.cloudflare.com",
		},
		{
			name:        "cloudflare_openai_strips_v1_before_query_and_keeps_slash",
			baseURL:     "https://gateway.ai.cloudflare.com",
			requestURL:  "/v1?x=1",
			channelType: constant.ChannelTypeOpenAI,
			wantURL:     "https://gateway.ai.cloudflare.com/?x=1",
			wantHost:    "gateway.ai.cloudflare.com",
		},
		{
			name:        "empty_request_path",
			baseURL:     "https://api.openai.com",
			requestURL:  "",
			channelType: constant.ChannelTypeOpenAI,
			wantURL:     "https://api.openai.com",
			wantHost:    "api.openai.com",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := GetFullRequestURL(tt.baseURL, tt.requestURL, tt.channelType)
			assert.Equal(t, tt.wantURL, got)
			parsed, err := url.Parse(got)
			require.NoError(t, err)
			assert.Equal(t, tt.wantHost, parsed.Host)
		})
	}
}
