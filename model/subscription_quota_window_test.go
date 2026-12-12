package model

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func seedQuotaWindowSubscription(t *testing.T, plan *SubscriptionPlan) (*User, *UserSubscription) {
	t.Helper()
	truncateTables(t)
	user := &User{
		Username: fmt.Sprintf("window-user-%d", plan.Id),
		Password: "unused-password-hash",
		Role:     common.RoleCommonUser,
		Status:   common.UserStatusEnabled,
		Group:    "default",
	}
	require.NoError(t, DB.Create(user).Error)
	require.NoError(t, DB.Create(plan).Error)
	require.NoError(t, ReplaceSubscriptionPlanQuotaWindowsTx(DB, plan.Id, plan.QuotaWindows))
	if len(plan.RouteGroups) == 0 {
		routeGroup := plan.UpgradeGroup
		if routeGroup == "" {
			routeGroup = "default"
		}
		plan.RouteGroups = []string{routeGroup}
	}
	require.NoError(t, ReplaceSubscriptionPlanRouteGroupsWithCostRatiosTx(DB, plan.Id, plan.RouteGroups, plan.RouteGroupRatios, plan.RouteGroupCostRatios))
	InvalidateSubscriptionPlanCache(plan.Id)

	mutation, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, plan, "test")
	require.NoError(t, err)
	require.NotNil(t, mutation.Subscription)
	return user, mutation.Subscription
}

func quotaWindowUsage(t *testing.T, subscriptionID int) map[int64]SubscriptionQuotaWindowUsage {
	t.Helper()
	var subscription UserSubscription
	subscription.Id = subscriptionID
	require.NoError(t, PopulateSubscriptionQuotaWindowUsage(&subscription, GetDBTimestamp()))
	result := make(map[int64]SubscriptionQuotaWindowUsage, len(subscription.QuotaWindows))
	for _, window := range subscription.QuotaWindows {
		result[window.WindowSeconds] = window
	}
	return result
}

func quotaWindowTotalUsed(t *testing.T, subscriptionID int) map[int64]int64 {
	t.Helper()
	result := make(map[int64]int64)
	for windowSeconds, window := range quotaWindowUsage(t, subscriptionID) {
		result[windowSeconds] = window.Used + window.Reserved
	}
	return result
}

func quotaWindowSettled(t *testing.T, subscriptionID int) map[int64]int64 {
	t.Helper()
	result := make(map[int64]int64)
	for windowSeconds, window := range quotaWindowUsage(t, subscriptionID) {
		result[windowSeconds] = window.Used
	}
	return result
}

func TestSubscriptionQuotaWindowsShareUsageAndSettlement(t *testing.T) {
	plan := &SubscriptionPlan{
		Id:             11001,
		Title:          "Rolling",
		Currency:       "CNY",
		DurationUnit:   SubscriptionDurationDay,
		DurationValue:  1,
		UpgradeGroup:   "vip",
		MaxConcurrency: 3,
		Enabled:        true,
		RouteGroups:    []string{"vip"},
		RouteGroupRatios: map[string]float64{
			"vip": 1.5,
		},
		RouteGroupCostRatios: map[string]float64{
			"vip": 0.11,
		},
		QuotaWindows: []SubscriptionQuotaWindow{
			{WindowSeconds: 5 * 60 * 60, QuotaLimit: 300},
			{WindowSeconds: 7 * 24 * 60 * 60, QuotaLimit: 500},
			{WindowSeconds: 30 * 24 * 60 * 60, QuotaLimit: 700},
		},
	}
	_, subscription := seedQuotaWindowSubscription(t, plan)
	assert.Equal(t, 3, subscription.MaxConcurrency)
	assert.Equal(t, map[string]float64{"vip": 1.5}, subscription.RouteGroupRatios)
	assert.Equal(t, map[string]float64{"vip": 0.11}, subscription.RouteGroupCostRatios)
	require.NoError(t, SyncPlanRouteGroupCostRatiosTx(DB, plan.Id, map[string]float64{"vip": 0.09}))
	synced := UserSubscription{Id: subscription.Id}
	require.NoError(t, HydrateUserSubscriptionRouteGroups(&synced))
	assert.Equal(t, map[string]float64{"vip": 0.09}, synced.RouteGroupCostRatios)

	snapshot, err := LoadUserSubscriptionQuotaWindowsTx(DB, subscription.Id)
	require.NoError(t, err)
	require.Len(t, snapshot, 3)
	assert.EqualValues(t, 300, snapshot[0].QuotaLimit)

	preConsume, err := PreConsumeUserSubscription("rolling-request-1", subscription.UserId, "deepseek-chat", 0, "vip", 100)
	require.NoError(t, err)
	assert.EqualValues(t, 100, preConsume.AmountUsedAfter)
	assert.Equal(t, map[int64]int64{
		5 * 60 * 60:       100,
		7 * 24 * 60 * 60:  100,
		30 * 24 * 60 * 60: 100,
	}, quotaWindowTotalUsed(t, subscription.Id))
	assert.Equal(t, map[int64]int64{
		5 * 60 * 60:       0,
		7 * 24 * 60 * 60:  0,
		30 * 24 * 60 * 60: 0,
	}, quotaWindowSettled(t, subscription.Id))
	var reservedSubscription UserSubscription
	require.NoError(t, DB.Where("id = ?", subscription.Id).First(&reservedSubscription).Error)
	require.NoError(t, PopulateUserSubscriptionUsageForResponse(&reservedSubscription, GetDBTimestamp()))
	assert.EqualValues(t, 100, reservedSubscription.AmountReserved)
	assert.EqualValues(t, 100, reservedSubscription.AmountUsedWithReserved)
	assert.Zero(t, reservedSubscription.AmountUsed)

	require.NoError(t, AdjustSubscriptionUsage("rolling-request-1", 25))
	assert.Equal(t, map[int64]int64{
		5 * 60 * 60:       125,
		7 * 24 * 60 * 60:  125,
		30 * 24 * 60 * 60: 125,
	}, quotaWindowTotalUsed(t, subscription.Id))

	require.NoError(t, RefundSubscriptionPreConsume("rolling-request-1"))
	assert.Equal(t, map[int64]int64{
		5 * 60 * 60:       0,
		7 * 24 * 60 * 60:  0,
		30 * 24 * 60 * 60: 0,
	}, quotaWindowTotalUsed(t, subscription.Id))

	_, err = PreConsumeUserSubscription("rolling-request-2", subscription.UserId, "deepseek-chat", 0, "vip", 80)
	require.NoError(t, err)
	require.NoError(t, AdjustSubscriptionUsage("rolling-request-2", -20))
	require.NoError(t, FinalizeSubscriptionUsage("rolling-request-2"))

	var record SubscriptionPreConsumeRecord
	require.NoError(t, DB.Where("request_id = ?", "rolling-request-2").First(&record).Error)
	assert.EqualValues(t, 60, record.UsageQuota)
	assert.NotZero(t, record.FinalizedAt)
	assert.Equal(t, map[int64]int64{
		5 * 60 * 60:       60,
		7 * 24 * 60 * 60:  60,
		30 * 24 * 60 * 60: 60,
	}, quotaWindowSettled(t, subscription.Id))
	var settledSubscription UserSubscription
	require.NoError(t, DB.Where("id = ?", subscription.Id).First(&settledSubscription).Error)
	require.NoError(t, PopulateUserSubscriptionUsageForResponse(&settledSubscription, GetDBTimestamp()))
	assert.Zero(t, settledSubscription.AmountReserved)
	assert.EqualValues(t, 60, settledSubscription.AmountUsed)

	// Editing a plan must not rewrite an already purchased snapshot.
	require.NoError(t, ReplaceSubscriptionPlanQuotaWindowsTx(DB, plan.Id, []SubscriptionQuotaWindow{
		{WindowSeconds: 60, QuotaLimit: 1},
	}))
	require.NoError(t, ReplaceSubscriptionPlanRouteGroupsWithRatiosTx(DB, plan.Id, []string{"other-route"}, map[string]float64{
		"other-route": 3,
	}))
	snapshot, err = LoadUserSubscriptionQuotaWindowsTx(DB, subscription.Id)
	require.NoError(t, err)
	assert.Len(t, snapshot, 3)
	routeGroups, err := LoadUserSubscriptionRouteGroupsTx(DB, subscription.Id)
	require.NoError(t, err)
	assert.Equal(t, []string{"vip"}, routeGroups)
	routeGroupRatios, err := LoadUserSubscriptionRouteGroupRatiosTx(DB, subscription.Id)
	require.NoError(t, err)
	assert.Equal(t, map[string]float64{"vip": 1.5}, routeGroupRatios)
}

