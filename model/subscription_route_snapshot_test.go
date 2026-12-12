package model

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func newSubscriptionSnapshotTestContext() *gin.Context {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	return c
}

func TestSubscriptionRouteSnapshotMatchesDatabaseLookups(t *testing.T) {
	truncateTables(t)
	now := common.GetTimestamp()
	user := User{Username: "snapshot-user", Password: "unused", Status: common.UserStatusEnabled, Group: "default"}
	require.NoError(t, DB.Create(&user).Error)

	newest := UserSubscription{
		UserId: user.Id, Status: "active", StartTime: now - 10, EndTime: now + 200,
		MaxOutputTokens: 2000, MaxConcurrency: 0, AllowWalletOverflow: true,
	}
	older := UserSubscription{
		UserId: user.Id, Status: "active", StartTime: now - 10, EndTime: now + 100,
		MaxOutputTokens: 1000, MaxConcurrency: 5, AllowWalletOverflow: false,
	}
	other := UserSubscription{
		UserId: user.Id, Status: "active", StartTime: now - 10, EndTime: now + 150,
		MaxOutputTokens: 1500,
	}
	expired := UserSubscription{
		UserId: user.Id, Status: "active", StartTime: now - 100, EndTime: now - 1,
		MaxOutputTokens: 9000,
	}
	require.NoError(t, DB.Create(&newest).Error)
	require.NoError(t, DB.Create(&older).Error)
	require.NoError(t, DB.Create(&other).Error)
	require.NoError(t, DB.Create(&expired).Error)

	for _, row := range []UserSubscriptionRouteGroup{
		{UserSubscriptionId: newest.Id, GroupName: "vip", Ratio: 2, CostRatio: 0.4, SortOrder: 2},
		{UserSubscriptionId: older.Id, GroupName: "vip", Ratio: 1, CostRatio: 0.5, SortOrder: 2},
		{UserSubscriptionId: other.Id, GroupName: "svip", Ratio: 3, CostRatio: 0.3, SortOrder: 1},
		{UserSubscriptionId: expired.Id, GroupName: "expired-only", Ratio: 9, CostRatio: 9},
	} {
		require.NoError(t, DB.Create(&row).Error)
	}

	c := newSubscriptionSnapshotTestContext()
	gotGroups, err := GetActiveSubscriptionRouteGroupsWithContext(c, user.Id)
	require.NoError(t, err)
	wantGroups, err := GetActiveSubscriptionRouteGroups(user.Id)
	require.NoError(t, err)
	assert.Equal(t, wantGroups, gotGroups)
	assert.False(t, slices.Contains(gotGroups, "expired-only"))

	route, err := GetActiveSubscriptionRouteWithContext(c, user.Id, "vip")
	require.NoError(t, err)
	require.NotNil(t, route)
	assert.Equal(t, older.Id, route.SubscriptionId)
	assert.EqualValues(t, 1000, route.MaxOutputTokens)
	assert.EqualValues(t, 1, route.Ratio)
	assert.EqualValues(t, 0.5, route.CostRatio)
	routes, err := GetActiveSubscriptionRoutesWithContext(c, user.Id, "vip")
	require.NoError(t, err)
	require.Len(t, routes, 2)
	assert.Equal(t, *route, routes[0])
	assert.Equal(t, newest.Id, routes[1].SubscriptionId)
	assert.Zero(t, routes[1].MaxConcurrency)

	covered, err := HasActiveSubscriptionForGroupWithContext(c, user.Id, "vip")
	require.NoError(t, err)
	assert.True(t, covered)
	covered, err = HasActiveSubscriptionForGroupWithContext(c, user.Id, "expired-only")
	require.NoError(t, err)
	assert.False(t, covered)

	subscriptionID, limit, err := GetActiveSubscriptionConcurrencyWithContext(c, user.Id, "vip")
	require.NoError(t, err)
	assert.Equal(t, older.Id, subscriptionID)
	assert.Equal(t, 5, limit)
}

func TestSubscriptionRouteSnapshotReturnsEmptyGroupsForUserWithoutSubscriptions(t *testing.T) {
	truncateTables(t)
	user := User{Username: "snapshot-empty-user", Password: "unused", Status: common.UserStatusEnabled, Group: "default"}
	require.NoError(t, DB.Create(&user).Error)

	c := newSubscriptionSnapshotTestContext()
	groups, err := GetActiveSubscriptionRouteGroupsWithContext(c, user.Id)
	require.NoError(t, err)
	assert.NotNil(t, groups)
	assert.Empty(t, groups)
	route, err := GetActiveSubscriptionRouteWithContext(c, user.Id, "vip")
	require.NoError(t, err)
	assert.Nil(t, route)
	covered, err := HasActiveSubscriptionForGroupWithContext(c, user.Id, "vip")
	require.NoError(t, err)
	assert.False(t, covered)
	subscriptionID, limit, err := GetActiveSubscriptionConcurrencyWithContext(c, user.Id, "vip")
	require.NoError(t, err)
	assert.Zero(t, subscriptionID)
	assert.Zero(t, limit)
}

func TestExpireDueSubscriptionsForUserWithContextSkipsUntilDue(t *testing.T) {
	truncateTables(t)
	now := common.GetTimestamp()
	user := User{Username: "snapshot-expiry-user", Password: "unused", Status: common.UserStatusEnabled, Group: "default"}
	require.NoError(t, DB.Create(&user).Error)
	subscription := UserSubscription{
		UserId: user.Id, Status: "active", StartTime: now - 10, EndTime: now + 3600,
		MaxOutputTokens: 1024,
	}
	require.NoError(t, DB.Create(&subscription).Error)
	require.NoError(t, DB.Create(&UserSubscriptionRouteGroup{
		UserSubscriptionId: subscription.Id, GroupName: "vip", Ratio: 1,
	}).Error)

	c := newSubscriptionSnapshotTestContext()
	expired, err := ExpireDueSubscriptionsForUserWithContext(c, user.Id)
	require.NoError(t, err)
	assert.Zero(t, expired)
	route, err := GetActiveSubscriptionRouteWithContext(c, user.Id, "vip")
	require.NoError(t, err)
	require.NotNil(t, route)

	require.NoError(t, DB.Model(&UserSubscription{}).
		Where("id = ?", subscription.Id).
		Update("end_time", now-1).Error)

	// A new request rebuilds the snapshot and observes the expired end time.
	next := newSubscriptionSnapshotTestContext()
	expired, err = ExpireDueSubscriptionsForUserWithContext(next, user.Id)
	require.NoError(t, err)
	assert.Equal(t, 1, expired)
	var stored UserSubscription
	require.NoError(t, DB.First(&stored, subscription.Id).Error)
	assert.Equal(t, "expired", stored.Status)

	route, err = GetActiveSubscriptionRouteWithContext(next, user.Id, "vip")
	require.NoError(t, err)
	assert.Nil(t, route)
}
