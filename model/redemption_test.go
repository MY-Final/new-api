package model

import (
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestSearchRedemptionsFiltersAndPaginates(t *testing.T) {
	require.NoError(t, DB.AutoMigrate(&Redemption{}))
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	t.Cleanup(func() {
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	})

	now := common.GetTimestamp()
	redemptions := []Redemption{
		{Id: 1, Name: "alpha-active", Key: "00000000000000000000000000000001", Status: common.RedemptionCodeStatusEnabled, ExpiredTime: 0, Type: RedemptionTypeReward},
		{Id: 2, Name: "alpha-future", Key: "00000000000000000000000000000002", Status: common.RedemptionCodeStatusEnabled, ExpiredTime: now + 3600, Type: RedemptionTypePaid},
		{Id: 3, Name: "alpha-expired", Key: "00000000000000000000000000000003", Status: common.RedemptionCodeStatusEnabled, ExpiredTime: now - 10, Type: RedemptionTypeReward},
		{Id: 4, Name: "beta-disabled", Key: "00000000000000000000000000000004", Status: common.RedemptionCodeStatusDisabled, ExpiredTime: 0, Type: RedemptionTypePaid},
		{Id: 5, Name: "beta-used", Key: "00000000000000000000000000000005", Status: common.RedemptionCodeStatusUsed, ExpiredTime: 0, Type: RedemptionTypeReward},
	}
	require.NoError(t, DB.Create(&redemptions).Error)

	tests := []struct {
		name           string
		keyword        string
		status         string
		redemptionType string
		startIdx       int
		num            int
		wantTotal      int64
		wantIds        []int
	}{
		{
			name:      "no filters returns all rows",
			num:       10,
			wantTotal: 5,
			wantIds:   []int{5, 4, 3, 2, 1},
		},
		{
			name:      "keyword filters by name prefix",
			keyword:   "alpha",
			num:       10,
			wantTotal: 3,
			wantIds:   []int{3, 2, 1},
		},
		{
			name:      "enabled status excludes expired rows",
			status:    "1",
			num:       10,
			wantTotal: 2,
			wantIds:   []int{2, 1},
		},
		{
			name:      "expired status returns enabled expired rows",
			status:    "expired",
			num:       10,
			wantTotal: 1,
			wantIds:   []int{3},
		},
		{
			name:      "disabled status",
			status:    "2",
			num:       10,
			wantTotal: 1,
			wantIds:   []int{4},
		},
		{
			name:      "used status",
			status:    "3",
			num:       10,
			wantTotal: 1,
			wantIds:   []int{5},
		},
		{
			name:           "paid type",
			redemptionType: RedemptionTypePaid,
			num:            10,
			wantTotal:      2,
			wantIds:        []int{4, 2},
		},
		{
			name:           "reward type",
			redemptionType: RedemptionTypeReward,
			num:            10,
			wantTotal:      3,
			wantIds:        []int{5, 3, 1},
		},
		{
			name:      "pagination keeps unpaged total",
			startIdx:  1,
			num:       2,
			wantTotal: 5,
			wantIds:   []int{4, 3},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rows, total, err := SearchRedemptions(tt.keyword, tt.status, tt.redemptionType, tt.startIdx, tt.num)
			require.NoError(t, err)
			assert.Equal(t, tt.wantTotal, total)
			gotIds := make([]int, 0, len(rows))
			for _, row := range rows {
				gotIds = append(gotIds, row.Id)
			}
			assert.Equal(t, tt.wantIds, gotIds)
		})
	}
}

