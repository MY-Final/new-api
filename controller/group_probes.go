package controller

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
)

// GROUP_PROBES_ENABLED=false is a kill switch for this module alone. The
// schedule itself is always opt-in, including on a fresh installation.
func groupProbesAvailable() bool { return common.GetEnvOrDefaultBool("GROUP_PROBES_ENABLED", true) }

const groupProbeKey = "GroupProbeState"

type groupProbeSettings struct {
	Enabled   bool         `json:"enabled"`
	Smart     bool         `json:"smart"`
	Sync      bool         `json:"sync"`
	Notify    bool         `json:"notify"`
	Interval  int          `json:"interval_minutes"`
	Limit     int          `json:"daily_limit"`
	Retries   int          `json:"retries"`
	Threshold int          `json:"failure_threshold"`
	Targets   []statusPair `json:"targets"`
}

func (s groupProbeSettings) valid() bool {
	if !slices.Contains([]int{5, 10, 15, 30, 60}, s.Interval) || s.Limit < 1 || s.Limit > 10000 || s.Retries < 0 || s.Retries > 1 || s.Threshold < 1 || s.Threshold > 10 || s.Targets == nil || len(s.Targets) > 10 || s.Enabled && len(s.Targets) == 0 {
		return false
	}
	seen := map[string]bool{}
	for _, p := range s.Targets {
		if p.Group == "" || p.Group == "auto" || seen[p.Group] || len(p.Group) > 256 || p.Model == "" || len(p.Model) > 256 {
			return false
		}
		seen[p.Group] = true
	}
	return true
}

type groupProbeState struct {
	Revision       int64              `json:"revision"`
	Settings       groupProbeSettings `json:"settings"`
	Generation     int64              `json:"generation"`
	HistoryVersion int64              `json:"history_version"`
	Day            string             `json:"day"`
	Used           int                `json:"used"`
	Next           int64              `json:"next"`
	Failures       map[string]int     `json:"failures"`
	LastManual     int64              `json:"last_manual"`
}

func readGroupProbes(ctx context.Context) (groupProbeState, string, error) {
	row := model.Option{Key: groupProbeKey}
	r := model.DB.WithContext(ctx).Limit(1).Find(&row)
	var state groupProbeState
	if r.Error != nil {
		return state, "", r.Error
	}
	if r.RowsAffected == 0 {
		state.Settings = groupProbeSettings{Interval: 15, Limit: 800, Threshold: 3, Smart: true, Sync: true, Retries: 1, Targets: []statusPair{}}
		state.Failures = map[string]int{}
	} else if common.UnmarshalJsonStr(row.Value, &state) != nil || !state.Settings.valid() || state.Failures == nil || state.Used < 0 {
		return state, "", errors.New("invalid group probe state")
	}
	today := time.Now().UTC().Format(time.DateOnly)
	if state.Day != today {
		state.Day = today
		state.Used = 0
	}
	return state, row.Value, nil
}

var errGroupProbeConflict = errors.New("group probe state changed")

// Compare and swap the private option so two schedulers cannot spend the same
// unit. Never hold a DB lock while calling an upstream or sending a notification.
func changeGroupProbes(ctx context.Context, change func(*groupProbeState) error) error {
	for range 5 {
		state, prior, err := readGroupProbes(ctx)
		if err != nil {
			return err
		}
		if err = change(&state); err != nil {
			return err
		}
		state.Revision++
		data, err := common.Marshal(state)
		if err != nil {
			return err
		}
		row := model.Option{Key: groupProbeKey, Value: string(data)}
		if prior == "" {
			if err = model.DB.WithContext(ctx).Create(&row).Error; err == nil {
				return nil
			}
			continue
		}
		r := model.DB.WithContext(ctx).Model(&model.Option{}).Where(&model.Option{Key: groupProbeKey, Value: prior}).Update("value", row.Value)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 1 {
			return nil
		}
	}
	return errGroupProbeConflict
}

type groupProbeChannel struct {
	ID     int    `json:"id"`
	Name   string `json:"name"`
	Mapped string `json:"mapped"`
	Reason string `json:"reason"`
}

type groupProbeOption struct {
	statusPair
	Visible  bool                `json:"visible"`
	Failures int                 `json:"failures"`
	Channels []groupProbeChannel `json:"channels"`
	Recent   *statusBucket       `json:"recent,omitempty"`
}

