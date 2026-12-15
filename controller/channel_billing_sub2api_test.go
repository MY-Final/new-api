package controller

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// setupSub2APIBalanceTest wires a temporary SQLite DB into model.DB so
// Channel.UpdateBalance can persist, mirroring the pattern used by other
// controller tests.
func setupSub2APIBalanceTest(t *testing.T) {
	t.Helper()
	originalDB, originalLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	database, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "new-api-test.db")), &gorm.Config{
		Logger: logger.Discard,
	})
	require.NoError(t, err)
	sqlDB, err := database.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	model.DB, model.LOG_DB = database, database
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	common.RedisEnabled = false
	t.Cleanup(func() {
		model.DB, model.LOG_DB = originalDB, originalLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled = previousRedis
		require.NoError(t, sqlDB.Close())
	})
	require.NoError(t, database.AutoMigrate(&model.Channel{}, &model.User{}))
}

func newSub2APITestChannel(t *testing.T, serverURL string) *model.Channel {
	t.Helper()
	channel := &model.Channel{
		Type:    constant.ChannelTypeSub2API,
		BaseURL: &serverURL,
		Key:     "sk-test",
		Name:    "sub2api-test",
	}
	require.NoError(t, model.DB.Create(channel).Error)
	return channel
}

func TestChannelRateMonitor(t *testing.T) {
	t.Run("manual failures alert once after auto monitoring starts", func(t *testing.T) {
		setupSub2APIBalanceTest(t)
		channel := newSub2APITestChannel(t, "https://example.com")
		require.NoError(t, model.DB.Model(channel).Updates(map[string]any{"status": common.ChannelStatusEnabled, "other_info": `{"status_time":123}`}).Error)

		manualConfig := rateMonitorConfig{Increase: 20, Failures: 2}
		for wantFailures := 1; wantFailures <= 3; wantFailures++ {
			require.NoError(t, recordChannelRate(channel, nil, manualConfig))
			require.NoError(t, model.DB.First(channel, channel.Id).Error)
			state := readChannelRateState(channel)
			assert.Equal(t, wantFailures, state.Failures)
			assert.False(t, state.FailureAlerted)
			assert.EqualValues(t, 123, channel.GetOtherInfo()["status_time"])
		}

		autoConfig := manualConfig
		autoConfig.Minutes = 5
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		pending := readChannelRateState(channel)
		assert.Equal(t, i18n.MsgChannelRateFailed, pending.observe(nil, 100, autoConfig))
		assert.Equal(t, 4, pending.Failures)
		assert.True(t, pending.FailureAlerted)

		require.NoError(t, recordChannelRate(channel, nil, autoConfig))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state := readChannelRateState(channel)
		assert.Equal(t, 4, state.Failures)
		assert.True(t, state.FailureAlerted)
		assert.EqualValues(t, 123, channel.GetOtherInfo()["status_time"])

		assert.Empty(t, state.observe(nil, 101, autoConfig))
		assert.Equal(t, 5, state.Failures)
		assert.True(t, state.FailureAlerted)
		require.NoError(t, recordChannelRate(channel, nil, autoConfig))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Equal(t, 5, state.Failures)
		assert.True(t, state.FailureAlerted)

		rate := &relaycommon.Sub2APIBillingRate{Base: 0.1, Effective: 0.05}
		require.NoError(t, recordChannelRate(channel, rate, autoConfig))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Zero(t, state.Failures)
		assert.False(t, state.FailureAlerted)
		require.Len(t, state.History, 1)

		require.NoError(t, recordChannelRate(channel, nil, autoConfig))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Equal(t, 1, state.Failures)
		assert.False(t, state.FailureAlerted)
		assert.Equal(t, i18n.MsgChannelRateFailed, state.observe(nil, 102, autoConfig))
		require.NoError(t, recordChannelRate(channel, nil, autoConfig))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Equal(t, 2, state.Failures)
		assert.True(t, state.FailureAlerted)
	})

	t.Run("legacy state and threshold changes", func(t *testing.T) {
		setupSub2APIBalanceTest(t)
		channel := newSub2APITestChannel(t, "https://example.com")
		legacyOtherInfo := `{"status_time":456,"rate_monitor":{"checked_at":10,"failures":3,"history":[{"resolved_rate_multiplier":0.1,"effective_rate_multiplier":0.05,"at":10}]}}`
		require.NoError(t, model.DB.Model(channel).Updates(map[string]any{"status": common.ChannelStatusEnabled, "other_info": legacyOtherInfo}).Error)

		config := rateMonitorConfig{Minutes: 5, Increase: 20, Failures: 2}
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state := readChannelRateState(channel)
		assert.EqualValues(t, 10, state.CheckedAt)
		assert.Equal(t, 3, state.Failures)
		assert.False(t, state.FailureAlerted)
		require.Len(t, state.History, 1)
		assert.Equal(t, i18n.MsgChannelRateFailed, state.observe(nil, 11, config))
		require.NoError(t, recordChannelRate(channel, nil, config))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Equal(t, 4, state.Failures)
		assert.True(t, state.FailureAlerted)
		assert.EqualValues(t, 456, channel.GetOtherInfo()["status_time"])
		require.Len(t, state.History, 1)

		rate := &relaycommon.Sub2APIBillingRate{Base: 0.1, Effective: 0.05}
		require.NoError(t, recordChannelRate(channel, rate, config))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Zero(t, state.Failures)
		assert.False(t, state.FailureAlerted)
		require.Len(t, state.History, 1)

		config.Failures = 4
		for wantFailures := 1; wantFailures <= 3; wantFailures++ {
			require.NoError(t, recordChannelRate(channel, nil, config))
			require.NoError(t, model.DB.First(channel, channel.Id).Error)
			state = readChannelRateState(channel)
			assert.Equal(t, wantFailures, state.Failures)
			assert.False(t, state.FailureAlerted)
		}
		assert.Equal(t, i18n.MsgChannelRateFailed, state.observe(nil, 12, config))
		require.NoError(t, recordChannelRate(channel, nil, config))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Equal(t, 4, state.Failures)
		assert.True(t, state.FailureAlerted)

		config.Failures = 1
		assert.Empty(t, state.observe(nil, 13, config))
		require.NoError(t, recordChannelRate(channel, nil, config))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Equal(t, 5, state.Failures)
		assert.True(t, state.FailureAlerted)

		require.NoError(t, recordChannelRate(channel, rate, config))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Zero(t, state.Failures)
		assert.False(t, state.FailureAlerted)

		config.Failures = 4
		require.NoError(t, recordChannelRate(channel, nil, config))
		config.Failures = 2
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Equal(t, 1, state.Failures)
		assert.False(t, state.FailureAlerted)
		require.NoError(t, recordChannelRate(channel, nil, config))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state = readChannelRateState(channel)
		assert.Equal(t, 2, state.Failures)
		assert.True(t, state.FailureAlerted)
	})

	t.Run("manual configuration does not emit failure alerts", func(t *testing.T) {
		setupSub2APIBalanceTest(t)
		channel := newSub2APITestChannel(t, "https://example.com")
		require.NoError(t, model.DB.Model(channel).Updates(map[string]any{"status": common.ChannelStatusEnabled, "other_info": `{"status_time":123}`}).Error)
		config := rateMonitorConfig{Increase: 20, Failures: 2}
		rate := &relaycommon.Sub2APIBillingRate{Base: 0.1, Effective: 0.05}
		for _, sample := range []*relaycommon.Sub2APIBillingRate{rate, rate, nil} {
			require.NoError(t, recordChannelRate(channel, sample, config))
		}
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		state := readChannelRateState(channel)
		require.Len(t, state.History, 1)
		assert.Equal(t, 1, state.Failures)
		assert.EqualValues(t, 123, channel.GetOtherInfo()["status_time"])
		assert.Empty(t, state.observe(nil, 1, config))
		assert.Empty(t, state.observe(nil, 2, config))
		assert.Equal(t, 3, state.Failures)
		assert.False(t, state.FailureAlerted)
		rate.Effective = 0.06
		assert.Equal(t, i18n.MsgChannelRateIncreased, state.observe(rate, 3, config))
		assert.Zero(t, state.Failures)
		rate.Effective = 0
		assert.Empty(t, state.observe(rate, 4, config))
		rate.Effective = 0.01
		assert.Equal(t, i18n.MsgChannelRateIncreased, state.observe(rate, 5, config))
		for i := range 35 {
			rate.Base = float64(i)
			assert.Empty(t, state.observe(rate, int64(i+6), config))
		}
		require.Len(t, state.History, 30)
		assert.EqualValues(t, 34, state.History[0].Base)
		require.NoError(t, model.DB.Model(channel).Update("status", common.ChannelStatusManuallyDisabled).Error)
		require.NoError(t, recordChannelRate(channel, rate, config))
		require.NoError(t, model.DB.First(channel, channel.Id).Error)
		assert.Len(t, readChannelRateState(channel).History, 1)
	})
}

