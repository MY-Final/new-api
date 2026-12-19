package controller

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"golang.org/x/sync/singleflight"
	"gorm.io/gorm/clause"
)

type statusBucket struct {
	At      int64   `json:"at"`
	EndAt   int64   `json:"end_at,omitempty"`
	Total   int     `json:"total"`
	Failed  int     `json:"failed"`
	TtftMs  float64 `json:"ttft_ms,omitempty"`
	timings int
}

func (b *statusBucket) add(ok bool, first int64) {
	b.Total++
	if !ok {
		b.Failed++
	}
	if first > 0 {
		b.timings++
		b.TtftMs += (float64(first) - b.TtftMs) / float64(b.timings)
	}
}

type statusTarget struct {
	GroupCheck      *groupProbeSummary    `json:"group_check,omitempty"`
	LastRequestAt   int64                 `json:"last_request_at,omitempty"`
	Group           string                `json:"group"`
	Model           string                `json:"model"`
	Ratio           float64               `json:"ratio"`
	Categories      []model.CategoryLabel `json:"categories"`
	ChannelID       int                   `json:"channel_id,omitempty"`
	ChannelName     string                `json:"channel_name,omitempty"`
	Models          []string              `json:"models,omitempty"`
	Groups          []string              `json:"groups,omitempty"`
	LastProbe       *statusProbeSample    `json:"last_probe,omitempty"`
	ProbeSupported  bool                  `json:"probe_supported,omitempty"`
	ProbeModels     []string              `json:"probe_models,omitempty"`
	ProbeEnabled    bool                  `json:"probe_enabled,omitempty"`
	Requests        []statusBucket        `json:"requests"`
	Probes          []statusBucket        `json:"probes"`
	Recent          statusBucket          `json:"recent"`
	WindowTtftMs    float64               `json:"window_ttft_ms,omitempty"`
	P50TtftMs       float64               `json:"p50_ttft_ms,omitempty"`
	P95TtftMs       float64               `json:"p95_ttft_ms,omitempty"`
	TimingSamples   int                   `json:"timing_samples"`
	TrafficTotal    *int                  `json:"traffic_total,omitempty"`
	SlowSamples     int                   `json:"slow_samples,omitempty"`
	CriticalSamples int                   `json:"critical_samples,omitempty"`
	ErrorCounts     map[string]int        `json:"error_counts,omitempty"`
	IgnoredCounts   map[string]int        `json:"ignored_counts,omitempty"`
	LastError       string                `json:"last_error,omitempty"`
	lastErrorAt     int64
}

type channelStatus struct {
	GroupProbesEnabled bool           `json:"group_probes_enabled,omitempty"`
	Now                int64          `json:"now"`
	Targets            []statusTarget `json:"targets"`
	Policy             statusPolicy   `json:"policy"`
	Logging            *statusLogging `json:"logging,omitempty"`
}

type statusLogging struct {
	Consume bool `json:"consume_enabled"`
	Errors  bool `json:"errors_enabled"`
}

var statusLoads singleflight.Group

func GetChannelStatus(c *gin.Context) {
	serveChannelStatus(c, false, false)
}

func GetAdminChannelStatus(c *gin.Context) {
	serveChannelStatus(c, true, false)
}

// GetStatusUsage exposes every enabled group/model combination for curation,
// independent of the operator's personal groups and the public visibility list.
func GetStatusUsage(c *gin.Context) {
	serveChannelStatus(c, false, true)
}

type statusPair struct {
	Group string `json:"group"`
	Model string `json:"model"`
}

// A missing option preserves the original dashboard. An explicit [] hides all cards.
func statusVisibility(ctx context.Context) (map[statusPair]bool, error) {
	row := model.Option{Key: model.ChannelStatusVisibilityOption}
	result := model.DB.WithContext(ctx).Limit(1).Find(&row)
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, result.Error
	}
	var pairs []statusPair
	if common.UnmarshalJsonStr(row.Value, &pairs) != nil || pairs == nil {
		return nil, errors.New("invalid channel status visibility")
	}
	selected := make(map[statusPair]bool, len(pairs))
	for _, pair := range pairs {
		selected[pair] = true
	}
	return selected, nil
}