func TestGetRedemptionSummaryBucketsCountsAndQuota(t *testing.T) {
	require.NoError(t, DB.AutoMigrate(&Redemption{}))
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	t.Cleanup(func() {
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	})

	now := common.GetTimestamp()
	redemptions := []Redemption{
		{Id: 101, Name: "batch-a", Key: "20000000000000000000000000000101", Status: common.RedemptionCodeStatusEnabled, ExpiredTime: 0, Type: RedemptionTypePaid, Quota: 100, PaidQuota: 100},
		{Id: 102, Name: "batch-a", Key: "20000000000000000000000000000102", Status: common.RedemptionCodeStatusEnabled, ExpiredTime: now + 3600, Type: RedemptionTypeReward, Quota: 60, BonusQuota: 60},
		{Id: 103, Name: "batch-b", Key: "20000000000000000000000000000103", Status: common.RedemptionCodeStatusEnabled, ExpiredTime: now - 10, Type: RedemptionTypeReward, Quota: 50, BonusQuota: 50},
		{Id: 104, Name: "batch-b", Key: "20000000000000000000000000000104", Status: common.RedemptionCodeStatusUsed, ExpiredTime: 0, Type: RedemptionTypeReward, Quota: 200, BonusQuota: 200},
		{Id: 105, Name: "batch-b", Key: "20000000000000000000000000000105", Status: common.RedemptionCodeStatusDisabled, ExpiredTime: 0, Type: RedemptionTypeReward, Quota: 30, BonusQuota: 30},
		{Id: 106, Name: "batch-c", Key: "20000000000000000000000000000106", Status: common.RedemptionCodeStatusRefunded, ExpiredTime: 0, Type: RedemptionTypeReward, Quota: 70, BonusQuota: 70},
	}
	require.NoError(t, DB.Create(&redemptions).Error)

	summary, err := GetRedemptionSummary("", "", "")
	require.NoError(t, err)
	assert.Equal(t, int64(6), summary.Total)
	assert.Equal(t, int64(1), summary.Used)
	assert.Equal(t, int64(2), summary.Available)
	assert.Equal(t, int64(1), summary.Expired)
	assert.Equal(t, int64(1), summary.Disabled)
	assert.Equal(t, int64(1), summary.Refunded)
	assert.Equal(t, int64(510), summary.IssuedQuota)
	assert.Equal(t, int64(200), summary.RedeemedQuota)
	assert.Equal(t, int64(200), summary.RedeemedBonusQuota)
	assert.Equal(t, int64(0), summary.RedeemedPaidQuota)
	assert.Equal(t, int64(160), summary.AvailableQuota)
	assert.Equal(t, int64(100), summary.AvailablePaidQuota)
	assert.Equal(t, int64(60), summary.AvailableBonusQuota)
	assert.Equal(t, int64(50), summary.ExpiredQuota)
	assert.Equal(t, int64(30), summary.DisabledQuota)
	assert.Equal(t, int64(70), summary.RefundedQuota)
	assert.Equal(t, int64(1), summary.Paid)
	assert.Equal(t, int64(5), summary.Reward)

	// 汇总必须跟随列表筛选条件，否则卡片数字会和列表口径不一致。
	byKeyword, err := GetRedemptionSummary("batch-a", "", "")
	require.NoError(t, err)
	assert.Equal(t, int64(2), byKeyword.Total)
	assert.Equal(t, int64(2), byKeyword.Available)
	assert.Equal(t, int64(160), byKeyword.AvailableQuota)

	byExpired, err := GetRedemptionSummary("", "expired", "")
	require.NoError(t, err)
	assert.Equal(t, int64(1), byExpired.Total)
	assert.Equal(t, int64(1), byExpired.Expired)
	assert.Equal(t, int64(50), byExpired.ExpiredQuota)

	byPaid, err := GetRedemptionSummary("", "", RedemptionTypePaid)
	require.NoError(t, err)
	assert.Equal(t, int64(1), byPaid.Total)
	assert.Equal(t, int64(100), byPaid.AvailablePaidQuota)
}

func setupRedeemFixture(t *testing.T, quota int) (userId int, key string) {
	t.Helper()
	require.NoError(t, DB.AutoMigrate(&Redemption{}))
	require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
	t.Cleanup(func() {
		require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Unscoped().Delete(&Redemption{}).Error)
		DB.Exec("DELETE FROM users")
		DB.Exec("DELETE FROM logs")
	})

	user := &User{Username: "redeem-user", Password: "password", Status: common.UserStatusEnabled, Quota: 0}
	require.NoError(t, DB.Create(user).Error)

	key = "10000000000000000000000000000001"
	redemption := &Redemption{
		Name:        "redeem-test",
		Key:         key,
		Status:      common.RedemptionCodeStatusEnabled,
		Quota:       quota,
		CreatedTime: common.GetTimestamp(),
	}
	require.NoError(t, DB.Create(redemption).Error)
	return user.Id, key
}

func TestRedeemCreditsQuotaExactlyOnce(t *testing.T) {
	userId, key := setupRedeemFixture(t, 500)

	quota, err := Redeem(key, userId, "192.0.2.10")
	require.NoError(t, err)
	assert.Equal(t, 500, quota)

	var user User
	require.NoError(t, DB.First(&user, "id = ?", userId).Error)
	assert.Equal(t, 500, user.Quota)

	var redemption Redemption
	require.NoError(t, DB.First(&redemption, "name = ?", "redeem-test").Error)
	assert.Equal(t, common.RedemptionCodeStatusUsed, redemption.Status)
	assert.Equal(t, userId, redemption.UsedUserId)

	var logs []Log
	require.NoError(t, LOG_DB.Where("user_id = ? AND type = ?", userId, LogTypeTopup).Find(&logs).Error)
	require.Len(t, logs, 1)
	assert.Equal(t, "192.0.2.10", logs[0].Ip)
	var other map[string]any
	require.NoError(t, common.UnmarshalJsonStr(logs[0].Other, &other))
	adminInfo, ok := other["admin_info"].(map[string]any)
	require.True(t, ok, "expected admin_info in log other: %s", logs[0].Other)
	assert.Equal(t, PaymentMethodRedemption, adminInfo["payment_method"])
	assert.NotEmpty(t, adminInfo["server_ip"])
	assert.NotEmpty(t, adminInfo["version"])

	// Redeeming the same code again must fail and must not credit quota.
	_, err = Redeem(key, userId, "192.0.2.10")
	require.Error(t, err)
	require.NoError(t, DB.First(&user, "id = ?", userId).Error)
	assert.Equal(t, 500, user.Quota)
}

