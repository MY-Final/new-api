package controller

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/stripe/stripe-go/v81"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type subscriptionProductTransport string

func (body subscriptionProductTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.Method != http.MethodGet || request.URL.String() != "https://test-api.creem.io/v1/products/prod_plan" {
		return nil, http.ErrNotSupported
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
}

func TestSubscriptionCheckoutIsOneTime(t *testing.T) {
	params := subscriptionCheckoutParams("price")
	require.NotNil(t, params.Mode)
	assert.Equal(t, string(stripe.CheckoutSessionModePayment), *params.Mode)
	require.Len(t, params.LineItems, 1)
	assert.EqualValues(t, 1, *params.LineItems[0].Quantity)

	previousKey, previousMode := setting.CreemApiKey, setting.CreemTestMode
	t.Cleanup(func() { setting.CreemApiKey, setting.CreemTestMode = previousKey, previousMode })
	setting.CreemApiKey, setting.CreemTestMode = "test", true
	for _, test := range []struct {
		body    string
		allowed bool
	}{
		{`{"id":"prod_plan","billing_type":"onetime"}`, true},
		{`{"id":"prod_plan","billing_type":"recurring"}`, false},
		{`{"id":"other","billing_type":"onetime"}`, false},
		{`{}`, false},
	} {
		client := &http.Client{Transport: subscriptionProductTransport(test.body)}
		assert.Equal(t, test.allowed, isOneTimeCreemProduct(t.Context(), "prod_plan", client), test.body)
	}
	catalog := &service.WaffoPancakeCatalog{Stores: []service.WaffoPancakeCatalogStore{{OnetimeProducts: []service.WaffoPancakeCatalogProduct{{ID: "plan"}}}}}
	assert.True(t, isOneTimePancakeProduct(catalog, "plan"))
	assert.False(t, isOneTimePancakeProduct(catalog, "other"))
	assert.False(t, isOneTimePancakeProduct(nil, "plan"))
}

func TestAdminCreateSubscriptionPlanPreservesExplicitDisabled(t *testing.T) {
	previousDB := model.DB
	previousPaymentSetting := *operation_setting.GetPaymentSetting()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Discard})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(
		&model.SubscriptionPlan{},
		&model.SubscriptionPlanQuotaWindow{},
		&model.SubscriptionPlanRouteGroup{},
		&model.SystemTask{},
	))
	model.DB = db
	paymentSetting := operation_setting.GetPaymentSetting()
	paymentSetting.ComplianceConfirmed = true
	paymentSetting.ComplianceTermsVersion = operation_setting.CurrentComplianceTermsVersion
	t.Cleanup(func() {
		model.DB = previousDB
		*operation_setting.GetPaymentSetting() = previousPaymentSetting
		_ = sqlDB.Close()
	})

	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(
		http.MethodPost,
		"/api/subscription/admin/plans",
		strings.NewReader(`{"plan":{"title":"Disabled plan","enabled":false,"allow_wallet_overflow":true,"route_groups":["default"]}}`),
	)
	c.Request.Header.Set("Content-Type", "application/json")

	AdminCreateSubscriptionPlan(c)

	require.Equal(t, http.StatusOK, recorder.Code)
	var response struct {
		Success bool   `json:"success"`
		Message string `json:"message"`
		Data    struct {
			Id      int  `json:"id"`
			Enabled bool `json:"enabled"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success, response.Message)
	assert.False(t, response.Data.Enabled)

	var stored model.SubscriptionPlan
	require.NoError(t, db.First(&stored, response.Data.Id).Error)
	assert.False(t, stored.Enabled)
	require.NotNil(t, stored.AllowWalletOverflow)
	assert.False(t, *stored.AllowWalletOverflow)
	assert.Equal(t, model.SubscriptionRenewalQueue, stored.RenewalPolicy)
}

func TestSubscriptionSelfSeparatesQueuedGrantsAndConfirmedPurchases(t *testing.T) {
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousRedis := common.RedisEnabled
	common.RedisEnabled = false
	t.Cleanup(func() { common.RedisEnabled = previousRedis })
	previousPaymentSetting := *operation_setting.GetPaymentSetting()
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Discard})
	require.NoError(t, err)
	connection, err := db.DB()
	require.NoError(t, err)
	connection.SetMaxOpenConns(1)
	model.DB, model.LOG_DB = db, db
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	setting := operation_setting.GetPaymentSetting()
	setting.ComplianceConfirmed = true
	setting.ComplianceTermsVersion = operation_setting.CurrentComplianceTermsVersion
	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		*setting = previousPaymentSetting
		require.NoError(t, connection.Close())
	})
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.Log{}, &model.SubscriptionPlan{}, &model.SubscriptionOrder{},
		&model.UserSubscription{}, &model.SubscriptionPlanQuotaWindow{}, &model.UserSubscriptionQuotaWindow{},
		&model.SubscriptionPlanRouteGroup{}, &model.UserSubscriptionRouteGroup{}, &model.SubscriptionPreConsumeRecord{}))
	user := model.User{Username: "subscription-owner", Group: "default"}
	require.NoError(t, db.Create(&user).Error)
	plan := model.SubscriptionPlan{Title: "Allowance", Currency: "CNY", TotalAmount: 100, DurationUnit: model.SubscriptionDurationDay,
		DurationValue: 30, RenewalPolicy: model.SubscriptionRenewalQueue}
	require.NoError(t, db.Create(&plan).Error)
	require.NoError(t, model.ReplaceSubscriptionPlanRouteGroupsWithCostRatiosTx(db, plan.Id, []string{"default"}, nil, map[string]float64{"default": 0.12}))
	_, err = model.AdminBindSubscription(user.Id, plan.Id, "")
	require.NoError(t, err)
	grantLogs, grantLogTotal, err := model.GetUserLogs(user.Id, model.LogFilter{Type: model.LogTypeTopup}, 0, 10)
	require.NoError(t, err)
	assert.EqualValues(t, 1, grantLogTotal)
	require.Len(t, grantLogs, 1)
	assert.Contains(t, grantLogs[0].Content, "Administrator granted subscription Allowance")
	purchase := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(purchase)
	ctx.Set("id", user.Id)
	ctx.Request = httptest.NewRequest(http.MethodPost, "/api/subscription/balance/pay", strings.NewReader(`{"plan_id":`+strconv.Itoa(plan.Id)+`}`))
	SubscriptionRequestBalancePay(ctx)
	require.Equal(t, http.StatusOK, purchase.Code)
	var paid struct {
		Success bool `json:"success"`
		Data    struct {
			Queued bool `json:"queued"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(purchase.Body.Bytes(), &paid))
	require.True(t, paid.Success, purchase.Body.String())
	assert.True(t, paid.Data.Queued)
	assert.NotContains(t, purchase.Body.String(), "route_group_cost_ratios")
	self := httptest.NewRecorder()
	ctx, _ = gin.CreateTestContext(self)
	ctx.Set("id", user.Id)
	ctx.Request = httptest.NewRequest(http.MethodGet, "/api/subscription/self", nil)
	GetSubscriptionSelf(ctx)
	var response struct {
		Success bool `json:"success"`
		Data    struct {
			Active []model.SubscriptionSummary `json:"subscriptions"`
			All    []model.SubscriptionSummary `json:"all_subscriptions"`
			Counts map[int]int64               `json:"purchase_counts"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(self.Body.Bytes(), &response))
	require.True(t, response.Success, self.Body.String())
	require.Len(t, response.Data.Active, 1)
	require.Len(t, response.Data.All, 2)
	assert.Equal(t, "Allowance", response.Data.Active[0].Subscription.PlanTitle)
	assert.Equal(t, model.SubscriptionStatusQueued, response.Data.All[0].Subscription.Status)
	assert.Equal(t, map[int]int64{plan.Id: 1}, response.Data.Counts)
	assert.NotContains(t, self.Body.String(), "route_group_cost_ratios")
}

func TestSubscriptionExpiryWalletLifecycle(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Token{}, &model.SubscriptionPlan{}, &model.SubscriptionOrder{},
		&model.SubscriptionPlanRouteGroup{}, &model.UserSubscriptionRouteGroup{}, &model.SubscriptionPlanQuotaWindow{},
		&model.UserSubscriptionQuotaWindow{}, &model.SubscriptionPreConsumeRecord{}, &model.RequestBilling{}, &model.QuotaUsageDaily{}, &model.SystemTask{}))
	prices, rates := ratio_setting.ModelPrice2JSONString(), ratio_setting.GroupRatio2JSONString()
	unit, batch, logConsume := common.QuotaPerUnit, common.BatchUpdateEnabled, common.LogConsumeEnabled
	t.Cleanup(func() {
		common.QuotaPerUnit, common.BatchUpdateEnabled, common.LogConsumeEnabled = unit, batch, logConsume
		require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(prices))
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(rates))
	})
	common.QuotaPerUnit, common.BatchUpdateEnabled, common.LogConsumeEnabled = 500000, false, true
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"expiry-test":0.001}`))
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"paid":2}`))
	user := model.User{Username: "expiry-wallet", Group: "default", Quota: 5000, PaidQuota: 5000}
	settings := user.GetSetting()
	settings.BillingPreference = "subscription_first"
	user.SetSetting(settings)
	require.NoError(t, db.Create(&user).Error)
	token := model.Token{UserId: user.Id, Key: "expiry-wallet-token", RemainQuota: 5000}
	require.NoError(t, db.Create(&token).Error)
	plan := model.SubscriptionPlan{Title: "Daily", DurationUnit: model.SubscriptionDurationDay, DurationValue: 1, TotalAmount: 2000, RenewalPolicy: model.SubscriptionRenewalQueue}
	require.NoError(t, db.Create(&plan).Error)
	model.InvalidateSubscriptionPlanCache(plan.Id)
	t.Cleanup(func() { model.InvalidateSubscriptionPlanCache(plan.Id) })
	require.NoError(t, model.ReplaceSubscriptionPlanRouteGroupsWithCostRatiosTx(db, plan.Id, []string{"paid"}, map[string]float64{"paid": 0.5}, nil))
	_, err := model.AdminBindSubscription(user.Id, plan.Id, "")
	require.NoError(t, err)
	now := common.GetTimestamp()
	require.NoError(t, db.Model(&model.UserSubscription{}).Where("user_id = ?", user.Id).Updates(map[string]any{"start_time": now - 86410, "end_time": now - 10}).Error)

	for _, step := range []struct {
		source                   string
		held, balance, remaining int
	}{
		{service.BillingSourceWallet, 1000, 4000, 4000},
		{service.BillingSourceSubscription, 250, 4000, 3750},
	} {
		recorder := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(recorder)
		ctx.Set("id", user.Id)
		ctx.Request = httptest.NewRequest(http.MethodGet, "/api/subscription/self", nil)
		_, err := model.ExpireDueSubscriptionsForUserWithContext(ctx, user.Id)
		require.NoError(t, err)
		GetSubscriptionSelf(ctx)
		var response struct {
			Success bool `json:"success"`
			Data    struct {
				Preference        string `json:"billing_preference"`
				WalletAfterExpiry bool   `json:"wallet_after_expiry"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
		require.True(t, response.Success, recorder.Body.String())
		assert.Equal(t, "subscription_first", response.Data.Preference)
		assert.Equal(t, step.source == service.BillingSourceWallet, response.Data.WalletAfterExpiry)
		ctx, _ = gin.CreateTestContext(httptest.NewRecorder())
		ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
		ctx.Set("free_group_setting", model.FreeGroupSetting{})
		requestID := common.NewRequestId()
		ctx.Set(common.RequestIdKey, requestID)
		info := &relaycommon.RelayInfo{UserId: user.Id, UserGroup: user.Group, UsingGroup: "paid", UserSetting: user.GetSetting(),
			TokenId: token.Id, TokenKey: token.Key, RequestId: requestID, OriginModelName: "expiry-test", ChannelMeta: &relaycommon.ChannelMeta{}}
		require.Nil(t, relay.PrepareRequestBilling(ctx, info))
		assert.Equal(t, step.source, info.BillingSource)
		require.Equal(t, step.held, info.FinalPreConsumedQuota)
		_, err = model.AdminBindSubscription(user.Id, plan.Id, "")
		require.NoError(t, err)
		if step.source == service.BillingSourceSubscription {
			require.NoError(t, db.Model(&model.UserSubscription{}).Where("id = ?", info.SubscriptionId).
				Updates(map[string]any{"start_time": now - 86405, "end_time": now - 5}).Error)
			next, _ := gin.CreateTestContext(httptest.NewRecorder())
			expired, err := model.ExpireDueSubscriptionsForUserWithContext(next, user.Id)
			require.NoError(t, err)
			require.Equal(t, 1, expired)
			route, err := model.GetActiveSubscriptionRouteWithContext(next, user.Id, "paid")
			require.NoError(t, err)
			require.NotNil(t, route)
			assert.NotEqual(t, info.SubscriptionId, route.SubscriptionId)
		}
		require.NoError(t, service.SettleBilling(ctx, info, step.held))
		require.NoError(t, db.First(&user, user.Id).Error)
		require.NoError(t, db.First(&token, token.Id).Error)
		assert.Equal(t, step.balance, user.Quota)
		assert.Equal(t, step.remaining, token.RemainQuota)
		other := service.GenerateTextOtherInfo(ctx, info, 0, info.PriceData.GroupRatioInfo.GroupRatio, 0, 0, 0, info.PriceData.ModelPrice, 0)
		model.RecordConsumeLog(ctx, user.Id, model.RecordConsumeLogParams{Quota: step.held, TokenId: token.Id, Other: other})
		var log model.Log
		require.NoError(t, model.LOG_DB.Where("request_id = ? AND type = ?", requestID, model.LogTypeConsume).First(&log).Error)
		var metadata map[string]any
		require.NoError(t, common.UnmarshalJsonStr(log.Other, &metadata))
		assert.Equal(t, step.source, metadata["billing_source"])
		if step.source == service.BillingSourceWallet {
			assert.Equal(t, "subscription_expired", metadata["billing_fallback_reason"])
		} else {
			assert.NotContains(t, metadata, "billing_fallback_reason")
			assert.EqualValues(t, info.SubscriptionId, metadata["subscription_id"])
		}
	}
}

