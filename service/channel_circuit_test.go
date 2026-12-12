package service

import (
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestChannelCircuitRecovery(t *testing.T) {
	for _, backend := range []string{"memory", "redis"} {
		t.Run(backend, func(t *testing.T) {
			previous, client := common.RedisEnabled, common.RDB
			t.Cleanup(func() { common.RedisEnabled, common.RDB = previous, client })
			common.RedisEnabled = backend == "redis"
			store := &circuitStore{records: make(map[string]circuitRecord)}
			second := store
			if common.RedisEnabled {
				server := miniredis.RunT(t)
				common.RDB = redis.NewClient(&redis.Options{Addr: server.Addr()})
				t.Cleanup(func() { require.NoError(t, common.RDB.Close()) })
				second = &circuitStore{}
			}
			snapshot, err := model.BuildRequestPolicy(map[string]string{"CircuitEnabled": "true"})
			require.NoError(t, err)
			policy := snapshot.Resilience
			failure := circuitSignal{Circuit: Circuit{Channel: 7, Model: "alpha", Status: 503}, Now: 100}
			for range 2 {
				state, ok := store.apply(failure, policy)
				require.True(t, ok)
				assert.Empty(t, state.Phase)
			}
			opened, ok := second.apply(failure, policy)
			require.True(t, ok)
			require.Equal(t, "open", opened.Phase)
			assert.Equal(t, int64(160), opened.Until)
			claim := circuitSignal{Circuit: opened, Expected: &opened, Now: 160, Action: "probe"}
			lease, ok := store.apply(claim, policy)
			require.True(t, ok)
			_, ok = second.apply(claim, policy)
			assert.False(t, ok)
			retry, ok := store.apply(circuitSignal{Circuit: lease, Expected: &lease, Now: 161, Action: "failed"}, policy)
			require.True(t, ok)
			assert.Equal(t, int64(281), retry.Until)
			for range 2 {
				lease, ok = second.apply(circuitSignal{Circuit: retry, Expected: &retry, Now: retry.Until, Action: "probe"}, policy)
				require.True(t, ok)
				retry, ok = store.apply(circuitSignal{Circuit: lease, Expected: &lease, Now: lease.At + 1, Action: "passed"}, policy)
				require.True(t, ok)
			}
			require.Equal(t, "recovering", retry.Phase)
			ctx := &gin.Context{}
			AppendUsedChannel(ctx, 9)
			assert.Equal(t, map[int]bool{7: true, 9: true}, circuitExclusions(ctx, "alpha", []Circuit{retry}, retry.At, 10))
			assert.Equal(t, map[int]bool{9: true}, circuitExclusions(ctx, "alpha", []Circuit{retry}, retry.At+60, 10))
			assert.Equal(t, map[int]bool{9: true}, circuitExclusions(ctx, "beta", []Circuit{retry}, retry.At, 90))
			closed, ok := second.apply(circuitSignal{Circuit: retry, Expected: &retry, Now: retry.Until, Action: "clear"}, policy)
			require.True(t, ok)
			assert.Equal(t, "closed", closed.Phase)
			if common.RedisEnabled {
				states, err := ChannelCircuits(false)
				require.NoError(t, err)
				assert.Empty(t, states)
			}
		})
	}
}

func TestChannelCircuitWindow(t *testing.T) {
	snapshot, err := model.BuildRequestPolicy(map[string]string{"CircuitSamples": "4", "CircuitRate": "50"})
	require.NoError(t, err)
	var record circuitRecord
	for index, status := range []int{503, 503, 200, 503, 200, 503} {
		if status == 200 {
			status = 0
		}
		require.True(t, record.advance(circuitSignal{Circuit: Circuit{Channel: 1, Status: status}, Now: []int64{1, 2, 100, 101, 102, 103}[index]}, snapshot.Resilience))
		if index < 5 {
			require.Empty(t, record.Phase)
		}
	}
	assert.Equal(t, "open", record.Phase)
	var limited circuitRecord
	limited.advance(circuitSignal{Circuit: Circuit{Channel: 1, Status: 429}, Now: 100, RetryAfter: 1000}, snapshot.Resilience)
	assert.Equal(t, int64(1000), limited.Until)
	_, err = model.BuildRequestPolicy(map[string]string{"CircuitCooldown": "60", "CircuitMaxCooldown": "30"})
	require.Error(t, err)
}