func TestRedeemRejectsWalletOverflow(t *testing.T) {
	userId, key := setupRedeemFixture(t, 11)
	require.NoError(t, DB.Model(&User{}).Where("id = ?", userId).Update("quota", common.MaxWalletQuota-10).Error)

	_, err := Redeem(key, userId, "192.0.2.10")
	require.ErrorIs(t, err, ErrRedeemFailed)

	var user User
	require.NoError(t, DB.First(&user, "id = ?", userId).Error)
	assert.Equal(t, common.MaxWalletQuota-10, user.Quota)

	var redemption Redemption
	require.NoError(t, DB.First(&redemption, "key = ?", key).Error)
	assert.Equal(t, common.RedemptionCodeStatusEnabled, redemption.Status)
}

func TestRedemptionQuotaRejectsWalletOverflow(t *testing.T) {
	setupRedeemFixture(t, 500)

	redemption := &Redemption{
		Name:        "overflow-redemption",
		Key:         "10000000000000000000000000000002",
		Status:      common.RedemptionCodeStatusEnabled,
		Quota:       common.MaxWalletQuota + 1,
		CreatedTime: common.GetTimestamp(),
	}
	require.Error(t, redemption.Insert())
}

// Exactly one of several concurrent redeems of the same code may win, and
// quota must be credited exactly once.
func TestRedeemConcurrentSingleSuccess(t *testing.T) {
	userId, key := setupRedeemFixture(t, 300)

	const goroutines = 5
	successes := make([]bool, goroutines)
	var wg sync.WaitGroup
	wg.Add(goroutines)
	for i := range goroutines {
		go func(idx int) {
			defer wg.Done()
			if _, err := Redeem(key, userId, "192.0.2.10"); err == nil {
				successes[idx] = true
			}
		}(i)
	}
	wg.Wait()

	successCount := 0
	for _, ok := range successes {
		if ok {
			successCount++
		}
	}
	assert.Equal(t, 1, successCount, "exactly one concurrent redeem should succeed")

	var user User
	require.NoError(t, DB.First(&user, "id = ?", userId).Error)
	assert.Equal(t, 300, user.Quota, "quota must be credited exactly once")
}

func TestBatchRedemptionOperationsProtectUsedCodesAndDeduplicate(t *testing.T) {
	truncateTables(t)

	available := &Redemption{
		Name:   "available",
		Key:    "batch-available-code",
		Quota:  100,
		Status: common.RedemptionCodeStatusEnabled,
		Type:   RedemptionTypeReward,
	}
	used := &Redemption{
		Name:   "used",
		Key:    "batch-used-code",
		Quota:  200,
		Status: common.RedemptionCodeStatusUsed,
		Type:   RedemptionTypePaid,
	}
	require.NoError(t, DB.Create(available).Error)
	require.NoError(t, DB.Create(used).Error)

	name := "renamed"
	redemptionType := RedemptionTypePaid
	quota := 500
	status := common.RedemptionCodeStatusDisabled
	count, err := BatchUpdateRedemptions(
		[]int{available.Id, available.Id},
		&name,
		&redemptionType,
		&quota,
		&status,
	)
	require.NoError(t, err)
	assert.Equal(t, 1, count)

	var updated Redemption
	require.NoError(t, DB.First(&updated, available.Id).Error)
	assert.Equal(t, name, updated.Name)
	assert.Equal(t, redemptionType, updated.Type)
	assert.Equal(t, quota, updated.Quota)
	assert.Equal(t, status, updated.Status)

	failedName := "should-not-apply"
	failedQuota := 999
	_, err = BatchUpdateRedemptions([]int{available.Id, used.Id}, &failedName, nil, &failedQuota, nil)
	require.Error(t, err)
	require.NoError(t, DB.First(&updated, available.Id).Error)
	assert.Equal(t, name, updated.Name)
	assert.Equal(t, quota, updated.Quota)

	deleted, err := BatchDeleteRedemptions([]int{available.Id, available.Id})
	require.NoError(t, err)
	assert.Equal(t, 1, deleted)

	_, err = BatchDeleteRedemptions([]int{used.Id})
	require.Error(t, err)
}
