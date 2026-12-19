package controller

import (
	"cmp"
	"context"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/go-redis/redis/v8"
)

const groupHistoryLimit = 20000
const groupHistoryTTL = 7 * 24 * time.Hour

// A generation change detaches every old Redis key and every process-local
// fallback, including late completions of checks started before a clear.
var groupHistory struct {
	sync.Mutex
	version int64
	rows    []groupProbeResult
}

func groupHistoryKey(version int64) string {
	return "channel:group-probes:v1:" + strconv.FormatInt(version, 10)
}

func removeGroupProbeRecords(ctx context.Context, previous int64) {
	groupHistory.Lock()
	if groupHistory.version <= previous {
		groupHistory.rows = nil
		groupHistory.version = previous + 1
	}
	groupHistory.Unlock()
	if common.RedisEnabled && common.RDB != nil {
		common.RDB.Del(ctx, groupHistoryKey(previous))
	}
}

func storeGroupProbe(version int64, r groupProbeResult) {
	groupHistory.Lock()
	if groupHistory.version > version {
		groupHistory.Unlock()
		return
	}
	if groupHistory.version != version {
		groupHistory.version = version
		groupHistory.rows = nil
	}
	if len(groupHistory.rows) >= groupHistoryLimit {
		groupHistory.rows = groupHistory.rows[1:]
	}
	groupHistory.rows = append(groupHistory.rows, r)
	groupHistory.Unlock()
	if !common.RedisEnabled || common.RDB == nil {
		return
	}
	data, err := common.Marshal(r)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	key := groupHistoryKey(version)
	pipe := common.RDB.TxPipeline()
	pipe.ZAdd(ctx, key, &redis.Z{Score: float64(r.At), Member: string(data)})
	pipe.ZRemRangeByScore(ctx, key, "-inf", "("+strconv.FormatInt(r.At-int64(groupHistoryTTL/time.Second), 10))
	pipe.ZRemRangeByRank(ctx, key, 0, -groupHistoryLimit-1)
	pipe.Expire(ctx, key, groupHistoryTTL)
	_, _ = pipe.Exec(ctx)
}

func groupProbeRecords(ctx context.Context, version, since int64, limit int) []groupProbeResult {
	rows := []groupProbeResult{}
	groupHistory.Lock()
	if groupHistory.version == version {
		for _, r := range groupHistory.rows {
			if r.At >= since {
				rows = append(rows, r)
			}
		}
	}
	groupHistory.Unlock()
	if common.RedisEnabled && common.RDB != nil {
		read, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		values, err := common.RDB.ZRevRangeByScore(read, groupHistoryKey(version), &redis.ZRangeBy{Min: strconv.FormatInt(since, 10), Max: "+inf", Count: int64(limit)}).Result()
		if err == nil {
			seen := map[string]bool{}
			for _, r := range rows {
				b, _ := common.Marshal(r)
				seen[string(b)] = true
			}
			for _, value := range values {
				if seen[value] {
					continue
				}
				var r groupProbeResult
				if common.UnmarshalJsonStr(value, &r) == nil && r.At >= since {
					rows = append(rows, r)
				}
			}
		}
	}
	slices.SortFunc(rows, func(a, b groupProbeResult) int { return cmp.Compare(b.At, a.At) })
	return rows[:min(len(rows), limit)]
}

// Enrich only the already-authorized public snapshot. Never modify the
// singleflight/Redis copy, expose attempts, or affect actual request metrics.
func (data *channelStatus) applyGroupProbes(ctx context.Context, step int64) {
	if len(data.Targets) == 0 {
		return
	}
	state, raw, err := readGroupProbes(ctx)
	if err != nil || raw == "" {
		return
	}
	since := data.Targets[0].Requests[0].At
	byPair := make(map[statusPair]*statusTarget, len(data.Targets))
	for i := range data.Targets {
		t := &data.Targets[i]
		pair := statusPair{t.Group, t.Model}
		byPair[pair] = t
		if state.Settings.Enabled && slices.Contains(state.Settings.Targets, pair) {
			t.ProbeEnabled = true
		}
	}
	for _, r := range groupProbeRecords(ctx, state.HistoryVersion, since, groupHistoryLimit) {
		t := byPair[r.statusPair]
		if t == nil || r.At > data.Now || len(t.Probes) == 0 {
			continue
		}
		if t.GroupCheck == nil {
			t.GroupCheck = &groupProbeSummary{r.At, r.OK, r.TtftMS}
			// A group result is authoritative for this pair. Do not mix raw
			// channel attempts into its timeline or double-count failovers.
			t.Probes = make([]statusBucket, len(t.Requests))
			for i, b := range t.Requests {
				t.Probes[i].At = b.At
			}
		}
		t.Probes[min(int((r.At-since)/step), len(t.Probes)-1)].add(r.OK, r.TtftMS)
	}
}

type groupProbeSummary struct {
	At     int64 `json:"at"`
	OK     bool  `json:"ok"`
	TtftMS int64 `json:"ttft_ms,omitempty"`
}
