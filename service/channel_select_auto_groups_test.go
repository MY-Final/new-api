package service

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func setupChannelSelectAutoGroupsTest(t *testing.T) *gorm.DB {
	t.Helper()

	originalDB := model.DB
	originalMemoryCacheEnabled := common.MemoryCacheEnabled
	originalRetryTimes := common.RetryTimes
	originalAutoGroups := setting.AutoGroups2JsonString()
	originalUsableGroups := setting.UserUsableGroups2JSONString()
	originalGroupRatios := ratio_setting.GroupRatio2JSONString()
	originalMaxTokenAutoGroups := setting.GetMaxTokenAutoGroups()

	dsn := fmt.Sprintf("file:%s?mode=memory&cache=shared", strings.ReplaceAll(t.Name(), "/", "_"))
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.Channel{}, &model.Ability{}))
	model.DB = db
	common.MemoryCacheEnabled = true
	common.RetryTimes = 0

	require.NoError(t, setting.UpdateAutoGroupsByJsonString(`[]`))
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"default":"Default","vip":"VIP"}`))
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"vip":2}`))
	require.NoError(t, setting.UpdateMaxTokenAutoGroups("2"))

	t.Cleanup(func() {
		model.DB = originalDB
		common.MemoryCacheEnabled = originalMemoryCacheEnabled
		common.RetryTimes = originalRetryTimes
		require.NoError(t, setting.UpdateAutoGroupsByJsonString(originalAutoGroups))
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(originalUsableGroups))
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(originalGroupRatios))
		require.NoError(t, setting.UpdateMaxTokenAutoGroups(fmt.Sprintf("%d", originalMaxTokenAutoGroups)))

		if originalMemoryCacheEnabled && originalDB != nil &&
			originalDB.Migrator().HasTable(&model.Channel{}) && originalDB.Migrator().HasTable(&model.Ability{}) {
			model.InitChannelCache()
		}
		sqlDB, err := db.DB()
		if err == nil {
			require.NoError(t, sqlDB.Close())
		}
	})

	return db
}

func createChannelSelectAutoGroupsChannel(t *testing.T, db *gorm.DB, id int, group, modelName string) {
	t.Helper()
	priority := int64(0)
	weight := uint(100)
	require.NoError(t, db.Create(&model.Channel{
		Id:       id,
		Type:     constant.ChannelTypeOpenAI,
		Key:      fmt.Sprintf("key-%d", id),
		Status:   common.ChannelStatusEnabled,
		Name:     fmt.Sprintf("channel-%d", id),
		Weight:   &weight,
		Models:   modelName,
		Group:    group,
		Priority: &priority,
	}).Error)
	require.NoError(t, db.Create(&model.Ability{
		Group:     group,
		Model:     modelName,
		ChannelId: id,
		Enabled:   true,
		Priority:  &priority,
		Weight:    weight,
	}).Error)
}

func TestCacheGetRandomSatisfiedChannelUsesTokenAutoGroupsWhenGlobalAutoIsEmpty(t *testing.T) {
	db := setupChannelSelectAutoGroupsTest(t)
	const modelName = "auto-groups-runtime-model"
	createChannelSelectAutoGroupsChannel(t, db, 2101, "vip", modelName)
	createChannelSelectAutoGroupsChannel(t, db, 2102, "default", modelName)
	model.InitChannelCache()

	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	common.SetContextKey(ctx, constant.ContextKeyUserGroup, "default")
	common.SetContextKey(ctx, constant.ContextKeyTokenAutoGroups, []string{"vip", "default"})
	common.SetContextKey(ctx, constant.ContextKeyTokenCrossGroupRetry, true)

	retry := 0
	param := &RetryParam{
		Ctx:         ctx,
		TokenGroup:  "auto",
		ModelName:   modelName,
		RequestPath: "/v1/chat/completions",
		Retry:       &retry,
	}

	first, selectedGroup, err := CacheGetRandomSatisfiedChannel(param)
	require.NoError(t, err)
	require.NotNil(t, first)
	assert.Equal(t, 2101, first.Id)
	assert.Equal(t, "vip", selectedGroup)
	assert.Equal(t, "vip", common.GetContextKeyString(ctx, constant.ContextKeyAutoGroup))
	assert.Empty(t, setting.GetAutoGroups(), "the selection must not depend on the global Auto list")

	param.IncreaseRetry()
	second, selectedGroup, err := CacheGetRandomSatisfiedChannel(param)
	require.NoError(t, err)
	require.NotNil(t, second)
	assert.Equal(t, 2102, second.Id)
	assert.Equal(t, "default", selectedGroup)
	assert.Equal(t, "default", common.GetContextKeyString(ctx, constant.ContextKeyAutoGroup))
}

