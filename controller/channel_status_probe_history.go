package controller

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"gorm.io/gorm"
)

const (
	probeHistoryKey = "channel:status:probes:v1"
	// Ten targets at five-minute intervals produce 86,400 samples per month.
	probeHistoryLimit = 100000
	probeDay          = 24 * time.Hour
)

// A clear must also cover disconnected nodes' local samples and writes still
// in flight. Version zero includes the original, unversioned Redis members.
type probeRemoval struct {
	statusProbeTarget
	Version int64 `json:"version"`
	Before  int64 `json:"before"`
	Expires int64 `json:"expires"`
}

func (r probeRemoval) matches(t statusProbeTarget) bool {
	return (r.ChannelID == 0 || r.ChannelID == t.ChannelID) && (r.Model == "" || r.Model == t.Model)
}

type probeHistoryPolicy struct {
	Days     int            `json:"days"`
	Version  int64          `json:"version"`
	Floor    int64          `json:"floor"`
	Removals []probeRemoval `json:"removals"`
}

func (p probeHistoryPolicy) cutoff(now time.Time) int64 {
	return max(p.Floor, now.Add(-time.Duration(p.Days)*probeDay).Unix())
}

func (p probeHistoryPolicy) removed(s statusProbeSample, version int64) bool {
	for _, r := range p.Removals {
		if version < r.Version && (r.Before == 0 || s.At < r.Before) && r.matches(statusProbeTarget{s.ChannelID, s.Model}) {
			return true
		}
	}
	return false
}

func readProbeHistoryPolicy(ctx context.Context) (probeHistoryPolicy, string, error) {
	var p probeHistoryPolicy
	row := model.Option{Key: model.ChannelStatusProbeHistoryOption}
	result := model.DB.WithContext(ctx).Limit(1).Find(&row)
	if result.Error != nil {
		return p, "", result.Error
	}
	if result.RowsAffected == 0 {
		p.Days = 30
	} else if common.UnmarshalJsonStr(row.Value, &p) != nil || !slices.Contains([]int{1, 3, 7, 15, 30}, p.Days) {
		return p, "", errors.New("invalid probe history policy")
	}
	return p, row.Value, nil
}

func statusProbeHistoryVersion(ctx context.Context) (int64, error) {
	p, _, err := readProbeHistoryPolicy(ctx)
	return p.Version, err
}

var probeHistory struct {
	sync.Mutex
	samples []statusProbeSample
	version int64
}

// All local samples share a version. Apply intervening clears under the same
// lock as appends, even when Redis is unreachable.
func (p probeHistoryPolicy) pruneLocal(cutoff int64) {
	probeHistory.samples = slices.DeleteFunc(probeHistory.samples, func(s statusProbeSample) bool {
		return s.At < cutoff || p.Version != probeHistory.version && p.removed(s, probeHistory.version)
	})
	probeHistory.version = p.Version
}

type storedProbe struct {
	statusProbeSample
	Version int64 `json:"version,omitempty"`
}

func storeStatusProbe(sample statusProbeSample) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	probeHistory.Lock()
	p, _, err := readProbeHistoryPolicy(ctx)
	cutoff := p.cutoff(time.Now())
	if err != nil || sample.At < cutoff {
		probeHistory.Unlock()
		return
	}
	p.pruneLocal(cutoff)
	if len(probeHistory.samples) >= probeHistoryLimit {
		probeHistory.samples = probeHistory.samples[1:]
	}
	probeHistory.samples = append(probeHistory.samples, sample)
	probeHistory.Unlock()
	if !common.RedisEnabled || common.RDB == nil {
		return
	}
	data, err := common.Marshal(storedProbe{sample, p.Version})
	if err != nil {
		return
	}
	pipe := common.RDB.TxPipeline()
	pipe.ZAdd(ctx, probeHistoryKey, &redis.Z{Score: float64(sample.At), Member: string(data)})
	pipe.ZRemRangeByScore(ctx, probeHistoryKey, "-inf", "("+strconv.FormatInt(cutoff, 10))
	pipe.ZRemRangeByRank(ctx, probeHistoryKey, 0, -probeHistoryLimit-1)
	pipe.Expire(ctx, probeHistoryKey, time.Duration(p.Days)*probeDay)
	_, _ = pipe.Exec(ctx)
}

func loadStatusProbes(ctx context.Context, since int64) ([]statusProbeSample, error) {
	_, samples, err := readProbeHistory(ctx, since, false)
	return samples, err
}

