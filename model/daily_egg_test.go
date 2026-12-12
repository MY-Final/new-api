package model

import (
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestDailyEggSettingsValidation(t *testing.T) {
	valid := `{"enabled":true,"min_spend_cny":2.5,"egg_count":3,"prizes":[{"id":"first","name":"First","quota":100,"quantity":1,"probability":10000}]}`
	_, err := ParseDailyEggSetting(valid)
	require.NoError(t, err)
	legacy, err := ParseDailyEggSetting(valid)
	require.NoError(t, err)
	assert.Equal(t, "all", legacy.SpendSource)
	for _, value := range []string{
		`{"enabled":false,"min_spend_cny":2.5,"spend_source":"invalid","egg_count":3,"prizes":[]}`,
		`{"enabled":true,"min_spend_cny":2.501,"egg_count":3,"prizes":[]}`,
		`{"enabled":true,"min_spend_cny":2.5,"egg_count":1,"prizes":[]}`,
		`{"enabled":true,"min_spend_cny":2.5,"egg_count":3,"prizes":[{"id":"A","name":"First","quota":100,"quantity":1,"probability":10000}]}`,
		`{"enabled":true,"min_spend_cny":2.5,"egg_count":3,"prizes":[{"id":"a","name":"First","quota":100,"quantity":0,"probability":10000}]}`,
		`{"enabled":true,"min_spend_cny":2.5,"egg_count":3,"prizes":[{"id":"a","name":"First","quota":100,"quantity":1,"probability":8000},{"id":"b","name":"Second","quota":100,"quantity":1,"probability":3000}]}`,
	} {
		_, err := ParseDailyEggSetting(value)
		assert.Error(t, err)
	}
}

func TestDailyEggDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			var driver gorm.Dialector
			databaseType := common.DatabaseTypeSQLite
			switch dialect {
			case "sqlite":
				driver = sqlite.Open("file:daily_egg_matrix?mode=memory&cache=shared&_pragma=busy_timeout(5000)")
			case "mysql":
				dsn := os.Getenv("TEST_DAILY_EGG_MYSQL_DSN")
				if dsn == "" {
					t.Skip("TEST_DAILY_EGG_MYSQL_DSN not configured")
				}
				driver, databaseType = mysql.Open(dsn), common.DatabaseTypeMySQL
			case "postgres":
				dsn := os.Getenv("TEST_DAILY_EGG_POSTGRES_DSN")
				if dsn == "" {
					t.Skip("TEST_DAILY_EGG_POSTGRES_DSN not configured")
				}
				driver, databaseType = postgres.Open(dsn), common.DatabaseTypePostgreSQL
			}
			db, err := gorm.Open(driver, &gorm.Config{})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			sqlDB.SetMaxOpenConns(8)
			for _, table := range []any{&DailyEggDraw{}, &DailyEggInventory{}, &Option{}, &User{}, &RequestBilling{}, &Task{}} {
				require.False(t, db.Migrator().HasTable(table), "test requires an empty database")
			}
			logDB, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
			require.NoError(t, err)
			logConn, err := logDB.DB()
			require.NoError(t, err)
			logConn.SetMaxOpenConns(1)
			t.Cleanup(func() { require.NoError(t, logConn.Close()) })
			require.NoError(t, logDB.AutoMigrate(&Log{}))
			oldLogDB := LOG_DB
			LOG_DB = logDB
			oldDB, oldMain, oldLog := DB, common.MainDatabaseType(), common.LogDatabaseType()
			DB = db
			common.SetDatabaseTypes(databaseType, common.DatabaseTypeSQLite)
			initCol()
			t.Cleanup(func() {
				DB = oldDB
				LOG_DB = oldLogDB
				common.SetDatabaseTypes(oldMain, oldLog)
				initCol()
				require.NoError(t, sqlDB.Close())
			})
			require.NoError(t, db.AutoMigrate(&Option{}, &User{}, &RequestBilling{}, &Task{}, &DailyEggDraw{}, &DailyEggInventory{}))
			t.Cleanup(func() {
				require.NoError(t, db.Migrator().DropTable(&DailyEggInventory{}, &DailyEggDraw{}, &Task{}, &RequestBilling{}, &User{}, &Option{}))
			})
			require.NoError(t, db.AutoMigrate(&Option{}, &User{}, &RequestBilling{}, &Task{}, &DailyEggDraw{}, &DailyEggInventory{}))
			var version string
			query := "SELECT version()"
			if dialect == "sqlite" {
				query = "SELECT sqlite_version()"
			}
			require.NoError(t, db.Raw(query).Scan(&version).Error)
			t.Logf("database version: %s", version)
			require.NoError(t, db.Create(&[]Option{
				{Key: "USDExchangeRate", Value: "5"},
				{Key: "QuotaPerUnit", Value: "500000"},
				{Key: DailyEggSettingOption, Value: `{"enabled":true,"min_spend_cny":2.5,"egg_count":3,"prizes":[{"id":"first","name":"First","quota":100,"quantity":1,"probability":10000}]}`},
			}).Error)
			now := UsageReportNow()
			for i, tc := range []struct {
				name, source string
				minimum      float64
				spend        float64
				eligible     bool
			}{
				{name: "combined", source: "all", minimum: 2, spend: 2.75, eligible: true},
				{name: "wallet excludes subscription", source: "wallet", minimum: 2, spend: 1},
				{name: "wallet reaches threshold", source: "wallet", minimum: 1, spend: 1, eligible: true},
				{name: "subscription excludes wallet", source: "subscription", minimum: 2, spend: 1.5},
				{name: "subscription reaches threshold", source: "subscription", minimum: 1.5, spend: 1.5, eligible: true},
			} {
				t.Run(tc.name, func(t *testing.T) {
					user := User{Username: fmt.Sprintf("egg-source-%d", i), AffCode: fmt.Sprintf("egg-src-%d", i)}
					require.NoError(t, db.Create(&user).Error)
					require.NoError(t, db.Create(&[]RequestBilling{
						{Id: user.Username + "-wallet", UserId: user.Id, FundingSource: "wallet", Quota: 100000, Settled: true, CreatedAt: now.Unix()},
						{Id: user.Username + "-sub", UserId: user.Id, FundingSource: "subscription", Quota: 200000, RefundedQuota: 50000, Settled: true, CreatedAt: now.Unix()},
						{Id: user.Username + "-legacy", UserId: user.Id, Quota: 25000, Settled: true, CreatedAt: now.Unix()},
						{Id: user.Username + "-pending", UserId: user.Id, FundingSource: tc.source, Quota: 999999, CreatedAt: now.Unix()},
					}).Error)
					setting := fmt.Sprintf(`{"enabled":true,"min_spend_cny":%v,"spend_source":%q,"egg_count":3,"prizes":[{"id":"first","name":"First","quota":100,"quantity":1,"probability":10000}]}`, tc.minimum, tc.source)
					require.NoError(t, db.Model(&Option{}).Where(commonKeyCol+" = ?", DailyEggSettingOption).Update("value", setting).Error)
					status, err := GetDailyEggStatus(user.Id)
					require.NoError(t, err)
					assert.Equal(t, tc.source, status.SpendSource)
					assert.InDelta(t, tc.spend, status.SpendCNY, 0.000001)
					assert.Equal(t, tc.eligible, status.Eligible)
					_, err = OpenDailyEgg(user.Id, 1)
					if tc.eligible {
						require.NoError(t, err)
					} else {
						require.ErrorIs(t, err, errDailyEggSpend)
					}
					require.NoError(t, db.Where("user_id = ?", user.Id).Delete(&DailyEggDraw{}).Error)
					require.NoError(t, db.Where("day = ?", now.Format("2006-01-02")).Delete(&DailyEggInventory{}).Error)
				})
			}
			require.NoError(t, db.Model(&Option{}).Where(commonKeyCol+" = ?", DailyEggSettingOption).Update("value", `{"enabled":true,"min_spend_cny":2.5,"egg_count":3,"prizes":[{"id":"first","name":"First","quota":100,"quantity":1,"probability":10000}]}`).Error)
			users := make([]User, 3)
			for index := range users {
				users[index] = User{Username: "egg-user-" + string(rune('a'+index)), Password: "hash", AffCode: "egg-" + string(rune('a'+index)), Quota: 1000}
				require.NoError(t, db.Create(&users[index]).Error)
				require.NoError(t, db.Create(&RequestBilling{
					Id: users[index].Username, UserId: users[index].Id, Quota: 250000,
					Settled: true, CreatedAt: now.Unix(),
				}).Error)
			}
			require.NoError(t, db.Model(&RequestBilling{}).Where("id = ?", users[0].Username).Update("refunded_quota", 1).Error)
			status, err := GetDailyEggStatus(users[0].Id)
			require.NoError(t, err)
			assert.False(t, status.Eligible)
			assert.Equal(t, 1, status.FreeDrawLimit)
			assert.Zero(t, status.FreeDrawUsed)
			assert.Equal(t, 1, status.FreeDrawRemaining)
			_, err = OpenDailyEgg(users[0].Id, 1)
			require.ErrorIs(t, err, errDailyEggSpend)
			require.NoError(t, db.Model(&RequestBilling{}).Where("id = ?", users[0].Username).Update("refunded_quota", 0).Error)

			var wg sync.WaitGroup
			type drawResult struct {
				userID int
				draw   *DailyEggDraw
				err    error
			}
			results := make(chan drawResult, len(users))
			for _, user := range users {
				wg.Go(func() {
					draw, err := OpenDailyEgg(user.Id, 1)
					results <- drawResult{user.Id, draw, err}
				})
			}
			wg.Wait()
			close(results)
			winners := 0
			for result := range results {
				if result.err != nil {
					require.True(t, dialect == "sqlite" && strings.Contains(result.err.Error(), "locked"), "unexpected draw error: %v", result.err)
					result.draw, result.err = OpenDailyEgg(result.userID, 1)
					require.NoError(t, result.err)
				}
				if result.draw.Quota > 0 {
					winners++
				}
			}
			assert.Equal(t, 1, winners)
			var inventory DailyEggInventory
			require.NoError(t, db.First(&inventory, "day = ? AND prize_id = ?", now.Format("2006-01-02"), "first").Error)
			assert.Equal(t, 1, inventory.Count)
			var count int64
			require.NoError(t, db.Model(&DailyEggDraw{}).Where("quota > 0").Count(&count).Error)
			assert.EqualValues(t, 1, count)
			for _, user := range users {
				var draw DailyEggDraw
				err := db.Where("user_id = ?", user.Id).First(&draw).Error
				if err == nil {
					status, statusErr := GetDailyEggStatus(user.Id)
					require.NoError(t, statusErr)
					assert.Equal(t, 1, status.FreeDrawUsed)
					assert.Zero(t, status.FreeDrawRemaining)
					_, duplicateErr := OpenDailyEgg(user.Id, 2)
					require.ErrorIs(t, duplicateErr, errDailyEggDrawn)
				}
			}
			var winner DailyEggDraw
			require.NoError(t, db.Where("quota > 0").First(&winner).Error)
			var credited User
			require.NoError(t, db.First(&credited, winner.UserID).Error)
			assert.Equal(t, 1100, credited.Quota)
			assert.Equal(t, 100, credited.BonusQuota)
			assert.Equal(t, 1000, credited.PaidQuota)

			require.NoError(t, db.Model(&Option{}).Where(commonKeyCol+" = ?", DailyEggSettingOption).Update("value", `{"enabled":true,"min_spend_cny":2.5,"egg_count":3,"prizes":[{"id":"second","name":"Second","quota":100,"quantity":2,"probability":10000}]}`).Error)
			concurrentUser := User{Username: "egg-concurrent", Password: "hash", AffCode: "egg-concurrent"}
			require.NoError(t, db.Create(&concurrentUser).Error)
			require.NoError(t, db.Create(&RequestBilling{Id: "egg-concurrent", UserId: concurrentUser.Id, Quota: 250000, Settled: true, CreatedAt: now.Unix()}).Error)
			sameUserResults := make(chan error, 2)
			for range 2 {
				wg.Go(func() {
					_, err := OpenDailyEgg(concurrentUser.Id, 1)
					sameUserResults <- err
				})
			}
			wg.Wait()
			close(sameUserResults)
			successes := 0
			for err := range sameUserResults {
				if err != nil && dialect == "sqlite" && strings.Contains(err.Error(), "locked") {
					_, err = OpenDailyEgg(concurrentUser.Id, 1)
				}
				if err == nil {
					successes++
				} else {
					assert.ErrorIs(t, err, errDailyEggDrawn)
				}
			}
			assert.Equal(t, 1, successes)
			require.NoError(t, db.First(&concurrentUser, concurrentUser.Id).Error)
			assert.Equal(t, 100, concurrentUser.Quota)
			assert.Equal(t, 100, concurrentUser.BonusQuota)
			var logs []Log
			require.NoError(t, LOG_DB.Where("user_id = ? AND type = ?", concurrentUser.Id, LogTypeSystem).Find(&logs).Error)
			require.Len(t, logs, 1)
			assert.Contains(t, logs[0].Content, "Second")
			require.NoError(t, db.Model(&DailyEggDraw{}).Where("user_id = ?", concurrentUser.Id).Count(&count).Error)
			assert.EqualValues(t, 1, count)

			limitUser := User{Username: "egg-limit", Password: "hash", AffCode: "egg-limit", Quota: common.MaxWalletQuota}
			require.NoError(t, db.Create(&limitUser).Error)
			require.NoError(t, db.Create(&RequestBilling{Id: "egg-limit", UserId: limitUser.Id, Quota: 250000, Settled: true, CreatedAt: now.Unix()}).Error)
			require.NoError(t, db.Model(&Option{}).Where(commonKeyCol+" = ?", DailyEggSettingOption).Update("value", `{"enabled":true,"min_spend_cny":2.5,"egg_count":3,"prizes":[{"id":"first","name":"First","quota":100,"quantity":2,"probability":10000}]}`).Error)
			_, err = OpenDailyEgg(limitUser.Id, 1)
			require.Error(t, err)
			require.NoError(t, db.First(&inventory, "day = ? AND prize_id = ?", now.Format("2006-01-02"), "first").Error)
			assert.Equal(t, 1, inventory.Count)
			require.NoError(t, db.Model(&DailyEggDraw{}).Where("user_id = ?", limitUser.Id).Count(&count).Error)
			assert.Zero(t, count)

			tomorrow := now.AddDate(0, 0, 1)
			spend, eligible, err := dailyEggSpend(db, users[0].Id, tomorrow, 2.5, "all")
			require.NoError(t, err)
			assert.False(t, eligible)
			assert.True(t, spend.IsZero())

			taskUser := User{Username: "egg-task", Password: "hash", AffCode: "egg-task"}
			require.NoError(t, db.Create(&taskUser).Error)
			task := Task{TaskID: "egg-task-id", UserId: taskUser.Id, ChannelId: 7, Quota: 250000, Status: TaskStatusInProgress}
			require.NoError(t, db.Create(&task).Error)
			taskBilling := RequestBilling{Id: "egg-task-billing", UserId: taskUser.Id, TaskId: task.TaskID, ChannelId: 7, FundingSource: "subscription", Quota: task.Quota, UsageRecorded: true, CreatedAt: now.Unix()}
			require.NoError(t, db.Create(&taskBilling).Error)
			spend, eligible, err = dailyEggSpend(db, taskUser.Id, now, 2.5, "all")
			require.NoError(t, err)
			assert.False(t, eligible)
			assert.True(t, spend.IsZero())
			require.NoError(t, db.Model(&task).Update("status", TaskStatusSuccess).Error)
			spend, eligible, err = dailyEggSpend(db, taskUser.Id, now, 2.5, "wallet")
			require.NoError(t, err)
			assert.False(t, eligible)
			assert.True(t, spend.IsZero())
			spend, eligible, err = dailyEggSpend(db, taskUser.Id, now, 2.5, "subscription")
			require.NoError(t, err)
			assert.True(t, eligible)
			assert.Equal(t, "2.5", spend.String())
			spend, eligible, err = dailyEggSpend(db, taskUser.Id, now, 2.5, "all")
			require.NoError(t, err)
			assert.True(t, eligible)
			assert.Equal(t, "2.5", spend.String())
			require.NoError(t, db.Model(&task).Update("quota", task.Quota-1).Error)
			_, eligible, err = dailyEggSpend(db, taskUser.Id, now, 2.5, "all")
			require.NoError(t, err)
			assert.False(t, eligible)
		})
	}
}
