package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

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
