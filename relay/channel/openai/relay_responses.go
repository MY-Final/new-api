package openai

import (
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"

	"github.com/MoeForge/moego/ojson"
	"github.com/gin-gonic/gin"
)

// Only a fully decoded response can establish a terminal status. A response
// may carry both a cancellation status and a typed upstream error.
func decodeResponsesResponse(info *relaycommon.RelayInfo, statusCode int, body []byte) (*dto.OpenAIResponsesResponse, *types.NewAPIError) {
	var response dto.OpenAIResponsesResponse
	if err := common.Unmarshal(body, &response); err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
	}
	if upstream := response.GetOpenAIError(); upstream != nil && upstream.Type != "" {
		return &response, types.WithOpenAIError(*upstream, statusCode)
	}
	service.ObserveResponsesJSON(info, &response, body)
	return &response, nil
}

func OaiResponsesHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	defer service.CloseResponseBodyGracefully(resp)

	// read response body
	responseBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeReadResponseBodyFailed, http.StatusInternalServerError)
	}
	responsesResponse, apiErr := decodeResponsesResponse(info, resp.StatusCode, responseBody)
	if apiErr != nil {
		return nil, apiErr
	}
	responseBody = rewriteSGLangResponsesCreatedAt(info, responseBody, "created_at", responsesResponse.CreatedAt)

	// 写入新的 response body
	service.IOCopyBytesGracefully(c, resp, responseBody)

	return info.Generation.Usage, nil
}

// HasResponsesStreamOutput checks an already decoded event for generated output.
// Read the original wire data only for payload fields omitted from the DTO.
func HasResponsesStreamOutput(event *dto.ResponsesStreamResponse, data string) bool {
	if event == nil || ojson.Get(data, "error").Type != ojson.Null {
		return false
	}
	if event.Response != nil && (event.Response.Error != nil || string(event.Response.Status) == `"failed"`) {
		return false
	}
	switch event.Type {
	case "response.output_text.delta", "response.refusal.delta", "response.reasoning_text.delta",
		"response.reasoning_summary_text.delta", "response.function_call_arguments.delta",
		"response.custom_tool_call_input.delta", "response.mcp_call_arguments.delta",
		"response.code_interpreter_call_code.delta", "response.audio.delta", "response.output_audio.delta",
		"response.audio_transcript.delta", "response.output_audio_transcript.delta":
		return event.Delta != ""
	case "response.output_text.done", "response.reasoning_text.done", "response.reasoning_summary_text.done":
		return event.Text != nil && *event.Text != ""
	case "response.function_call_arguments.done", "response.mcp_call_arguments.done":
		return event.Name != "" || event.Arguments != nil && *event.Arguments != ""
	case "response.custom_tool_call_input.done":
		return event.Name != "" || event.Input != nil && *event.Input != ""
	case "response.code_interpreter_call_code.done":
		return event.Code != ""
	case "response.refusal.done":
		return ojson.Get(data, "refusal").Str != ""
	case "response.audio_transcript.done", "response.output_audio_transcript.done":
		return ojson.Get(data, "transcript").Str != ""
	case "response.audio.done", "response.output_audio.done":
		return hasPayloadString(ojson.Parse(data), "audio", "audio.data")
	case "response.image_generation_call.partial_image", "response.image_generation_call.completed":
		return hasPayloadString(ojson.Parse(data), "partial_image_b64", "b64_json", "result", "url")
	case "response.content_part.added", "response.content_part.done",
		"response.reasoning_summary_part.added", "response.reasoning_summary_part.done":
		return event.Part != nil && (event.Part.Text != "" || hasPayloadString(ojson.Get(data, "part"), "refusal", "audio.data", "image_url.url", "b64_json"))
	case dto.ResponsesOutputTypeItemAdded, dto.ResponsesOutputTypeItemDone:
		return event.Item != nil && responsesItemHasPayload(event.Item, data, "item")
	case "response.completed", "response.done", "response.incomplete":
		if event.Response == nil {
			return false
		}
		for i := range event.Response.Output {
			if responsesItemHasPayload(&event.Response.Output[i], data, "response.output."+strconv.Itoa(i)) {
				return true
			}
		}
	}
	return false
}

