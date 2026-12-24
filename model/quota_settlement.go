package model

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/go-redis/redis/v8"
	"gorm.io/gorm"
)

// A failed COMMIT may have reached the server. Replaying the delta could
// charge twice even though both writes were part of the same transaction.
var ErrSettlementCommitUnknown = errors.New("quota settlement commit outcome unknown")

// SettlementToken identifies the token charged alongside the funding source.
// Playground requests have no token.
type SettlementToken struct {
	ID  int
	Key string
}

// QuotaGeneration belongs to the live counters, not to a request. Concurrent
// settlements share it. Expiry and rehydration from SQL start a new generation.
// HSETNX never runs on a missing hash, and metadata refreshes leave it intact.
const quotaGenerationScript = `
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then
  return ''
end
redis.call('HSETNX', KEYS[1], 'QuotaGeneration', ARGV[2])
return redis.call('HGET', KEYS[1], 'QuotaGeneration')`

const matchQuotaGeneration = `
if redis.call('HGET', KEYS[1], 'QuotaGeneration') ~= ARGV[4] then
  return -1
end
`

// A cache fill racing COMMIT may have read either side of the transaction.
// Discard only an untouched snapshot. Reservations and live deltas,
// including queued batch charges, claim a generation atomically.
func settlementCacheGenerations(walletID int, token *SettlementToken) (*string, string) {
	if !common.RedisEnabled || (walletID == 0 && token == nil) {
		return nil, ""
	}
	// Both rows may be locked until COMMIT. Bound this single Redis round trip.
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	var wallet, tokenHash *redis.Cmd
	_, err := common.RDB.Pipelined(ctx, func(pipe redis.Pipeliner) error {
		if walletID > 0 {
			wallet = pipe.Eval(ctx, quotaGenerationScript, []string{getUserCacheKey(walletID)}, "Quota", common.GetUUID())
		}
		if token != nil {
			tokenHash = pipe.Eval(ctx, quotaGenerationScript, []string{getTokenCacheKey(token.Key)}, "RemainQuota", common.GetUUID())
		}
		return nil
	})
	if err != nil {
		common.SysError(common.LogText("failed to identify quota cache generations: %s", err))
	}
	var userGeneration *string
	var tokenGeneration string
	if wallet != nil {
		if generation, err := wallet.Text(); err == nil {
			userGeneration = &generation
		}
	}
	if tokenHash != nil {
		tokenGeneration, _ = tokenHash.Text()
	}
	return userGeneration, tokenGeneration
}

// A failed callback never attempted COMMIT. Once it has succeeded, the
// transaction error alone cannot tell us whether COMMIT took effect.
func settlementTransaction(apply func(*gorm.DB) error) error {
	readyToCommit := false
	err := DB.Transaction(func(tx *gorm.DB) error {
		err := apply(tx)
		readyToCommit = err == nil
		return err
	})
	if err != nil && readyToCommit {
		return fmt.Errorf("%w: %w", ErrSettlementCommitUnknown, err)
	}
	return err
}

// SettleWalletQuota charges the full difference, including wallet arrears.
func SettleWalletQuota(userID, delta int, token *SettlementToken) error {
	_, err := SettleWalletQuotaAllocation(userID, delta, QuotaAllocation{}, token)
	return err
}