func TestChannelRateMonitorAPI(t *testing.T) {
	type rateMonitorAPIItem struct {
		ID       int              `json:"id"`
		Name     string           `json:"name"`
		Groups   []string         `json:"groups"`
		Enabled  bool             `json:"enabled"`
		Override *float64         `json:"override"`
		State    channelRateState `json:"state"`
	}
	type rateMonitorAPIResponse struct {
		Success bool `json:"success"`
		Data    struct {
			Items  []rateMonitorAPIItem   `json:"items"`
			Config rateMonitorConfig      `json:"config"`
			Status model.SystemTaskStatus `json:"status"`
		} `json:"data"`
	}
	type rateMonitorSaveResponse struct {
		Success    bool              `json:"success"`
		Message    string            `json:"message"`
		MessageKey string            `json:"message_key"`
		Data       rateMonitorConfig `json:"data"`
	}

	setupSub2APIBalanceTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}, &model.SystemTask{}, &model.AuditLog{}))
	previousMode := gin.Mode()
	gin.SetMode(gin.TestMode)
	t.Cleanup(func() { gin.SetMode(previousMode) })

	common.OptionMapRWMutex.Lock()
	previousOptionMap := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = previousOptionMap
		common.OptionMapRWMutex.Unlock()
	})

	operator := &model.User{
		Username:    "rate-monitor-root",
		Password:    "placeholder",
		Email:       "rate-monitor-root@example.com",
		Role:        common.RoleRootUser,
		Status:      common.UserStatusEnabled,
		AffCode:     "rate-monitor-root",
		AuthVersion: 1,
	}
	require.NoError(t, model.DB.Create(operator).Error)

	channel := newSub2APITestChannel(t, "https://example.com")
	require.NoError(t, model.DB.Model(channel).Updates(map[string]any{
		"status":     common.ChannelStatusEnabled,
		"group":      "default,vip",
		"setting":    `{"upstream_cost_ratio":0.85}`,
		"other_info": `{"rate_monitor":{"checked_at":1700,"failures":2,"failure_alerted":true,"history":[{"resolved_rate_multiplier":0.2,"effective_rate_multiplier":0.1,"at":1700}]}}`,
	}).Error)
	require.NoError(t, model.DB.Create(&model.SystemTask{
		TaskID: "rate-monitor-latest",
		Type:   model.SystemTaskTypeRateMonitor,
		Status: model.SystemTaskStatusSucceeded,
	}).Error)

	engine := gin.New()
	engine.Use(func(c *gin.Context) {
		c.Set("id", operator.Id)
		c.Set("role", operator.Role)
		c.Set("username", operator.Username)
		c.Next()
	})
	engine.GET("/api/channel/rate_monitor", GetRateMonitor)
	engine.PUT("/api/channel/rate_monitor", SaveRateMonitor)

	recorder := httptest.NewRecorder()
	engine.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/channel/rate_monitor", nil))
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	var response rateMonitorAPIResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response), recorder.Body.String())
	assert.True(t, response.Success)
	assert.Equal(t, rateMonitorConfig{Increase: 20, Failures: 3}, response.Data.Config)
	assert.Equal(t, model.SystemTaskStatusSucceeded, response.Data.Status)
	require.Len(t, response.Data.Items, 1)
	item := response.Data.Items[0]
	assert.Equal(t, channel.Id, item.ID)
	assert.Equal(t, "sub2api-test", item.Name)
	assert.Equal(t, []string{"default", "vip"}, item.Groups)
	assert.True(t, item.Enabled)
	if assert.NotNil(t, item.Override) {
		assert.InDelta(t, 0.85, *item.Override, 1e-9)
	}
	assert.EqualValues(t, 1700, item.State.CheckedAt)
	assert.Equal(t, 2, item.State.Failures)
	assert.True(t, item.State.FailureAlerted)
	require.Len(t, item.State.History, 1)
	assert.InDelta(t, 0.1, item.State.History[0].Effective, 1e-9)

	validConfig := rateMonitorConfig{Minutes: 10, Increase: 25, Failures: 4}
	encoded, err := common.Marshal(validConfig)
	require.NoError(t, err)
	request := httptest.NewRequest(http.MethodPut, "/api/channel/rate_monitor", bytes.NewReader(encoded))
	request.Header.Set("Content-Type", "application/json")
	recorder = httptest.NewRecorder()
	engine.ServeHTTP(recorder, request)
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	var saved rateMonitorSaveResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &saved), recorder.Body.String())
	assert.True(t, saved.Success)
	assert.Empty(t, saved.Message)
	assert.Equal(t, validConfig, saved.Data)

	var stored model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: rateMonitorOption}).First(&stored).Error)
	var persisted rateMonitorConfig
	require.NoError(t, common.UnmarshalJsonStr(stored.Value, &persisted))
	assert.Equal(t, validConfig, persisted)

	recorder = httptest.NewRecorder()
	engine.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/channel/rate_monitor", nil))
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	response = rateMonitorAPIResponse{}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response), recorder.Body.String())
	assert.True(t, response.Success)
	assert.Equal(t, validConfig, response.Data.Config)

	for _, testCase := range []struct {
		name string
		body string
	}{
		{name: "minutes", body: `{"minutes":1,"increase":20,"failures":3}`},
		{name: "increase", body: `{"minutes":5,"increase":1001,"failures":3}`},
		{name: "failures", body: `{"minutes":5,"increase":20,"failures":21}`},
		{name: "malformed json", body: `{"minutes":`},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPut, "/api/channel/rate_monitor", bytes.NewBufferString(testCase.body))
			request.Header.Set("Content-Type", "application/json")
			recorder := httptest.NewRecorder()
			engine.ServeHTTP(recorder, request)
			require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
			var rejected rateMonitorSaveResponse
			require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &rejected), recorder.Body.String())
			assert.False(t, rejected.Success)
			assert.Equal(t, "Invalid parameters", rejected.Message)
			assert.Equal(t, "Invalid parameters", rejected.MessageKey)
		})
	}

	stored = model.Option{}
	require.NoError(t, model.DB.Where(&model.Option{Key: rateMonitorOption}).First(&stored).Error)
	persisted = rateMonitorConfig{}
	require.NoError(t, common.UnmarshalJsonStr(stored.Value, &persisted))
	assert.Equal(t, validConfig, persisted)
	recorder = httptest.NewRecorder()
	engine.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/channel/rate_monitor", nil))
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	response = rateMonitorAPIResponse{}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response), recorder.Body.String())
	assert.Equal(t, validConfig, response.Data.Config)
}