func TestSubscriptionConsumesOnlyThroughSnapshottedRouteGroups(t *testing.T) {
	plan := &SubscriptionPlan{
		Id:             11011,
		Title:          "DeepSeek day pass",
		Currency:       "CNY",
		DurationUnit:   SubscriptionDurationDay,
		DurationValue:  1,
		UpgradeGroup:   "deepseek-day",
		RouteGroups:    []string{"deepseek-a", "deepseek-b"},
		MaxConcurrency: 2,
		Enabled:        true,
	}
	_, subscription := seedQuotaWindowSubscription(t, plan)

	_, err := PreConsumeUserSubscription("qualification-only", subscription.UserId, "deepseek-chat", 0, "deepseek-day", 1)
	require.Error(t, err)

	for index, group := range []string{"deepseek-a", "deepseek-b"} {
		requestId := fmt.Sprintf("allowed-route-%d", index)
		result, err := PreConsumeUserSubscription(requestId, subscription.UserId, "deepseek-chat", 0, group, 1)
		require.NoError(t, err)
		assert.Equal(t, subscription.Id, result.UserSubscriptionId)
	}

	_, err = PreConsumeUserSubscription("unlisted-route", subscription.UserId, "deepseek-chat", 0, "default", 1)
	require.Error(t, err)
}

func TestNormalizeSubscriptionRouteGroupsTrimsDeduplicatesAndRejectsAuto(t *testing.T) {
	groups, err := NormalizeSubscriptionRouteGroups([]string{" deepseek-a ", "deepseek-b", "deepseek-a"})
	require.NoError(t, err)
	assert.Equal(t, []string{"deepseek-a", "deepseek-b"}, groups)

	_, err = NormalizeSubscriptionRouteGroups([]string{"auto"})
	require.Error(t, err)

	ratios, err := NormalizeSubscriptionRouteGroupRatios(
		[]string{"deepseek-a", "deepseek-b"},
		map[string]float64{"deepseek-a": 1.5},
	)
	require.NoError(t, err)
	assert.Equal(t, map[string]float64{"deepseek-a": 1.5, "deepseek-b": 0}, ratios)

	_, err = NormalizeSubscriptionRouteGroupRatios(
		[]string{"deepseek-a"},
		map[string]float64{"deepseek-a": -0.1},
	)
	require.Error(t, err)

	costRatios, err := NormalizeSubscriptionRouteGroupCostRatios(
		[]string{"deepseek-a", "deepseek-b"},
		map[string]float64{"deepseek-a": 0.12},
	)
	require.NoError(t, err)
	assert.Equal(t, map[string]float64{"deepseek-a": 0.12, "deepseek-b": 0}, costRatios)

	_, err = NormalizeSubscriptionRouteGroupCostRatios(
		[]string{"deepseek-a"},
		map[string]float64{"deepseek-b": 0.12},
	)
	require.Error(t, err)

	_, err = NormalizeSubscriptionRouteGroupCostRatios(
		[]string{"deepseek-a"},
		map[string]float64{"deepseek-a": -0.1},
	)
	require.Error(t, err)
}

func TestSubscriptionPlanEnabledDefaultsAndPreservesExplicitFalse(t *testing.T) {
	truncateTables(t)

	var defaulted SubscriptionPlan
	require.NoError(t, common.UnmarshalJsonStr(`{"title":"Default enabled"}`, &defaulted))
	require.NoError(t, DB.Create(&defaulted).Error)

	var storedDefault SubscriptionPlan
	require.NoError(t, DB.First(&storedDefault, defaulted.Id).Error)
	assert.True(t, storedDefault.Enabled)

	var disabled SubscriptionPlan
	require.NoError(t, common.UnmarshalJsonStr(`{"title":"Explicitly disabled","enabled":false}`, &disabled))
	require.NoError(t, DB.Create(&disabled).Error)

	var storedDisabled SubscriptionPlan
	require.NoError(t, DB.First(&storedDisabled, disabled.Id).Error)
	assert.False(t, storedDisabled.Enabled)
}

func TestSubscriptionPurchaseRejectsPlanWithoutRouteGroups(t *testing.T) {
	truncateTables(t)
	user := User{
		Username: "missing-route-group-user",
		Password: "unused-password-hash",
		Role:     common.RoleCommonUser,
		Status:   common.UserStatusEnabled,
		Group:    "default",
	}
	require.NoError(t, DB.Create(&user).Error)
	plan := &SubscriptionPlan{
		Title:         "Missing route groups",
		Currency:      "CNY",
		DurationUnit:  SubscriptionDurationDay,
		DurationValue: 1,
		Enabled:       true,
	}
	require.NoError(t, DB.Create(plan).Error)

	_, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, plan, "test")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "At least one subscription route group is required")

	var count int64
	require.NoError(t, DB.Model(&UserSubscription{}).Where("user_id = ?", user.Id).Count(&count).Error)
	assert.Zero(t, count)
}

func TestSubscriptionQuotaWindowRejectsAndExpiresOldUsage(t *testing.T) {
	now := GetDBTimestamp()
	plan := &SubscriptionPlan{
		Id:            11002,
		Title:         "Window rejection",
		DurationUnit:  SubscriptionDurationDay,
		DurationValue: 1,
		UpgradeGroup:  "vip",
		Enabled:       true,
		QuotaWindows: []SubscriptionQuotaWindow{
			{WindowSeconds: 5 * 60 * 60, QuotaLimit: 200},
			{WindowSeconds: 7 * 24 * 60 * 60, QuotaLimit: 2000},
			{WindowSeconds: 30 * 24 * 60 * 60, QuotaLimit: 4000},
		},
	}
	_, subscription := seedQuotaWindowSubscription(t, plan)

	oldRecord := SubscriptionPreConsumeRecord{
		RequestId:          "old-window-request",
		UserId:             subscription.UserId,
		UserSubscriptionId: subscription.Id,
		PreConsumed:        900,
		UsageQuota:         900,
		Status:             "consumed",
		FinalizedAt:        now - 6*60*60,
	}
	require.NoError(t, DB.Create(&oldRecord).Error)
	require.NoError(t, DB.Model(&SubscriptionPreConsumeRecord{}).Where("id = ?", oldRecord.Id).
		Updates(map[string]any{"created_at": now - 6*60*60}).Error)
	_, err := PreConsumeUserSubscription("current-window-request", subscription.UserId, "deepseek-chat", 0, "vip", 100)
	require.NoError(t, err)

	assert.Equal(t, map[int64]int64{
		5 * 60 * 60:       100,
		7 * 24 * 60 * 60:  1000,
		30 * 24 * 60 * 60: 1000,
	}, quotaWindowTotalUsed(t, subscription.Id))
	assert.Equal(t, map[int64]int64{
		5 * 60 * 60:       0,
		7 * 24 * 60 * 60:  900,
		30 * 24 * 60 * 60: 900,
	}, quotaWindowSettled(t, subscription.Id))

	_, err = PreConsumeUserSubscription("blocked-window-request", subscription.UserId, "deepseek-chat", 0, "vip", 101)
	require.Error(t, err)
	var windowErr *SubscriptionWindowLimitError
	require.ErrorAs(t, err, &windowErr)
	assert.EqualValues(t, 5*60*60, windowErr.WindowSeconds)
	assert.GreaterOrEqual(t, windowErr.RetryAfter, int64(1))

	var blockedCount int64
	require.NoError(t, DB.Model(&SubscriptionPreConsumeRecord{}).
		Where("request_id = ?", "blocked-window-request").Count(&blockedCount).Error)
	assert.Zero(t, blockedCount)
}