func statusCandidates(ctx context.Context) ([]statusPair, error) {
	var groups []string
	for group := range ratio_setting.GetGroupRatioCopy() {
		if group != "" && group != "auto" {
			groups = append(groups, group)
		}
	}
	routes, err := model.ChannelStatusAbilities(ctx, groups, false)
	pairs := make([]statusPair, 0, len(routes))
	for _, route := range routes {
		pairs = append(pairs, statusPair{route.Group, route.Model})
	}
	return slices.Compact(pairs), err
}

func GetStatusVisibility(c *gin.Context) {
	ctx := c.Request.Context()
	pairs, err := statusCandidates(ctx)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	visible, err := statusVisibility(ctx)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	selected := make([]statusPair, 0, len(pairs))
	for _, pair := range pairs {
		if visible == nil || visible[pair] {
			selected = append(selected, pair)
		}
	}
	common.ApiSuccess(c, gin.H{"options": pairs, "selected": selected})
}

func UpdateStatusVisibility(c *gin.Context) {
	var req struct {
		Selected []statusPair `json:"selected"`
	}
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20), &req) != nil || req.Selected == nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	ctx := c.Request.Context()
	pairs, err := statusCandidates(ctx)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	available := make(map[statusPair]bool, len(pairs))
	for _, pair := range pairs {
		available[pair] = true
	}
	for _, pair := range req.Selected {
		if !available[pair] {
			common.ApiErrorT(c, "Invalid parameters")
			return
		}
		delete(available, pair)
	}
	data, err := common.Marshal(req.Selected)
	row := model.Option{Key: model.ChannelStatusVisibilityOption, Value: string(data)}
	if err != nil || model.DB.WithContext(ctx).Clauses(clause.OnConflict{UpdateAll: true}).Create(&row).Error != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	common.ApiSuccess(c, nil)
}

func serveChannelStatus(c *gin.Context, admin, usage bool) {
	id, role := c.GetInt("id"), c.GetInt("role")
	if id <= 0 || (admin || usage) && (role < common.RoleAdminUser || !authz.Can(id, role, authz.ChannelRead)) {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("No permission to perform this action"))
		return
	}
	hours := c.DefaultQuery("hours", "24")
	var count int
	var step int64
	switch hours {
	case "recent":
		if admin || usage {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
			return
		}
		// Load the live status separately from the request-based timeline.
		count, step = 1, 900
	case "1":
		count, step = 12, 300
	case "24":
		count, step = 24, 3600
	case "168":
		count, step = 28, 21600
	default:
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	policy, err := readStatusPolicy(c.Request.Context())
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	userGroup, err := getTokenRequestUserGroup(c)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
		return
	}
	var usable map[string]string
	var visible map[statusPair]bool
	var visibleGroups map[string]bool
	if !admin && !usage {
		usable = service.GetUserUsableGroupsForUser(userGroup, id)
		visible, err = statusVisibility(c.Request.Context())
		if err != nil {
			common.ApiErrorT(c, "Operation failed")
			return
		}
		if visible != nil {
			visibleGroups = make(map[string]bool)
			for pair := range visible {
				visibleGroups[pair.Group] = true
			}
		}
	}
	var groups []string
	for group := range ratio_setting.GetGroupRatioCopy() {
		_, allowed := usable[group]
		if group != "" && group != "auto" && (admin || usage || allowed && (visibleGroups == nil || visibleGroups[group])) {
			groups = append(groups, group)
		}
	}
	slices.Sort(groups)
	// Share only the view for an identical scope. Personal rates are applied
	// to a private copy after the concurrent readers have finished loading.
	var recentSelection []string
	if hours == "recent" && visible != nil {
		recentSelection = make([]string, 0, len(visible))
		for pair := range visible {
			if _, ok := usable[pair.Group]; ok {
				recentSelection = append(recentSelection, pair.Group+"\x00"+pair.Model)
			}
		}
		slices.Sort(recentSelection)
	}
	var historyVersion int64
	if !admin && !usage && hours != "recent" && common.RedisEnabled && common.RDB != nil {
		historyVersion, err = statusProbeHistoryVersion(c.Request.Context())
		if err != nil {
			common.ApiErrorT(c, "Operation failed")
			return
		}
	}
	attribution := model.StatusAttribution(!admin && !usage && common.GetEnvOrDefaultBool("PUBLIC_STATUS_SMART_ATTRIBUTION", true))
	key, _ := common.Marshal([]any{hours, admin, usage, groups, policy, recentSelection, historyVersion, attribution})
	value, err, _ := statusLoads.Do(string(key), func() (any, error) {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 15*time.Second)
		defer cancel()
		// Only cache the user view, before applying personal rates. An admin
		// refreshing after a manual probe must see its result immediately.
		useCache := !admin && !usage && common.RedisEnabled && common.RDB != nil
		cacheKey := "channel-status:v3:" + string(key)
		if useCache {
			var cached channelStatus
			if raw, err := common.RDB.Get(ctx, cacheKey).Bytes(); err == nil && common.Unmarshal(raw, &cached) == nil && cached.Targets != nil {
				return cached, nil
			}
		}
		snapshot, err := loadChannelStatus(ctx, groups, admin, usage, count, step, time.Now().Unix(), policy, visible, attribution)
		if err == nil && useCache {
			if data, encodeErr := common.Marshal(snapshot); encodeErr == nil {
				_ = common.RDB.Set(ctx, cacheKey, data, 25*time.Second).Err()
			}
		}
		return snapshot, err
	})
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
		return
	}
	data := value.(channelStatus)
	data.Targets = slices.Clone(data.Targets)
	data.GroupProbesEnabled = admin && groupProbesAvailable()
	if admin || usage {
		data.Logging = &statusLogging{Consume: common.LogConsumeEnabled, Errors: constant.ErrorLogEnabled}
	}
	// Apply the current selection even to snapshots cached before an admin edit.
	if visible != nil {
		data.Targets = slices.DeleteFunc(data.Targets, func(target statusTarget) bool {
			return !visible[statusPair{target.Group, target.Model}]
		})
	}
	settings, _ := common.GetContextKeyType[dto.UserSetting](c, constant.ContextKeyUserSetting)
	if !admin && !usage && hours != "recent" && groupProbesAvailable() {
		data.applyGroupProbes(c.Request.Context(), step)
	}
	for i := range data.Targets {
		t := &data.Targets[i]
		rate, ok := settings.GroupRates[t.Group]
		if !ok {
			rate = service.GetUserGroupRatio(userGroup, t.Group)
		}
		t.Ratio = rate
	}
	if admin || usage {
		common.ApiSuccess(c, data)
		return
	}
	// Keep probe strategy and operator-only error rules out of the user API.
	common.ApiSuccess(c, gin.H{"now": data.Now, "targets": data.Targets, "policy": gin.H{
		"healthy": policy.Healthy, "warning": policy.Warning, "critical": policy.Critical,
		"min_samples": policy.MinSamples, "slow_ms": policy.SlowMS, "critical_ms": policy.CriticalMS,
	}})
}

