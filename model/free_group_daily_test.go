package model

import (
	"os"
	"sync"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func TestFreeGroupDailyLimitDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			var driver gorm.Dialector
			switch dialect {
			case "sqlite":
				driver = sqlite.Open("file:free_group_test?mode=memory&cache=shared")
			case "mysql":
				if os.Getenv("TEST_MYSQL_DSN") == "" {
					t.Skip("TEST_MYSQL_DSN not configured")
				}
				driver = mysql.Open(os.Getenv("TEST_MYSQL_DSN"))
			case "postgres":
				if os.Getenv("TEST_POSTGRES_DSN") == "" {
					t.Skip("TEST_POSTGRES_DSN not configured")
				}
				driver = postgres.Open(os.Getenv("TEST_POSTGRES_DSN"))
			}
			db, err := gorm.Open(driver, &gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: "free_group_test_"}})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			sqlDB.SetMaxOpenConns(1)
			if dialect != "sqlite" {
				sqlDB.SetMaxOpenConns(8)
			}
			oldDB := DB
			DB = db
			t.Cleanup(func() {
				require.NoError(t, db.Migrator().DropTable(&FreeGroupDailyUsage{}))
				DB = oldDB
				require.NoError(t, sqlDB.Close())
			})
			require.NoError(t, db.Migrator().DropTable(&FreeGroupDailyUsage{}))
			require.NoError(t, db.AutoMigrate(&FreeGroupDailyUsage{}))
			require.NoError(t, db.AutoMigrate(&FreeGroupDailyUsage{}))
			var version string
			query := "SELECT version()"
			if dialect == "sqlite" {
				query = "SELECT sqlite_version()"
			}
			require.NoError(t, db.Raw(query).Scan(&version).Error)
			t.Logf("database version: %s", version)

			now := time.Date(2026, 11, 6, 15, 59, 0, 0, time.UTC)
			allowed, err := ReserveFreeGroupDailyCall(now, 1, 2, 1)
			require.NoError(t, err)
			assert.True(t, allowed)
			allowed, err = ReserveFreeGroupDailyCall(now, 1, 2, 1)
			require.NoError(t, err)
			assert.False(t, allowed)
			allowed, err = ReserveFreeGroupDailyCall(now, 2, 2, 1)
			require.NoError(t, err)
			assert.True(t, allowed, "a rejected personal reservation must not consume a global slot")
			allowed, err = ReserveFreeGroupDailyCall(now, 3, 2, 1)
			require.NoError(t, err)
			assert.False(t, allowed)
			require.NoError(t, RecordFreeGroupRejection(now, 3))
			require.NoError(t, RecordFreeGroupRejection(now.Add(-time.Second), 3))
			var rejected FreeGroupDailyUsage
			require.NoError(t, db.Where("day = ? AND user_id = ?", freeGroupDay(now), 3).First(&rejected).Error)
			assert.Zero(t, rejected.Count)
			assert.EqualValues(t, 2, rejected.RejectedCount)
			assert.Equal(t, now.Unix(), rejected.LastRejectedAt)
			var rejectionGroup sync.WaitGroup
			rejectionErrors := make(chan error, 8)
			for range 8 {
				rejectionGroup.Go(func() {
					rejectionErrors <- RecordFreeGroupRejection(now, 3)
				})
			}
			rejectionGroup.Wait()
			close(rejectionErrors)
			for err := range rejectionErrors {
				require.NoError(t, err)
			}
			require.NoError(t, db.Where("day = ? AND user_id = ?", freeGroupDay(now), 3).First(&rejected).Error)
			assert.EqualValues(t, 10, rejected.RejectedCount)
			allowed, err = ReserveFreeGroupDailyCall(now.Add(time.Minute), 1, 2, 1)
			require.NoError(t, err)
			assert.True(t, allowed, "the limit resets at midnight UTC+8")

			// Turning on the personal limit must include calls made earlier
			// while the personal limit was disabled.
			allowed, err = ReserveFreeGroupDailyCall(now.Add(72*time.Hour), 1, 10, 0)
			require.NoError(t, err)
			assert.True(t, allowed)
			allowed, err = ReserveFreeGroupDailyCall(now.Add(72*time.Hour), 1, 10, 1)
			require.NoError(t, err)
			assert.False(t, allowed)

			var wg sync.WaitGroup
			results := make(chan bool, 8)
			errors := make(chan error, 8)
			for id := range 8 {
				wg.Go(func() {
					ok, err := ReserveFreeGroupDailyCall(now.Add(48*time.Hour), id+1, 3, 0)
					results <- ok
					errors <- err
				})
			}
			wg.Wait()
			close(results)
			close(errors)
			for err := range errors {
				require.NoError(t, err)
			}
			count := 0
			for ok := range results {
				if ok {
					count++
				}
			}
			assert.Equal(t, 3, count)
		})
	}
}