func readProbeHistory(ctx context.Context, since int64, cleanup bool) (int, []statusProbeSample, error) {
	probeHistory.Lock()
	p, _, err := readProbeHistoryPolicy(ctx)
	if err != nil {
		probeHistory.Unlock()
		return 0, nil, err
	}
	cutoff := p.cutoff(time.Now())
	p.pruneLocal(cutoff)
	since = max(since, cutoff)
	var samples []statusProbeSample
	for _, s := range probeHistory.samples {
		if s.At >= since {
			samples = append(samples, s)
		}
	}
	probeHistory.Unlock()
	if !common.RedisEnabled || common.RDB == nil {
		return p.Days, samples, ctx.Err()
	}
	readCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if cleanup {
		common.RDB.ZRemRangeByScore(readCtx, probeHistoryKey, "-inf", "("+strconv.FormatInt(cutoff, 10))
		common.RDB.Expire(readCtx, probeHistoryKey, time.Duration(p.Days)*probeDay)
	}
	rows, err := common.RDB.ZRangeByScore(readCtx, probeHistoryKey, &redis.ZRangeBy{Min: strconv.FormatInt(since, 10), Max: "+inf", Count: probeHistoryLimit}).Result()
	if err != nil {
		return p.Days, samples, ctx.Err()
	}
	seen := make(map[statusProbeSample]bool, len(samples))
	for _, s := range samples {
		seen[s] = true
	}
	var stale []any
	for _, row := range rows {
		var stored storedProbe
		if common.UnmarshalJsonStr(row, &stored) != nil {
			continue
		}
		s := stored.statusProbeSample
		if p.removed(s, stored.Version) {
			stale = append(stale, row)
			continue
		}
		if s.At < since {
			continue
		}
		s.Error = ""
		if !s.OK {
			s.Error = "Operation failed"
		}
		if !seen[s] {
			seen[s] = true
			samples = append(samples, s)
		}
	}
	// Remove exact members only: a concurrent sample in the same second can
	// have identical measurements but carries the newer version.
	for batch := range slices.Chunk(stale, 512) {
		if common.RDB.ZRem(readCtx, probeHistoryKey, batch...).Err() != nil {
			break
		}
	}
	if len(samples) > probeHistoryLimit {
		slices.SortFunc(samples, func(a, b statusProbeSample) int { return cmp.Compare(b.At, a.At) })
		samples = samples[:probeHistoryLimit]
	}
	return p.Days, samples, ctx.Err()
}

var probeCleanupAges = []int{1, 3, 7, 15}

type probeHistorySummary struct {
	Count    int   `json:"count"`
	LatestAt int64 `json:"latest_at"`
	Failed   int   `json:"failed"`
}

func (summary *probeHistorySummary) add(s statusProbeSample) {
	summary.Count++
	summary.LatestAt = max(summary.LatestAt, s.At)
	if !s.OK {
		summary.Failed++
	}
}

func GetStatusProbeHistory(c *gin.Context) {
	days, samples, err := readProbeHistory(c.Request.Context(), 0, false)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	type entry struct {
		statusProbeTarget
		probeHistorySummary
		Older map[int]*probeHistorySummary `json:"older"`
	}
	asOf := time.Now()
	index := make(map[statusProbeTarget]int)
	entries := make([]entry, 0)
	for _, s := range samples {
		t := statusProbeTarget{s.ChannelID, s.Model}
		if !t.valid() {
			continue
		}
		i, ok := index[t]
		if !ok {
			i = len(entries)
			index[t] = i
			entries = append(entries, entry{statusProbeTarget: t, Older: make(map[int]*probeHistorySummary)})
		}
		entries[i].add(s)
		for _, age := range probeCleanupAges {
			if s.At >= asOf.Add(-time.Duration(age)*probeDay).Unix() {
				break
			}
			if entries[i].Older[age] == nil {
				entries[i].Older[age] = &probeHistorySummary{}
			}
			entries[i].Older[age].add(s)
		}
	}
	slices.SortFunc(entries, func(a, b entry) int {
		return cmp.Or(cmp.Compare(a.ChannelID, b.ChannelID), cmp.Compare(a.Model, b.Model))
	})
	common.ApiSuccess(c, gin.H{"retention_days": days, "entries": entries, "as_of": asOf.Unix()})
}

