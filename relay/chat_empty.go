package relay

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/MoeForge/moego/ojson"
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"github.com/samber/hot"
)

const (
	emptyChatThreshold = 3
	emptyChatCooldown  = 5 * time.Minute
)

type emptyChatState struct {
	count   int
	expires time.Time
}

var emptyChatMu sync.Mutex
var emptyChatCache = hot.NewHotCache[string, emptyChatState](hot.LRU, 4096).WithTTL(emptyChatCooldown).Build()

var emptyChatScript = redis.NewScript(`
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count >= tonumber(ARGV[2]) then
    return redis.call('PTTL', KEYS[1])
end
if ARGV[1] == 'empty' then
    redis.call('SET', KEYS[1], count + 1, 'PX', ARGV[3])
elseif ARGV[1] == 'reset' and count > 0 then
    redis.call('DEL', KEYS[1])
end
return 0
`)

func emptyChatKey(info *relaycommon.RelayInfo, body []byte) string {
	if info.RelayMode != relayconstant.RelayModeChatCompletions || info.UserId <= 0 || info.ChannelId <= 0 {
		return ""
	}
	digest := sha256.New()
	fmt.Fprintf(digest, "%d:%d:%s\x00", info.UserId, info.ChannelId, info.OriginModelName)
	ojson.GetBytesNoCopy(body, "@this").ForEach(func(key, value ojson.Result) bool {
		if key.String() != "stream" && key.String() != "stream_options" {
			digest.Write(common.StringToByteSlice(key.Raw))
			digest.Write(common.StringToByteSlice(value.Raw))
			digest.Write([]byte{0})
		}
		return true
	})
	return fmt.Sprintf("relay:empty-chat:%x", digest.Sum(nil))
}

func updateEmptyChat(key, action string) time.Duration {
	if key == "" {
		return 0
	}
	if common.RedisEnabled && common.RDB != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
		defer cancel()
		millis, err := emptyChatScript.Run(ctx, common.RDB, []string{key}, action, emptyChatThreshold, emptyChatCooldown.Milliseconds()).Int64()
		if err == nil {
			return time.Duration(millis) * time.Millisecond
		}
	}
	emptyChatMu.Lock()
	defer emptyChatMu.Unlock()
	now := time.Now()
	state, _ := emptyChatCache.MustGet(key)
	if !now.Before(state.expires) {
		state = emptyChatState{}
	}
	if state.count >= emptyChatThreshold {
		return state.expires.Sub(now)
	}
	switch action {
	case "empty":
		state.count++
		state.expires = now.Add(emptyChatCooldown)
		emptyChatCache.Set(key, state)
	case "reset":
		emptyChatCache.Delete(key)
	}
	return 0
}

func checkEmptyChatCooldown(ctx *gin.Context, key string) *types.NewAPIError {
	remaining := updateEmptyChat(key, "check")
	if remaining <= 0 {
		return nil
	}
	seconds := int64((remaining + time.Second - 1) / time.Second)
	ctx.Header("Retry-After", strconv.FormatInt(seconds, 10))
	message := i18n.T(ctx, i18n.MsgEmptyChatCooldown, map[string]any{"Seconds": seconds})
	return types.NewErrorWithStatusCode(errors.New(message), types.ErrorCodeRateLimitExceeded, http.StatusTooManyRequests, types.ErrOptionWithSkipRetry(), types.ErrOptionWithNoRecordErrorLog())
}
