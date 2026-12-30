package model

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestGetUserBillingHistoryMergesTopupsAndRedemptions(t *testing.T) {
	truncateTables(t)
	user := &User{Username: "billing-history-user", Status: common.UserStatusEnabled}
	require.NoError(t, DB.Create(user).Error)
	now := common.GetTimestamp()

	require.NoError(t, DB.Create(&TopUp{
		UserId:        user.Id,
		Amount:        10,
		Money:         10,
		TradeNo:       "billing-topup",
		CreateTime:    now - 10,
		Status:        common.TopUpStatusSuccess,
		Source:        TopUpSourceTopup,
		CreditedQuota: 1000,
	}).Error)
	require.NoError(t, DB.Create(&Redemption{
		UserId:       user.Id,
		Key:          "billing-redemption-key",
		Name:         "billing-redemption",
		Status:       common.RedemptionCodeStatusUsed,
		Type:         RedemptionTypePaid,
		PaidQuota:    1500,
		BonusQuota:   500,
		RedeemedTime: now - 5,
		UsedUserId:   user.Id,
	}).Error)

	records, total, err := GetUserBillingHistory(user.Id, "", &common.PageInfo{Page: 1, PageSize: 10})
	require.NoError(t, err)
	assert.Equal(t, int64(2), total)
	require.Len(t, records, 2)
	assert.Equal(t, BillingRecordTypeRedemption, records[0].RecordType)
	assert.Equal(t, "billing-redemption-key", records[0].RedemptionKey)
	assert.Equal(t, 2000, records[0].RedemptionQuota)
	assert.Equal(t, 1500, records[0].RedemptionPaidQuota)
	assert.Equal(t, 500, records[0].RedemptionBonusQuota)
	assert.Equal(t, BillingRecordTypeTopup, records[1].RecordType)
}

func TestGetUserBillingHistoryManualCredit(t *testing.T) {
	truncateTables(t)
	now := common.GetTimestamp()
	credit := FinancialOperation{OperationKey: "history-credit", OperationType: FinancialOperationManualCredit, TargetUserId: 42, TargetMainDelta: 600, TargetPaidDelta: 500, TargetBonusDelta: 100, CreatedAt: now - 5, Reason: "internal note"}
	require.NoError(t, DB.Create(&credit).Error)
	require.NoError(t, DB.Create(&FinancialOperation{OperationKey: "other-credit", OperationType: FinancialOperationManualCredit, TargetUserId: 43, CreatedAt: now}).Error)
	require.NoError(t, DB.Create(&FinancialOperation{OperationKey: "old-credit", OperationType: FinancialOperationManualCredit, TargetUserId: 42, CreatedAt: 1}).Error)
	require.NoError(t, DB.Create(&TopUp{UserId: 42, TradeNo: "history-online", CreateTime: now}).Error)
	records, total, err := GetUserBillingHistory(42, "", &common.PageInfo{Page: 2, PageSize: 1})
	require.NoError(t, err)
	require.Len(t, records, 1)
	assert.EqualValues(t, 2, total)
	assert.Equal(t, "manual_credit", records[0].RecordType)
	assert.Equal(t, 600, records[0].CreditedQuota)
	assert.Equal(t, 500, records[0].PaidQuota)
	assert.Equal(t, 100, records[0].BonusQuota)
	assert.Equal(t, credit.Reason, records[0].Reason)
	assert.Contains(t, records[0].TradeNo, "MC-")
	found, count, err := GetUserBillingHistory(42, records[0].TradeNo, &common.PageInfo{Page: 1, PageSize: 10})
	require.NoError(t, err)
	assert.EqualValues(t, 1, count)
	assert.Equal(t, records, found)
}

func TestBillingHistoryDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			previousDB, previousType, previousPath := DB, common.MainDatabaseType(), common.SQLitePath
			t.Cleanup(func() {
				DB, common.SQLitePath = previousDB, previousPath
				common.SetMainDatabaseType(previousType)
				initCol()
			})
			dsn := "local"
			switch dialect {
			case "sqlite":
				common.SQLitePath = filepath.Join(t.TempDir(), "history.db")
			case "mysql":
				dsn = os.Getenv("TEST_MYSQL_DSN")
			case "postgres":
				dsn = os.Getenv("TEST_POSTGRES_DSN")
			}
			if dsn == "" {
				t.Skip("test database DSN is not configured")
			}
			t.Setenv("BILLING_HISTORY_TEST_DSN", dsn)
			db, dbType, err := chooseDB("BILLING_HISTORY_TEST_DSN", false)
			require.NoError(t, err)
			conn, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, conn.Close()) })
			DB = db
			common.SetMainDatabaseType(dbType)
			initCol()
			tables := []any{&User{}, &FinancialOperation{}, &TopUp{}, &Redemption{}}
			for _, table := range tables {
				require.False(t, db.Migrator().HasTable(table), "requires an empty database")
			}
			t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(tables...)) })
			require.NoError(t, db.AutoMigrate(tables...))
			versionQuery := "SELECT version()"
			if dialect == "sqlite" {
				versionQuery = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
			t.Log(version)

			alice := User{Username: "alice", AffCode: "alice"}
			bob := User{Username: "bob", AffCode: "bob"}
			require.NoError(t, db.Create(&alice).Error)
			require.NoError(t, db.Create(&bob).Error)
			credit := FinancialOperation{
				OperationType: FinancialOperationManualCredit, OperationKey: "manual", TargetUserId: alice.Id,
				TargetMainDelta: 1500, TargetPaidDelta: 1000, TargetBonusDelta: 500, CreatedAt: 100,
				PaymentChannel: "wechat", Reason: "线下实充_补赠", SourceId: "private-reference",
			}
			require.NoError(t, db.Create(&credit).Error)
			require.NoError(t, db.Create(&FinancialOperation{OperationKey: "penalty", TargetUserId: alice.Id, OperationType: FinancialOperationPenalty}).Error)
			code := Redemption{UserId: bob.Id, UsedUserId: alice.Id, Key: "paid_key", Name: "shop", RedeemedTime: 100,
				Status: common.RedemptionCodeStatusUsed, Type: RedemptionTypePaid, PaidQuota: 2000, BonusQuota: 100}
			require.NoError(t, db.Create(&code).Error)
			require.NoError(t, db.Delete(&code).Error)
			require.NoError(t, db.Create(&Redemption{UserId: alice.Id, UsedUserId: bob.Id, Key: "bob_key", Name: "shop", RedeemedTime: 200,
				Status: common.RedemptionCodeStatusRefunded, Quota: 300, RefundReason: "refund"}).Error)
			require.NoError(t, db.Create(&Redemption{UserId: alice.Id, Key: "unused", Name: "shop", Quota: 100}).Error)
			require.NoError(t, db.Create(&TopUp{UserId: alice.Id, TradeNo: "sub", Source: TopUpSourceSubscription, CreateTime: 300}).Error)
			require.NoError(t, db.Create(&TopUp{UserId: bob.Id, TradeNo: "online", CreateTime: 100, Status: common.TopUpStatusPending}).Error)

			page := &common.PageInfo{Page: 1, PageSize: 2}
			all, total, err := ListBillingHistory(BillingHistoryFilter{Admin: true}, page)
			require.NoError(t, err)
			assert.EqualValues(t, 4, total)
			require.Len(t, all, 2)
			assert.Equal(t, "bob", all[0].Username)
			assert.Equal(t, common.TopUpStatusRefunded, all[0].Status)
			assert.Equal(t, "alice", all[1].Username)
			assert.Equal(t, credit.Reason, all[1].Reason)
			assert.Equal(t, "wechat", all[1].PaymentMethod)
			page.Page = 2
			all, _, err = ListBillingHistory(BillingHistoryFilter{Admin: true}, page)
			require.NoError(t, err)
			require.Len(t, all, 2)
			assert.Equal(t, code.Key, all[0].RedemptionKey)
			assert.Equal(t, "online", all[1].TradeNo)

			atBoundary := BillingHistoryFilter{Admin: true, StartTime: 100, EndTime: 100}
			all, total, err = ListBillingHistory(atBoundary, page)
			require.NoError(t, err)
			assert.EqualValues(t, 3, total)
			require.Len(t, all, 1)
			assert.Equal(t, "online", all[0].TradeNo)

			page.Page = 1
			all, total, err = ListBillingHistory(BillingHistoryFilter{Admin: true, StartTime: 101}, page)
			require.NoError(t, err)
			assert.EqualValues(t, 1, total)
			require.Len(t, all, 1)
			assert.Equal(t, "bob_key", all[0].RedemptionKey)

			for _, filter := range []BillingHistoryFilter{
				{UserID: alice.Id, Keyword: "shop"},
				{UserID: alice.Id, Keyword: "shop", StartTime: 100, EndTime: 200},
				{Admin: true, Keyword: "shop", EndTime: 199},
				{UserID: alice.Id, RecordType: BillingRecordTypeRedemption, Keyword: "paid_"},
				{Admin: true, UserID: alice.Id, RecordType: BillingRecordTypeRedemption},
			} {
				items, count, err := ListBillingHistory(filter, page)
				require.NoError(t, err)
				require.EqualValues(t, 1, count)
				require.Len(t, items, 1)
				assert.Equal(t, code.Key, items[0].RedemptionKey)
				assert.Equal(t, 2100, items[0].RedemptionQuota)
			}
			items, count, err := ListBillingHistory(BillingHistoryFilter{UserID: alice.Id, Keyword: "实充_"}, page)
			require.NoError(t, err)
			require.EqualValues(t, 1, count)
			require.Len(t, items, 1)
			assert.Equal(t, credit.Reason, items[0].Reason)
			data, err := common.Marshal(items)
			require.NoError(t, err)
			assert.NotContains(t, string(data), credit.SourceId)
			assert.NotContains(t, string(data), "username")
			for _, filter := range []BillingHistoryFilter{
				{},
				{UserID: bob.Id, Keyword: "补赠"},
				{UserID: alice.Id, Keyword: "%"},
				{Admin: true, EndTime: 99},
				{UserID: alice.Id, StartTime: 101},
				{UserID: alice.Id, RecordType: BillingRecordTypeTopup},
			} {
				items, count, err := ListBillingHistory(filter, page)
				require.NoError(t, err)
				assert.Zero(t, count)
				assert.Empty(t, items)
			}
			_, _, err = ListBillingHistory(BillingHistoryFilter{Admin: true, RecordType: "penalty"}, page)
			assert.Error(t, err)
			_, _, err = ListBillingHistory(BillingHistoryFilter{UserID: alice.Id, StartTime: 200, EndTime: 100}, page)
			assert.Error(t, err)
		})
	}
}

