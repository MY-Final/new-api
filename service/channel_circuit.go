package service

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/go-redis/redis/v8"
)

const circuitPrefix = "new-api:{channel-circuit}:"

type Circuit struct {
	Channel int    `json:"channel"`
	Model   string `json:"model"`
	Status  int    `json:"status"`
	Phase   string `json:"phase"`
	At      int64  `json:"at"`
	Until   int64  `json:"until"`
	Delay   int    `json:"delay"`
	Passed  int    `json:"passed"`
}

func (state Circuit) key() string { return fmt.Sprintf("%d:%s", state.Channel, state.Model) }

type circuitBucket struct {
	Second        int64
	Total, Failed int
}
type circuitRecord struct {
	Circuit
	Buckets     []circuitBucket
	Consecutive int
	Updated     int64
}

type circuitSignal struct {
	Circuit
	Now        int64
	Expected   *Circuit
	Action     string
	RetryAfter int64
}

func (record *circuitRecord) advance(signal circuitSignal, policy model.ChannelResilience) bool {
	now := signal.Now
	if signal.Expected != nil && record.Circuit != *signal.Expected {
		return false
	}
	switch signal.Action {
	case "probe":
		if record.Phase != "open" && record.Phase != "probing" {
			return false
		}
		record.Phase = "probing"
		record.Until = now + 90
	case "passed":
		record.Passed++
		if record.Passed < policy.Successes {
			record.Phase = "open"
			record.Until = now + 3
		} else {
			record.Phase = "recovering"
			record.Until = now + int64(policy.Ramp)
		}
	case "clear":
		record.Phase = "closed"
		record.Until = 0
	case "failed":
		record.trip(signal, policy)
	default:
		if record.Phase == "open" || record.Phase == "probing" {
			return false
		}
		if record.Phase == "recovering" {
			if signal.Status == 0 {
				return false
			}
			record.trip(signal, policy)
			break
		}
		cutoff := now - int64(policy.Window)
		if record.Updated <= cutoff {
			record.Consecutive = 0
		}
		record.Updated = now
		buckets := record.Buckets
		for len(buckets) > 0 && buckets[0].Second <= cutoff {
			buckets = buckets[1:]
		}
		if len(buckets) == 0 || buckets[len(buckets)-1].Second != now {
			buckets = append(buckets, circuitBucket{Second: now})
		}
		record.Buckets = buckets
		current := &buckets[len(buckets)-1]
		current.Total++
		if signal.Status == 0 {
			record.Consecutive = 0
			return true
		}
		current.Failed++
		record.Consecutive++
		total, failed := 0, 0
		for _, bucket := range buckets {
			total += bucket.Total
			failed += bucket.Failed
		}
		if signal.Status != 429 && record.Consecutive < policy.Failures && (total < policy.Samples || failed*100 < total*policy.Rate) {
			return true
		}
		record.trip(signal, policy)
	}
	record.At = now
	record.Updated = now
	return true
}

func (record *circuitRecord) trip(signal circuitSignal, policy model.ChannelResilience) {
	delay := min(policy.MaxCooldown, max(policy.Cooldown, record.Delay*2))
	*record = circuitRecord{Circuit: signal.Circuit}
	record.Phase = "open"
	record.Passed = 0
	record.Delay = delay
	record.Until = max(signal.Now+int64(delay), signal.RetryAfter)
}

type circuitStore struct {
	sync.Mutex
	records   map[string]circuitRecord
	events    []Circuit
	lastSweep int64
}

var localCircuits = circuitStore{records: make(map[string]circuitRecord)}

func (store *circuitStore) apply(signal circuitSignal, policy model.ChannelResilience) (Circuit, bool) {
	key := signal.key()
	if common.RedisEnabled && common.RDB != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		defer cancel()
		redisKey := circuitPrefix + "state:" + key
		for range 6 {
			var next circuitRecord
			changed := false
			err := common.RDB.Watch(ctx, func(tx *redis.Tx) error {
				raw, err := tx.Get(ctx, redisKey).Bytes()
				if err != nil && !errors.Is(err, redis.Nil) {
					return err
				}
				if len(raw) > 0 {
					if err := common.Unmarshal(raw, &next); err != nil {
						return err
					}
				}
				if !next.advance(signal, policy) {
					return nil
				}
				changed = true
				encoded, err := common.Marshal(next)
				if err != nil {
					return err
				}
				event, err := common.Marshal(next.Circuit)
				if err != nil {
					return err
				}
				_, err = tx.TxPipelined(ctx, func(pipe redis.Pipeliner) error {
					ttl := time.Duration(policy.Window) * time.Second
					if next.Phase != "" {
						ttl = 0
					}
					if next.Phase == "closed" {
						pipe.Del(ctx, redisKey)
						pipe.HDel(ctx, circuitPrefix+"active", key)
					} else {
						pipe.Set(ctx, redisKey, encoded, ttl)
						if next.Phase != "" {
							pipe.HSet(ctx, circuitPrefix+"active", key, event)
						}
					}
					if next.Phase != "" {
						pipe.LPush(ctx, circuitPrefix+"events", event)
						pipe.LTrim(ctx, circuitPrefix+"events", 0, 99)
					}
					return nil
				})
				return err
			}, redisKey)
			if errors.Is(err, redis.TxFailedErr) {
				continue
			}
			if err != nil {
				common.SysError(fmt.Sprintf("channel circuit write: %v", err))
				return Circuit{}, false
			}
			return next.Circuit, changed
		}
		return Circuit{}, false
	}
	store.Lock()
	defer store.Unlock()
	if signal.Now-store.lastSweep >= 60 {
		maps.DeleteFunc(store.records, func(_ string, value circuitRecord) bool {
			return value.Phase == "" && value.Updated <= signal.Now-int64(policy.Window)
		})
		store.lastSweep = signal.Now
	}
	next := store.records[key]
	if !next.advance(signal, policy) {
		return Circuit{}, false
	}
	if next.Phase == "closed" {
		delete(store.records, key)
	} else {
		store.records[key] = next
	}
	if next.Phase != "" {
		store.events = append([]Circuit{next.Circuit}, store.events[:min(99, len(store.events))]...)
	}
	return next.Circuit, true
}

func ChannelCircuits(history bool) ([]Circuit, error) {
	result := []Circuit{}
	if common.RedisEnabled && common.RDB != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		defer cancel()
		var rows []string
		var err error
		if history {
			rows, err = common.RDB.LRange(ctx, circuitPrefix+"events", 0, 99).Result()
		} else {
			rows, err = common.RDB.HVals(ctx, circuitPrefix+"active").Result()
		}
		if err != nil {
			return nil, err
		}
		for _, raw := range rows {
			var state Circuit
			if err := common.UnmarshalJsonStr(raw, &state); err != nil {
				return nil, err
			}
			result = append(result, state)
		}
		return result, nil
	}
	localCircuits.Lock()
	defer localCircuits.Unlock()
	if history {
		return slices.Clone(localCircuits.events), nil
	}
	for _, record := range localCircuits.records {
		if record.Phase != "" {
			result = append(result, record.Circuit)
		}
	}
	return result, nil
}