func loadChannelStatus(ctx context.Context, groups []string, admin, usage bool, count int, step, now int64, policy statusPolicy, visible map[statusPair]bool, attribution model.StatusAttribution) (channelStatus, error) {
	result := channelStatus{Now: now, Targets: []statusTarget{}, Policy: policy}
	if len(groups) == 0 {
		return result, nil
	}
	routes, err := model.ChannelStatusAbilities(ctx, groups, admin)
	if err != nil || len(routes) == 0 {
		return result, err
	}
	since := now - int64(count)*step
	type probeKey struct {
		channel int
		model   string
	}
	byProbe := map[probeKey][]int{}
	byRoute := map[model.StatusRoute]int{}
	byChannel := make(map[int]int)
	var channels map[int]*model.Channel
	var state statusProbeState
	recent := count == 1 && !usage && !admin
	if !usage && !recent {
		state, _, err = readStatusProbeState(ctx)
		if err != nil {
			return result, err
		}
	}
	selected := make(map[int]string)
	for _, target := range state.Settings.Targets {
		selected[target.ChannelID] = target.Model
	}
	if admin {
		var enabled []model.Channel
		if err := model.DB.WithContext(ctx).Select("id", "type", "models", "test_model", "channel_info", "param_override", "model_mapping", "base_url", "setting", "settings", "header_override").Where("status = ?", common.ChannelStatusEnabled).Find(&enabled).Error; err != nil {
			return result, err
		}
		channels = make(map[int]*model.Channel, len(enabled))
		for i := range enabled {
			channels[enabled[i].Id] = &enabled[i]
		}
	}
	for _, r := range routes {
		if recent && visible != nil && !visible[statusPair{r.Group, r.Model}] {
			continue
		}
		// Abilities are ordered by group, model, then channel.
		i := len(result.Targets) - 1
		create := i < 0 || result.Targets[i].Group != r.Group || result.Targets[i].Model != r.Model
		if admin {
			var found bool
			i, found = byChannel[r.ChannelID]
			create = !found
		}
		if create {
			i = len(result.Targets)
			t := statusTarget{Group: r.Group, Model: r.Model, Categories: []model.CategoryLabel{}, Requests: make([]statusBucket, count), Recent: statusBucket{At: now - 900}}
			if admin {
				byChannel[r.ChannelID] = i
				t.ChannelID, t.ChannelName = r.ChannelID, r.ChannelName
				t.Model = ""
			}
			if admin || usage {
				t.TrafficTotal = new(int)
			}
			for j := range count {
				t.Requests[j].At = since + int64(j)*step
			}
			if !usage && !recent {
				t.Probes = slices.Clone(t.Requests)
			}
			result.Targets = append(result.Targets, t)
		}
		t := &result.Targets[i]
		if admin {
			if !slices.Contains(t.Groups, r.Group) {
				t.Groups = append(t.Groups, r.Group)
			}
			if !slices.Contains(t.Models, r.Model) {
				t.Models = append(t.Models, r.Model)
			}
		}
		for _, label := range r.Categories {
			if !slices.Contains(t.Categories, label) {
				t.Categories = append(t.Categories, label)
			}
		}
		byRoute[r.StatusRoute] = i
		if !admin && !usage {
			if state.Settings.Enabled && selected[r.ChannelID] == r.Model {
				t.ProbeEnabled = true
			}
			key := probeKey{r.ChannelID, r.Model}
			byProbe[key] = append(byProbe[key], i)
		}
	}
	for i := range result.Targets {
		t := &result.Targets[i]
		slices.SortStableFunc(t.Categories, func(a, b model.CategoryLabel) int { return cmp.Compare(a.Sort, b.Sort) })
		if ch := channels[t.ChannelID]; ch != nil {
			// Keep an explicitly scheduled model stable. For new selections prefer
			// the channel's test model, then the first supported model in its order.
			for _, name := range t.Models {
				if (statusProbeTarget{ch.Id, name}).supported(ch) {
					t.ProbeModels = append(t.ProbeModels, name)
				}
			}
			if len(t.ProbeModels) == 0 {
				continue
			}
			t.ProbeSupported = true
			candidates := []string{selected[ch.Id]}
			if ch.TestModel != nil {
				candidates = append(candidates, strings.TrimSpace(*ch.TestModel))
			}
			for _, name := range append(candidates, ch.GetModels()...) {
				if slices.Contains(t.ProbeModels, name) {
					t.Model = name
					break
				}
			}
		}
	}
	if err := result.aggregateTraffic(ctx, groups, byRoute, admin, usage, since, step, attribution); err != nil {
		return result, err
	}
	if recent {
		channelsByTarget := make([][]int, len(result.Targets))
		for route, i := range byRoute {
			channelsByTarget[i] = append(channelsByTarget[i], route.ChannelID)
		}
		for i := range result.Targets {
			t := &result.Targets[i]
			outcomes, err := attribution.RecentStatusRequests(ctx, t.Group, t.Model, channelsByTarget[i], policy.IgnoredErrors, now)
			if err != nil {
				return result, err
			}
			t.setRequestHistory(outcomes)
		}
		return result, nil
	}
	if usage {
		return result, nil
	}
	probes, err := loadStatusProbes(ctx, since)
	if err != nil {
		return result, err
	}
	for _, p := range probes {
		if p.At < since || p.At > now {
			continue
		}
		indices := byProbe[probeKey{p.ChannelID, p.Model}]
		if admin {
			i, found := byChannel[p.ChannelID]
			if !found {
				continue
			}
			indices = []int{i}
		}
		for _, i := range indices {
			t := &result.Targets[i]
			if admin && (t.LastProbe == nil || p.At > t.LastProbe.At) {
				t.LastProbe = &p
			}
			t.Probes[min(int((p.At-since)/step), count-1)].add(p.OK, p.TtftMs)
			if admin && !p.OK && p.At >= t.lastErrorAt {
				t.LastError, t.lastErrorAt = cmp.Or(p.Error, "Probe failed"), p.At
			}
		}
	}
	return result, nil
}