func TestParseFreeGroupSettingRejectsConflictingScheduleSlots(t *testing.T) {
	_, err := ParseFreeGroupSetting(`{"enabled":true,"group":"free","daily_limit":10,` +
		`"weekly":[{"weekday":1,"group":"a"},{"weekday":1,"group":"b"}],` +
		`"schedule":[{"date":"2026-11-02","group":"a"},{"date":"2026-11-02","group":"b"}]}`)
	require.Error(t, err)

	setting, err := ParseFreeGroupSetting(`{"enabled":true,"group":"free","daily_limit":10,` +
		`"weekly":[{"weekday":1,"group":"a"}],"schedule":[{"date":"2026-11-02","group":"b"}]}`)
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"free", "a", "b"}, setting.Groups())

	// Recharge tiers: sorted ascending and validated for duplicates/bounds.
	tiered, err := ParseFreeGroupSetting(`{"enabled":true,"group":"free","daily_limit":100,"user_limit":0,` +
		`"recharge_window_days":30,"subscriber_daily_limit":50,` +
		`"recharge_tiers":[{"min_recharge_quota":5000000,"daily_limit":60},{"min_recharge_quota":1000000,"daily_limit":20}]}`)
	require.NoError(t, err)
	require.Len(t, tiered.RechargeTiers, 2)
	assert.Equal(t, int64(1000000), tiered.RechargeTiers[0].MinRechargeQuota)
	assert.Equal(t, int64(5000000), tiered.RechargeTiers[1].MinRechargeQuota)
	assert.Equal(t, 30, tiered.RechargeWindowDays)
	assert.Equal(t, int64(50), tiered.SubscriberDailyLimit)

	_, err = ParseFreeGroupSetting(`{"enabled":true,"group":"free","daily_limit":100,"recharge_tiers":[{"min_recharge_quota":100,"daily_limit":10},{"min_recharge_quota":100,"daily_limit":20}]}`)
	require.Error(t, err)
	_, err = ParseFreeGroupSetting(`{"enabled":true,"group":"free","daily_limit":100,"recharge_window_days":3651}`)
	require.Error(t, err)
	_, err = ParseFreeGroupSetting(`{"enabled":true,"group":"free","daily_limit":100,"subscriber_daily_limit":-1}`)
	require.Error(t, err)
}