// SettleWalletQuotaAllocation applies a settlement while preserving wallet
// source buckets. A positive delta is a charge; a negative delta refunds the
// supplied allocation, or paid quota when no allocation is supplied.
func SettleWalletQuotaAllocation(
	userID int,
	delta int,
	refundAllocation QuotaAllocation,
	token *SettlementToken,
) (QuotaAllocation, error) {
	if delta == 0 {
		return QuotaAllocation{}, nil
	}
	if userID <= 0 {
		return QuotaAllocation{}, errors.New("invalid wallet settlement")
	}
	if delta < -common.MaxWalletQuota {
		return QuotaAllocation{}, ErrWalletQuotaLimitExceeded
	}
	if token != nil && (token.ID <= 0 || delta < -common.MaxQuota || delta > common.MaxQuota) {
		return QuotaAllocation{}, errors.New("invalid token settlement")
	}

	if delta < 0 {
		refundAmount := -delta
		if refundAllocation.Bonus == 0 && refundAllocation.Paid == 0 {
			refundAllocation = QuotaAllocation{Paid: refundAmount}
		}
		if refundAllocation.Bonus < 0 || refundAllocation.Paid < 0 || refundAllocation.Total() > refundAmount {
			return QuotaAllocation{}, errors.New("invalid wallet refund allocation")
		}
	}

	if common.BatchUpdateEnabled {
		var allocation QuotaAllocation
		if delta > 0 {
			cacheApplied := false
			if common.RedisEnabled {
				result, cachedAllocation, _, err := cacheReserveUserQuota(userID, int64(delta), true)
				if err == nil && result == cacheQuotaMiss {
					if _, hydrateErr := GetUserCache(userID); hydrateErr == nil {
						result, cachedAllocation, _, err = cacheReserveUserQuota(userID, int64(delta), true)
					}
				}
				if err == nil && result == cacheQuotaOK {
					allocation = cachedAllocation
					cacheApplied = true
				}
			}
			if !cacheApplied {
				var user User
				if err := DB.Select("id", "quota", "bonus_quota", "paid_quota").First(&user, userID).Error; err != nil {
					return QuotaAllocation{}, err
				}
				bonus := min(max(user.BonusQuota, 0), delta)
				allocation = QuotaAllocation{Bonus: bonus, Paid: delta - bonus}
				if common.RedisEnabled {
					if _, err := cacheApplyUserQuotaSourceDelta(
						userID,
						QuotaAllocation{Bonus: -allocation.Bonus, Paid: -allocation.Paid},
					); err != nil {
						common.SysLog("failed to sync batch settlement to user cache: " + err.Error())
					}
				}
			}
			addUserQuotaSourceRecord(userID, QuotaAllocation{Bonus: -allocation.Bonus, Paid: -allocation.Paid})
			RecordQuotaUsage(userID, allocation)
		} else {
			allocation = refundAllocation
			if err := AdjustUserQuotaAllocation(userID, allocation, false); err != nil {
				return QuotaAllocation{}, err
			}
		}
		if token != nil {
			addNewRecord(BatchUpdateTypeTokenQuota, token.ID, -delta)
			if common.RedisEnabled {
				if _, err := cacheApplyTokenQuotaDelta(token.ID, token.Key, -int64(delta)); err != nil {
					common.SysError(common.LogText("failed to sync settlement for token %d: %s", token.ID, err))
				}
			}
		}
		return allocation, nil
	}

	var applied QuotaAllocation
	var userGeneration *string
	var tokenGeneration string
	for attempt := range 2 {
		tokenWriteFailed := false
		applied = QuotaAllocation{}
		userGeneration = nil
		tokenGeneration = ""
		err := settlementTransaction(func(tx *gorm.DB) error {
			if delta > 0 {
				reserved, allocation, err := reserveUserQuotaTx(tx, userID, delta, true)
				if err != nil {
					return err
				}
				if !reserved {
					return errors.New("quota insufficient")
				}
				applied = allocation
			} else {
				applied = refundAllocation
				if err := creditUserQuotaAllocationTx(tx, userID, applied); err != nil {
					return err
				}
			}
			if token != nil {
				if err := applyTokenQuotaDelta(tx.Unscoped(), token.ID, -delta); err != nil {
					tokenWriteFailed = true
					return err
				}
			}
			userGeneration, tokenGeneration = settlementCacheGenerations(userID, token)
			return nil
		})
		if err == nil {
			break
		}
		if tokenWriteFailed && attempt == 0 && !errors.Is(err, gorm.ErrRecordNotFound) {
			time.Sleep(50 * time.Millisecond)
			continue
		}
		return QuotaAllocation{}, err
	}

	cacheAllocation := applied
	if delta > 0 {
		cacheAllocation = QuotaAllocation{Bonus: -applied.Bonus, Paid: -applied.Paid}
	}
	if common.RedisEnabled && userGeneration != nil {
		if err := common.RDB.Eval(
			context.Background(),
			settleWalletSourceCacheScript,
			[]string{getUserCacheKey(userID)},
			cacheAllocation.Total(),
			cacheAllocation.Bonus,
			cacheAllocation.Paid,
			*userGeneration,
			userID,
			userCacheSchemaVersion,
		).Err(); err != nil {
			common.SysError(common.LogText("failed to sync settlement for user %d: %s", userID, err))
		}
	}
	if token != nil && tokenGeneration != "" {
		if err := common.RDB.Eval(
			context.Background(),
			matchQuotaGeneration+tokenQuotaDeltaScript,
			[]string{getTokenCacheKey(token.Key)},
			-delta,
			token.ID,
			common.GetTimestamp(),
			tokenGeneration,
		).Err(); err != nil {
			common.SysError(common.LogText("failed to sync settlement for token %d: %s", token.ID, err))
		}
	}
	if delta > 0 {
		RecordQuotaUsage(userID, applied)
	} else {
		RecordQuotaUsage(userID, QuotaAllocation{Bonus: -applied.Bonus, Paid: -applied.Paid})
	}
	return applied, nil
}