func groupProbeOptions(ctx context.Context, state groupProbeState) ([]groupProbeOption, error) {
	visible, err := statusVisibility(ctx)
	if err != nil {
		return nil, err
	}
	var groups []string
	for group := range ratio_setting.GetGroupRatioCopy() {
		if group != "auto" && group != "" {
			groups = append(groups, group)
		}
	}
	options := []groupProbeOption{}
	if len(groups) == 0 {
		return options, nil
	}
	routes, err := model.ChannelStatusAbilities(ctx, groups, true)
	if err != nil {
		return nil, err
	}
	var channels []model.Channel
	if err = model.DB.WithContext(ctx).Where("status = ?", common.ChannelStatusEnabled).Find(&channels).Error; err != nil {
		return nil, err
	}
	byID := map[int]*model.Channel{}
	for i := range channels {
		byID[channels[i].Id] = &channels[i]
	}
	for _, r := range routes {
		ch := byID[r.ChannelID]
		if ch == nil {
			continue
		}
		pair := statusPair{r.Group, r.Model}
		if len(options) == 0 || options[len(options)-1].statusPair != pair {
			option := groupProbeOption{statusPair: pair, Visible: visible == nil || visible[pair]}
			if slices.Contains(state.Settings.Targets, pair) {
				option.Failures = state.Failures[pair.Group]
			}
			options = append(options, option)
		}
		o := &options[len(options)-1]
		mapped, reason := groupProbeCompatible(ch, r.Model)
		o.Channels = append(o.Channels, groupProbeChannel{ch.Id, ch.Name, mapped, reason})
	}
	// Use the existing final-outcome statistics, not the per-channel attempts.
	if model.LOG_DB == nil || len(options) == 0 {
		return options, nil
	}
	policy, err := readStatusPolicy(ctx)
	if err != nil {
		return options, nil
	}
	now := time.Now().Unix()
	byPair := make(map[statusPair]int, len(options))
	for i := range options {
		byPair[options[i].statusPair] = i
	}
	byRoute := make(map[model.StatusRoute]int, len(routes))
	for _, r := range routes {
		if i, ok := byPair[statusPair{r.Group, r.Model}]; ok {
			byRoute[r.StatusRoute] = i
		}
	}
	buckets := make([]statusBucket, len(options))
	for i := range buckets {
		buckets[i].At = now - 900
	}
	read, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	err = model.VisitChannelStatusRequests(read, groups, now-900, now, false, func(route model.StatusRoute, _ int64, ok bool, first int64, _, category, _ string) {
		if i, exists := byRoute[route]; exists && !slices.Contains(policy.IgnoredErrors, category) {
			buckets[i].add(ok, first)
		}
	})
	if err == nil {
		for i := range options {
			options[i].Recent = &buckets[i]
		}
	}
	return options, nil
}

func GetGroupProbes(c *gin.Context) {
	if !groupProbesAvailable() {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	ctx := c.Request.Context()
	state, _, err := readGroupProbes(ctx)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	options, err := groupProbeOptions(ctx, state)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	history := groupProbeRecords(ctx, state.HistoryVersion, time.Now().Unix()-7*86400, 100)
	common.ApiSuccess(c, gin.H{"settings": state.Settings, "used": state.Used, "next": state.Next, "options": options, "history": history})
}

func UpdateGroupProbes(c *gin.Context) {
	if !groupProbesAvailable() {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	var body struct {
		Confirm  bool               `json:"confirm"`
		Settings groupProbeSettings `json:"settings"`
	}
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 16384), &body) != nil || !body.Confirm || !body.Settings.valid() {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	ctx := c.Request.Context()
	s := body.Settings
	// A deleted/disabled route must never prevent stopping a schedule.
	if s.Enabled {
		for _, pair := range s.Targets {
			if _, err := groupProbeCandidates(ctx, pair, s.Sync); err != nil {
				common.ApiErrorT(c, "Invalid parameters")
				return
			}
		}
	}
	err := changeGroupProbes(ctx, func(state *groupProbeState) error {
		failures := map[string]int{}
		for _, pair := range s.Targets {
			if slices.Contains(state.Settings.Targets, pair) && s.Threshold == state.Settings.Threshold {
				failures[pair.Group] = state.Failures[pair.Group]
			}
		}
		state.Generation++
		if !s.Enabled {
			state.Next = 0
		} else if !state.Settings.Enabled {
			state.Next = time.Now().Unix() + int64(s.Interval)*60
		} else {
			state.Next = min(state.Next, time.Now().Unix()+int64(s.Interval)*60)
		}
		state.Settings, state.Failures = s, failures
		return nil
	})
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	common.ApiSuccess(c, s)
}

func ClearGroupProbes(c *gin.Context) {
	if !groupProbesAvailable() {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	var req struct {
		Confirm bool `json:"confirm"`
	}
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 1024), &req) != nil || !req.Confirm {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	var previous int64
	err := changeGroupProbes(c.Request.Context(), func(state *groupProbeState) error {
		previous = state.HistoryVersion
		state.HistoryVersion++
		return nil
	})
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	removeGroupProbeRecords(c.Request.Context(), previous)
	common.ApiSuccess(c, nil)
}

func RunGroupProbe(c *gin.Context) {
	if !groupProbesAvailable() {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	var req struct {
		statusPair
		Confirm bool `json:"confirm"`
	}
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 2048), &req) != nil || !req.Confirm || strings.TrimSpace(req.Group) == "" || req.Model == "" {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	result, err := runGroupProbe(c.Request.Context(), req.statusPair, c.GetInt("id"), nil)
	if errors.Is(err, errGroupProbeLimit) {
		common.ApiErrorT(c, "Too many requests")
		return
	}
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	common.ApiSuccess(c, result)
}
