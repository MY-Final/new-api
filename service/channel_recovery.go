package service

import (
	"context"
	"fmt"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/bytedance/gopkg/util/gopool"
)

var earlyProbe = make(chan Circuit, 1)

func requestCircuitProbe(param *RetryParam, states []Circuit, filters []dto.ChannelFilter, policy model.ChannelResilience) {
	var candidate Circuit
	for _, state := range states {
		if state.Phase != "open" || state.Model != "" && state.Model != param.ModelName || candidate.Channel != 0 && candidate.Until <= state.Until {
			continue
		}
		if !model.IsChannelEnabledForGroupModel(param.TokenGroup, param.ModelName, state.Channel) {
			continue
		}
		channel, err := model.CacheGetChannel(state.Channel)
		if err != nil || channel == nil || channel.Status != common.ChannelStatusEnabled {
			continue
		}
		if ok, _ := model.ChannelSatisfiesFilters(channel, param.ModelName, filters); !ok {
			continue
		}
		candidate = state
	}
	if candidate.Channel == 0 {
		return
	}
	if policy.Notify {
		notifyCircuitOutage(param.TokenGroup, param.ModelName)
	}
	if policy.SmartFallback && candidate.Status != 429 && candidate.Until-candidate.At <= int64(candidate.Delay) && time.Now().Unix() >= candidate.At+int64(max(1, candidate.Delay/2)) {
		select {
		case earlyProbe <- candidate:
		default:
		}
	}
}

func notifyCircuitOutage(group, name string) {
	key := fmt.Sprintf("%soutage:%s:%s", circuitPrefix, group, name)
	if common.RedisEnabled && common.RDB != nil {
		if !common.RDB.SetNX(context.Background(), key, 1, 30*time.Minute).Val() {
			return
		}
	} else {
		localCircuits.Lock()
		if time.Now().Before(outageAlerts[key]) {
			localCircuits.Unlock()
			return
		}
		outageAlerts[key] = time.Now().Add(30 * time.Minute)
		localCircuits.Unlock()
	}
	gopool.Go(func() {
		NotifyChannelWatchers(key, func(lang string) (string, string) {
			return i18n.Translate(lang, "channel.circuit_subject"), i18n.Translate(lang, "channel.circuit_outage", map[string]any{"Group": group, "Model": name})
		})
	})
}

var outageAlerts = map[string]time.Time{}

func notifyCircuit(state Circuit) {
	gopool.Go(func() {
		NotifyChannelWatchers("circuit_"+state.key()+state.Phase, func(lang string) (string, string) {
			return i18n.Translate(lang, "channel.circuit_subject"), i18n.Translate(lang, "channel.circuit_"+state.Phase, map[string]any{"Id": state.Channel, "Model": state.Model, "Status": state.Status})
		})
	})
}

func RunCircuitRecovery(probe func(context.Context, Circuit) (bool, bool, int64)) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	workers := make(chan struct{}, 4)
	for {
		var candidates []Circuit
		policy := model.CurrentRequestPolicy().Resilience
		select {
		case <-ticker.C:
			if !policy.Enabled {
				continue
			}
			states, err := ChannelCircuits(false)
			if err != nil {
				common.SysError(err.Error())
				continue
			}
			for _, state := range states {
				if state.Until <= time.Now().Unix() {
					candidates = append(candidates, state)
				}
			}
		case state := <-earlyProbe:
			candidates = []Circuit{state}
		}
		policy = model.CurrentRequestPolicy().Resilience
		if !policy.Enabled {
			continue
		}
		for _, candidate := range candidates {
			signal := circuitSignal{Circuit: candidate, Expected: &candidate, Now: time.Now().Unix(), Action: "probe"}
			if candidate.Phase == "recovering" {
				signal.Action = "clear"
				if next, ok := localCircuits.apply(signal, policy); ok && policy.Notify {
					notifyCircuit(next)
				}
				continue
			}
			select {
			case workers <- struct{}{}:
			default:
				continue
			}
			lease, ok := localCircuits.apply(signal, policy)
			if !ok {
				<-workers
				continue
			}
			gopool.Go(func() {
				defer func() { <-workers }()
				ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
				defer cancel()
				passed, removed, retryAfter := probe(ctx, lease)
				action := "failed"
				if removed {
					action = "clear"
				} else if passed {
					action = "passed"
				}
				localCircuits.apply(circuitSignal{Circuit: lease, Expected: &lease, Now: time.Now().Unix(), Action: action, RetryAfter: retryAfter}, policy)
			})
		}
	}
}
