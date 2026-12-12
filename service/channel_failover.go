package service

import (
	"context"
	"math/rand/v2"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
)

type circuitAttemptKey struct{}
type CircuitAttempt struct {
	status     int
	retryAfter int64
}

func CircuitProbeContext(ctx context.Context) (context.Context, *CircuitAttempt) {
	attempt := &CircuitAttempt{}
	return context.WithValue(ctx, circuitAttemptKey{}, attempt), attempt
}

func (attempt *CircuitAttempt) RetryAfter() int64 { return attempt.retryAfter }

func (attempt *CircuitAttempt) Retryable(failure *types.NewAPIError) bool {
	if types.IsSkipRetryError(failure) {
		return false
	}
	if types.IsChannelError(failure) || failure.GetErrorCode() == types.ErrorCodeDoRequestFailed {
		return true
	}
	status := attempt.status
	if status == 0 && failure.GetErrorType() != types.ErrorTypeNewAPIError {
		status = failure.StatusCode
	}
	return status == 401 || status == 402 || status == 429 || status >= 500 && status < 600
}

func BeginCircuitAttempt(c *gin.Context) *CircuitAttempt {
	ctx, attempt := CircuitProbeContext(c.Request.Context())
	c.Request = c.Request.WithContext(ctx)
	return attempt
}

func parseCircuitRetryAfter(value string) int64 {
	if seconds, err := strconv.ParseInt(value, 10, 32); err == nil && seconds > 0 {
		return time.Now().Unix() + seconds
	}
	if date, err := http.ParseTime(value); err == nil {
		return date.Unix()
	}
	return 0
}

func (attempt *CircuitAttempt) Finish(channel int, name string, failure *types.NewAPIError, policy model.ChannelResilience) {
	signal := circuitSignal{Circuit: Circuit{Channel: channel, Model: name, Status: attempt.status}, Now: time.Now().Unix(), RetryAfter: attempt.retryAfter}
	if failure != nil {
		if failure.GetErrorCode() == types.ErrorCodeDoRequestFailed {
			signal.Model = ""
			signal.Status = 502
		} else if signal.Status == 0 && failure.GetErrorType() != types.ErrorTypeNewAPIError {
			signal.Status = failure.StatusCode
		}
		if signal.Status != 429 && (signal.Status < 500 || signal.Status > 599) {
			return
		}
	} else {
		signal.Status = 0
		transport := signal
		transport.Model = ""
		localCircuits.apply(transport, policy)
	}
	state, changed := localCircuits.apply(signal, policy)
	if changed && state.Phase == "open" && policy.Notify {
		notifyCircuit(state)
	}
}

func circuitExclusions(c *gin.Context, name string, states []Circuit, now int64, draw int) map[int]bool {
	excluded := map[int]bool{}
	for _, used := range c.GetStringSlice("use_channel") {
		if id, err := strconv.Atoi(used); err == nil {
			excluded[id] = true
		}
	}
	for _, state := range states {
		if state.Model != "" && state.Model != name {
			continue
		}
		if state.Phase == "recovering" {
			if now >= state.Until {
				continue
			}
			stage := max(0, now-state.At) * 3 / max(1, state.Until-state.At)
			if draw < []int{10, 30, 60}[min(stage, 2)] {
				continue
			}
		}
		excluded[state.Channel] = true
	}
	return excluded
}

func circuitFilter(c *gin.Context, name string) (dto.ChannelFilter, []Circuit) {
	states, err := ChannelCircuits(false)
	if err != nil {
		common.SysError(err.Error())
	}
	excluded := circuitExclusions(c, name, states, time.Now().Unix(), rand.IntN(100))
	return dto.ChannelFilter{Kind: dto.FilterChannelHealth, ExcludedIDs: excluded}, states
}

var retryCredits struct {
	sync.Mutex
	minute  int64
	balance int
}
var creditScript = redis.NewScript(`
local balance = tonumber(redis.call('GET',KEYS[1]) or ARGV[1]) + tonumber(ARGV[2])
if balance < 0 then return 0 end
redis.call('SET',KEYS[1],balance,'EX',120)
return 1`)

func CircuitRetryCredit(policy model.ChannelResilience, initial bool) bool {
	minute := time.Now().Unix() / 60
	delta := -100
	if initial {
		delta = policy.Budget
	}
	burst := policy.Retries * 100
	if common.RedisEnabled && common.RDB != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		defer cancel()
		result, err := creditScript.Run(ctx, common.RDB, []string{circuitPrefix + "budget:" + strconv.FormatInt(minute, 10)}, burst, delta).Int()
		return err == nil && result == 1
	}
	retryCredits.Lock()
	defer retryCredits.Unlock()
	if retryCredits.minute != minute {
		retryCredits.minute = minute
		retryCredits.balance = burst
	}
	if retryCredits.balance+delta < 0 {
		return false
	}
	retryCredits.balance += delta
	return true
}