func TestSubscriptionWindowRetryUsesSlowestRecoverableWindow(t *testing.T) {
	t.Run("returns the last window recovery", func(t *testing.T) {
		now := GetDBTimestamp()
		plan := &SubscriptionPlan{
			Id:            11009,
			Title:         "Fastest recovery",
			DurationUnit:  SubscriptionDurationDay,
			DurationValue: 1,
			Enabled:       true,
			QuotaWindows: []SubscriptionQuotaWindow{
				{WindowSeconds: 5 * 60 * 60, QuotaLimit: 100, SortOrder: 0},
				{WindowSeconds: 7 * 24 * 60 * 60, QuotaLimit: 1000, SortOrder: 1},
			},
		}
		_, subscription := seedQuotaWindowSubscription(t, plan)
		rows := []SubscriptionPreConsumeRecord{
			{
				RequestId:          "short-window-used",
				UserId:             subscription.UserId,
				UserSubscriptionId: subscription.Id,
				PreConsumed:        100,
				UsageQuota:         100,
				Status:             "consumed",
			},
			{
				RequestId:          "long-window-used",
				UserId:             subscription.UserId,
				UserSubscriptionId: subscription.Id,
				PreConsumed:        1000,
				UsageQuota:         1000,
				Status:             "consumed",
			},
		}
		require.NoError(t, DB.Create(&rows).Error)
		require.NoError(t, DB.Model(&SubscriptionPreConsumeRecord{}).Where("id = ?", rows[0].Id).
			Update("created_at", now-60*60).Error)
		require.NoError(t, DB.Model(&SubscriptionPreConsumeRecord{}).Where("id = ?", rows[1].Id).
			Update("created_at", now-(7*24*60*60)+60*60).Error)

		_, err := PreConsumeUserSubscription("fastest-window-request", subscription.UserId, "deepseek-chat", 0, "default", 1)
		require.Error(t, err)
		var windowErr *SubscriptionWindowLimitError
		require.ErrorAs(t, err, &windowErr)
		assert.EqualValues(t, 5*60*60, windowErr.WindowSeconds)
		assert.InDelta(t, 4*60*60, windowErr.RetryAfter, 2)
	})

	t.Run("waits for enough usage to leave the window", func(t *testing.T) {
		now := GetDBTimestamp()
		plan := &SubscriptionPlan{
			Id:            11010,
			Title:         "Partial release",
			DurationUnit:  SubscriptionDurationDay,
			DurationValue: 1,
			Enabled:       true,
			QuotaWindows: []SubscriptionQuotaWindow{
				{WindowSeconds: 60 * 60, QuotaLimit: 100},
			},
		}
		_, subscription := seedQuotaWindowSubscription(t, plan)
		rows := []SubscriptionPreConsumeRecord{
			{
				RequestId:          "partial-release-first",
				UserId:             subscription.UserId,
				UserSubscriptionId: subscription.Id,
				PreConsumed:        30,
				UsageQuota:         30,
				Status:             "consumed",
			},
			{
				RequestId:          "partial-release-second",
				UserId:             subscription.UserId,
				UserSubscriptionId: subscription.Id,
				PreConsumed:        90,
				UsageQuota:         90,
				Status:             "consumed",
			},
		}
		require.NoError(t, DB.Create(&rows).Error)
		require.NoError(t, DB.Model(&SubscriptionPreConsumeRecord{}).Where("id = ?", rows[0].Id).
			Update("created_at", now-3000).Error)
		require.NoError(t, DB.Model(&SubscriptionPreConsumeRecord{}).Where("id = ?", rows[1].Id).
			Update("created_at", now-1000).Error)

		_, err := PreConsumeUserSubscription("partial-release-request", subscription.UserId, "deepseek-chat", 0, "default", 20)
		require.Error(t, err)
		var windowErr *SubscriptionWindowLimitError
		require.ErrorAs(t, err, &windowErr)
		assert.InDelta(t, 2600, windowErr.RetryAfter, 2)
	})
}

func TestLegacySubscriptionResetUsesPostResetUsage(t *testing.T) {
	now := time.Now()
	plan := &SubscriptionPlan{
		Id:               11003,
		Title:            "Legacy reset",
		DurationUnit:     SubscriptionDurationMonth,
		DurationValue:    1,
		TotalAmount:      100,
		QuotaResetPeriod: SubscriptionResetDaily,
		Enabled:          true,
	}
	user, subscription := seedQuotaWindowSubscription(t, plan)
	require.NoError(t, DB.Model(&UserSubscription{}).Where("id = ?", subscription.Id).Updates(map[string]any{
		"amount_used":     90,
		"start_time":      now.Add(-48 * time.Hour).Unix(),
		"last_reset_time": now.Add(-48 * time.Hour).Unix(),
		"next_reset_time": now.Add(-time.Hour).Unix(),
	}).Error)

	result, err := PreConsumeUserSubscription("legacy-reset-request", user.Id, "deepseek-chat", 0, "default", 60)
	require.NoError(t, err)
	assert.Zero(t, result.AmountUsedBefore)
	assert.EqualValues(t, 60, result.AmountUsedAfter)
}

func TestPaidUnlimitedSubscriptionAllowsUseAndRenewal(t *testing.T) {
	plan := &SubscriptionPlan{
		Id:             11106,
		Title:          "Unlimited day pass",
		PriceAmount:    6,
		Currency:       "CNY",
		DurationUnit:   SubscriptionDurationDay,
		DurationValue:  1,
		UpgradeGroup:   "vip",
		MaxConcurrency: 2,
		Enabled:        true,
	}
	user, subscription := seedQuotaWindowSubscription(t, plan)
	require.Zero(t, subscription.AmountTotal)

	for index, amount := range []int64{100, 1_000_000} {
		result, err := PreConsumeUserSubscription(
			fmt.Sprintf("unlimited-day-pass-%d", index),
			user.Id,
			"deepseek-chat",
			0,
			"vip",
			amount,
		)
		require.NoError(t, err)
		assert.Zero(t, result.AmountTotal)
		require.NoError(t, FinalizeSubscriptionUsage(fmt.Sprintf("unlimited-day-pass-%d", index)))
	}

	renewed, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, plan, "test")
	require.NoError(t, err)
	assert.True(t, renewed.Renewed)
	assert.Equal(t, subscription.Id, renewed.Subscription.Id)
	assert.Zero(t, renewed.Subscription.AmountTotal)
}

