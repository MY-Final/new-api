package openai

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/constant"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestHasOpenAIStreamOutput(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		data string
		want bool
	}{
		{
			name: "role and empty content keepalive chunk",
			data: `{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1700000005,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}`,
			want: false,
		},
		{
			name: "role only chunk",
			data: `{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1700000000,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant"}}]}`,
			want: false,
		},
		{
			name: "null content and empty tool calls",
			data: `{"choices":[{"index":0,"delta":{"role":"assistant","content":null,"reasoning_content":null,"tool_calls":[]},"finish_reason":null}]}`,
			want: false,
		},
		{
			name: "usage only chunk with empty choices",
			data: `{"id":"chatcmpl-1","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":0,"total_tokens":100}}`,
			want: false,
		},
		{
			name: "zero output content filter terminal chunk",
			data: `{"choices":[{"index":0,"delta":{"content":""},"finish_reason":"content_filter"}],"usage":{"prompt_tokens":100,"completion_tokens":0,"total_tokens":100}}`,
			want: false,
		},
		{
			name: "legacy completions empty text",
			data: `{"choices":[{"index":0,"text":"","finish_reason":null}]}`,
			want: false,
		},
		{
			name: "inline error object",
			data: `{"error":{"message":"upstream failed","type":"server_error"}}`,
			want: false,
		},
		{
			name: "non-json payload",
			data: `not-json`,
			want: false,
		},
		{
			name: "text content token",
			data: `{"choices":[{"index":0,"delta":{"content":"Hello"}}]}`,
			want: true,
		},
		{
			name: "whitespace content token",
			data: `{"choices":[{"index":0,"delta":{"content":" "}}]}`,
			want: true,
		},
		{
			name: "reasoning_content token",
			data: `{"choices":[{"index":0,"delta":{"reasoning_content":"The"}}]}`,
			want: true,
		},
		{
			name: "reasoning alias token",
			data: `{"choices":[{"index":0,"delta":{"reasoning":"Step 1"}}]}`,
			want: true,
		},
		{
			name: "reasoning_details array",
			data: `{"choices":[{"index":0,"delta":{"reasoning_details":[{"type":"reasoning.text","text":"step"}]}}]}`,
			want: true,
		},
		{
			name: "refusal token",
			data: `{"choices":[{"index":0,"delta":{"refusal":"I cannot help with that."}}]}`,
			want: true,
		},
		{
			name: "tool_calls chunk",
			data: `{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":""}}]}}]}`,
			want: true,
		},
		{
			name: "legacy function_call chunk",
			data: `{"choices":[{"index":0,"delta":{"function_call":{"name":"get_weather","arguments":""}}}]}`,
			want: true,
		},
		{
			name: "audio chunk",
			data: `{"choices":[{"index":0,"delta":{"audio":{"id":"audio_1","data":"//uQ"}}}]}`,
			want: true,
		},
		{
			name: "annotations chunk",
			data: `{"choices":[{"index":0,"delta":{"annotations":[{"type":"url_citation"}]}}]}`,
			want: true,
		},
		{
			name: "multimodal content array",
			data: `{"choices":[{"index":0,"delta":{"content":[{"type":"text","text":"Hi"}]}}]}`,
			want: true,
		},
		{
			name: "legacy completions non-empty text",
			data: `{"choices":[{"index":0,"text":"Hello"}]}`,
			want: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			assert.Equal(t, tt.want, hasOpenAIStreamOutput(tt.data))
		})
	}
}

func TestScanChatStreamFirstOutput(t *testing.T) {
	prefix := strings.Join([]string{
		`data: {"choices":[{"delta":{"role":"assistant","content":[{"type":"text","text":""}],"annotations":[{"type":"url_citation"}]}}]}`,
		`data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","id":"r1","text":""}],"tool_calls":[{"id":"t1","index":0,"function":{}}],"audio":{"id":"a1"},"images":[{"image_url":{"url":""}}]}}]}`,
		`data: {"choices":[],"usage":{"completion_tokens":5}}`,
		`data: {"error":{"message":"failed"},"choices":[{"delta":{"content":"error message"}}]}`,
		"",
	}, "\n\n")
	for _, tc := range []struct{ name, delta string }{
		{"reasoning", `"reasoning_details":[{"type":"reasoning.text","text":"thinking"}]`},
		{"image", `"images":[{"type":"image_url","image_url":{"url":"data:image/png;base64,QQ=="}}]`},
		{"tool arguments", `"tool_calls":[{"index":0,"function":{"arguments":"{"}}]`},
		{"audio transcript", `"audio":{"transcript":"hi"}`},
		{"refusal", `"content":[{"type":"refusal","refusal":"no"}]`},
		{"whitespace token", `"content":" "`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			frame := `{"choices":[{"delta":{` + tc.delta + `}}]}`
			body := prefix + "data: " + frame + "\n\ndata: [DONE]\n\n"
			c, _, resp, info := newChatCompletionResponseTestContext(t, body, true)
			var receivedAt time.Time
			scanChatStream(c, resp, info, func(data string, sr *helper.StreamResult) {
				if data == frame {
					receivedAt = sr.DataReceivedAt
				} else {
					assert.NotContains(t, info.TimingSnapshot(), "first_output_received_ms", data)
				}
			})
			require.False(t, receivedAt.IsZero())
			assert.Equal(t, float64(receivedAt.Sub(info.StartTime))/float64(time.Millisecond), info.TimingSnapshot()["first_output_received_ms"])
		})
	}
}