// settleQuota applies a subscription adjustment and its token adjustment
// together. Wallet settlements use SettleWalletQuotaAllocation above.
func settleQuota(delta int64, token *SettlementToken, subscription func(*gorm.DB) (bool, error)) error {
	if subscription == nil {
		return errors.New("invalid subscription settlement")
	}
	if token != nil && (token.ID <= 0 || delta < -common.MaxQuota || delta > common.MaxQuota) {
		return errors.New("invalid token settlement")
	}
	if common.BatchUpdateEnabled {
		applyToken := false
		if err := settlementTransaction(func(tx *gorm.DB) error {
			var err error
			applyToken, err = subscription(tx)
			return err
		}); err != nil {
			return err
		}
		if applyToken && token != nil {
			addNewRecord(BatchUpdateTypeTokenQuota, token.ID, -int(delta))
			if common.RedisEnabled {
				if _, err := cacheApplyTokenQuotaDelta(token.ID, token.Key, -delta); err != nil {
					common.SysError(common.LogText("failed to sync settlement for token %d: %s", token.ID, err))
				}
			}
		}
		return nil
	}

	var tokenGeneration string
	for attempt := range 2 {
		tokenWriteFailed := false
		tokenGeneration = ""
		applyToken := false
		err := settlementTransaction(func(tx *gorm.DB) error {
			var err error
			applyToken, err = subscription(tx)
			if err != nil {
				return err
			}
			if applyToken && token != nil {
				if err := applyTokenQuotaDelta(tx.Unscoped(), token.ID, -int(delta)); err != nil {
					tokenWriteFailed = true
					return err
				}
			}
			if applyToken {
				_, tokenGeneration = settlementCacheGenerations(0, token)
			}
			return nil
		})
		if err == nil {
			break
		}
		if tokenWriteFailed && attempt == 0 && !errors.Is(err, gorm.ErrRecordNotFound) {
			time.Sleep(50 * time.Millisecond)
			continue
		}
		return err
	}

	if token != nil && tokenGeneration != "" {
		if err := common.RDB.Eval(
			context.Background(),
			matchQuotaGeneration+tokenQuotaDeltaScript,
			[]string{getTokenCacheKey(token.Key)},
			-delta,
			token.ID,
			common.GetTimestamp(),
			tokenGeneration,
		).Err(); err != nil {
			common.SysError(common.LogText("failed to sync settlement for token %d: %s", token.ID, err))
		}
	}
	return nil
}