func TestSubscriptionLegacyRenewalAndDifferentPlanCoexistence(t *testing.T) {
	plan := &SubscriptionPlan{
		Id:             11004,
		Title:          "Hourly",
		DurationUnit:   SubscriptionDurationHour,
		DurationValue:  2,
		UpgradeGroup:   "vip",
		MaxConcurrency: 2,
		Enabled:        true,
		RouteGroupRatios: map[string]float64{
			"vip": 1.5,
		},
		RouteGroupCostRatios: map[string]float64{
			"vip": 0.08,
		},
		QuotaWindows: []SubscriptionQuotaWindow{{WindowSeconds: 3600, QuotaLimit: 100}},
	}
	user, first := seedQuotaWindowSubscription(t, plan)
	firstEnd := first.EndTime

	changedPlan := *plan
	changedPlan.MaxConcurrency = 9
	changedPlan.RouteGroups = []string{"replacement-route"}
	require.NoError(t, DB.Model(&SubscriptionPlan{}).Where("id = ?", plan.Id).
		Update("max_concurrency", changedPlan.MaxConcurrency).Error)
	InvalidateSubscriptionPlanCache(plan.Id)

	renewed, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, &changedPlan, "test")
	require.NoError(t, err)
	assert.True(t, renewed.Renewed)
	assert.EqualValues(t, firstEnd+2*60*60, renewed.Subscription.EndTime)
	assert.Equal(t, 2, renewed.Subscription.MaxConcurrency)
	assert.Equal(t, []string{"vip"}, renewed.Subscription.RouteGroups)
	assert.Equal(t, map[string]float64{"vip": 1.5}, renewed.Subscription.RouteGroupRatios)
	assert.Equal(t, map[string]float64{"vip": 0.08}, renewed.Subscription.RouteGroupCostRatios)

	otherPlan := &SubscriptionPlan{
		Id:            11005,
		Title:         "Other",
		DurationUnit:  SubscriptionDurationDay,
		DurationValue: 1,
		Enabled:       true,
	}
	require.NoError(t, DB.Create(otherPlan).Error)
	require.NoError(t, ReplaceSubscriptionPlanRouteGroupsTx(DB, otherPlan.Id, []string{"default"}))
	other, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, otherPlan, "test")
	require.NoError(t, err)
	assert.False(t, other.Renewed)
	assert.NotEqual(t, first.Id, other.Subscription.Id)
}

func TestUpsertUserSubscriptionReplacesExhaustedPlan(t *testing.T) {
	plan := &SubscriptionPlan{
		Id:            11020,
		RenewalPolicy: SubscriptionRenewalQueue,
		Title:         "Exhausted",
		DurationUnit:  SubscriptionDurationDay,
		DurationValue: 30,
		TotalAmount:   100,
		UpgradeGroup:  "vip",
		Enabled:       true,
	}
	user, first := seedQuotaWindowSubscription(t, plan)
	require.NoError(t, DB.Model(&UserSubscription{}).Where("id = ?", first.Id).
		Update("amount_used", plan.TotalAmount).Error)

	var upgraded User
	require.NoError(t, DB.Select(commonGroupCol).Where("id = ?", user.Id).First(&upgraded).Error)
	require.Equal(t, "vip", upgraded.Group)

	require.NoError(t, DB.Model(plan).Updates(map[string]any{"duration_value": 7, "total_amount": 200, "upgrade_group": ""}).Error)
	mutation, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, plan, "test")
	require.NoError(t, err)
	require.True(t, mutation.Renewed)
	assert.False(t, mutation.Queued)
	assert.Equal(t, "active", mutation.Subscription.Status)
	assert.Equal(t, time.Unix(mutation.Subscription.StartTime, 0).AddDate(0, 0, 7).Unix(), mutation.Subscription.EndTime)
	assert.Less(t, mutation.Subscription.EndTime, first.EndTime)
	require.NotEqual(t, first.Id, mutation.Subscription.Id)
	assert.EqualValues(t, 200, mutation.Subscription.AmountTotal)

	var old UserSubscription
	require.NoError(t, DB.First(&old, first.Id).Error)
	assert.Equal(t, "expired", old.Status)
	assert.LessOrEqual(t, old.EndTime, GetDBTimestamp())

	var downgraded User
	require.NoError(t, DB.Select(commonGroupCol).Where("id = ?", user.Id).First(&downgraded).Error)
	assert.Equal(t, "default", downgraded.Group)
}

func TestSubscriptionGrantPreservesPartiallyUsedPlan(t *testing.T) {
	plan := &SubscriptionPlan{
		Id:            11024,
		Title:         "Partially used",
		DurationUnit:  SubscriptionDurationDay,
		DurationValue: 30,
		TotalAmount:   100,
		UpgradeGroup:  "vip",
		Enabled:       true,
	}
	user, first := seedQuotaWindowSubscription(t, plan)
	require.NoError(t, DB.Model(&UserSubscription{}).Where("id = ?", first.Id).
		Update("amount_used", 40).Error)

	replacement := &SubscriptionPlan{
		Id:            11025,
		Title:         "Benefit",
		UpgradeGroup:  "benefit",
		DurationUnit:  SubscriptionDurationDay,
		DurationValue: 7,
		TotalAmount:   200,
		Enabled:       true,
	}
	require.NoError(t, DB.Create(replacement).Error)
	require.NoError(t, ReplaceSubscriptionPlanRouteGroupsTx(DB, replacement.Id, []string{"default"}))
	InvalidateSubscriptionPlanCache(replacement.Id)

	mutation, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, replacement, "admin")
	require.NoError(t, err)
	require.False(t, mutation.Renewed)
	require.NotEqual(t, first.Id, mutation.Subscription.Id)
	assert.EqualValues(t, 200, mutation.Subscription.AmountTotal)

	var old UserSubscription
	require.NoError(t, DB.First(&old, first.Id).Error)
	assert.Equal(t, "active", old.Status)
	assert.EqualValues(t, 40, old.AmountUsed)
	assert.Equal(t, first.EndTime, old.EndTime)

	_, err = AdminInvalidateUserSubscription(mutation.Subscription.Id)
	require.NoError(t, err)
	var downgraded User
	require.NoError(t, DB.Select(commonGroupCol).Where("id = ?", user.Id).First(&downgraded).Error)
	assert.Equal(t, "vip", downgraded.Group)
	_, err = AdminInvalidateUserSubscription(first.Id)
	require.NoError(t, err)
	require.NoError(t, DB.Select(commonGroupCol).Where("id = ?", user.Id).First(&downgraded).Error)
	assert.Equal(t, "default", downgraded.Group)
}

func TestSubscriptionRenewalWaitsForExhaustedRollingWindow(t *testing.T) {
	plan := &SubscriptionPlan{
		Id:            11022,
		RenewalPolicy: SubscriptionRenewalQueue,
		Title:         "Window",
		DurationUnit:  SubscriptionDurationDay,
		DurationValue: 30,
		Enabled:       true,
		QuotaWindows: []SubscriptionQuotaWindow{
			{WindowSeconds: 3600, QuotaLimit: 100},
		},
	}
	user, first := seedQuotaWindowSubscription(t, plan)
	_, err := PreConsumeUserSubscription("window-exhaust-1", user.Id, "deepseek-chat", 0, "default", 100)
	require.NoError(t, err)

	require.NoError(t, FinalizeSubscriptionUsage("window-exhaust-1"))
	mutation, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, plan, "test")
	require.NoError(t, err)
	require.True(t, mutation.Queued)
	assert.Equal(t, first.EndTime, mutation.Subscription.StartTime)
	require.NotEqual(t, first.Id, mutation.Subscription.Id)
	count, err := ExpireDueSubscriptionsForUser(user.Id)
	require.NoError(t, err)
	assert.Zero(t, count)
	_, err = PreConsumeUserSubscription("window-exhaust-2", user.Id, "deepseek-chat", 0, "default", 1)
	require.Error(t, err)
}

