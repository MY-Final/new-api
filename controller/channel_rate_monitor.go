package controller

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/shopspring/decimal"
)

const rateMonitorOption = "ChannelRateMonitor"

type rateMonitorConfig struct {
	Minutes  int `json:"minutes"`
	Increase int `json:"increase"`
	Failures int `json:"failures"`
}

func (config rateMonitorConfig) valid() bool {
	return slices.Contains([]int{0, 5, 10, 30}, config.Minutes) && config.Increase >= 1 && config.Increase <= 1000 && config.Failures >= 1 && config.Failures <= 20
}

func rateMonitorSettings() rateMonitorConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[rateMonitorOption]
	common.OptionMapRWMutex.RUnlock()
	var config rateMonitorConfig
	if raw == "" || common.UnmarshalJsonStr(raw, &config) != nil || !config.valid() {
		return rateMonitorConfig{Increase: 20, Failures: 3}
	}
	return config
}

type channelRatePoint struct {
	relaycommon.Sub2APIBillingRate
	At int64 `json:"at"`
}

type channelRateState struct {
	CheckedAt      int64              `json:"checked_at"`
	Failures       int                `json:"failures"`
	FailureAlerted bool               `json:"failure_alerted"`
	History        []channelRatePoint `json:"history"`
}

func readChannelRateState(channel *model.Channel) channelRateState {
	var info struct {
		Monitor channelRateState `json:"rate_monitor"`
	}
	if channel.OtherInfo != "" {
		_ = common.UnmarshalJsonStr(channel.OtherInfo, &info)
	}
	return info.Monitor
}

func GetRateMonitor(c *gin.Context) {
	var channels []model.Channel
	err := model.DB.WithContext(c.Request.Context()).Select("id", "name", "group", "status", "channel_info", "other_info", "setting").Where("type = ?", constant.ChannelTypeSub2API).Order("id DESC").Find(&channels).Error
	if err != nil {
		common.ApiError(c, err)
		return
	}
	items := make([]gin.H, 0, len(channels))
	for i := range channels {
		ch := &channels[i]
		if ch.ChannelInfo.IsMultiKey {
			continue
		}
		var settings dto.ChannelSettings
		if ch.Setting != nil {
			_ = common.UnmarshalJsonStr(*ch.Setting, &settings)
		}
		items = append(items, gin.H{
			"id": ch.Id, "name": ch.Name, "groups": ch.GetGroups(),
			"enabled":  ch.Status == common.ChannelStatusEnabled,
			"override": settings.UpstreamCostRatio, "state": readChannelRateState(ch),
		})
	}
	last, err := model.GetLatestSystemTask(model.SystemTaskTypeRateMonitor)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	var status model.SystemTaskStatus
	if last != nil {
		status = last.Status
	}
	common.ApiSuccess(c, gin.H{"items": items, "config": rateMonitorSettings(), "status": status})
}

func SaveRateMonitor(c *gin.Context) {
	var config rateMonitorConfig
	if common.DecodeJson(c.Request.Body, &config) != nil || !config.valid() {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	data, err := common.Marshal(config)
	if err == nil {
		err = model.UpdateOptionsBulk(map[string]string{rateMonitorOption: string(data)})
	}
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "channel.rate_monitor", map[string]any{"minutes": config.Minutes, "increase": config.Increase, "failures": config.Failures})
	common.ApiSuccess(c, config)
}

func CheckChannelRates(c *gin.Context) {
	task, _, err := service.EnqueueSystemTask(model.SystemTaskTypeRateMonitor, nil)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, task.Status)
}

type rateMonitorHandler struct{}

func (rateMonitorHandler) Type() string  { return model.SystemTaskTypeRateMonitor }
func (rateMonitorHandler) Enabled() bool { return rateMonitorSettings().Minutes > 0 }
func (rateMonitorHandler) Interval() time.Duration {
	return time.Duration(rateMonitorSettings().Minutes) * time.Minute
}
func (rateMonitorHandler) NewPayload() any { return nil }