func TestResolveFreeGroupUserEntitlementTiersWindowAndSubscription(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:free_group_tiers_test?mode=memory&cache=shared"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	oldDB := DB
	DB = db
	t.Cleanup(func() {
		DB = oldDB
		require.NoError(t, sqlDB.Close())
	})
	require.NoError(t, db.AutoMigrate(&TopUp{}, &Redemption{}, &FinancialOperation{}, &UserSubscription{}))

	now := time.Unix(1_750_000_000, 0).UTC()
	setting := FreeGroupSetting{
		Enabled:              true,
		Group:                "free",
		DailyLimit:           1000,
		RechargeWindowDays:   30,
		SubscriberDailyLimit: 50,
		RechargeTiers: []FreeGroupRechargeTier{
			{MinRechargeQuota: 5_000_000, DailyLimit: 20},
			{MinRechargeQuota: 25_000_000, DailyLimit: 80},
		},
	}

	// 1. User with no paid recharge and no subscription is locked.
	ent, err := ResolveFreeGroupUserEntitlement(setting, 10, now)
	require.NoError(t, err)
	assert.True(t, ent.Locked)
	assert.Zero(t, ent.EffectiveLimit)
	require.NotNil(t, ent.NextTier)
	assert.Equal(t, int64(5_000_000), ent.NextTier.MinRechargeQuota)
	assert.Equal(t, int64(5_000_000), ent.NextTier.RemainingQuota)
	assert.Equal(t, int64(20), ent.NextTier.DailyLimit)

	// 2. Old top-up outside the 30-day window does not count; recent redemption + manual credit do.
	require.NoError(t, db.Create(&TopUp{
		UserId:        10,
		TradeNo:       "fg-old",
		Source:        TopUpSourceTopup,
		Status:        "success",
		CreditedQuota: 10_000_000,
		CompleteTime:  now.AddDate(0, 0, -45).Unix(),
	}).Error)
	require.NoError(t, db.Create(&Redemption{
		Key:          "fg-paid-code-1234567890123456789",
		UsedUserId:   10,
		Type:         RedemptionTypePaid,
		Status:       3,
		Quota:        3_000_000,
		PaidQuota:    3_000_000,
		RedeemedTime: now.AddDate(0, 0, -5).Unix(),
	}).Error)
	require.NoError(t, db.Create(&FinancialOperation{
		OperationType:   FinancialOperationManualCredit,
		OperationKey:    "fg-mc-1",
		TargetUserId:    10,
		TargetPaidDelta: 2_000_000,
		CreatedAt:       now.AddDate(0, 0, -2).Unix(),
	}).Error)

	ent, err = ResolveFreeGroupUserEntitlement(setting, 10, now)
	require.NoError(t, err)
	assert.False(t, ent.Locked)
	assert.Equal(t, int64(5_000_000), ent.PaidRechargeQuota)
	assert.Equal(t, int64(20), ent.EffectiveLimit)
	require.NotNil(t, ent.NextTier)
	assert.Equal(t, int64(25_000_000), ent.NextTier.MinRechargeQuota)
	assert.Equal(t, int64(20_000_000), ent.NextTier.RemainingQuota)

	// 3. Active subscription raises limit to max(20, 50) = 50; next tier is still 80.
	require.NoError(t, db.Create(&UserSubscription{
		UserId:  10,
		PlanId:  1,
		Status:  "active",
		EndTime: now.Add(24 * time.Hour).Unix(),
	}).Error)
	ent, err = ResolveFreeGroupUserEntitlement(setting, 10, now)
	require.NoError(t, err)
	assert.True(t, ent.HasActiveSubscription)
	assert.Equal(t, int64(50), ent.EffectiveLimit)
	require.NotNil(t, ent.NextTier)
	assert.Equal(t, int64(80), ent.NextTier.DailyLimit)

	// 4. All-time window (0) includes the 45-day-old top-up (10M + 5M = 15M).
	setting.RechargeWindowDays = 0
	ent, err = ResolveFreeGroupUserEntitlement(setting, 10, now)
	require.NoError(t, err)
	assert.Equal(t, int64(15_000_000), ent.PaidRechargeQuota)

	// 5. Token-only tier (daily_limit=0, daily_token_limit>0) is unlocked and enforces token budget.
	require.NoError(t, db.AutoMigrate(&FreeGroupDailyUsage{}))
	tokenOnly, err := ParseFreeGroupSetting(`{"enabled":true,"group":"free","daily_limit":0,"daily_token_limit":100000000,"user_limit":0,"recharge_tiers":[{"min_recharge_quota":5000000,"daily_limit":0,"daily_token_limit":1000000}]}`)
	require.NoError(t, err)
	tokenEnt, err := ResolveFreeGroupUserEntitlement(tokenOnly, 10, now)
	require.NoError(t, err)
	assert.False(t, tokenEnt.Locked)
	assert.Zero(t, tokenEnt.EffectiveLimit)
	assert.Equal(t, int64(1_000_000), tokenEnt.EffectiveTokenLimit)

	ok, err := ReserveFreeGroupDailyUsage(now, 10, 0, 0, 100_000_000, 1_000_000)
	require.NoError(t, err)
	assert.True(t, ok)
	require.NoError(t, AddFreeGroupDailyTokens(freeGroupDay(now), 10, 1_000_000))
	ok, err = ReserveFreeGroupDailyUsage(now, 10, 0, 0, 100_000_000, 1_000_000)
	require.NoError(t, err)
	assert.False(t, ok, "request must be rejected once personal daily token budget is exhausted")
	siteCount, siteTokens, err := FreeGroupDailyStats(now)
	require.NoError(t, err)
	assert.EqualValues(t, 1, siteCount)
	assert.EqualValues(t, 1_000_000, siteTokens)

	// 6. Batch resolution matches single-user resolution across locked, tiered, and subscriber users.
	setting.RechargeWindowDays = 30
	batch, err := ResolveFreeGroupUserEntitlements(setting, []int{10, 99}, now)
	require.NoError(t, err)
	require.Len(t, batch, 2)
	assert.False(t, batch[10].Locked)
	assert.True(t, batch[10].SubscriberApplied)
	require.NotNil(t, batch[10].MatchedTierThreshold)
	assert.Equal(t, int64(5_000_000), *batch[10].MatchedTierThreshold)
	assert.Equal(t, int64(50), batch[10].EffectiveLimit)
	assert.True(t, batch[99].Locked)
	assert.Nil(t, batch[99].MatchedTierThreshold)
	assert.Zero(t, batch[99].EffectiveLimit)
}