func TestSubscriptionRenewalDoesNotAdvanceDailyQuota(t *testing.T) {
	plan := &SubscriptionPlan{Id: 11027, Title: "Daily", DurationUnit: SubscriptionDurationDay, DurationValue: 30,
		RenewalPolicy: SubscriptionRenewalQueue, QuotaResetPeriod: SubscriptionResetDaily, TotalAmount: 100}
	user, first := seedQuotaWindowSubscription(t, plan)
	require.NoError(t, DB.Model(first).Updates(map[string]any{"amount_used": 100, "next_reset_time": 0}).Error)
	next, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, plan, "admin")
	require.NoError(t, err)
	assert.True(t, next.Queued)
	assert.Zero(t, next.Subscription.NextResetTime)
	assert.Equal(t, first.EndTime, next.Subscription.StartTime)
	count, err := ExpireDueSubscriptionsForUser(user.Id)
	require.NoError(t, err)
	assert.Zero(t, count)
	require.NoError(t, DB.Model(first).Update("end_time", GetDBTimestamp()-1).Error)
	count, err = ExpireDueSubscriptions(20)
	require.NoError(t, err)
	assert.Equal(t, 1, count)
	var activated UserSubscription
	require.NoError(t, DB.First(&activated, next.Subscription.Id).Error)
	assert.Equal(t, "active", activated.Status)
	assert.Greater(t, activated.NextResetTime, activated.StartTime)
	assert.Equal(t, activated.StartTime, activated.LastResetTime)
}

func TestSubscriptionRenewalDatabaseMatrix(t *testing.T) {
	oldType := operation_setting.GetGeneralSetting().QuotaDisplayType
	oldRate, oldUnit := operation_setting.USDExchangeRate, common.QuotaPerUnit
	operation_setting.GetGeneralSetting().QuotaDisplayType = operation_setting.QuotaDisplayTypeCNY
	operation_setting.USDExchangeRate, common.QuotaPerUnit = 5, 500000
	t.Cleanup(func() {
		operation_setting.GetGeneralSetting().QuotaDisplayType = oldType
		operation_setting.USDExchangeRate, common.QuotaPerUnit = oldRate, oldUnit
	})
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			previousDB, previousLogDB, previousPath := DB, LOG_DB, common.SQLitePath
			mainType, logType := common.MainDatabaseType(), common.LogDatabaseType()
			t.Cleanup(func() {
				DB, LOG_DB, common.SQLitePath = previousDB, previousLogDB, previousPath
				common.SetDatabaseTypes(mainType, logType)
				initCol()
			})
			env := "TEST_SUBSCRIPTION_SQLITE_DSN"
			switch dialect {
			case "sqlite":
				t.Setenv(env, "local")
				common.SQLitePath = filepath.Join(t.TempDir(), "renewal.db")
			case "mysql":
				env = "TEST_SUBSCRIPTION_MYSQL_DSN"
			case "postgres":
				env = "TEST_SUBSCRIPTION_POSTGRES_DSN"
			}
			if os.Getenv(env) == "" {
				t.Skipf("%s not configured", env)
			}
			db, databaseType, err := chooseDB(env, false)
			require.NoError(t, err)
			connection, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, connection.Close()) })
			if dialect == "sqlite" {
				connection.SetMaxOpenConns(1)
			}
			DB, LOG_DB = db, db
			common.SetDatabaseTypes(databaseType, databaseType)
			initCol()
			tables := []any{&User{}, &Log{}, &TopUp{}, &SubscriptionPlan{}, &SubscriptionOrder{}, &UserSubscription{},
				&SubscriptionPreConsumeRecord{}, &SubscriptionPlanQuotaWindow{}, &UserSubscriptionQuotaWindow{},
				&SubscriptionPlanRouteGroup{}, &UserSubscriptionRouteGroup{}}
			for _, table := range tables {
				require.False(t, db.Migrator().HasTable(table), "requires an empty subscription test database")
			}
			t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(tables...)) })
			require.NoError(t, db.AutoMigrate(tables...))
			user := User{Username: "renewal-matrix", Group: "default", PaidQuota: 30000000, BonusQuota: 500, Quota: 30000500}
			require.NoError(t, db.Create(&user).Error)
			history, err := HasSubscriptionHistoryWithContext(nil, user.Id)
			require.NoError(t, err)
			assert.False(t, history)
			pack := SubscriptionPlan{Title: "Usage", TotalAmount: 100, Currency: "CNY", DurationUnit: SubscriptionDurationDay,
				DurationValue: 30, RenewalPolicy: SubscriptionRenewalQueue, MaxPurchasePerUser: 2}
			require.NoError(t, db.Create(&pack).Error)
			require.NoError(t, ReplaceSubscriptionPlanRouteGroupsTx(db, pack.Id, []string{"default"}))
			_, err = AdminBindSubscription(user.Id, pack.Id, "")
			require.NoError(t, err)
			reserved, err := PreConsumeUserSubscription("matrix-first", user.Id, "model", 0, "default", 100)
			require.NoError(t, err)
			next, err := PurchaseSubscriptionWithBalance(user.Id, pack.Id, 0)
			require.NoError(t, err)
			require.True(t, next.Queued)
			last, err := PurchaseSubscriptionWithBalance(user.Id, pack.Id, 0)
			require.NoError(t, err)
			require.True(t, last.Queued)
			assert.False(t, last.Subscription.AllowWalletOverflow)
			var beforeActivation User
			require.NoError(t, db.First(&beforeActivation, user.Id).Error)
			assert.Equal(t, next.Subscription.EndTime, last.Subscription.StartTime)
			_, err = PurchaseSubscriptionWithBalance(user.Id, pack.Id, 0)
			require.ErrorContains(t, err, "Purchase limit")
			count, err := ExpireDueSubscriptionsForUser(user.Id)
			require.NoError(t, err)
			assert.Zero(t, count)
			require.NoError(t, db.Model(&pack).Update("duration_value", 90).Error)
			require.NoError(t, FinalizeSubscriptionUsage("matrix-first"))
			count, err = ExpireDueSubscriptionsForUser(user.Id)
			require.NoError(t, err)
			assert.Equal(t, 1, count)
			var old, active, waiting UserSubscription
			require.NoError(t, db.First(&old, reserved.UserSubscriptionId).Error)
			require.NoError(t, db.First(&active, next.Subscription.Id).Error)
			require.NoError(t, db.First(&waiting, last.Subscription.Id).Error)
			assert.Equal(t, "expired", old.Status)
			assert.Equal(t, "active", active.Status)
			assert.Equal(t, old.EndTime, active.StartTime)
			assert.EqualValues(t, 30*86400, active.EndTime-active.StartTime)
			assert.Equal(t, active.EndTime, waiting.StartTime)
			assert.Equal(t, SubscriptionStatusQueued, waiting.Status)
			_, err = AdminInvalidateUserSubscription(active.Id)
			require.NoError(t, err)
			require.NoError(t, db.First(&waiting, last.Subscription.Id).Error)
			assert.Equal(t, "active", waiting.Status)
			assert.EqualValues(t, 30*86400, waiting.EndTime-waiting.StartTime)
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, beforeActivation.PaidQuota, user.PaidQuota)
			assert.Equal(t, beforeActivation.Quota, user.Quota)
			purchases, err := SubscriptionPurchaseCounts(user.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 2, purchases[pack.Id])
			history, err = HasSubscriptionHistoryWithContext(nil, user.Id)
			require.NoError(t, err)
			assert.True(t, history)

			vip := SubscriptionPlan{Title: "VIP", PriceAmount: 100, Currency: "CNY", MatchBalanceQuota: true,
				DurationUnit: SubscriptionDurationDay, DurationValue: 7, RenewalPolicy: SubscriptionRenewalImmediate,
				UpgradeGroup: "vip", DowngradeGroup: "test", QuotaResetPeriod: SubscriptionResetDaily, MaxPurchasePerUser: 3}
			require.NoError(t, db.Create(&vip).Error)
			require.NoError(t, ReplaceSubscriptionPlanRouteGroupsWithCostRatiosTx(db, vip.Id, []string{"vip"}, map[string]float64{"vip": 0.5}, nil))
			vipFirst, err := PurchaseSubscriptionWithBalance(user.Id, vip.Id, 0)
			require.NoError(t, err)
			assert.EqualValues(t, 10000000, vipFirst.Subscription.AmountTotal)
			assert.False(t, vipFirst.Subscription.AllowWalletOverflow)
			assert.Zero(t, vipFirst.Subscription.NextResetTime)
			assert.Empty(t, vipFirst.Subscription.UpgradeGroup)
			assert.Empty(t, vipFirst.Subscription.DowngradeGroup)
			assert.Equal(t, 0.5, vipFirst.Subscription.RouteGroupRatios["vip"])
			_, err = PurchaseSubscriptionWithBalance(user.Id, vip.Id, 0)
			require.ErrorIs(t, err, ErrSubscriptionChanged)
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, "default", user.Group)
			assert.Equal(t, 20000500, user.Quota)
			assert.Equal(t, 500, user.BonusQuota)
			assert.Equal(t, 20000000, user.PaidQuota)
			order := SubscriptionOrder{UserId: user.Id, PlanId: vip.Id, Money: 100, Status: common.TopUpStatusPending,
				TradeNo: "matrix-payment", PaymentMethod: PaymentMethodStripe, PaymentProvider: PaymentProviderStripe,
				RenewalTargetId: vipFirst.Subscription.Id}
			require.NoError(t, order.Insert())
			var outcomes [2]error
			var wait sync.WaitGroup
			for index := range outcomes {
				wait.Go(func() {
					_, outcomes[index] = PurchaseSubscriptionWithBalance(user.Id, vip.Id, vipFirst.Subscription.Id)
				})
			}
			wait.Wait()
			if outcomes[0] == nil {
				require.ErrorContains(t, outcomes[1], "Purchase limit")
			} else {
				require.ErrorContains(t, outcomes[0], "Purchase limit")
				require.NoError(t, outcomes[1])
			}
			require.NoError(t, db.Model(&vip).Updates(map[string]any{"price_amount": 200, "duration_value": 60}).Error)
			for range 2 {
				require.NoError(t, CompleteSubscriptionOrder(order.TradeNo, "", PaymentProviderStripe, ""))
			}
			require.NoError(t, db.First(&order, order.Id).Error)
			var delayed UserSubscription
			require.NoError(t, db.First(&delayed, order.UserSubscriptionId).Error)
			assert.Equal(t, SubscriptionStatusQueued, delayed.Status)
			assert.EqualValues(t, 7*86400, delayed.EndTime-delayed.StartTime)
			assert.EqualValues(t, 10000000, delayed.AmountTotal)
			subs, err := GetAllActiveUserSubscriptions(user.Id)
			require.NoError(t, err)
			require.Len(t, subs, 2)
			assert.Equal(t, "Usage", subs[0].Subscription.PlanTitle)
			assert.Equal(t, "VIP", subs[1].Subscription.PlanTitle)
			assert.NotEqual(t, vipFirst.Subscription.Id, subs[1].Subscription.Id)
			assert.EqualValues(t, 7*86400, subs[1].Subscription.EndTime-subs[1].Subscription.StartTime)
			counts, err := SubscriptionPurchaseCounts(user.Id)
			require.NoError(t, err)
			assert.Equal(t, map[int]int64{pack.Id: 2, vip.Id: 3}, counts)
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, 10000500, user.Quota)
		})
	}
}