func TestUpdateChannelSub2APIBalanceRemainingPreferred(t *testing.T) {
	setupSub2APIBalanceTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "/v1/usage", r.URL.Path)
		assert.Equal(t, "Bearer sk-test", r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"balance": 100.0, "remaining": 986.17194888, "isValid": true, "unit": "USD"}`))
	}))
	defer server.Close()

	channel := newSub2APITestChannel(t, server.URL)
	balance, err := updateChannelSub2APIBalance(channel)
	require.NoError(t, err)
	assert.InDelta(t, 986.17194888, balance, 1e-9)
	assert.InDelta(t, 986.17194888, channel.Balance, 1e-9)
}

func TestUpdateChannelSub2APIBalanceWalletFallback(t *testing.T) {
	setupSub2APIBalanceTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"balance": 42.5, "isValid": true, "unit": "USD"}`))
	}))
	defer server.Close()

	channel := newSub2APITestChannel(t, server.URL)
	balance, err := updateChannelSub2APIBalance(channel)
	require.NoError(t, err)
	assert.InDelta(t, 42.5, balance, 1e-9)
}

func TestUpdateChannelSub2APIBalanceSubscriptionKeyMissingFields(t *testing.T) {
	setupSub2APIBalanceTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"balance": null, "remaining": null, "isValid": true, "mode": "unrestricted"}`))
	}))
	defer server.Close()

	channel := newSub2APITestChannel(t, server.URL)
	_, err := updateChannelSub2APIBalance(channel)
	require.Error(t, err)
}

func TestUpdateChannelSub2APIBalanceInvalidKey(t *testing.T) {
	setupSub2APIBalanceTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"isValid": false}`))
	}))
	defer server.Close()

	channel := newSub2APITestChannel(t, server.URL)
	_, err := updateChannelSub2APIBalance(channel)
	require.EqualError(t, err, "Sub2API key is invalid (isValid=false)")
}

