package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type userUsageResponse struct {
	Success bool             `json:"success"`
	Message string           `json:"message"`
	Data    *model.UserUsage `json:"data"`
}

func performUserUsageRequest(t *testing.T, operatorRole int, targetID int, query string) userUsageResponse {
	t.Helper()
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", targetID)}}
	context.Set("role", operatorRole)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/user/usage?"+query, nil)

	GetUserUsage(context)
	var response userUsageResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	return response
}

func TestGetUserUsageAllowsAdminToQueryCommonUser(t *testing.T) {
	db := setupManageUserTestDB(t)
	user := model.User{Username: "usage-controller-user", Password: "password123", Role: common.RoleCommonUser}
	require.NoError(t, db.Create(&user).Error)
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		UserId: user.Id, CreatedAt: 1500, Type: model.LogTypeConsume, PromptTokens: 8,
		CompletionTokens: 2, Quota: 30, ModelName: "controller-model",
	}).Error)

	response := performUserUsageRequest(t, common.RoleAdminUser, user.Id, "start_timestamp=1000&end_timestamp=2000")
	require.True(t, response.Success, response.Message)
	require.NotNil(t, response.Data)
	require.Equal(t, int64(1), response.Data.Summary.RequestCount)
	require.Equal(t, int64(10), response.Data.Summary.TotalTokens)
	require.Equal(t, int64(30), response.Data.Summary.NetQuota)
}

func TestGetUserUsageRejectsSameOrHigherRole(t *testing.T) {
	db := setupManageUserTestDB(t)
	admin := model.User{Username: "usage-controller-admin", Password: "password123", Role: common.RoleAdminUser}
	require.NoError(t, db.Create(&admin).Error)

	response := performUserUsageRequest(t, common.RoleAdminUser, admin.Id, "start_timestamp=1000&end_timestamp=2000")
	require.False(t, response.Success)
	require.Nil(t, response.Data)

	response = performUserUsageRequest(t, common.RoleAdminUser, admin.Id, "start_timestamp=bad&end_timestamp=2000")
	require.False(t, response.Success)
}

func TestGetUserUsageRejectsRangesOverThirtyOneDays(t *testing.T) {
	db := setupManageUserTestDB(t)
	user := model.User{Username: "usage-controller-range", Password: "password123", Role: common.RoleCommonUser}
	require.NoError(t, db.Create(&user).Error)

	response := performUserUsageRequest(t, common.RoleAdminUser, user.Id, "start_timestamp=1000&end_timestamp=2679401")
	require.False(t, response.Success)
}

func TestGetMyUsageIgnoresUserIDQueryParameter(t *testing.T) {
	db := setupManageUserTestDB(t)
	user := model.User{Username: "usage-self-user", Password: "password123", Role: common.RoleCommonUser, AffCode: "usage-self-user-aff"}
	otherUser := model.User{Username: "usage-self-other", Password: "password123", Role: common.RoleCommonUser, AffCode: "usage-self-other-aff"}
	require.NoError(t, db.Create(&user).Error)
	require.NoError(t, db.Create(&otherUser).Error)
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		UserId: user.Id, CreatedAt: 1500, Type: model.LogTypeConsume, PromptTokens: 8,
		CompletionTokens: 2, Quota: 30, ModelName: "self-model",
	}).Error)
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		UserId: otherUser.Id, CreatedAt: 1500, Type: model.LogTypeConsume, PromptTokens: 80,
		CompletionTokens: 20, Quota: 300, ModelName: "other-model",
	}).Error)

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Set("id", user.Id)
	context.Request = httptest.NewRequest(
		http.MethodGet,
		"/api/statistics/my?start_timestamp=1000&end_timestamp=2000&user_id="+fmt.Sprintf("%d", otherUser.Id),
		nil,
	)

	GetMyUsageStatistics(context)
	var response userUsageResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success, response.Message)
	require.NotNil(t, response.Data)
	require.Equal(t, user.Id, response.Data.User.Id)
	require.Equal(t, int64(1), response.Data.Summary.RequestCount)
	require.Equal(t, int64(30), response.Data.Summary.UserCost)
}

