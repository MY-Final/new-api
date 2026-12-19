package controller

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
)

var errGroupProbeLimit = errors.New("group probe limit reached")
var errGroupProbeUnavailable = errors.New("group probe unavailable")
var groupProbeSlots = make(chan struct{}, 2)

type groupProbeResult struct {
	statusPair
	At       int64               `json:"at"`
	OK       bool                `json:"ok"`
	TtftMS   int64               `json:"ttft_ms"`
	Attempts []statusProbeSample `json:"attempts"`
}

// Resolve only exact, enabled abilities. Never silently substitute another
// public group, or let a case-insensitive database match a different product.
func groupProbeCandidates(ctx context.Context, pair statusPair, syncVisible bool) ([]*model.Channel, error) {
	if pair.Group == "" || pair.Group == "auto" || !ratio_setting.ContainsGroupRatio(pair.Group) {
		return nil, errGroupProbeUnavailable
	}
	if syncVisible {
		visible, err := statusVisibility(ctx)
		if err != nil {
			return nil, err
		}
		if visible != nil && !visible[pair] {
			return nil, errGroupProbeUnavailable
		}
	}
	var abilities []model.Ability
	if err := model.DB.WithContext(ctx).Where(map[string]any{"group": pair.Group, "model": pair.Model, "enabled": true}).Find(&abilities).Error; err != nil {
		return nil, err
	}
	var ids []int
	for _, a := range abilities {
		if a.Group == pair.Group && a.Model == pair.Model {
			ids = append(ids, a.ChannelId)
		}
	}
	if len(ids) == 0 {
		return nil, errGroupProbeUnavailable
	}
	var channels []*model.Channel
	if err := model.DB.WithContext(ctx).Where("id IN ? AND status = ?", ids, common.ChannelStatusEnabled).Find(&channels).Error; err != nil {
		return nil, err
	}
	channels = slices.DeleteFunc(channels, func(ch *model.Channel) bool {
		_, reason := groupProbeCompatible(ch, pair.Model)
		return reason != ""
	})
	if len(channels) == 0 {
		return nil, errGroupProbeUnavailable
	}
	slices.SortFunc(channels, func(a, b *model.Channel) int { return cmp.Compare(b.GetPriority(), a.GetPriority()) })
	return channels, nil
}

// Reserve before *every* attempt (manual, scheduled and fallback). A timeout
// or process crash cannot refund an upstream request that may have been sent.
func reserveGroupAttempt(ctx context.Context, generation int64, manual bool) (int64, error) {
	var version int64
	err := changeGroupProbes(ctx, func(state *groupProbeState) error {
		if state.Generation != generation || !groupProbesAvailable() {
			return errGroupProbeConflict
		}
		now := time.Now().Unix()
		if state.Used >= state.Settings.Limit || manual && now-state.LastManual < 10 {
			return errGroupProbeLimit
		}
		if manual {
			state.LastManual = now
		}
		state.Used++
		version = state.HistoryVersion
		return nil
	})
	return version, err
}

func runGroupProbe(ctx context.Context, pair statusPair, userID int, scheduled *groupProbeState) (groupProbeResult, error) {
	result := groupProbeResult{statusPair: pair}
	select {
	case groupProbeSlots <- struct{}{}:
		defer func() { <-groupProbeSlots }()
	case <-ctx.Done():
		return result, ctx.Err()
	}
	state, _, err := readGroupProbes(ctx)
	if err != nil {
		return result, err
	}
	if !slices.Contains(state.Settings.Targets, pair) || scheduled != nil && (scheduled.Generation != state.Generation || !state.Settings.Enabled) {
		return result, errGroupProbeUnavailable
	}
	var version int64
	var skip int
	start := time.Now()
	for attempt := 0; attempt <= state.Settings.Retries; attempt++ {
		channels, err := groupProbeCandidates(ctx, pair, state.Settings.Sync)
		if err != nil {
			if attempt == 0 {
				return result, err
			}
			break
		}
		channels = slices.DeleteFunc(channels, func(ch *model.Channel) bool { return ch.Id == skip })
		if len(channels) == 0 {
			break
		}
		priority := channels[0].GetPriority()
		end := 1
		for end < len(channels) && channels[end].GetPriority() == priority {
			end++
		}
		ch, err := model.PickWeightedChannel(channels[:end])
		if err != nil {
			return result, err
		}
		reserved, err := reserveGroupAttempt(ctx, state.Generation, scheduled == nil && attempt == 0)
		if err != nil {
			if attempt == 0 {
				return result, err
			}
			break
		}
		if attempt == 0 {
			version = reserved
		}
		elapsed := time.Since(start).Milliseconds()
		sample := executeGroupProbe(ctx, ch, pair.Group, pair.Model, userID)
		if mapped, reason := groupProbeCompatible(ch, pair.Model); reason == "" {
			sample.Model = mapped
		}
		result.Attempts = append(result.Attempts, sample)
		if sample.OK {
			result.OK = true
			if sample.TtftMs > 0 {
				result.TtftMS = elapsed + sample.TtftMs
			}
			break
		}
		skip = ch.Id
	}
	result.At = time.Now().Unix()
	storeGroupProbe(version, result)
	return result, nil
}

