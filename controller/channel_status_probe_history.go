package controller

import (
	"context"
	"strconv"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/go-redis/redis/v8"
)

const (
	probeHistoryKey = "channel:status:probes:v1"
	probeRetention  = 30 * 24 * time.Hour
	// Ten targets at five-minute intervals produce 86,400 samples per month.
	probeHistoryLimit = 100000
)

var probeHistory struct {
	sync.Mutex
	samples []statusProbeSample
}

func storeStatusProbe(sample statusProbeSample) {
	cutoff := time.Now().Add(-probeRetention).Unix()
	probeHistory.Lock()
	for len(probeHistory.samples) > 0 && (len(probeHistory.samples) >= probeHistoryLimit || probeHistory.samples[0].At < cutoff) {
		probeHistory.samples = probeHistory.samples[1:]
	}
	probeHistory.samples = append(probeHistory.samples, sample)
	probeHistory.Unlock()
	if !common.RedisEnabled || common.RDB == nil {
		return
	}
	data, err := common.Marshal(sample)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	pipe := common.RDB.TxPipeline()
	pipe.ZAdd(ctx, probeHistoryKey, &redis.Z{Score: float64(sample.At), Member: string(data)})
	pipe.ZRemRangeByScore(ctx, probeHistoryKey, "-inf", "("+strconv.FormatInt(cutoff, 10))
	pipe.ZRemRangeByRank(ctx, probeHistoryKey, 0, -probeHistoryLimit-1)
	pipe.Expire(ctx, probeHistoryKey, probeRetention)
	_, _ = pipe.Exec(ctx) // Local history remains available during Redis outages.
}

func loadStatusProbes(ctx context.Context, since int64) ([]statusProbeSample, error) {
	since = max(since, time.Now().Add(-probeRetention).Unix())
	var samples []statusProbeSample
	probeHistory.Lock()
	for _, s := range probeHistory.samples {
		if s.At >= since {
			samples = append(samples, s)
		}
	}
	probeHistory.Unlock()
	if !common.RedisEnabled || common.RDB == nil {
		return samples, ctx.Err()
	}
	readCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	rows, err := common.RDB.ZRangeByScore(readCtx, probeHistoryKey, &redis.ZRangeBy{Min: strconv.FormatInt(since, 10), Max: "+inf"}).Result()
	if err != nil {
		return samples, ctx.Err()
	}
	// Merge local writes missed by Redis with other nodes' samples.
	seen := make(map[statusProbeSample]struct{}, len(samples))
	for _, s := range samples {
		seen[s] = struct{}{}
	}
	for _, row := range rows {
		var s statusProbeSample
		if common.UnmarshalJsonStr(row, &s) != nil || s.At < since {
			continue
		}
		if !s.OK {
			s.Error = "Operation failed"
		} else {
			s.Error = ""
		}
		if _, ok := seen[s]; !ok {
			samples = append(samples, s)
		}
	}
	return samples, ctx.Err()
}
