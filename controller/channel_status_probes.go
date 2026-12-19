package controller

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/reasoning"
	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
)

const statusProbeOption = model.ChannelStatusProbesOption

type statusProbeKey struct{}

type statusProbeTarget struct {
	ChannelID int    `json:"channel_id"`
	Model     string `json:"model"`
}

type statusProbeSettings struct {
	Enabled          bool                `json:"enabled"`
	IntervalMinutes  int                 `json:"interval_minutes"`
	FailureThreshold int                 `json:"failure_threshold"`
	Notify           bool                `json:"notify"`
	Smart            bool                `json:"smart"`
	Targets          []statusProbeTarget `json:"targets"`
}

// Only the settings are exposed by the API. The scheduler claims an interval
// by comparing and replacing the entire stored value, including its due time.
type statusProbeState struct {
	Settings statusProbeSettings `json:"settings"`
	Next     int64               `json:"next"`
	Failures []int               `json:"failures"`
}

// Probes use a small streaming chat request. Exclude non-chat modalities even
// when a provider names an image or audio model after a text model family.
var statusProbeModels = regexp.MustCompile(`(?i)^(gpt-[0-9]|o[134]($|-)|claude-|gemini-|deepseek-|kimi-|moonshot-|glm-|grok-|minimax-|qwen)[a-z0-9._-]*$`)
var nonChatModels = regexp.MustCompile(`(?i)(image|dall-e|audio|voice|video|realtime|embedding|rerank|tts|whisper|search|computer-use|deep-research|vision-preview|music|sora|imagen|veo-|live-|omni|asr)`)

func (t statusProbeTarget) valid() bool {
	return t.ChannelID > 0 && len(t.Model) <= 256 && statusProbeModels.MatchString(t.Model) && !nonChatModels.MatchString(t.Model)
}

func (s statusProbeSettings) valid() bool {
	if !slices.Contains([]int{5, 15, 30, 60}, s.IntervalMinutes) || s.FailureThreshold < 1 || s.FailureThreshold > 10 || len(s.Targets) > 10 || s.Enabled && len(s.Targets) == 0 {
		return false
	}
	seen := make(map[int]bool)
	for _, target := range s.Targets {
		if !target.valid() || seen[target.ChannelID] {
			return false
		}
		seen[target.ChannelID] = true
	}
	return true
}

func (t statusProbeTarget) channel(ctx context.Context) (*model.Channel, error) {
	var ch model.Channel
	if err := model.DB.WithContext(ctx).Where("id = ? AND status = ?", t.ChannelID, common.ChannelStatusEnabled).Take(&ch).Error; err != nil {
		return nil, err
	}
	if !t.supported(&ch) {
		return nil, errors.New("unsupported probe channel")
	}
	return &ch, nil
}

// STATUS_PROBE_CHANNEL_TYPES narrows the reviewed adapters by numeric ID.
// An explicit empty or invalid list must never enable unreviewed providers.
func probeTypeAllowed(kind int, name string) bool {
	if raw, configured := os.LookupEnv("STATUS_PROBE_CHANNEL_TYPES"); configured {
		allowed := false
		for part := range strings.SplitSeq(raw, ",") {
			if strings.TrimSpace(part) == strconv.Itoa(kind) {
				allowed = true
				break
			}
		}
		if !allowed {
			return false
		}
	}
	switch kind {
	case constant.ChannelTypeNewAPI, constant.ChannelTypeOpenAI, constant.ChannelTypeOpenRouter, constant.ChannelTypeSub2API:
		return true
	case constant.ChannelTypeAzure:
		return strings.HasPrefix(name, "gpt-")
	case constant.ChannelTypeAnthropic:
		return strings.HasPrefix(name, "claude-")
	case constant.ChannelTypeGemini:
		return strings.HasPrefix(name, "gemini-")
	case constant.ChannelTypeDeepSeek:
		return strings.HasPrefix(name, "deepseek-")
	}
	return false
}