func TestOaiResponsesStreamHandler_MarksFirstOutputForDeltaEvents(t *testing.T) {
	oldMode := gin.Mode()
	gin.SetMode(gin.TestMode)
	t.Cleanup(func() { gin.SetMode(oldMode) })

	oldTimeout := constant.StreamingTimeout
	constant.StreamingTimeout = 30
	t.Cleanup(func() { constant.StreamingTimeout = oldTimeout })

	for _, tc := range []struct {
		name, event               string
		wantReceived, wantWritten bool
	}{
		{"output text", `{"type":"response.output_text.delta","delta":"hello"}`, true, true},
		{"function call arguments", `{"type":"response.function_call_arguments.delta","delta":"{\"q\":1}"}`, true, true},
		{"refusal", `{"type":"response.refusal.delta","delta":"cannot"}`, true, true},
		{"custom tool input", `{"type":"response.custom_tool_call_input.delta","delta":"ls -la"}`, true, true},
		{"reasoning summary", `{"type":"response.reasoning_summary_text.delta","delta":"thinking"}`, true, true},
		{"reasoning text", `{"type":"response.reasoning_text.delta","delta":"thought"}`, true, true},
		{"empty delta", `{"type":"response.output_text.delta","delta":""}`, false, false},
		{"metadata delta", `{"type":"response.metadata.delta","delta":"placeholder"}`, false, false},
		{"error in delta", `{"type":"response.output_text.delta","delta":"failure","error":{"message":"failed"}}`, false, false},
		{"empty message", `{"type":"response.output_item.added","item":{"type":"message"}}`, false, false},
		{"created", `{"type":"response.created","response":{"id":"r1","usage":{"output_tokens":3}}}`, false, false},
		{"empty tool", `{"type":"response.output_item.added","item":{"type":"function_call","id":"t1","arguments":""}}`, false, false},
		{"empty image", `{"type":"response.image_generation_call.partial_image","partial_image_b64":""}`, false, false},
		{"done text", `{"type":"response.output_text.done","text":"hello"}`, true, false},
		{"done refusal", `{"type":"response.refusal.done","refusal":"no"}`, true, false},
		{"tool name", `{"type":"response.output_item.added","item":{"type":"function_call","name":"lookup"}}`, true, false},
		{"done input", `{"type":"response.custom_tool_call_input.done","input":"ls"}`, true, false},
		{"partial image", `{"type":"response.image_generation_call.partial_image","partial_image_b64":"QQ=="}`, true, false},
		{"terminal message", `{"type":"response.done","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"hi"}]}]}}`, true, false},
		{"terminal placeholders", `{"type":"response.done","response":{"output":[{"type":"reasoning","summary":[]},{"type":"message","content":[{"type":"refusal","refusal":""}]},{"type":"image_generation_call","status":"completed"}]}}`, false, false},
		{"failed response", `{"type":"response.failed","response":{"error":{"message":"failed"},"output":[{"type":"function_call","name":"lookup"}]}}`, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := strings.Join([]string{
				"data: " + tc.event,
				`data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":2,"output_tokens":3,"total_tokens":5}}}`,
				`data: [DONE]`,
				"",
			}, "\n\n")
			c, recorder, resp, info := newResponsesChatTestContext(t, body, true)
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/responses", nil)
			info.StartTime = time.Now()
			info.RelayFormat = types.RelayFormatOpenAIResponses

			usage, apiErr := OaiResponsesStreamHandler(c, info, resp)
			require.Nil(t, apiErr)
			require.NotNil(t, usage)
			assert.NotEmpty(t, recorder.Body.String())

			timing := info.TimingSnapshot()
			_, received := timing["first_output_received_ms"]
			_, written := timing["first_output_written_ms"]
			assert.Equal(t, tc.wantReceived, received, "upstream output")
			assert.Equal(t, tc.wantWritten, written, "successful delta delivery")
		})
	}
}