func UpdateStatusProbeRetention(c *gin.Context) {
	var req struct {
		Days    int  `json:"retention_days"`
		Confirm bool `json:"confirm"`
	}
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 1024), &req) != nil || !req.Confirm || !slices.Contains([]int{1, 3, 7, 15, 30}, req.Days) {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	changeProbeHistory(c, req.Days, probeRemoval{}, false)
}

func ClearStatusProbeHistory(c *gin.Context) {
	var req struct {
		ChannelID *int    `json:"channel_id"`
		Model     *string `json:"model"`
		Older     *int    `json:"older_than_days"`
		AsOf      *int64  `json:"as_of"`
		Reset     *bool   `json:"reset_failures"`
		Confirm   bool    `json:"confirm"`
	}
	if common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 1024), &req) != nil || !req.Confirm || req.ChannelID == nil || *req.ChannelID < 0 || req.Model == nil || req.Older == nil || req.Reset == nil ||
		*req.Older != 0 && !slices.Contains(probeCleanupAges, *req.Older) || *req.Model != "" && !(statusProbeTarget{1, *req.Model}).valid() {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	r := probeRemoval{statusProbeTarget: statusProbeTarget{*req.ChannelID, *req.Model}}
	// Keep the preview cutoff fixed while the operator reviews the confirmation.
	asOf := time.Now()
	if req.AsOf != nil {
		if *req.Older == 0 || *req.AsOf <= int64(*req.Older)*86400 || *req.AsOf > asOf.Unix() {
			common.ApiErrorT(c, "Invalid parameters")
			return
		}
		asOf = time.Unix(*req.AsOf, 0)
	}
	if *req.Older > 0 {
		r.Before = asOf.Add(-time.Duration(*req.Older) * probeDay).Unix()
	}
	changeProbeHistory(c, 0, r, *req.Reset)
}

func changeProbeHistory(c *gin.Context, days int, r probeRemoval, reset bool) {
	ctx := c.Request.Context()
	p, previous, err := readProbeHistoryPolicy(ctx)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	now := time.Now()
	p.Version++
	// Extending retention must never bring back previously expired samples.
	p.Floor = p.cutoff(now)
	if days != 0 {
		p.Days = days
		p.Floor = p.cutoff(now)
	}
	p.Removals = slices.DeleteFunc(p.Removals, func(old probeRemoval) bool {
		return old.Expires < now.Unix() || old.Before != 0 && old.Before <= p.Floor ||
			days == 0 && r.matches(old.statusProbeTarget) && (r.Before == 0 || old.Before != 0 && old.Before <= r.Before)
	})
	if days == 0 {
		r.Version = p.Version
		r.Expires = now.Add(30 * probeDay).Unix()
		p.Removals = append(p.Removals, r)
	}
	// Bound the private option below the MySQL TEXT limit. Never evict a
	// live deletion marker to make room for a new one.
	if len(p.Removals) > 128 {
		common.ApiErrorT(c, "Too many requests")
		return
	}
	data, err := common.Marshal(p)
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	err = model.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if reset {
			if err := r.resetFailures(tx); err != nil {
				return err
			}
		}
		row := model.Option{Key: model.ChannelStatusProbeHistoryOption, Value: string(data)}
		if previous == "" {
			return tx.Create(&row).Error
		}
		result := tx.Model(&model.Option{}).Where(&model.Option{Key: row.Key, Value: previous}).Update("value", row.Value)
		if result.Error != nil || result.RowsAffected != 1 {
			return errors.New("probe history changed")
		}
		return nil
	})
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	// The durable policy already hides deleted samples on every node. Reclaim
	// memory and Redis space now when available, or on subsequent reads.
	_, _, _ = readProbeHistory(ctx, 0, true)
	common.ApiSuccess(c, nil)
}

func (r probeRemoval) resetFailures(tx *gorm.DB) error {
	raw, err := model.LockChannelStatusProbes(tx)
	if err != nil || raw == "" {
		return err
	}
	// Keep the persisted order, including multiple models on legacy schedules.
	var state statusProbeState
	if common.UnmarshalJsonStr(raw, &state) != nil || len(state.Failures) != len(state.Settings.Targets) {
		return errors.New("invalid stored probe settings")
	}
	changed := false
	for i, t := range state.Settings.Targets {
		if r.matches(t) && state.Failures[i] != 0 {
			state.Failures[i] = 0
			changed = true
		}
	}
	if !changed {
		return nil
	}
	encoded, err := common.Marshal(state)
	if err != nil {
		return err
	}
	return tx.Model(&model.Option{Key: statusProbeOption}).Update("value", string(encoded)).Error
}
