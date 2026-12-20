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