func (t statusProbeTarget) supported(ch *model.Channel) bool {
	// Multi-key polling can advance a shared cursor. Parameter overrides can
	// replace the fixed 16-token request or route it to another model.
	if !probeTypeAllowed(ch.Type, t.Model) || !t.valid() || ch.ChannelInfo.IsMultiKey || !slices.Contains(ch.GetModels(), t.Model) || len(ch.GetParamOverride()) != 0 {
		return false
	}
	if ch.Type == constant.ChannelTypeSub2API {
		var settings dto.ChannelSettings
		var other dto.ChannelOtherSettings
		var headers, params map[string]any
		if ch.BaseURL != nil && strings.ContainsAny(*ch.BaseURL, "?#") ||
			ch.HeaderOverride != nil && *ch.HeaderOverride != "" && (common.UnmarshalJsonStr(*ch.HeaderOverride, &headers) != nil || headers == nil || len(headers) > 0) ||
			ch.ParamOverride != nil && *ch.ParamOverride != "" && (common.UnmarshalJsonStr(*ch.ParamOverride, &params) != nil || params == nil) ||
			ch.Setting != nil && *ch.Setting != "" && common.UnmarshalJsonStr(*ch.Setting, &settings) != nil ||
			ch.OtherSettings != "" && common.UnmarshalJsonStr(ch.OtherSettings, &other) != nil ||
			settings.PassThroughBodyEnabled || settings.SystemPrompt != "" || len(settings.RequestPlugins) > 0 || other.AdvancedCustom != nil ||
			strings.Contains(strings.ToLower(t.Model), "codex") || common.IsOpenAIResponseOnlyModel(strings.ToLower(t.Model)) ||
			reasoning.BaseModelName(t.Model) != t.Model || common.IsImageGenerationModel(t.Model) || service.ShouldChatCompletionsUseResponsesGlobal(ch.Id, ch.Type, t.Model) {
			return false
		}
	}
	if mapping := ch.GetModelMapping(); mapping != "" {
		var names map[string]string
		if common.UnmarshalJsonStr(mapping, &names) != nil || names[t.Model] != "" && names[t.Model] != t.Model {
			return false
		}
	}
	return true
}

func boundedSub2APIProbe(info *relaycommon.RelayInfo, body []byte) bool {
	data := gjson.ParseBytes(body)
	if data.Get("model").String() != info.OriginModelName || data.Get("stream").Raw != "true" ||
		data.Get("messages.#").Int() != 1 || data.Get("messages.0.role").String() != "user" || data.Get("messages.0.content").String() != "hi" {
		return false
	}
	for _, key := range []string{"tools", "parameters", "n", "max_output_tokens"} {
		if data.Get(key).Exists() {
			return false
		}
	}
	limit, other := "max_tokens", "max_completion_tokens"
	if dto.GetOpenAIChatCapabilities(info.OriginModelName, "").UseMaxCompletionTokens {
		limit, other = other, limit
	}
	return data.Get(limit).Raw == "16" && !data.Get(other).Exists()
}

func readStatusProbeState(ctx context.Context) (statusProbeState, string, error) {
	row := model.Option{Key: statusProbeOption}
	result := model.DB.WithContext(ctx).Limit(1).Find(&row)
	var state statusProbeState
	if result.Error != nil {
		return state, "", result.Error
	}
	if result.RowsAffected == 0 {
		state.Settings = statusProbeSettings{IntervalMinutes: 15, FailureThreshold: 3, Targets: []statusProbeTarget{}}
	} else if common.UnmarshalJsonStr(row.Value, &state) != nil || len(state.Failures) != len(state.Settings.Targets) {
		return state, "", errors.New("invalid stored probe settings")
	}
	// Older schedules could contain several models for a channel. Keep the
	// first selection and its failure counter, including on the next tick.
	seen := make(map[int]bool)
	for i, target := range state.Settings.Targets {
		if seen[target.ChannelID] {
			continue
		}
		state.Settings.Targets[len(seen)] = target
		state.Failures[len(seen)] = state.Failures[i]
		seen[target.ChannelID] = true
	}
	state.Settings.Targets = state.Settings.Targets[:len(seen)]
	state.Failures = state.Failures[:len(seen)]
	if !state.Settings.valid() {
		return state, "", errors.New("invalid stored probe settings")
	}
	return state, row.Value, nil
}

func GetStatusProbeSettings(c *gin.Context) {
	state, _, err := readStatusProbeState(c.Request.Context())
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	common.ApiSuccess(c, state.Settings)
}

func UpdateStatusProbeSettings(c *gin.Context) {
	var settings statusProbeSettings
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 16384), &settings) != nil || !settings.valid() {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	ctx := c.Request.Context()
	if settings.Targets == nil {
		settings.Targets = []statusProbeTarget{}
	}
	// An unavailable target must never prevent turning off the scheduler.
	if settings.Enabled {
		for _, target := range settings.Targets {
			if _, err := target.channel(ctx); err != nil {
				common.ApiErrorT(c, "Invalid parameters")
				return
			}
		}
	}
	state := statusProbeState{Settings: settings, Failures: make([]int, len(settings.Targets))}
	// Saving an unchanged form must not retrigger probes or clear an incident.
	prior, raw, err := readStatusProbeState(ctx)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	if raw != "" {
		if prior.Settings.Enabled && settings.Enabled {
			state.Next = min(prior.Next, time.Now().Unix()+int64(settings.IntervalMinutes*60))
			if prior.Settings.FailureThreshold == settings.FailureThreshold {
				for i, target := range settings.Targets {
					if j := slices.Index(prior.Settings.Targets, target); j >= 0 {
						state.Failures[i] = prior.Failures[j]
					}
				}
			}
		}
		if _, ok := state.replace(ctx, raw); !ok {
			common.ApiErrorT(c, "Operation failed")
			return
		}
		common.ApiSuccess(c, settings)
		return
	}
	data, err := common.Marshal(state)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	row := model.Option{Key: statusProbeOption, Value: string(data)}
	if err := model.DB.WithContext(ctx).Create(&row).Error; err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	common.ApiSuccess(c, settings)
}