func skipGroupProbe(ctx context.Context, pair statusPair, policy statusPolicy) bool {
	if !common.LogConsumeEnabled || !constant.ErrorLogEnabled || model.LOG_DB == nil {
		return false
	}
	now := time.Now().Unix()
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	good := 0
	idle := true
	unsafe := false
	err := model.VisitChannelStatusRequests(ctx, []string{pair.Group}, now-900, now, false, func(route model.StatusRoute, _ int64, ok bool, first int64, _, category, id string) {
		if route.Group != pair.Group || route.Model != pair.Model || slices.Contains(policy.IgnoredErrors, category) {
			return
		}
		idle = false
		if !ok || first <= 0 || first >= int64(policy.SlowMS) {
			unsafe = true
			return
		}
		if id != "" {
			good++
		}
	})
	return err == nil && !unsafe && (good >= policy.SmartMinSamples || idle && !policy.ProbeIdle)
}

func StartGroupProbes() {
	if !common.IsMasterNode || !groupProbesAvailable() {
		return
	}
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for range ticker.C {
			runScheduledGroupProbes()
		}
	}()
}

func runScheduledGroupProbes() {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	state, _, err := readGroupProbes(ctx)
	now := time.Now().Unix()
	if err != nil || !state.Settings.Enabled || state.Next > now || state.Used >= state.Settings.Limit {
		return
	}
	err = changeGroupProbes(ctx, func(s *groupProbeState) error {
		if s.Generation != state.Generation || s.Next > now {
			return errGroupProbeConflict
		}
		s.Next = now + int64(s.Settings.Interval)*60
		return nil
	})
	if err != nil {
		return
	}
	userID, err := resolveChannelTestUserID(nil)
	if err != nil {
		return
	}
	policy, err := readStatusPolicy(ctx)
	if err != nil {
		return
	}
	var workers sync.WaitGroup
	jobs := make(chan struct{}, cap(groupProbeSlots))
	for _, pair := range state.Settings.Targets {
		jobs <- struct{}{}
		workers.Go(func() {
			defer func() { <-jobs }()
			if state.Settings.Smart && state.Failures[pair.Group] == 0 && skipGroupProbe(ctx, pair, policy) {
				return
			}
			result, err := runGroupProbe(ctx, pair, userID, &state)
			if err != nil {
				return
			}
			event := ""
			err = changeGroupProbes(ctx, func(s *groupProbeState) error {
				if s.Generation != state.Generation {
					return errGroupProbeConflict
				}
				event = ""
				n := s.Failures[pair.Group]
				if result.OK {
					if n >= s.Settings.Threshold {
						event = "channel.group_probe_recovered"
					}
					n = 0
				} else if n < s.Settings.Threshold {
					n++
					if n == s.Settings.Threshold {
						event = "channel.group_probe_failed"
					}
				}
				s.Failures[pair.Group] = n
				return nil
			})
			if err == nil && event != "" && state.Settings.Notify {
				args := map[string]any{"Group": pair.Group, "Model": pair.Model, "Failures": state.Settings.Threshold}
				service.NotifyChannelWatchers(fmt.Sprintf("%s_%s_%s", event, pair.Group, pair.Model), func(lang string) (string, string) {
					return i18n.Translate(lang, i18n.MsgChannelProbeAlert), i18n.Translate(lang, event, args)
				})
			}
		})
	}
	workers.Wait()
}