func TestMyUsageLocalCalendar(t *testing.T) {
	db := setupManageUserTestDB(t)
	user := model.User{Username: "local-day", Role: common.RoleCommonUser}
	require.NoError(t, db.Create(&user).Error)
	start := time.Date(2026, 12, 29, 16, 0, 0, 0, time.UTC).Unix()
	for _, entry := range []model.Log{
		{CreatedAt: start - 1, Type: model.LogTypeConsume, Quota: 100},
		{CreatedAt: start, Type: model.LogTypeConsume, Quota: 40, PromptTokens: 7},
		{CreatedAt: start + 100, Type: model.LogTypeRefund, Quota: 10},
		{CreatedAt: start + 86399, Type: model.LogTypeConsume, Quota: 20, CompletionTokens: 3},
		{CreatedAt: start + 86400, Type: model.LogTypeConsume, Quota: 200},
	} {
		entry.UserId = user.Id
		require.NoError(t, model.LOG_DB.Create(&entry).Error)
	}
	query := func(zone string) userUsageResponse {
		recorder := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(recorder)
		ctx.Set("id", user.Id)
		url := fmt.Sprintf("/api/statistics/my/?start_timestamp=%d&end_timestamp=%d&timezone=%s", start, start+86399, zone)
		ctx.Request = httptest.NewRequest(http.MethodGet, url, nil)
		GetMyUsageStatistics(ctx)
		var response userUsageResponse
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
		return response
	}
	local := query("Asia/Shanghai")
	require.True(t, local.Success, local.Message)
	require.NotNil(t, local.Data)
	require.Len(t, local.Data.Daily, 1)
	assert.Equal(t, "2026-12-30", local.Data.Daily[0].Day)
	assert.EqualValues(t, 50, local.Data.Summary.UserCost)
	require.Len(t, local.Data.Hourly, 2)
	assert.EqualValues(t, 30, local.Data.Hourly[0].UserCost)
	assert.EqualValues(t, 1, local.Data.Hourly[0].RequestCount)
	assert.EqualValues(t, 7, local.Data.Hourly[0].TotalTokens)
	assert.EqualValues(t, 3, local.Data.Hourly[23].TotalTokens)
	utc := query("")
	require.True(t, utc.Success, utc.Message)
	require.NotNil(t, utc.Data)
	assert.Len(t, utc.Data.Daily, 2)
	assert.Empty(t, utc.Data.Hourly)
	assert.Equal(t, local.Data.Summary, utc.Data.Summary)
	assert.False(t, query("Unknown/Zone").Success)
}