var manualProbe struct {
	sync.Mutex
	next time.Time
}

func RunStatusProbe(c *gin.Context) {
	var target statusProbeTarget
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 1024), &target) != nil || !target.valid() {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	runManualStatusProbes(c, []statusProbeTarget{target}, false)
}

func RunStatusProbeBatch(c *gin.Context) {
	var req struct {
		Targets []statusProbeTarget `json:"targets"`
		Confirm bool                `json:"confirm"`
	}
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 16384), &req) != nil || !req.Confirm || len(req.Targets) == 0 || len(req.Targets) > 10 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	runManualStatusProbes(c, req.Targets, true)
}

func runManualStatusProbes(c *gin.Context, targets []statusProbeTarget, batch bool) {
	ctx := c.Request.Context()
	// Validate the entire batch before issuing even one billable request.
	channels := make(map[int]*model.Channel, len(targets))
	for _, target := range targets {
		if !target.valid() || channels[target.ChannelID] != nil {
			common.ApiErrorT(c, "Invalid parameters")
			return
		}
		ch, err := target.channel(ctx)
		if err != nil {
			common.ApiErrorT(c, "Invalid parameters")
			return
		}
		channels[target.ChannelID] = ch
	}
	if !manualProbe.TryLock() {
		common.ApiErrorT(c, "Too many requests")
		return
	}
	defer manualProbe.Unlock()
	if time.Now().Before(manualProbe.next) {
		common.ApiErrorT(c, "Too many requests")
		return
	}
	userID := c.GetInt("id")
	results := make([]statusProbeSample, len(targets))
	const maxConcurrent = 3
	var workers sync.WaitGroup
	for i := range min(maxConcurrent, len(targets)) {
		workers.Go(func() {
			for j := i; j < len(targets) && ctx.Err() == nil; j += maxConcurrent {
				target := targets[j]
				results[j] = target.run(ctx, channels[target.ChannelID], userID)
				storeStatusProbe(results[j])
			}
		})
	}
	workers.Wait()
	manualProbe.next = time.Now().Add(10 * time.Second)
	if ctx.Err() != nil {
		return
	}
	if batch {
		common.ApiSuccess(c, gin.H{"results": results})
		return
	}
	sample := results[0]
	sample.ChannelID, sample.Model = 0, ""
	common.ApiSuccess(c, sample)
}

type statusProbeSample struct {
	ChannelID int    `json:"channel_id,omitempty"`
	Model     string `json:"model,omitempty"`
	OK        bool   `json:"ok"`
	At        int64  `json:"at"`
	TtftMs    int64  `json:"ttft_ms,omitempty"`
	Error     string `json:"error,omitempty"`
}

func (t statusProbeTarget) run(ctx context.Context, ch *model.Channel, userID int) (sample statusProbeSample) {
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, statusProbeKey{}, true), 20*time.Second)
	defer cancel()
	sample.ChannelID, sample.Model = t.ChannelID, t.Model
	sample.Error = "Operation failed"
	defer func() {
		if recover() != nil {
			common.SysError(common.LogText("channel status probe panicked for channel %d", t.ChannelID))
		}
		sample.At = time.Now().Unix()
	}()
	result := testChannel(ctx, ch, userID, t.Model, string(constant.EndpointTypeOpenAI), true)
	if ctx.Err() == nil && result.localErr == nil && result.newAPIError == nil {
		sample.OK = true
		sample.Error = ""
		sample.TtftMs = result.ttftMs
	}
	return sample
}

var startStatusProbesOnce sync.Once

func StartStatusProbes() {
	if !common.IsMasterNode {
		return
	}
	startStatusProbesOnce.Do(func() {
		go func() {
			ticker := time.NewTicker(time.Minute)
			defer ticker.Stop()
			for range ticker.C {
				runScheduledProbes()
			}
		}()
	})
}

func (state statusProbeState) replace(ctx context.Context, previous string) (string, bool) {
	data, err := common.Marshal(state)
	if err != nil {
		return "", false
	}
	if string(data) == previous {
		return previous, true
	}
	result := model.DB.WithContext(ctx).Model(&model.Option{}).Where(&model.Option{Key: statusProbeOption, Value: previous}).Update("value", string(data))
	return string(data), result.Error == nil && result.RowsAffected == 1
}