func TestSubscriptionRenewalResetsRollingWindowUsage(t *testing.T) {
	plan := &SubscriptionPlan{
		Id:            11107,
		Title:         "Monthly renewal",
		DurationUnit:  SubscriptionDurationMonth,
		DurationValue: 1,
		UpgradeGroup:  "vip",
		Enabled:       true,
		QuotaWindows: []SubscriptionQuotaWindow{
			{WindowSeconds: 5 * 60 * 60, QuotaLimit: 300},
		},
	}
	user, subscription := seedQuotaWindowSubscription(t, plan)

	_, err := PreConsumeUserSubscription("renew-window-1", user.Id, "deepseek-chat", 0, "vip", 200)
	require.NoError(t, err)
	require.NoError(t, FinalizeSubscriptionUsage("renew-window-1"))
	assert.Equal(t, map[int64]int64{5 * 60 * 60: 200}, quotaWindowTotalUsed(t, subscription.Id))

	renewed, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, plan, "test")
	require.NoError(t, err)
	require.True(t, renewed.Renewed)
	assert.Zero(t, renewed.Subscription.AmountUsed)
	assert.Equal(t, map[int64]int64{5 * 60 * 60: 0}, quotaWindowTotalUsed(t, subscription.Id))

	var previous SubscriptionPreConsumeRecord
	require.NoError(t, DB.Where("request_id = ?", "renew-window-1").First(&previous).Error)
	assert.Equal(t, SubscriptionUsageStatusRefunded, previous.Status)

	_, err = PreConsumeUserSubscription("renew-window-2", user.Id, "deepseek-chat", 0, "vip", 300)
	require.NoError(t, err)
	assert.Equal(t, map[int64]int64{5 * 60 * 60: 300}, quotaWindowTotalUsed(t, subscription.Id))

	second, err := UpsertUserSubscriptionFromPlanTx(DB, user.Id, plan, "test")
	require.NoError(t, err)
	require.NotEqual(t, subscription.Id, second.Subscription.Id)
	assert.Equal(t, time.Unix(renewed.Subscription.EndTime, 0).AddDate(0, 1, 0).Unix(), second.Subscription.EndTime)
	_, err = PreConsumeUserSubscription("renew-window-3", user.Id, "deepseek-chat", 0, "vip", 100)
	require.NoError(t, err)
	require.NoError(t, RefundSubscriptionPreConsume("renew-window-2"))
	assert.Equal(t, map[int64]int64{5 * 60 * 60: 100}, quotaWindowTotalUsed(t, second.Subscription.Id))
}

func TestSubscriptionConcurrencyRequiresAnAllowedRouteGroup(t *testing.T) {
	truncateTables(t)
	user := User{
		Username: "group-scoped-concurrency-user",
		Password: "unused-password-hash",
		Role:     common.RoleCommonUser,
		Status:   common.UserStatusEnabled,
		Group:    "vip",
	}
	require.NoError(t, DB.Create(&user).Error)

	subscription := UserSubscription{
		UserId:         user.Id,
		PlanId:         11101,
		Status:         "active",
		StartTime:      time.Now().Unix(),
		EndTime:        time.Now().Add(time.Hour).Unix(),
		UpgradeGroup:   "vip",
		MaxConcurrency: 2,
	}
	require.NoError(t, DB.Create(&subscription).Error)
	require.NoError(t, SnapshotPlanRouteGroupsTx(DB, subscription.Id, []string{"vip", "deepseek-a"}))

	subscriptionID, limit, err := GetActiveSubscriptionConcurrency(user.Id, "vip")
	require.NoError(t, err)
	assert.Equal(t, subscription.Id, subscriptionID)
	assert.Equal(t, 2, limit)

	subscriptionID, limit, err = GetActiveSubscriptionConcurrency(user.Id, "default")
	require.NoError(t, err)
	assert.Zero(t, subscriptionID)
	assert.Zero(t, limit)

	subscriptionID, limit, err = GetActiveSubscriptionConcurrency(user.Id, "deepseek-a")
	require.NoError(t, err)
	assert.Equal(t, subscription.Id, subscriptionID)
	assert.Equal(t, 2, limit)
}