func (rateMonitorHandler) Run(ctx context.Context, task *model.SystemTask, runnerID string) {
	var channels []model.Channel
	err := model.DB.WithContext(ctx).Where("type = ? AND status = ?", constant.ChannelTypeSub2API, common.ChannelStatusEnabled).Find(&channels).Error
	config := rateMonitorSettings()
	checked, failed := 0, 0
	for i := range channels {
		if ctx.Err() != nil {
			err = ctx.Err()
			break
		}
		ch := &channels[i]
		if ch.ChannelInfo.IsMultiKey {
			continue
		}
		var settings dto.ChannelSettings
		var rate *relaycommon.Sub2APIBillingRate
		if ch.Setting == nil || *ch.Setting == "" || common.UnmarshalJsonStr(*ch.Setting, &settings) == nil {
			rate = service.Sub2APIBillingRate(ch.GetBaseURL(), ch.Key, settings, true)
		}
		if ctx.Err() != nil {
			err = ctx.Err()
			break
		}
		writeErr := recordChannelRate(ch, rate, config)
		if writeErr != nil {
			err = writeErr
		}
		checked++
		if rate == nil || writeErr != nil {
			failed++
		}
	}
	status := model.SystemTaskStatusSucceeded
	if err != nil {
		status = model.SystemTaskStatusFailed
	}
	finishSystemTaskHandler(task, runnerID, status, gin.H{"checked": checked, "failed": failed}, err)
}

func (state *channelRateState) observe(rate *relaycommon.Sub2APIBillingRate, now int64, config rateMonitorConfig) string {
	state.CheckedAt = now
	if rate == nil {
		state.Failures++
		if config.Minutes > 0 && state.Failures >= config.Failures && !state.FailureAlerted {
			state.FailureAlerted = true
			return i18n.MsgChannelRateFailed
		}
		return ""
	}
	state.Failures = 0
	state.FailureAlerted = false
	var event string
	if len(state.History) > 0 {
		last := state.History[0]
		if last.Sub2APIBillingRate == *rate {
			return ""
		}
		if rate.Effective > last.Effective {
			threshold := decimal.NewFromFloat(last.Effective).Mul(decimal.New(int64(100+config.Increase), -2))
			if decimal.NewFromFloat(rate.Effective).GreaterThanOrEqual(threshold) {
				event = i18n.MsgChannelRateIncreased
			}
		}
	}
	point := channelRatePoint{Sub2APIBillingRate: *rate, At: now}
	state.History = append([]channelRatePoint{point}, state.History[:min(len(state.History), 29)]...)
	return event
}

func recordChannelRate(channel *model.Channel, rate *relaycommon.Sub2APIBillingRate, config rateMonitorConfig) error {
	var event string
	var state channelRateState
	written, err := model.UpdateChannelOtherInfo(channel.Id, func(current *model.Channel) (map[string]any, error) {
		if current.Type != constant.ChannelTypeSub2API || current.ChannelInfo.IsMultiKey || current.Key != channel.Key || current.GetBaseURL() != channel.GetBaseURL() || current.Status != common.ChannelStatusEnabled {
			return nil, nil
		}
		state = readChannelRateState(current)
		event = state.observe(rate, common.GetTimestamp(), config)
		info := current.GetOtherInfo()
		if info == nil {
			info = make(map[string]any)
		}
		info["rate_monitor"] = state
		current.SetOtherInfo(info)
		return map[string]any{}, nil
	})
	if err != nil || !written || event == "" || config.Minutes == 0 {
		return err
	}
	params := map[string]any{"Id": channel.Id, "Name": channel.Name, "Failures": state.Failures, "Groups": channel.Group}
	if event == i18n.MsgChannelRateIncreased {
		params["Before"], params["After"] = state.History[1].Effective, state.History[0].Effective
	}
	service.NotifyChannelWatchers(fmt.Sprintf("%s_%d", event, channel.Id), func(lang string) (string, string) {
		return i18n.Translate(lang, i18n.MsgChannelRateAlert), i18n.Translate(lang, event, params)
	})
	return nil
}