func (state *statusProbeState) observe(i int, ok bool) string {
	threshold := state.Settings.FailureThreshold
	before := state.Failures[i]
	if ok {
		state.Failures[i] = 0
		if before >= threshold {
			return i18n.MsgChannelProbeRecovered
		}
	} else if before < threshold {
		state.Failures[i]++
		if state.Failures[i] == threshold {
			return i18n.MsgChannelProbeFailed
		}
	}
	return ""
}

// A retry's success must not conceal an earlier failure. Check the complete
// window, even after reaching the sample threshold, and probe on incomplete evidence.
func (state statusProbeState) skipScheduled(ctx context.Context, i int, now int64) bool {
	if !state.Settings.Smart || state.Failures[i] != 0 || !constant.ErrorLogEnabled || !common.LogConsumeEnabled || model.LOG_DB == nil {
		return false
	}
	target := state.Settings.Targets[i]
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	policy, err := readStatusPolicy(ctx)
	if err != nil {
		return false
	}
	rows, err := model.LOG_DB.WithContext(ctx).Model(&model.Log{}).
		Select("model_name", "request_id", "token_id", "type", "is_stream", "other").
		Where("channel_id = ? AND model_name = ? AND created_at BETWEEN ? AND ?", target.ChannelID, target.Model, now-900, now).
		Where(map[string]any{"type": []int{model.LogTypeConsume, model.LogTypeError}}).
		Where("token_id <> 0 OR token_name IS NULL OR token_name NOT IN ?", []string{"Model test", "Model showcase"}).
		Limit(5001).Rows()
	if err != nil {
		return false
	}
	defer rows.Close()
	seen := make(map[string]bool)
	idle := true
	for n := 0; rows.Next(); n++ {
		var name, id string
		var tokenID, kind int
		var stream bool
		var other []byte
		if n >= 5000 || rows.Scan(&name, &id, &tokenID, &kind, &stream, &other) != nil {
			return false
		}
		// MySQL can match different casing.
		if name != target.Model {
			continue
		}
		idle = false
		if !gjson.ValidBytes(other) {
			return false
		}
		meta := gjson.ParseBytes(other)
		if !meta.IsObject() {
			return false
		}
		if category := model.ChannelStatusCategory(kind, meta); category != "" {
			if slices.Contains(policy.IgnoredErrors, category) {
				continue
			}
			return false
		}
		latency := model.ChannelStatusFirstOutputMS(meta)
		if stream {
			response := meta.Get("stream_status.response_status").String()
			if meta.Get("stream_status.status").String() != "ok" || response != "" && response != "completed" {
				return false
			}
		} else if latency <= 0 {
			// Non-streaming relays often record only elapsed time at logging.
			latency = meta.Get("admin_info.timing.elapsed_at_log_ms").Int()
		}
		if latency <= 0 || latency >= int64(policy.SlowMS) {
			return false
		}
		if id = strings.TrimSpace(id); tokenID > 0 && id != "" && len(seen) < policy.SmartMinSamples {
			seen[id] = true
		}
	}
	return rows.Err() == nil && ctx.Err() == nil && (idle && !policy.ProbeIdle || len(seen) >= policy.SmartMinSamples)
}

func runScheduledProbes() {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	state, previous, err := readStatusProbeState(ctx)
	now := time.Now().Unix()
	if err != nil || !state.Settings.Enabled || state.Next > now {
		return
	}
	state.Next = now + int64(state.Settings.IntervalMinutes)*60
	claimed, ok := state.replace(ctx, previous)
	if !ok {
		return
	}
	userID, err := resolveChannelTestUserID(nil)
	if err != nil {
		return
	}
	for i, target := range state.Settings.Targets {
		// Stop promptly if an administrator changed or disabled the schedule.
		_, current, err := readStatusProbeState(ctx)
		if err != nil || current != claimed {
			return
		}
		ch, err := target.channel(ctx)
		if err != nil || state.skipScheduled(ctx, i, time.Now().Unix()) {
			continue
		}
		sample := target.run(ctx, ch, userID)
		storeStatusProbe(sample)
		before := state.Failures[i]
		event := state.observe(i, sample.OK)
		if before != state.Failures[i] {
			claimed, ok = state.replace(ctx, claimed)
			if !ok {
				return
			}
		}
		if state.Settings.Notify && event != "" {
			params := map[string]any{"Id": target.ChannelID, "Model": target.Model, "Failures": state.Settings.FailureThreshold}
			service.NotifyChannelWatchers(fmt.Sprintf("%s_%d_%s", event, target.ChannelID, target.Model), func(lang string) (string, string) {
				return i18n.Translate(lang, i18n.MsgChannelProbeAlert), i18n.Translate(lang, event, params)
			})
		}
	}
}