func TestConcurrentDifferentPlanPurchasesCoexist(t *testing.T) {
	truncateTables(t)
	user := User{
		Username: "concurrent-window-user",
		Password: "unused-password-hash",
		Role:     common.RoleCommonUser,
		Status:   common.UserStatusEnabled,
		Group:    "default",
	}
	require.NoError(t, DB.Create(&user).Error)
	plans := []*SubscriptionPlan{
		{Id: 11006, Title: "A", DurationUnit: SubscriptionDurationDay, DurationValue: 1, RouteGroups: []string{"default"}, Enabled: true},
		{Id: 11007, Title: "B", DurationUnit: SubscriptionDurationDay, DurationValue: 1, RouteGroups: []string{"default"}, Enabled: true},
	}
	require.NoError(t, DB.Create(&plans).Error)
	for _, plan := range plans {
		require.NoError(t, ReplaceSubscriptionPlanRouteGroupsTx(DB, plan.Id, plan.RouteGroups))
	}

	errs := make([]error, len(plans))
	var wait sync.WaitGroup
	for index := range plans {
		wait.Go(func() {
			_, errs[index] = PurchaseSubscriptionWithBalance(user.Id, plans[index].Id, 0)
		})
	}
	wait.Wait()

	for _, err := range errs {
		require.NoError(t, err)
	}
	var subscriptions int64
	require.NoError(t, DB.Model(&UserSubscription{}).Where("user_id = ? AND status = ?", user.Id, "active").Count(&subscriptions).Error)
	assert.EqualValues(t, 2, subscriptions)
}

func TestCalcSubscriptionBalanceQuotaConvertsCNYPriceToUSD(t *testing.T) {
	originalType := operation_setting.GetGeneralSetting().QuotaDisplayType
	originalRate := operation_setting.USDExchangeRate
	originalQuotaPerUnit := common.QuotaPerUnit
	t.Cleanup(func() {
		operation_setting.GetGeneralSetting().QuotaDisplayType = originalType
		operation_setting.USDExchangeRate = originalRate
		common.QuotaPerUnit = originalQuotaPerUnit
	})
	operation_setting.GetGeneralSetting().QuotaDisplayType = operation_setting.QuotaDisplayTypeCNY
	operation_setting.USDExchangeRate = 7.3
	common.QuotaPerUnit = 500000

	quota, err := calcSubscriptionBalanceQuota(30)
	require.NoError(t, err)
	// ¥30 / 7.3 * 500000 = 2054794.52..., rounded up. Charging USD 30 (15,000,000)
	// would overcharge a CNY plan by the exchange rate.
	assert.EqualValues(t, 2054795, quota)
}

func TestBalancePurchaseRejectsNonCNYPlan(t *testing.T) {
	truncateTables(t)
	user := User{
		Username:   "non-cny-plan-user",
		Password:   "unused-password-hash",
		Role:       common.RoleCommonUser,
		Status:     common.UserStatusEnabled,
		Group:      "default",
		Quota:      1000,
		PaidQuota:  1000,
		BonusQuota: 0,
	}
	require.NoError(t, DB.Create(&user).Error)
	plan := SubscriptionPlan{
		Id:              11102,
		Title:           "USD plan",
		PriceAmount:     6,
		Currency:        "USD",
		DurationUnit:    SubscriptionDurationDay,
		DurationValue:   1,
		Enabled:         true,
		AllowBalancePay: common.GetPointer(true),
	}
	require.NoError(t, DB.Create(&plan).Error)

	require.NoError(t, ReplaceSubscriptionPlanRouteGroupsTx(DB, plan.Id, []string{"default"}))
	_, err := PurchaseSubscriptionWithBalance(user.Id, plan.Id, 0)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "only for CNY")

	var subscriptions int64
	require.NoError(t, DB.Model(&UserSubscription{}).Where("user_id = ?", user.Id).Count(&subscriptions).Error)
	assert.Zero(t, subscriptions)
	var updated User
	require.NoError(t, DB.First(&updated, user.Id).Error)
	assert.Equal(t, 1000, updated.Quota)
}

func TestBalanceSubscriptionPurchaseUsesOnlyPaidQuota(t *testing.T) {
	originalType := operation_setting.GetGeneralSetting().QuotaDisplayType
	originalQuotaPerUnit := common.QuotaPerUnit
	t.Cleanup(func() {
		operation_setting.GetGeneralSetting().QuotaDisplayType = originalType
		common.QuotaPerUnit = originalQuotaPerUnit
	})
	operation_setting.GetGeneralSetting().QuotaDisplayType = operation_setting.QuotaDisplayTypeUSD
	common.QuotaPerUnit = 500000

	const requiredQuota = 500000
	const planId = 11110
	setup := func(t *testing.T, user User) int {
		t.Helper()
		truncateTables(t)
		user.Username = "paid-only-plan-user"
		user.Password = "unused-password-hash"
		user.Role = common.RoleCommonUser
		user.Status = common.UserStatusEnabled
		user.Group = "default"
		require.NoError(t, DB.Create(&user).Error)
		plan := SubscriptionPlan{
			Id:              planId,
			Title:           "Paid balance only",
			PriceAmount:     1,
			Currency:        "CNY",
			DurationUnit:    SubscriptionDurationDay,
			DurationValue:   1,
			Enabled:         true,
			AllowBalancePay: common.GetPointer(true),
		}
		require.NoError(t, DB.Create(&plan).Error)
		require.NoError(t, ReplaceSubscriptionPlanRouteGroupsTx(DB, plan.Id, []string{"default"}))
		InvalidateSubscriptionPlanCache(plan.Id)
		return user.Id
	}

	assertWallet := func(t *testing.T, userId int, quota int, paid int, bonus int) {
		t.Helper()
		var updated User
		require.NoError(t, DB.First(&updated, userId).Error)
		assert.Equal(t, quota, updated.Quota)
		assert.Equal(t, paid, updated.PaidQuota)
		assert.Equal(t, bonus, updated.BonusQuota)
	}

	t.Run("gift quota alone is rejected without deducting", func(t *testing.T) {
		userId := setup(t, User{Quota: requiredQuota, PaidQuota: 0, BonusQuota: requiredQuota})

		_, err := PurchaseSubscriptionWithBalance(userId, planId, 0)
		require.Error(t, err)
		assert.Contains(t, err.Error(), "Insufficient recharge balance")

		assertWallet(t, userId, requiredQuota, 0, requiredQuota)
		var subscriptions int64
		require.NoError(t, DB.Model(&UserSubscription{}).Where("user_id = ?", userId).Count(&subscriptions).Error)
		assert.Zero(t, subscriptions)
		var orders int64
		require.NoError(t, DB.Model(&SubscriptionOrder{}).Where("user_id = ?", userId).Count(&orders).Error)
		assert.Zero(t, orders)
	})

	t.Run("paid quota pays and gift quota is untouched", func(t *testing.T) {
		userId := setup(t, User{Quota: 800000, PaidQuota: 600000, BonusQuota: 200000})

		mutation, err := PurchaseSubscriptionWithBalance(userId, planId, 0)
		require.NoError(t, err)
		require.NotNil(t, mutation)
		require.NotNil(t, mutation.Subscription)

		assertWallet(t, userId, 300000, 100000, 200000)
	})

	t.Run("combined quota is rejected when paid quota is insufficient", func(t *testing.T) {
		userId := setup(t, User{Quota: 800000, PaidQuota: 300000, BonusQuota: 500000})

		_, err := PurchaseSubscriptionWithBalance(userId, planId, 0)
		require.Error(t, err)
		assert.Contains(t, err.Error(), "Insufficient recharge balance")

		assertWallet(t, userId, 800000, 300000, 500000)
	})

	t.Run("legacy wallet with only total quota is treated as paid", func(t *testing.T) {
		userId := setup(t, User{Quota: requiredQuota, PaidQuota: 0, BonusQuota: 0})

		mutation, err := PurchaseSubscriptionWithBalance(userId, planId, 0)
		require.NoError(t, err)
		require.NotNil(t, mutation)
		require.NotNil(t, mutation.Subscription)

		assertWallet(t, userId, 0, 0, 0)
	})
}

