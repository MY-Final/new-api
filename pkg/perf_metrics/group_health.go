package perfmetrics

import (
	"context"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"golang.org/x/sync/singleflight"
)

type GroupHealthSample struct {
	At int64 `json:"at"`
	OK bool  `json:"ok"`
}

type GroupHealth struct {
	Samples []GroupHealthSample `json:"samples"`
	TtftMs  *float64            `json:"ttft_ms,omitempty"`
}

const groupKeyPrefix = "perf-group:logs:v3:"
const groupCacheTTL = 25 * time.Second

var groupLoads singleflight.Group

// Read only authorized groups. Empty histories are cached as well, so idle
// groups don't trigger a log query for every user opening the key manager.
func RecentGroupHealth(ctx context.Context, groups []string) (map[string]GroupHealth, error) {
	result := make(map[string]GroupHealth)
	requested := allowedGroupSet(groups)
	delete(requested, "")
	delete(requested, "auto")
	if len(requested) == 0 {
		return result, nil
	}
	useRedis := common.RedisEnabled && common.RDB != nil
	if useRedis {
		keys := make([]string, 0, len(requested))
		for group := range requested {
			keys = append(keys, groupKeyPrefix+group)
		}
		values, err := common.RDB.MGet(ctx, keys...).Result()
		if err == nil {
			for i, raw := range values {
				value, ok := raw.(string)
				var health GroupHealth
				if !ok || common.UnmarshalJsonStr(value, &health) != nil {
					continue
				}
				group := keys[i][len(groupKeyPrefix):]
				delete(requested, group)
				if len(health.Samples) > 0 {
					result[group] = health
				}
			}
		} else {
			useRedis = false
		}
	}
	for group := range requested {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		value, err, _ := groupLoads.Do(group, func() (any, error) {
			// A shared load must not be canceled by the first viewer leaving.
			loadCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			logs, err := model.RecentGroupRequests(loadCtx, group)
			if err != nil {
				return nil, err
			}
			health := groupLogHealth(logs)
			if useRedis {
				if data, err := common.Marshal(health); err == nil {
					_ = common.RDB.Set(loadCtx, groupKeyPrefix+group, data, groupCacheTTL).Err()
				}
			}
			return health, nil
		})
		if err != nil {
			return nil, err
		}
		health := value.(GroupHealth)
		if len(health.Samples) > 0 {
			result[group] = health
		}
	}
	return result, nil
}

func groupLogHealth(logs []model.Log) GroupHealth {
	var health GroupHealth
	var sum, count float64
	for i := len(logs) - 1; i >= 0; i-- {
		row := &logs[i]
		var meta struct {
			model.LogFirstToken
			UpstreamSSE  *float64 `json:"upstream_sse_ms"`
			EmptyFailure bool     `json:"empty_failure"`
			Stream       struct {
				Status         string `json:"status"`
				ResponseStatus string `json:"response_status"`
			} `json:"stream_status"`
		}
		_ = common.UnmarshalJsonStr(row.Other, &meta)
		ok := row.Type == model.LogTypeConsume && !meta.EmptyFailure &&
			meta.Stream.Status != "error" && meta.Stream.ResponseStatus != "failed"
		health.Samples = append(health.Samples, GroupHealthSample{At: row.CreatedAt, OK: ok})
		if row.IsStream {
			first, measured := meta.TimeToFirstTokenMS()
			if meta.UpstreamSSE != nil && *meta.UpstreamSSE >= 0 {
				first, measured = *meta.UpstreamSSE, true
			}
			if measured {
				sum += first
				count++
			}
		}
	}
	if count > 0 {
		mean := sum / count
		health.TtftMs = &mean
	}
	return health
}