func TestOpenAIMediaStreamFirstOutput(t *testing.T) {
	oldTimeout := constant.StreamingTimeout
	constant.StreamingTimeout = 30
	t.Cleanup(func() { constant.StreamingTimeout = oldTimeout })
	for _, tc := range []struct {
		name  string
		mode  int
		event string
		want  bool
	}{
		{"audio", relayconstant.RelayModeAudioSpeech, `{"type":"speech.audio.delta","audio":"AAEC"}`, true},
		{"empty audio", relayconstant.RelayModeAudioSpeech, `{"type":"speech.audio.delta","audio":""}`, false},
		{"audio error", relayconstant.RelayModeAudioSpeech, `{"type":"error","audio":"not output"}`, false},
		{"audio usage", relayconstant.RelayModeAudioSpeech, `{"type":"speech.audio.done","usage":{"output_tokens":7,"total_tokens":7}}`, false},
		{"partial image", relayconstant.RelayModeImagesGenerations, `{"type":"image_generation.partial_image","b64_json":"QQ=="}`, true},
		{"image URL", relayconstant.RelayModeImagesEdits, `{"type":"image_edit.completed","url":"https://example.org/image.png"}`, true},
		{"image metadata", relayconstant.RelayModeImagesGenerations, `{"type":"image_generation.completed","revised_prompt":"cat","b64_json":""}`, false},
		{"image error", relayconstant.RelayModeImagesGenerations, `{"type":"error","url":"https://example.org/help"}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, recorder, resp, info := newResponsesChatTestContext(t, "data: "+tc.event+"\n\ndata: [DONE]\n\n", true)
			info.RelayMode = tc.mode
			info.StartTime = time.Now()
			_, err := (&Adaptor{}).DoResponse(c, resp, info)
			require.Nil(t, err)
			assert.Contains(t, recorder.Body.String(), tc.event)
			timing := info.TimingSnapshot()
			_, received := timing["first_output_received_ms"]
			assert.Equal(t, tc.want, received)
			assert.NotContains(t, timing, "first_output_written_ms")
		})
	}
}

func TestOaiStreamHandler_FirstResponseTimeSkipsEmptyChunks(t *testing.T) {
	oldTimeout := constant.StreamingTimeout
	constant.StreamingTimeout = 30
	t.Cleanup(func() { constant.StreamingTimeout = oldTimeout })

	pr, pw := io.Pipe()
	go func() {
		defer pw.Close()
		_, _ = fmt.Fprint(pw, "data: {\"id\":\"chatcmpl-1\",\"object\":\"chat.completion.chunk\",\"created\":1700000005,\"model\":\"gpt-4o\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"\"},\"finish_reason\":null}]}\n\n")
		time.Sleep(80 * time.Millisecond)
		_, _ = fmt.Fprint(pw, "data: {\"id\":\"chatcmpl-1\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,\"model\":\"gpt-4o\",\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"Think\"},\"finish_reason\":null}]}\n\n")
		_, _ = fmt.Fprint(pw, "data: {\"id\":\"chatcmpl-1\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,\"model\":\"gpt-4o\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hello\"},\"finish_reason\":null}]}\n\n")
		_, _ = fmt.Fprint(pw, "data: {\"id\":\"chatcmpl-1\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,\"model\":\"gpt-4o\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":10,\"total_tokens\":110}}\n\n")
		_, _ = fmt.Fprint(pw, "data: [DONE]\n\n")
	}()

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)

	stream := true
	info, err := relaycommon.GenRelayInfo(c, types.RelayFormatOpenAI, &dto.GeneralOpenAIRequest{Model: "gpt-4o", Stream: &stream}, nil)
	require.NoError(t, err)
	info.ChannelMeta = &relaycommon.ChannelMeta{UpstreamModelName: "gpt-4o"}
	info.DisablePing = true

	usage, apiErr := OaiStreamHandler(c, info, &http.Response{Body: pr})
	require.Nil(t, apiErr)
	require.NotNil(t, usage)
	assert.Equal(t, 100, usage.PromptTokens)
	assert.Equal(t, 10, usage.CompletionTokens)
	assert.True(t, info.HasSendResponse())
	assert.GreaterOrEqual(t, info.FirstResponseTime.Sub(info.StartTime), 70*time.Millisecond)
	assert.Contains(t, recorder.Body.String(), `"reasoning_content":"Think"`)
	assert.Contains(t, recorder.Body.String(), `"content":"Hello"`)
}

func TestOaiStreamHandler_ZeroOutputDoesNotSetFirstResponseTime(t *testing.T) {
	oldTimeout := constant.StreamingTimeout
	constant.StreamingTimeout = 30
	t.Cleanup(func() { constant.StreamingTimeout = oldTimeout })

	body := strings.Join([]string{
		`data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1700000005,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}`,
		`data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1700000000,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":""},"finish_reason":"content_filter"}],"usage":{"prompt_tokens":100,"completion_tokens":0,"total_tokens":100}}`,
		`data: [DONE]`,
		``,
	}, "\n\n")

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)

	stream := true
	info, err := relaycommon.GenRelayInfo(c, types.RelayFormatOpenAI, &dto.GeneralOpenAIRequest{Model: "gpt-4o-mini", Stream: &stream}, nil)
	require.NoError(t, err)
	info.ChannelMeta = &relaycommon.ChannelMeta{UpstreamModelName: "gpt-4o-mini"}
	info.DisablePing = true

	usage, apiErr := OaiStreamHandler(c, info, &http.Response{Body: io.NopCloser(strings.NewReader(body))})
	require.Nil(t, apiErr)
	require.NotNil(t, usage)
	assert.Equal(t, 0, usage.CompletionTokens)
	assert.False(t, info.HasSendResponse())
}