func TestSubscriptionCleanupKeepsUnfinalizedUsage(t *testing.T) {
	truncateTables(t)
	now := GetDBTimestamp()
	rows := []SubscriptionPreConsumeRecord{
		{RequestId: "settled-old", UserSubscriptionId: 1, PreConsumed: 1, UsageQuota: 1, Status: "consumed", FinalizedAt: now - 100},
		{RequestId: "unsettled-old", UserSubscriptionId: 1, PreConsumed: 1, UsageQuota: 1, Status: "consumed"},
	}
	require.NoError(t, DB.Create(&rows).Error)
	require.NoError(t, DB.Model(&SubscriptionPreConsumeRecord{}).Where("id IN ?", []int{rows[0].Id, rows[1].Id}).
		Update("updated_at", now-100).Error)

	deleted, err := CleanupSubscriptionPreConsumeRecords(1)
	require.NoError(t, err)
	assert.EqualValues(t, 1, deleted)

	var remaining []SubscriptionPreConsumeRecord
	require.NoError(t, DB.Find(&remaining).Error)
	require.Len(t, remaining, 1)
	assert.Equal(t, "unsettled-old", remaining[0].RequestId)
}

func TestSubscriptionExpirationDowngradesImmediately(t *testing.T) {
	truncateTables(t)
	user := User{
		Username: "expired-window-user",
		Password: "unused-password-hash",
		Role:     common.RoleCommonUser,
		Status:   common.UserStatusEnabled,
		Group:    "vip",
	}
	require.NoError(t, DB.Create(&user).Error)
	subscription := UserSubscription{
		UserId:        user.Id,
		PlanId:        11008,
		StartTime:     GetDBTimestamp() - 7200,
		EndTime:       GetDBTimestamp() - 1,
		Status:        "active",
		UpgradeGroup:  "vip",
		PrevUserGroup: "default",
	}
	require.NoError(t, DB.Create(&subscription).Error)

	expired, err := ExpireDueSubscriptionsForUser(user.Id)
	require.NoError(t, err)
	assert.Equal(t, 1, expired)

	var updatedUser User
	require.NoError(t, DB.First(&updatedUser, user.Id).Error)
	assert.Equal(t, "default", updatedUser.Group)
	var updatedSubscription UserSubscription
	require.NoError(t, DB.First(&updatedSubscription, subscription.Id).Error)
	assert.Equal(t, "expired", updatedSubscription.Status)
}

func TestNormalizeSubscriptionQuotaWindowsRejectsInvalidRules(t *testing.T) {
	_, err := NormalizeSubscriptionQuotaWindows([]SubscriptionQuotaWindow{
		{WindowSeconds: 3600, QuotaLimit: 1},
		{WindowSeconds: 3600, QuotaLimit: 2},
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "unique")

	_, err = NormalizeSubscriptionQuotaWindows([]SubscriptionQuotaWindow{
		{WindowSeconds: 3600, QuotaLimit: 0},
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "positive")
}

func TestDeleteSubscriptionPlanRemovesUnusedPlanAndWindows(t *testing.T) {
	truncateTables(t)
	plan := &SubscriptionPlan{
		Id:            11103,
		Title:         "Unused plan",
		DurationUnit:  SubscriptionDurationDay,
		DurationValue: 1,
		Enabled:       true,
		QuotaWindows: []SubscriptionQuotaWindow{
			{WindowSeconds: 3600, QuotaLimit: 100},
		},
	}
	require.NoError(t, DB.Create(plan).Error)
	require.NoError(t, ReplaceSubscriptionPlanQuotaWindowsTx(DB, plan.Id, plan.QuotaWindows))
	_, err := GetSubscriptionPlanById(plan.Id)
	require.NoError(t, err)

	require.NoError(t, DeleteSubscriptionPlan(plan.Id))

	var storedPlan SubscriptionPlan
	require.ErrorIs(t, DB.First(&storedPlan, plan.Id).Error, gorm.ErrRecordNotFound)
	var windowCount int64
	require.NoError(t, DB.Model(&SubscriptionPlanQuotaWindow{}).
		Where("plan_id = ?", plan.Id).
		Count(&windowCount).Error)
	assert.Zero(t, windowCount)
	_, err = GetSubscriptionPlanById(plan.Id)
	require.ErrorIs(t, err, gorm.ErrRecordNotFound)
}

func TestDeleteSubscriptionPlanRejectsReferencedPlan(t *testing.T) {
	t.Run("user subscription", func(t *testing.T) {
		truncateTables(t)
		plan := &SubscriptionPlan{
			Id:            11104,
			Title:         "Subscribed plan",
			DurationUnit:  SubscriptionDurationDay,
			DurationValue: 1,
			Enabled:       true,
			QuotaWindows: []SubscriptionQuotaWindow{
				{WindowSeconds: 3600, QuotaLimit: 100},
			},
		}
		require.NoError(t, DB.Create(plan).Error)
		require.NoError(t, ReplaceSubscriptionPlanQuotaWindowsTx(DB, plan.Id, plan.QuotaWindows))
		require.NoError(t, DB.Create(&UserSubscription{
			UserId:    1,
			PlanId:    plan.Id,
			Status:    "active",
			StartTime: GetDBTimestamp(),
			EndTime:   GetDBTimestamp() + 3600,
		}).Error)

		err := DeleteSubscriptionPlan(plan.Id)
		require.ErrorIs(t, err, ErrSubscriptionPlanInUse)

		var storedPlan SubscriptionPlan
		require.NoError(t, DB.First(&storedPlan, plan.Id).Error)
		var windowCount int64
		require.NoError(t, DB.Model(&SubscriptionPlanQuotaWindow{}).
			Where("plan_id = ?", plan.Id).
			Count(&windowCount).Error)
		assert.EqualValues(t, 1, windowCount)
	})

	t.Run("subscription order", func(t *testing.T) {
		truncateTables(t)
		plan := &SubscriptionPlan{
			Id:            11105,
			Title:         "Ordered plan",
			DurationUnit:  SubscriptionDurationDay,
			DurationValue: 1,
			Enabled:       true,
			QuotaWindows: []SubscriptionQuotaWindow{
				{WindowSeconds: 3600, QuotaLimit: 100},
			},
		}
		require.NoError(t, DB.Create(plan).Error)
		require.NoError(t, ReplaceSubscriptionPlanQuotaWindowsTx(DB, plan.Id, plan.QuotaWindows))
		require.NoError(t, DB.Create(&SubscriptionOrder{
			UserId:     1,
			PlanId:     plan.Id,
			TradeNo:    "delete-plan-order",
			Status:     common.TopUpStatusPending,
			CreateTime: GetDBTimestamp(),
		}).Error)

		err := DeleteSubscriptionPlan(plan.Id)
		require.ErrorIs(t, err, ErrSubscriptionPlanInUse)

		var storedPlan SubscriptionPlan
		require.NoError(t, DB.First(&storedPlan, plan.Id).Error)
		var windowCount int64
		require.NoError(t, DB.Model(&SubscriptionPlanQuotaWindow{}).
			Where("plan_id = ?", plan.Id).
			Count(&windowCount).Error)
		assert.EqualValues(t, 1, windowCount)
	})
}