func TestGetUserBillingHistorySearchesRedemptionCode(t *testing.T) {
	truncateTables(t)
	user := &User{Username: "billing-search-user", Status: common.UserStatusEnabled}
	require.NoError(t, DB.Create(user).Error)
	otherUser := &User{
		Username: "billing-search-other-user",
		Status:   common.UserStatusEnabled,
		AffCode:  "billing-search-other-code",
	}
	require.NoError(t, DB.Create(otherUser).Error)

	require.NoError(t, DB.Create(&Redemption{
		UserId:       user.Id,
		Key:          "billing-search-key",
		Name:         "billing-search-code",
		Status:       common.RedemptionCodeStatusUsed,
		Type:         RedemptionTypeReward,
		Quota:        500,
		RedeemedTime: common.GetTimestamp(),
		UsedUserId:   user.Id,
	}).Error)
	require.NoError(t, DB.Create(&Redemption{
		UserId:       otherUser.Id,
		Key:          "billing-other-key",
		Name:         "billing-search-key",
		Status:       common.RedemptionCodeStatusUsed,
		Type:         RedemptionTypeReward,
		Quota:        500,
		RedeemedTime: common.GetTimestamp(),
		UsedUserId:   otherUser.Id,
	}).Error)

	records, total, err := GetUserBillingHistory(user.Id, "billing-search-key", &common.PageInfo{Page: 1, PageSize: 10})
	require.NoError(t, err)
	assert.Equal(t, int64(1), total)
	require.Len(t, records, 1)
	assert.Equal(t, BillingRecordTypeRedemption, records[0].RecordType)
	assert.Zero(t, records[0].RedemptionPaidQuota)
	assert.Equal(t, 500, records[0].RedemptionBonusQuota)
}
