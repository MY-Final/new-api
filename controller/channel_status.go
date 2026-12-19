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
	Group          string                `json:"group"`
	Model          string                `json:"model"`
	Ratio          float64               `json:"ratio"`
	Categories     []model.CategoryLabel `json:"categories"`
	ChannelID      int                   `json:"channel_id,omitempty"`
	ChannelName    string                `json:"channel_name,omitempty"`
	Models         []string              `json:"models,omitempty"`
	Groups         []string              `json:"groups,omitempty"`
	LastProbe      *statusProbeSample    `json:"last_probe,omitempty"`
	ProbeSupported bool                  `json:"probe_supported,omitempty"`
	ProbeModels    []string              `json:"probe_models,omitempty"`
	ProbeEnabled   bool                  `json:"probe_enabled,omitempty"`
	Requests       []statusBucket        `json:"requests"`
	Probes         []statusBucket        `json:"probes"`
	Recent         statusBucket          `json:"recent"`
	WindowTtftMs   float64               `json:"window_ttft_ms,omitempty"`
	LastError      string                `json:"last_error,omitempty"`
	lastErrorAt    int64
}

type channelStatus struct {
	Now     int64          `json:"now"`
	Targets []statusTarget `json:"targets"`
}

var statusLoads singleflight.Group

func GetChannelStatus(c *gin.Context) {
	serveChannelStatus(c, false)
}

func GetAdminChannelStatus(c *gin.Context) {
	serveChannelStatus(c, true)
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

func serveChannelStatus(c *gin.Context, admin bool) {
	id, role := c.GetInt("id"), c.GetInt("role")
	if id <= 0 || admin && (role < common.RoleAdminUser || !authz.Can(id, role, authz.ChannelRead)) {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("No permission to perform this action"))
		return
	}
	hours := c.DefaultQuery("hours", "24")
	var count int
	var step int64
	switch hours {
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
	userGroup, err := getTokenRequestUserGroup(c)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
		return
	}
	var usable map[string]string
	if !admin {
		usable = service.GetUserUsableGroupsForUser(userGroup, id)
	}
	var groups []string
	for group := range ratio_setting.GetGroupRatioCopy() {
		_, allowed := usable[group]
		if group != "" && group != "auto" && (admin || allowed) {
			groups = append(groups, group)
		}
	}
	slices.Sort(groups)
	// Share only the view for an identical scope. Personal rates are applied
	// to a private copy after the concurrent readers have finished loading.
	key, _ := common.Marshal([]any{hours, admin, groups})
	value, err, _ := statusLoads.Do(string(key), func() (any, error) {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 15*time.Second)
		defer cancel()
		// Only cache the user view, before applying personal rates. An admin
		// refreshing after a manual probe must see its result immediately.
		useCache := !admin && common.RedisEnabled && common.RDB != nil
		cacheKey := "channel-status:v1:" + string(key)
		if useCache {
			var cached channelStatus
			if raw, err := common.RDB.Get(ctx, cacheKey).Bytes(); err == nil && common.Unmarshal(raw, &cached) == nil && cached.Targets != nil {
				return cached, nil
			}
		}
		snapshot, err := loadChannelStatus(ctx, groups, admin, count, step, time.Now().Unix())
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
	// Apply the current selection even to snapshots cached before an admin edit.
	if !admin {
		visible, err := statusVisibility(c.Request.Context())
		if err != nil {
			common.ApiErrorT(c, "Operation failed")
			return
		}
		if visible != nil {
			data.Targets = slices.DeleteFunc(data.Targets, func(target statusTarget) bool {
				return !visible[statusPair{target.Group, target.Model}]
			})
		}
	}
	settings, _ := common.GetContextKeyType[dto.UserSetting](c, constant.ContextKeyUserSetting)
	for i := range data.Targets {
		t := &data.Targets[i]
		rate, ok := settings.GroupRates[t.Group]
		if !ok {
			rate = service.GetUserGroupRatio(userGroup, t.Group)
		}
		t.Ratio = rate
	}
	common.ApiSuccess(c, data)
}

func loadChannelStatus(ctx context.Context, groups []string, admin bool, count int, step, now int64) (channelStatus, error) {
	result := channelStatus{Now: now, Targets: []statusTarget{}}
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
	state, _, err := readStatusProbeState(ctx)
	if err != nil {
		return result, err
	}
	selected := make(map[int]string)
	for _, target := range state.Settings.Targets {
		selected[target.ChannelID] = target.Model
	}
	if admin {
		var enabled []model.Channel
		if err := model.DB.WithContext(ctx).Select("id", "type", "models", "test_model", "channel_info", "param_override", "model_mapping").Where("status = ?", common.ChannelStatusEnabled).Find(&enabled).Error; err != nil {
			return result, err
		}
		channels = make(map[int]*model.Channel, len(enabled))
		for i := range enabled {
			channels[enabled[i].Id] = &enabled[i]
		}
	}
	for _, r := range routes {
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
			for j := range count {
				t.Requests[j].At = since + int64(j)*step
			}
			t.Probes = slices.Clone(t.Requests)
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
		if !admin {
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
	err = model.VisitChannelStatusRequests(ctx, groups, since, now, admin, func(route model.StatusRoute, at int64, ok bool, first int64, reason string) {
		i, exists := byRoute[route]
		if !exists {
			return
		}
		t := &result.Targets[i]
		t.Requests[min(int((at-since)/step), count-1)].add(ok, first)
		if at >= t.Recent.At {
			t.Recent.add(ok, first)
		}
		if admin && !ok && at > t.lastErrorAt {
			t.LastError, t.lastErrorAt = reason, at
		}
	})
	if err != nil {
		return result, err
	}
	for i := range result.Targets {
		t := &result.Targets[i]
		var n int
		for _, bucket := range t.Requests {
			t.WindowTtftMs += bucket.TtftMs * float64(bucket.timings)
			n += bucket.timings
		}
		if n > 0 {
			t.WindowTtftMs /= float64(n)
		}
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