func TestUpdateChannelSub2APIBalanceUnlimitedSubscription(t *testing.T) {
	setupSub2APIBalanceTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"remaining": -1, "isValid": true, "mode": "unrestricted", "subscription": {"daily_limit_usd": null, "weekly_limit_usd": null, "monthly_limit_usd": null}}`))
	}))
	defer server.Close()

	channel := newSub2APITestChannel(t, server.URL)
	require.NoError(t, model.DB.Model(channel).Update("balance", 12.5).Error)

	_, err := updateChannelSub2APIBalance(channel)
	require.EqualError(t, err, "Sub2API /v1/usage reports an unlimited subscription without a finite balance")

	stored := model.Channel{}
	require.NoError(t, model.DB.First(&stored, channel.Id).Error)
	assert.InDelta(t, 12.5, stored.Balance, 1e-9)
}

func TestUpdateChannelSub2APIBalanceNegativeWalletBalance(t *testing.T) {
	setupSub2APIBalanceTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"balance": -1, "remaining": -1, "isValid": true, "mode": "unrestricted", "unit": "USD"}`))
	}))
	defer server.Close()

	channel := newSub2APITestChannel(t, server.URL)
	balance, err := updateChannelSub2APIBalance(channel)
	require.NoError(t, err)
	assert.InDelta(t, -1, balance, 1e-9)
}

func TestUpdateChannelSub2APIBalanceMissingBaseURL(t *testing.T) {
	setupSub2APIBalanceTest(t)
	empty := ""
	channel := &model.Channel{BaseURL: &empty, Key: "sk-test"}
	_, err := updateChannelSub2APIBalance(channel)
	require.Error(t, err)
}

func TestUpdateStandardChannelBalanceRoutesSub2API(t *testing.T) {
	setupSub2APIBalanceTest(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"balance": 77.7, "isValid": true, "unit": "USD"}`))
	}))
	defer server.Close()

	channel := newSub2APITestChannel(t, server.URL)
	result, err := updateChannelBalance(channel)
	require.NoError(t, err)
	assert.InDelta(t, 77.7, result.Balance, 1e-9)
}
