package service

import (
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
)

var personalRPM common.InMemoryRateLimiter
var personalRPMScript = redis.NewScript(`
local now = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - 60000)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('EXPIRE', KEYS[1], 61)
return 1`)

func CheckGroupRPM(c *gin.Context, info *relaycommon.RelayInfo) *types.NewAPIError {
	limit := info.UserSetting.GroupLimits[info.UsingGroup].RPM
	if limit <= 0 {
		return nil
	}
	key := fmt.Sprintf("personalRPM:%d:%s", info.UserId, info.UsingGroup)
	if c.GetBool(key) {
		return nil
	}
	var allowed bool
	if common.RedisEnabled {
		count, err := personalRPMScript.Run(c.Request.Context(), common.RDB, []string{key}, time.Now().UnixMilli(), limit, common.GetUUID()).Int()
		if err != nil {
			return types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
		}
		allowed = count == 1
	} else {
		personalRPM.Init(time.Minute)
		allowed = personalRPM.Request(key, limit, 60)
	}
	if !allowed {
		return limitExceeded("Group RPM limit reached")
	}
	c.Set(key, true)
	return nil
}

func limitExceeded(message string) *types.NewAPIError {
	return types.NewErrorWithStatusCode(errors.New(message), types.ErrorCodeRateLimitExceeded, http.StatusTooManyRequests, types.ErrOptionWithSkipRetry())
}

func exceedsBudget(limit, used, estimate int) bool {
	return limit > 0 && (used >= limit || estimate > limit-used)
}

func CheckSpendingLimits(info *relaycommon.RelayInfo, estimate int) *types.NewAPIError {
	daily := info.UserSetting.GroupLimits[info.UsingGroup].DailyQuota
	limits := info.UserSetting.TokenBudgets[info.TokenId]
	now := time.Now()
	if daily > 0 {
		used, err := model.GroupDailySpend(info.UserId, info.UsingGroup, now)
		if err != nil {
			return types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
		}
		if exceedsBudget(daily, used, estimate) {
			return limitExceeded("Daily group spending limit reached")
		}
	}
	if limits == (dto.SpendWindows{}) {
		return nil
	}
	usage, err := model.TokenWindowUsage(info.UserId, []int{info.TokenId}, now)
	if err != nil {
		return types.NewError(err, types.ErrorCodeQueryDataError, types.ErrOptionWithSkipRetry())
	}
	used := usage[info.TokenId]
	if exceedsBudget(limits.FiveHours, used.FiveHours, estimate) {
		return limitExceeded("API key spending limit reached (5h)")
	}
	if exceedsBudget(limits.Day, used.Day, estimate) {
		return limitExceeded("API key spending limit reached (24h)")
	}
	if exceedsBudget(limits.Week, used.Week, estimate) {
		return limitExceeded("API key spending limit reached (7d)")
	}
	return nil
}
