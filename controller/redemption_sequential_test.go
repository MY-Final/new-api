package controller

import (
	"bytes"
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