func TestGetSubscriptionPlansHidesRouteGroupCostRatios(t *testing.T) {
	previousDB := model.DB
	previousPaymentSetting := *operation_setting.GetPaymentSetting()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Discard})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(
		&model.SubscriptionPlan{},
		&model.SubscriptionPlanQuotaWindow{},
		&model.SubscriptionPlanRouteGroup{},
	))
	model.DB = db
	paymentSetting := operation_setting.GetPaymentSetting()
	paymentSetting.ComplianceConfirmed = true
	paymentSetting.ComplianceTermsVersion = operation_setting.CurrentComplianceTermsVersion
	t.Cleanup(func() {
		model.DB = previousDB
		*operation_setting.GetPaymentSetting() = previousPaymentSetting
		_ = sqlDB.Close()
	})

	plan := model.SubscriptionPlan{
		Title:       "Public plan",
		PriceAmount: 10,
		Currency:    "USD",
		Enabled:     true,
	}
	require.NoError(t, db.Create(&plan).Error)
	require.NoError(t, model.ReplaceSubscriptionPlanRouteGroupsWithCostRatiosTx(
		db,
		plan.Id,
		[]string{"default"},
		map[string]float64{"default": 1},
		map[string]float64{"default": 0.12},
	))

	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/subscription/plans", nil)

	GetSubscriptionPlans(c)

	require.Equal(t, http.StatusOK, recorder.Code)
	var response struct {
		Success bool                  `json:"success"`
		Message string                `json:"message"`
		Data    []SubscriptionPlanDTO `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success, response.Message)
	require.Len(t, response.Data, 1)
	assert.Equal(t, []string{"default"}, response.Data[0].Plan.RouteGroups)
	assert.Equal(t, map[string]float64{"default": 1}, response.Data[0].Plan.RouteGroupRatios)
	assert.Nil(t, response.Data[0].Plan.RouteGroupCostRatios)
}

func TestAdminUpdateSubscriptionPlanAddsNewRouteGroupsToActiveSubscriptions(t *testing.T) {
	previousDB := model.DB
	previousPaymentSetting := *operation_setting.GetPaymentSetting()
	previousGroupRatios := ratio_setting.GroupRatio2JSONString()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: logger.Discard})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(
		&model.SubscriptionPlan{},
		&model.SubscriptionPlanQuotaWindow{},
		&model.SubscriptionPlanRouteGroup{},
		&model.UserSubscription{},
		&model.UserSubscriptionRouteGroup{},
		&model.SystemTask{},
	))
	model.DB = db
	paymentSetting := operation_setting.GetPaymentSetting()
	paymentSetting.ComplianceConfirmed = true
	paymentSetting.ComplianceTermsVersion = operation_setting.CurrentComplianceTermsVersion
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"cheap":0.25}`))
	t.Cleanup(func() {
		model.DB = previousDB
		*operation_setting.GetPaymentSetting() = previousPaymentSetting
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(previousGroupRatios))
		_ = sqlDB.Close()
	})

	plan := model.SubscriptionPlan{
		Title:         "Plan",
		PriceAmount:   10,
		Currency:      "USD",
		Enabled:       true,
		TotalAmount:   1000,
		DurationUnit:  model.SubscriptionDurationMonth,
		DurationValue: 1,
	}
	require.NoError(t, db.Create(&plan).Error)
	require.NoError(t, model.ReplaceSubscriptionPlanRouteGroupsWithCostRatiosTx(
		db,
		plan.Id,
		[]string{"default"},
		map[string]float64{"default": 1},
		map[string]float64{"default": 0.5},
	))

	now := common.GetTimestamp()
	active := model.UserSubscription{UserId: 1, PlanId: plan.Id, Status: "active", StartTime: now - 60, EndTime: now + 86400}
	expired := model.UserSubscription{UserId: 2, PlanId: plan.Id, Status: "expired", StartTime: now - 86400, EndTime: now - 60}
	require.NoError(t, db.Create(&active).Error)
	require.NoError(t, db.Create(&expired).Error)
	for _, subscription := range []model.UserSubscription{active, expired} {
		require.NoError(t, model.SnapshotPlanRouteGroupsWithCostRatiosTx(
			db,
			subscription.Id,
			[]string{"default"},
			map[string]float64{"default": 1},
			map[string]float64{"default": 0.5},
		))
	}

	body := `{"plan":{"title":"Plan","price_amount":10,"currency":"USD","enabled":true,` +
		`"total_amount":1000,"duration_unit":"month","duration_value":1,` +
		`"route_groups":["default","cheap"],` +
		`"route_group_ratios":{"default":0.9,"cheap":0.17},` +
		`"route_group_cost_ratios":{"default":0.5,"cheap":0.1}}}`
	gin.SetMode(gin.TestMode)
	// Saving the plan twice proves the sync is idempotent.
	for range 2 {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Params = gin.Params{{Key: "id", Value: strconv.Itoa(plan.Id)}}
		c.Request = httptest.NewRequest(http.MethodPut, "/api/subscription/admin/plans/"+strconv.Itoa(plan.Id), strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")

		AdminUpdateSubscriptionPlan(c)

		require.Equal(t, http.StatusOK, recorder.Code)
		var response struct {
			Success bool   `json:"success"`
			Message string `json:"message"`
		}
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
		require.True(t, response.Success, response.Message)
	}

	var activeRows []model.UserSubscriptionRouteGroup
	require.NoError(t, db.Where("user_subscription_id = ?", active.Id).Order("group_name asc").Find(&activeRows).Error)
	require.Len(t, activeRows, 2)
	assert.Equal(t, "cheap", activeRows[0].GroupName)
	assert.InDelta(t, 0.17, activeRows[0].Ratio, 1e-9)
	assert.InDelta(t, 0.1, activeRows[0].CostRatio, 1e-9)
	assert.Equal(t, "default", activeRows[1].GroupName)
	// Saving the plan propagates the new multiplier to subscriptions that
	// already exist, so a price change reaches them without a re-purchase.
	assert.InDelta(t, 0.9, activeRows[1].Ratio, 1e-9)

	var expiredRows []model.UserSubscriptionRouteGroup
	require.NoError(t, db.Where("user_subscription_id = ?", expired.Id).Find(&expiredRows).Error)
	require.Len(t, expiredRows, 1)
	assert.Equal(t, "default", expiredRows[0].GroupName)
}
