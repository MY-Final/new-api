package controller

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestAddRedemptionSequentialNames(t *testing.T) {
	confirmPaymentComplianceForTest(t)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	logDB, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.Redemption{}, &model.User{}))
	require.NoError(t, logDB.AutoMigrate(&model.AuditLog{}))
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	model.DB, model.LOG_DB = db, logDB
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	common.RedisEnabled = false
	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled = previousRedis
	})

	call := func(body string) *httptest.ResponseRecorder {
		gin.SetMode(gin.TestMode)
		recorder := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(recorder)
		context.Request = httptest.NewRequest(http.MethodPost, "/api/redemption/", bytes.NewBufferString(body))
		context.Request.Header.Set("Content-Type", "application/json")
		context.Set("id", 1)
		AddRedemption(context)
		return recorder
	}

	response := call(`{"name":"batch-20261225","sequential":true,"count":3,"quota":100,"type":"paid"}`)
	require.Equal(t, http.StatusOK, response.Code)
	var result struct {
		Success bool     `json:"success"`
		Data    []string `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
	require.True(t, result.Success)
	require.Len(t, result.Data, 3)

	var codes []model.Redemption
	require.NoError(t, db.Order("name asc").Find(&codes).Error)
	require.Len(t, codes, 3)
	assert.Equal(t, "batch-20261225-001", codes[0].Name)
	assert.Equal(t, "batch-20261225-002", codes[1].Name)
	assert.Equal(t, "batch-20261225-003", codes[2].Name)

	response = call(`{"name":"seventeen-chars-xx","sequential":true,"count":1,"quota":100,"type":"paid"}`)
	result = struct {
		Success bool     `json:"success"`
		Data    []string `json:"data"`
	}{}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
	assert.False(t, result.Success)
}

func TestUsedRedemptionCanOnlyBeRenamed(t *testing.T) {
	confirmPaymentComplianceForTest(t)
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	logDB, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.Redemption{}, &model.User{}))
	require.NoError(t, logDB.AutoMigrate(&model.AuditLog{}))
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	model.DB, model.LOG_DB = db, logDB
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	common.RedisEnabled = false
	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled = previousRedis
	})
	code := model.Redemption{
		UserId: 1, Name: "wrong-name", Key: "used-code-key", Status: common.RedemptionCodeStatusUsed,
		Quota: 100, PaidQuota: 100, Type: model.RedemptionTypePaid,
	}
	require.NoError(t, db.Create(&code).Error)

	call := func(body string) *httptest.ResponseRecorder {
		gin.SetMode(gin.TestMode)
		recorder := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(recorder)
		context.Request = httptest.NewRequest(http.MethodPut, "/api/redemption/", bytes.NewBufferString(body))
		context.Request.Header.Set("Content-Type", "application/json")
		context.Set("id", 1)
		UpdateRedemption(context)
		return recorder
	}
	parseSuccess := func(recorder *httptest.ResponseRecorder) bool {
		var result struct {
			Success bool `json:"success"`
		}
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &result))
		return result.Success
	}

	assert.True(t, parseSuccess(call(fmt.Sprintf(`{"id":%d,"name":"fixed-name"}`, code.Id))))
	var stored model.Redemption
	require.NoError(t, db.First(&stored, code.Id).Error)
	assert.Equal(t, "fixed-name", stored.Name)

	assert.False(t, parseSuccess(call(fmt.Sprintf(`{"id":%d,"name":"changed","quota":200}`, code.Id))))
	require.NoError(t, db.First(&stored, code.Id).Error)
	assert.Equal(t, "fixed-name", stored.Name)
	assert.Equal(t, 100, stored.Quota)

	updated, err := model.BatchUpdateRedemptionsWithSources([]int{code.Id}, ptr("batch-renamed"), nil, nil, nil, nil, nil)
	require.NoError(t, err)
	assert.Equal(t, 1, updated)
	quota := 200
	_, err = model.BatchUpdateRedemptionsWithSources([]int{code.Id}, nil, nil, &quota, nil, nil, nil)
	require.Error(t, err)
}

func ptr[T any](value T) *T {
	return &value
}