func responsesItemHasPayload(item *dto.ResponsesOutput, data, path string) bool {
	if item.Status == "failed" || hasNonEmptyJSONValue(item.ItemError) {
		return false
	}
	switch item.Type {
	case "message", "reasoning":
		for _, part := range item.Content {
			if part.Text != "" {
				return true
			}
		}
		for _, part := range item.Summary {
			if part.Text != "" {
				return true
			}
		}
		if item.Type == "reasoning" && ojson.Get(data, path+".encrypted_content").Str != "" {
			return true
		}
		if len(item.Content) == 0 {
			return false
		}
		content := ojson.Get(data, path+".content")
		return hasStreamPart(common.StringToByteSlice(content.Raw), "refusal", "audio.data", "image_url.url", "b64_json")
	case dto.ResponsesOutputTypeImageGenerationCall:
		return item.Result != ""
	case dto.BuildInCallFunctionCall, dto.BuildInCallToolUse, "custom_tool_call", "mcp_call":
		return item.Name != "" || hasNonEmptyJSONValue(item.Arguments) || hasNonEmptyJSONValue(item.Input)
	case dto.BuildInCallWebSearchCall, dto.BuildInCallFileSearchCall:
		return hasStreamPart(item.Action, "query", "queries.0", "url", "pattern") || ojson.GetBytesNoCopy(item.Queries, "0").Str != ""
	case "code_interpreter_call":
		return hasNonEmptyJSONValue(item.Code)
	}
	return false
}

func OaiResponsesStreamHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	if resp == nil || resp.Body == nil {
		logger.LogError(c, common.LogText("invalid response or response body"))
		return nil, types.NewError(fmt.Errorf("invalid response"), types.ErrorCodeBadResponse)
	}

	defer service.CloseResponseBodyGracefully(resp)

	accumulator := service.NewResponsesUsageAccumulator(info)
	lifetime := info.ResponsesStreamLifetime
	var outputReceived, outputWritten bool

	helper.StreamScannerHandler(c, resp, info, func(data string, sr *helper.StreamResult) {

		// 检查当前数据是否包含 completed 状态和 usage 信息
		streamResponse, err := accumulator.Decode(data)
		if err != nil {
			logger.LogError(c, common.LogText("failed to unmarshal stream response: %s", err.Error()))
			sr.Error(err)
			return
		}
		if !outputReceived && HasResponsesStreamOutput(streamResponse, data) {
			info.MarkFirstOutputReceivedAt(sr.DataReceivedAt)
			outputReceived = true
		}
		if streamResponse.Response != nil {
			data = string(rewriteSGLangResponsesCreatedAt(info, []byte(data), "response.created_at", streamResponse.Response.CreatedAt))
		}
		firstDelta := outputReceived && !outputWritten && streamResponse.Delta != "" && strings.HasSuffix(streamResponse.Type, ".delta")
		delivered := lifetime == nil || !lifetime.Disconnected()
		if delivered {
			if err := helper.ResponseChunkData(c, *streamResponse, data); err != nil {
				if lifetime == nil {
					sr.Stop(err)
					return
				}
				lifetime.Disconnect(err)
				delivered = false
			} else if firstDelta {
				info.MarkFirstOutputWritten()
				outputWritten = true
			}
		}
		if lifetime != nil && lifetime.Disconnected() {
			info.StreamStatus.SetEndReason(relaycommon.StreamEndReasonClientGone, lifetime.ClientError())
		}
		// Responses ends with a protocol terminal event; [DONE] and EOF are
		// not required. Observe usage before closing the upstream body.
		if info.StreamStatus.ResponseOutcome() != "" {
			if delivered {
				sr.Done()
			} else {
				// The terminal event arrived only during disconnect grace, so the
				// client never received it; stop without claiming delivery.
				sr.Stop(nil)
			}
		}
	})

	common.SetContextKey(c, constant.ContextKeyResponseStreamStatus, info.StreamStatus)
	info.StreamStatus.RequireTerminal()
	if info.StreamStatus.ResponseOutcome() == string(relaycommon.ResponseOutcomeCompleted) &&
		info.StreamStatus.IsNormalEnd() && !info.StreamStatus.HasErrors() && c.Request.Context().Err() == nil &&
		(lifetime == nil || !lifetime.Disconnected()) {
		info.MarkResponseCompleted()
	}
	return accumulator.Finish(), nil
}

func rewriteSGLangResponsesCreatedAt(info *relaycommon.RelayInfo, payload []byte, path string, createdAt dto.IntValue) []byte {
	if info.GetChannelType() != constant.ChannelTypeSGLang {
		return payload
	}
	if !ojson.GetBytes(payload, path).Exists() {
		return payload
	}
	patched, err := ojson.SetBytes(payload, path, int(createdAt))
	if err != nil {
		return payload
	}
	return patched
}