func TestMyUsageAllTime(t *testing.T) {
	db := setupManageUserTestDB(t)
	user := model.User{Username: "history-self", Password: "password123", Role: common.RoleCommonUser, AffCode: "history-self"}
	require.NoError(t, db.Create(&user).Error)
	const cutoff = 90 * 86400
	for _, entry := range []model.Log{
		{UserId: user.Id, CreatedAt: 1000, Type: model.LogTypeConsume, Quota: 30, ModelName: "early", RequestId: "old"},
		{UserId: user.Id, CreatedAt: cutoff, Type: model.LogTypeConsume, Quota: 70, ModelName: "late", RequestId: "new"},
		{UserId: user.Id, CreatedAt: cutoff + 1, Type: model.LogTypeConsume, Quota: 100, RequestId: "later"},
		{UserId: user.Id + 1, CreatedAt: 2000, Type: model.LogTypeConsume, Quota: 500, RequestId: "other"},
	} {
		require.NoError(t, model.LOG_DB.Create(&entry).Error)
	}
	query := fmt.Sprintf("all_time=true&end_timestamp=%d&user_id=%d", cutoff, user.Id+1)
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Set("id", user.Id)
	ctx.Request = httptest.NewRequest(http.MethodGet, "/api/statistics/my/?"+query, nil)
	GetMyUsageStatistics(ctx)
	var response userUsageResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success, response.Message)
	require.NotNil(t, response.Data)
	assert.Equal(t, int64(2), response.Data.Summary.RequestCount)
	assert.Equal(t, int64(100), response.Data.Summary.UserCost)
	assert.Len(t, response.Data.Daily, 2)
	assert.Len(t, response.Data.Models, 2)

	for _, tc := range []struct {
		role    int
		suffix  string
		allowed bool
	}{
		{common.RoleAdminUser, "", true}, {common.RoleCommonUser, "", false}, {common.RoleAdminUser, "&start_timestamp=1", false}, {common.RoleAdminUser, "&channel=1", false},
	} {
		result := httptest.NewRecorder()
		managed, _ := gin.CreateTestContext(result)
		managed.Set("role", tc.role)
		managed.Params = gin.Params{{Key: "id", Value: fmt.Sprint(user.Id)}}
		managed.Request = httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/statistics/users/%d?%s%s", user.Id, query, tc.suffix), nil)
		GetManagedUserUsageStatistics(managed)
		var stats userUsageResponse
		require.NoError(t, common.Unmarshal(result.Body.Bytes(), &stats))
		require.Equal(t, tc.allowed, stats.Success)
		if tc.allowed {
			require.NotNil(t, stats.Data)
			assert.Equal(t, response.Data.Summary, stats.Data.Summary)
		}
	}

	recorder = httptest.NewRecorder()
	ctx, _ = gin.CreateTestContext(recorder)
	ctx.Set("id", user.Id)
	ctx.Request = httptest.NewRequest(http.MethodGet, "/api/statistics/my/requests?"+query+"&p=2&page_size=1", nil)
	GetMyUsageRequests(ctx)
	var details struct {
		Success bool                    `json:"success"`
		Data    model.UserUsageRequests `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &details))
	require.True(t, details.Success)
	assert.EqualValues(t, 2, details.Data.Total)
	require.Len(t, details.Data.Items, 1)
	assert.Equal(t, "early", details.Data.Items[0].ModelName)

	for _, invalid := range []struct {
		query string
		id    int
		admin bool
	}{
		{query, 0, false}, {query, user.Id, true}, {query + "&start_timestamp=1", user.Id, false},
		{"all_time=true&end_timestamp=-1", user.Id, false},
		{"start_timestamp=1&end_timestamp=7776000", user.Id, false},
	} {
		ctx, _ = gin.CreateTestContext(httptest.NewRecorder())
		ctx.Request = httptest.NewRequest(http.MethodGet, "/api/statistics/my/?"+invalid.query, nil)
		_, ok := parseUsageStatisticsFilter(ctx, invalid.id, invalid.admin)
		assert.False(t, ok)
	}
}

func TestGetMyUsageGroupCosts(t *testing.T) {
	db := setupManageUserTestDB(t)
	user := model.User{Username: "receipt-user", Password: "password123", Role: common.RoleCommonUser, AffCode: "receipt-user"}
	require.NoError(t, db.Create(&user).Error)
	for _, entry := range []model.Log{
		{UserId: user.Id, CreatedAt: 1010, Type: model.LogTypeConsume, Group: "fast", ModelName: "shared", Quota: 60},
		{UserId: user.Id, CreatedAt: 1020, Type: model.LogTypeConsume, Group: "fast", ModelName: "shared", Quota: 10},
		{UserId: user.Id, CreatedAt: 1030, Type: model.LogTypeRefund, Group: "fast", ModelName: "shared", Quota: 20},
		{UserId: user.Id, CreatedAt: 1040, Type: model.LogTypeConsume, Group: "standard", ModelName: "shared", Quota: 30},
		{UserId: user.Id, CreatedAt: 1050, Type: model.LogTypeConsume, Group: "standard", ModelName: "free"},
		{UserId: user.Id, CreatedAt: 1060, Type: model.LogTypeRefund, ModelName: "legacy", Quota: 5},
		{UserId: user.Id + 1, CreatedAt: 1070, Type: model.LogTypeConsume, Group: "private", ModelName: "shared", Quota: 1000},
		{UserId: user.Id, CreatedAt: 2001, Type: model.LogTypeConsume, Group: "future", ModelName: "shared", Quota: 1000},
	} {
		require.NoError(t, model.LOG_DB.Create(&entry).Error)
	}
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Set("id", user.Id)
	ctx.Request = httptest.NewRequest(http.MethodGet, "/api/statistics/my/?start_timestamp=1000&end_timestamp=2000", nil)
	GetMyUsageStatistics(ctx)
	var response userUsageResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success, response.Message)
	require.NotNil(t, response.Data)
	assert.Equal(t, int64(75), response.Data.Summary.NetQuota)
	assert.Equal(t, map[string]map[string]int64{"fast": {"shared": 50}, "standard": {"shared": 30, "free": 0}, "": {"legacy": -5}}, response.Data.GroupModelQuota)
}

func TestGetMyUsageRequestsHidesChannelInfoAndIgnoresChannelFilter(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Channel{}))
	channel := model.Channel{Name: "hl-GPT-Fast", Type: 1, Key: "test-key"}
	require.NoError(t, db.Create(&channel).Error)
	user := model.User{Username: "usage-req-user", Password: "password123", Role: common.RoleCommonUser, AffCode: "usage-req-user-aff"}
	require.NoError(t, db.Create(&user).Error)
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		UserId: user.Id, CreatedAt: 1500, Type: model.LogTypeConsume, PromptTokens: 10,
		CompletionTokens: 5, Quota: 25, ModelName: "gpt-6.2-sol", ChannelId: channel.Id,
		RequestId: "req-channel-hide-1",
	}).Error)

	// Self endpoint must omit channel_id / channel_name and ignore ?channel= filter.
	selfRecorder := httptest.NewRecorder()
	selfCtx, _ := gin.CreateTestContext(selfRecorder)
	selfCtx.Set("id", user.Id)
	selfCtx.Request = httptest.NewRequest(
		http.MethodGet,
		"/api/statistics/my/requests?start_timestamp=1000&end_timestamp=2000&channel=999999",
		nil,
	)
	GetMyUsageRequests(selfCtx)

	rawBody := selfRecorder.Body.String()
	assert.NotContains(t, rawBody, `"channel_id"`)
	assert.NotContains(t, rawBody, `"channel_name"`)
	assert.NotContains(t, rawBody, "hl-GPT-Fast")

	var selfResp struct {
		Success bool                     `json:"success"`
		Message string                   `json:"message"`
		Data    *model.UserUsageRequests `json:"data"`
	}
	require.NoError(t, common.Unmarshal(selfRecorder.Body.Bytes(), &selfResp))
	require.True(t, selfResp.Success, selfResp.Message)
	require.NotNil(t, selfResp.Data)
	require.Len(t, selfResp.Data.Items, 1)
	assert.Zero(t, selfResp.Data.Items[0].ChannelID)
	assert.Empty(t, selfResp.Data.Items[0].ChannelName)

	// Admin endpoint still includes channel_id and channel_name.
	adminRecorder := httptest.NewRecorder()
	adminCtx, _ := gin.CreateTestContext(adminRecorder)
	adminCtx.Set("role", common.RoleAdminUser)
	adminCtx.Params = gin.Params{{Key: "id", Value: fmt.Sprintf("%d", user.Id)}}
	adminCtx.Request = httptest.NewRequest(
		http.MethodGet,
		fmt.Sprintf("/api/statistics/users/%d/requests?start_timestamp=1000&end_timestamp=2000", user.Id),
		nil,
	)
	GetManagedUserUsageRequests(adminCtx)

	var adminResp struct {
		Success bool                     `json:"success"`
		Message string                   `json:"message"`
		Data    *model.UserUsageRequests `json:"data"`
	}
	require.NoError(t, common.Unmarshal(adminRecorder.Body.Bytes(), &adminResp))
	require.True(t, adminResp.Success, adminResp.Message)
	require.NotNil(t, adminResp.Data)
	require.Len(t, adminResp.Data.Items, 1)
	assert.Equal(t, channel.Id, adminResp.Data.Items[0].ChannelID)
	assert.Equal(t, "hl-GPT-Fast", adminResp.Data.Items[0].ChannelName)
}

func TestAdminSubscriptionTokenUsagePermissions(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.SubscriptionPlan{}, &model.SubscriptionOrder{}))
	user := model.User{Username: "subscription-usage-user", Role: common.RoleCommonUser, AffCode: "subscription-usage-user-aff"}
	admin := model.User{Username: "subscription-usage-admin", Role: common.RoleAdminUser, AffCode: "subscription-usage-admin-aff"}
	require.NoError(t, db.Create(&user).Error)
	require.NoError(t, db.Create(&admin).Error)
	subscription := model.UserSubscription{UserId: user.Id, PlanId: 1, StartTime: 1000, EndTime: 2000, Source: "admin"}
	require.NoError(t, db.Create(&subscription).Error)
	metadata, err := common.Marshal(map[string]any{"billing_source": "subscription", "subscription_id": subscription.Id})
	require.NoError(t, err)
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		UserId: user.Id, CreatedAt: 1500, Type: model.LogTypeConsume, PromptTokens: 8,
		CompletionTokens: 2, Other: string(metadata),
	}).Error)

	for _, testCase := range []struct {
		name     string
		role     int
		target   int
		expected bool
	}{
		{name: "admin can read a common user", role: common.RoleAdminUser, target: user.Id, expected: true},
		{name: "user cannot read statistics", role: common.RoleCommonUser, target: user.Id},
		{name: "admin cannot read a peer admin", role: common.RoleAdminUser, target: admin.Id},
		{name: "root can read an admin", role: common.RoleRootUser, target: admin.Id, expected: true},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			context.Set("role", testCase.role)
			context.Params = gin.Params{{Key: "id", Value: fmt.Sprint(testCase.target)}}
			context.Request = httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/subscription/admin/users/%d/subscriptions/usage", testCase.target), nil)
			AdminGetUserSubscriptionTokenUsage(context)
			var response struct {
				Success bool                                `json:"success"`
				Data    []model.SubscriptionCycleTokenUsage `json:"data"`
			}
			require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
			assert.Equal(t, testCase.expected, response.Success)
			if !testCase.expected {
				assert.Equal(t, http.StatusForbidden, recorder.Code)
				assert.Empty(t, response.Data)
			}
			if testCase.expected && testCase.target == user.Id {
				require.Len(t, response.Data, 1)
				assert.EqualValues(t, 10, response.Data[0].TotalTokens)
			}
		})
	}
}