func TestAutoChannelSelectionRespectsSubscriptionRoutes(t *testing.T) {
	database := setupChannelSelectAutoGroupsTest(t)
	require.NoError(t, database.AutoMigrate(&model.UserSubscription{}, &model.UserSubscriptionRouteGroup{}))
	require.NoError(t, setting.UpdateAutoGroupsByJsonString(`["default","vip"]`))
	const sharedModel = "shared-model"
	createChannelSelectAutoGroupsChannel(t, database, 2201, "default", sharedModel)
	createChannelSelectAutoGroupsChannel(t, database, 2202, "vip", sharedModel)
	createChannelSelectAutoGroupsChannel(t, database, 2203, "default", "wallet-model")
	require.NoError(t, database.Create(&model.Ability{Group: "vip", Model: "offline-model", ChannelId: 2204, Enabled: false}).Error)
	model.InitChannelCache()
	now := common.GetTimestamp()
	subscription := model.UserSubscription{UserId: 1, Status: "active", StartTime: now - 60, EndTime: now + 3600}
	require.NoError(t, database.Create(&subscription).Error)
	require.NoError(t, model.SnapshotPlanRouteGroupsTx(database, subscription.Id, []string{"vip"}))

	for _, test := range []struct {
		name       string
		userID     int
		preference string
		groups     []string
		wantGroup  string
	}{
		{"subscription first", 1, "subscription_first", nil, "vip"},
		{"subscription only", 1, "subscription_only", []string{"default", "vip"}, "vip"},
		{"default preference", 1, "", []string{"vip", "default"}, "vip"},
		{"wallet first", 1, "wallet_first", nil, "default"},
		{"wallet only", 1, "wallet_only", nil, "default"},
		{"never subscribed", 2, "subscription_first", nil, "default"},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/messages", nil)
			ctx.Set("id", test.userID)
			common.SetContextKey(ctx, constant.ContextKeyUserGroup, "default")
			common.SetContextKey(ctx, constant.ContextKeyUserSetting, dto.UserSetting{BillingPreference: test.preference})
			common.SetContextKey(ctx, constant.ContextKeyTokenCrossGroupRetry, true)
			if test.groups != nil {
				common.SetContextKey(ctx, constant.ContextKeyTokenAutoGroups, test.groups)
			}
			param := &RetryParam{Ctx: ctx, TokenGroup: "auto", ModelName: sharedModel}
			channel, group, selectErr := SelectChannelForRequest(ctx, sharedModel, param)
			require.Nil(t, selectErr)
			require.NotNil(t, channel)
			assert.Equal(t, test.wantGroup, channel.Group)
			assert.Equal(t, test.wantGroup, group)
			assert.Equal(t, test.wantGroup, common.GetContextKeyString(ctx, constant.ContextKeyAutoGroup))
			if test.wantGroup == "vip" {
				param.IncreaseRetry()
				next, _, err := CacheGetRandomSatisfiedChannel(param)
				require.NoError(t, err)
				assert.Nil(t, next, "a retry must not switch to a wallet-only group")
			}
		})
	}

	for _, test := range []struct {
		name      string
		groups    []string
		modelName string
		status    int
		messageID string
	}{
		{"model outside plan", []string{"default", "vip"}, "wallet-model", http.StatusForbidden, i18n.MsgDistributorSubscriptionModelUnavailable},
		{"token excludes plan", []string{"default"}, sharedModel, http.StatusForbidden, i18n.MsgDistributorNoSubscriptionGroup},
		{"channel offline", []string{"vip"}, "offline-model", http.StatusServiceUnavailable, i18n.MsgDistributorNoAvailableChannel},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/messages", nil)
			ctx.Set("id", 1)
			common.SetContextKey(ctx, constant.ContextKeyUserGroup, "default")
			common.SetContextKey(ctx, constant.ContextKeyTokenAutoGroups, test.groups)
			param := &RetryParam{Ctx: ctx, TokenGroup: "auto", ModelName: test.modelName}
			channel, _, selectErr := SelectChannelForRequest(ctx, test.modelName, param)
			require.NotNil(t, selectErr)
			assert.Nil(t, channel)
			assert.Equal(t, test.status, selectErr.StatusCode)
			assert.Equal(t, test.messageID, selectErr.MessageID)
		})
	}
}
