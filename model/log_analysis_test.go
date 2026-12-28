package model

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func setupLogAnalysisTestDB(t *testing.T, dialect string) *gorm.DB {
	t.Helper()

	previousDB, previousLogDB := DB, LOG_DB
	previousMainType, previousLogType := common.MainDatabaseType(), common.LogDatabaseType()
	previousSQLitePath := common.SQLitePath
	t.Cleanup(func() {
		DB, LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMainType, previousLogType)
		common.SQLitePath = previousSQLitePath
		initCol()
	})

	dsn := "local"
	switch dialect {
	case "sqlite":
		common.SQLitePath = filepath.Join(t.TempDir(), "log-analysis.db")
	case "mysql":
		dsn = os.Getenv("TEST_MYSQL_DSN")
	case "postgres":
		dsn = os.Getenv("TEST_POSTGRES_DSN")
	}
	if dsn == "" {
		t.Skip("test database DSN is not configured")
	}
	t.Setenv("LOG_ANALYSIS_TEST_DSN", dsn)

	db, dbType, err := chooseDB("LOG_ANALYSIS_TEST_DSN", true)
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { _ = sqlDB.Close() })

	require.NoError(t, db.Migrator().DropTable(&Log{}, &Channel{}, &ChannelStatusEvent{}, &RequestBilling{}))
	// Simulate the pre-change schema first, then run the new migration twice:
	// this covers both a fresh install and an upgrade of an existing database,
	// and proves the added table migration is idempotent.
	require.NoError(t, db.AutoMigrate(&Log{}, &Channel{}, &RequestBilling{}))
	require.NoError(t, db.AutoMigrate(&ChannelStatusEvent{}))
	require.NoError(t, db.AutoMigrate(&ChannelStatusEvent{}))
	t.Cleanup(func() {
		_ = db.Migrator().DropTable(&Log{}, &Channel{}, &ChannelStatusEvent{}, &RequestBilling{})
	})

	DB, LOG_DB = db, db
	common.SetDatabaseTypes(dbType, dbType)
	initCol()
	return db
}

func TestLogUserAgentFilter(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			db := setupLogAnalysisTestDB(t, dialect)
			if !db.Migrator().HasTable("users") {
				require.NoError(t, db.Exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR(255))").Error)
				t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable("users")) })
			}
			var version string
			query := "SELECT version()"
			if dialect == "sqlite" {
				query = "SELECT sqlite_version()"
			}
			require.NoError(t, db.Raw(query).Scan(&version).Error)
			t.Log(version)
			for _, row := range []Log{
				{UserId: 1, Type: LogTypeConsume, Quota: 7, Other: `{"user_agent":"Codex_cli/1.0"}`},
				{UserId: 2, Type: LogTypeError, Other: `{"user_agent":"codex_cli/2.0"}`},
				{UserId: 1, Type: LogTypeConsume, Quota: 3, Other: `{"user_agent":"codex-cli", "model":"codex_cli"}`},
				{UserId: 1, Type: LogTypeConsume, Other: ""},
			} {
				require.NoError(t, createLog(&row))
			}
			filter := LogFilter{UserAgent: "DEX_cli"}
			_, total, err := GetAllLogs(filter, 0, 1)
			require.NoError(t, err)
			assert.Equal(t, int64(2), total)
			rows, total, err := GetUserLogs(1, filter, 0, 10)
			require.NoError(t, err)
			require.Len(t, rows, 1)
			assert.Equal(t, int64(1), total)
			assert.Contains(t, rows[0].Other, "Codex_cli")
			stat, err := SumUserUsedQuota(1, filter)
			require.NoError(t, err)
			assert.Equal(t, 7, stat.Quota)
		})
	}
}

func seedLogAnalysisRows(t *testing.T, db *gorm.DB) int64 {
	t.Helper()
	now := time.Now().Unix()
	require.NoError(t, db.Create(&[]Channel{
		{
			Id:        1,
			Name:      "alpha",
			Status:    common.ChannelStatusAutoDisabled,
			OtherInfo: `{"status_reason":"upstream 502","status_time":123}`,
		},
		{Id: 2, Name: "beta", Status: common.ChannelStatusEnabled},
	}).Error)

	logs := []Log{
		{Type: LogTypeConsume, UserId: 1, Username: "alice", TokenId: 1, TokenName: "key-a", ModelName: "gpt-4o", ChannelId: 1, CreatedAt: now - 100, Quota: 10, PromptTokens: 60, CompletionTokens: 40, UseTime: 1},
		{Type: LogTypeConsume, UserId: 1, Username: "alice", TokenId: 1, TokenName: "key-a", ModelName: "gpt-4o", ChannelId: 1, CreatedAt: now - 90, Quota: 10, PromptTokens: 60, CompletionTokens: 40, UseTime: 3},
		{Type: LogTypeConsume, UserId: 2, Username: "bob", TokenId: 2, TokenName: "key-b", ModelName: "gpt-4o-mini", ChannelId: 1, CreatedAt: now - 80, Quota: 10, PromptTokens: 60, CompletionTokens: 40, UseTime: 8},
		{Type: LogTypeError, UserId: 1, Username: "alice", TokenId: 1, TokenName: "key-a", ModelName: "gpt-4o", ChannelId: 1, CreatedAt: now - 70, UseTime: 2, Other: `{"error_code":"bad_response_status_code","error_type":"openai_error","status_code":502}`, Content: "status_code=502, upstream failed"},
		{Type: LogTypeConsume, UserId: 2, Username: "bob", TokenId: 2, TokenName: "key-b", ModelName: "claude-3", ChannelId: 2, CreatedAt: now - 60, Quota: 10, PromptTokens: 60, CompletionTokens: 40, UseTime: 60},
		{Type: LogTypeError, UserId: 2, Username: "bob", TokenId: 2, TokenName: "key-b", ModelName: "claude-3", ChannelId: 2, CreatedAt: now - 50, UseTime: 5, Other: `{"error_code":"do_request_failed","status_code":500}`, Content: "status_code=500, dial tcp timeout"},
		{Type: LogTypeError, UserId: 2, Username: "bob", TokenId: 2, TokenName: "key-b", ModelName: "claude-3", ChannelId: 2, CreatedAt: now - 40, UseTime: 5, Other: `{"error_code":"do_request_failed","status_code":500}`, Content: "status_code=500, dial tcp timeout"},
	}
	require.NoError(t, db.Create(&logs).Error)

	// Channel 1 was auto-disabled twice inside the analysis window; channel 2's
	// only event predates the window and must not be counted.
	require.NoError(t, db.Create(&[]ChannelStatusEvent{
		{ChannelId: 1, Status: common.ChannelStatusAutoDisabled, Reason: "upstream 502", CreatedAt: now - 200},
		{ChannelId: 1, Status: common.ChannelStatusAutoDisabled, Reason: "upstream 502", CreatedAt: now - 150},
		{ChannelId: 2, Status: common.ChannelStatusAutoDisabled, Reason: "old outage", CreatedAt: now - 7200},
	}).Error)
	return now
}

func TestLogAnalysisAggregationAcrossDialects(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			db := setupLogAnalysisTestDB(t, dialect)
			now := seedLogAnalysisRows(t, db)

			result, err := GetLogAnalysis(LogAnalysisFilter{
				Start:           now - 3600,
				End:             now,
				BucketSize:      86400,
				TopLimit:        10,
				RealtimeMinutes: 30,
			})
			require.NoError(t, err)

			assert.EqualValues(t, 4, result.Summary.ConsumeCount)
			assert.EqualValues(t, 3, result.Summary.ErrorCount)
			assert.EqualValues(t, 40, result.Summary.Quota)
			assert.EqualValues(t, 400, result.Summary.Tokens)
			assert.InDelta(t, 4.0/7.0, result.Summary.SuccessRate, 0.0001)

			assert.EqualValues(t, 4, result.Realtime.ConsumeCount)
			assert.EqualValues(t, 3, result.Realtime.ErrorCount)
			assert.EqualValues(t, 2, result.Realtime.ActiveUsers)
			assert.InDelta(t, 4.0/30.0, result.Realtime.Rpm, 0.0001)

			var trendConsume, trendError int64
			for _, point := range result.Trend {
				trendConsume += point.Consume
				trendError += point.Error
			}
			assert.EqualValues(t, 4, trendConsume)
			assert.EqualValues(t, 3, trendError)

			require.Len(t, result.ErrorCodes, 2)
			assert.Equal(t, "do_request_failed", result.ErrorCodes[0].ErrorCode)
			assert.EqualValues(t, 2, result.ErrorCodes[0].Count)
			assert.Equal(t, 500, result.ErrorCodes[0].StatusCode)
			assert.Equal(t, "bad_response_status_code", result.ErrorCodes[1].ErrorCode)
			assert.EqualValues(t, 1, result.ErrorCodes[1].Count)
			assert.Equal(t, 502, result.ErrorCodes[1].StatusCode)
			assert.Equal(t, "openai_error", result.ErrorCodes[1].ErrorType)
			assert.Equal(t, "upstream failed", result.ErrorCodes[1].Sample)
			assert.False(t, result.ErrorLogsTruncated)

			require.Len(t, result.ErrorModels, 2)
			assert.Equal(t, "claude-3", result.ErrorModels[0].ModelName)
			assert.EqualValues(t, 2, result.ErrorModels[0].Count)
			assert.Equal(t, "gpt-4o", result.ErrorModels[1].ModelName)
			assert.EqualValues(t, 1, result.ErrorModels[1].Count)

			require.Len(t, result.TopErrorUsers, 2)
			assert.Equal(t, "bob", result.TopErrorUsers[0].Username)
			assert.EqualValues(t, 2, result.TopErrorUsers[0].Count)
			assert.Equal(t, "alice", result.TopErrorUsers[1].Username)

			require.Len(t, result.TopErrorTokens, 2)
			assert.Equal(t, "key-b", result.TopErrorTokens[0].TokenName)
			assert.EqualValues(t, 2, result.TopErrorTokens[0].Count)

			require.Len(t, result.Channels, 2)
			alpha := result.Channels[0]
			assert.Equal(t, 1, alpha.ChannelID)
			assert.Equal(t, "alpha", alpha.ChannelName)
			assert.Equal(t, common.ChannelStatusAutoDisabled, alpha.Status)
			assert.Equal(t, "upstream 502", alpha.StatusReason)
			assert.EqualValues(t, 123, alpha.StatusTime)
			assert.EqualValues(t, 3, alpha.ConsumeCount)
			assert.EqualValues(t, 1, alpha.ErrorCount)
			assert.InDelta(t, 0.75, alpha.SuccessRate, 0.0001)
			assert.InDelta(t, 4.0, alpha.AvgLatencySeconds, 0.0001)
			assert.InDelta(t, 3.0, alpha.P50Seconds, 0.0001)
			assert.InDelta(t, 10.0, alpha.P95Seconds, 0.0001)
			assert.InDelta(t, 8.0, alpha.MaxLatencySeconds, 0.0001)
			assert.EqualValues(t, 2, alpha.AutoDisabledCount)

			beta := result.Channels[1]
			assert.Equal(t, 2, beta.ChannelID)
			assert.Equal(t, "beta", beta.ChannelName)
			assert.EqualValues(t, 1, beta.ConsumeCount)
			assert.EqualValues(t, 2, beta.ErrorCount)
			assert.InDelta(t, 60.0, beta.P50Seconds, 0.0001)
			assert.EqualValues(t, 0, beta.AutoDisabledCount)

			byModel, err := GetLogAnalysis(LogAnalysisFilter{
				Start:           now - 3600,
				End:             now,
				ModelName:       "gpt-4o",
				BucketSize:      86400,
				TopLimit:        10,
				RealtimeMinutes: 30,
			})
			require.NoError(t, err)
			assert.EqualValues(t, 2, byModel.Summary.ConsumeCount)
			assert.EqualValues(t, 1, byModel.Summary.ErrorCount)

			byChannel, err := GetLogAnalysis(LogAnalysisFilter{
				Start:           now - 3600,
				End:             now,
				ChannelID:       2,
				BucketSize:      86400,
				TopLimit:        10,
				RealtimeMinutes: 30,
			})
			require.NoError(t, err)
			assert.EqualValues(t, 1, byChannel.Summary.ConsumeCount)
			assert.EqualValues(t, 2, byChannel.Summary.ErrorCount)

			byUser, err := GetLogAnalysis(LogAnalysisFilter{
				Start:           now - 3600,
				End:             now,
				Username:        "bob",
				BucketSize:      86400,
				TopLimit:        10,
				RealtimeMinutes: 30,
			})
			require.NoError(t, err)
			assert.EqualValues(t, 2, byUser.Summary.ConsumeCount)
			assert.EqualValues(t, 2, byUser.Summary.ErrorCount)
		})
	}
}

func seedChannelProfitBoundaryFixture(t *testing.T, mainDB, logDB *gorm.DB, start int64) int64 {
	t.Helper()
	require.NoError(t, mainDB.Create(&Channel{Id: 20, Name: "boundary"}).Error)
	require.NoError(t, mainDB.Create(&RequestBilling{
		Id: "boundary-billing", RequestId: "boundary-request", UserId: 6, ChannelId: 20, TaskId: "boundary-task",
		FundingSource: "wallet", Quota: 120, PaidQuota: 120, UsageRecorded: true, RefundedQuota: 120, RefundedAt: start + 20,
	}).Error)
	require.NoError(t, logDB.Create(&[]Log{
		{Type: LogTypeConsume, UserId: 6, ChannelId: 20, CreatedAt: start - 10, Quota: 100, PromptTokens: 100, Other: `{"task_id":"boundary-task","billing_id":"boundary-billing","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":40}}}`},
		{Type: LogTypeConsume, UserId: 6, ChannelId: 20, CreatedAt: start + 10, Quota: 20, PromptTokens: 20, Other: `{"task_id":"boundary-task","billing_source":"wallet","pre_consumed_quota":100,"actual_quota":120,"admin_info":{"billing_detail":{"upstream_cost_quota":8}}}`},
		{Type: LogTypeRefund, UserId: 6, ChannelId: 20, CreatedAt: start + 20, Quota: 120, Other: `{"billing_id":"boundary-billing","billing_source":"wallet","refund_kind":"request"}`},
	}).Error)
	return start + 100
}

func assertChannelProfitBoundaryResult(t *testing.T, rows []*ChannelProfit) {
	t.Helper()
	require.Len(t, rows, 1)
	row := rows[0]
	assert.Equal(t, 20, row.ID)
	assert.Equal(t, "boundary", row.Name)
	assert.EqualValues(t, 1, row.Count)
	assert.EqualValues(t, 1, row.Covered)
	assert.Zero(t, row.Quota)
	assert.Zero(t, row.CoveredQuota)
	assert.Equal(t, 8.0, row.Cost)
	assert.Equal(t, -8.0, row.Profit)
	assert.EqualValues(t, 20, row.Input)
}

func TestChannelProfit(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			db := setupLogAnalysisTestDB(t, dialect)
			require.NoError(t, db.Create(&Channel{Id: 1, Name: "alpha"}).Error)
			now := time.Now().Unix() - 100
			logs := []Log{
				{Type: LogTypeConsume, ChannelId: 1, CreatedAt: now, Quota: 100, PromptTokens: 80, Other: `{"billing_source":"wallet","wallet_bonus_quota":10,"cache_tokens":60,"admin_info":{"billing_detail":{"upstream_cost_quota":40.5}}}`},
				{Type: LogTypeConsume, ChannelId: 1, CreatedAt: now, Quota: 90, Other: `{"billing_source":"wallet"}`},
				{Type: LogTypeConsume, ChannelId: 1, CreatedAt: now, Quota: 10, Other: `{"billing_source":"subscription","admin_info":{"billing_detail":{"upstream_cost_quota":0}}}`},
				{Type: LogTypeConsume, ChannelId: 2, CreatedAt: now, Quota: 42, Other: `{"billing_source":"wallet","billing_id":"a","wallet_bonus_quota":2,"admin_info":{"billing_detail":{"upstream_cost_quota":7}}}`},
				{Type: LogTypeRefund, ChannelId: 2, CreatedAt: now + 1, Quota: 42, Other: `{"billing_source":"wallet","billing_id":"a","refund_kind":"request"}`},
				{Type: LogTypeConsume, ChannelId: 3, CreatedAt: now, Quota: 28, Other: `{"task_id":"t","admin_info":{"billing_detail":{"upstream_cost_quota":12}}}`},
				{Type: LogTypeRefund, ChannelId: 3, CreatedAt: now, Quota: 8, Other: `{"task_id":"t","admin_info":{"billing_detail":{"upstream_cost_quota":4}}}`},
				{Type: LogTypeConsume, ChannelId: 4, CreatedAt: now, Quota: 99, Other: `{"task_id":"old","admin_info":{"billing_detail":{"upstream_cost_quota":10}}}`},
				{Type: LogTypeRefund, ChannelId: 4, CreatedAt: now, Quota: 99, Other: `{"task_id":"old"}`},
				{Type: LogTypeRefund, ChannelId: 5, CreatedAt: now, Quota: 11, Other: `{"task_id":"earlier"}`},
				{Type: LogTypeConsume, ChannelId: 6, CreatedAt: now + 1, Quota: 100},
			}
			require.NoError(t, db.Create(&logs).Error)
			rows, err := GetChannelProfit(t.Context(), now, now, "")
			require.NoError(t, err)
			require.Len(t, rows, 4)
			first := rows[0]
			assert.Equal(t, "alpha", first.Name)
			assert.Equal(t, 3, first.Count)
			assert.Equal(t, 2, first.Covered)
			assert.EqualValues(t, 80, first.Input)
			assert.EqualValues(t, 60, first.Read)
			assert.EqualValues(t, 200, first.Quota)
			assert.EqualValues(t, 110, first.CoveredQuota)
			assert.EqualValues(t, 10, first.Subscription)
			assert.Equal(t, 59.5, first.Profit)
			assert.Equal(t, 3, rows[1].ID)
			assert.EqualValues(t, 12, rows[1].Profit)
			assert.EqualValues(t, -7, rows[2].Profit)
			assert.Zero(t, rows[3].Covered)
			for source, profit := range map[string]float64{"wallet": 49.5, "subscription": 10} {
				filtered, err := GetChannelProfit(t.Context(), now, now, source)
				require.NoError(t, err)
				require.NotEmpty(t, filtered)
				assert.Equal(t, profit, filtered[0].Profit)
			}
			_, err = GetChannelProfit(t.Context(), now, now+32*86400, "")
			assert.Error(t, err)

			t.Run("empty chat cost without user revenue", func(t *testing.T) {
				const failed = `{"billing_source":"wallet","admin_info":{"failed_usage":{"input_tokens":120},"billing_detail":{"upstream_cost_quota":9.25}}}`
				require.NoError(t, db.Create(&[]Log{
					{Type: LogTypeError, ChannelId: 1, CreatedAt: now, Other: failed},
					{Type: LogTypeError, ChannelId: 7, CreatedAt: now, Other: failed},
					{Type: LogTypeError, ChannelId: 7, CreatedAt: now + 1, Other: failed},
					{Type: LogTypeError, ChannelId: 7, CreatedAt: now, Other: `{"billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":50}}}`},
					{Type: LogTypeError, ChannelId: 7, CreatedAt: now, Other: `{"billing_source":"wallet","admin_info":{"failed_usage":{},"billing_detail":{"upstream_cost_quota":-1}}}`},
				}).Error)
				wallet, err := GetChannelProfit(t.Context(), now, now, "wallet")
				require.NoError(t, err)
				require.Len(t, wallet, 3)
				assert.Equal(t, 40.25, wallet[0].Profit)
				assert.Equal(t, 49.75, wallet[0].Cost)
				assert.Equal(t, 2, wallet[0].Count)
				assert.Equal(t, 1, wallet[0].Covered)
				assert.Equal(t, 7, wallet[2].ID)
				assert.Equal(t, -9.25, wallet[2].Profit)
				assert.Zero(t, wallet[2].Quota)
				assert.Zero(t, wallet[2].Count)
				subscription, err := GetChannelProfit(t.Context(), now, now, "subscription")
				require.NoError(t, err)
				require.Len(t, subscription, 1)
				assert.Equal(t, 10.0, subscription[0].Profit)
			})

			t.Run("task consumption grouping", func(t *testing.T) {
				db := setupLogAnalysisTestDB(t, dialect)
				require.NoError(t, db.Create(&[]Channel{
					{Id: 10, Name: "full"},
					{Id: 11, Name: "forward"},
					{Id: 12, Name: "reverse"},
					{Id: 13, Name: "multiple"},
					{Id: 14, Name: "shared"},
					{Id: 15, Name: "missing"},
				}).Error)
				now := time.Now().Unix() - 100
				require.NoError(t, db.Create(&[]Log{
					{Type: LogTypeConsume, UserId: 1, ChannelId: 10, CreatedAt: now, Quota: 100, PromptTokens: 100, Other: `{"task_id":"full","billing_id":"full-refund","billing_source":"wallet","cache_tokens":20,"admin_info":{"billing_detail":{"upstream_cost_quota":40}}}`},
					{Type: LogTypeConsume, UserId: 1, ChannelId: 10, CreatedAt: now, Quota: 20, PromptTokens: 50, Other: `{"task_id":"full","billing_source":"wallet","cache_tokens":10,"admin_info":{"billing_detail":{"upstream_cost_quota":8}}}`},
					{Type: LogTypeRefund, UserId: 1, ChannelId: 10, CreatedAt: now + 1, Quota: 120, Other: `{"billing_id":"full-refund","billing_source":"wallet","refund_kind":"request"}`},
					{Type: LogTypeConsume, UserId: 2, ChannelId: 11, CreatedAt: now, Quota: 100, PromptTokens: 80, Other: `{"task_id":"order-forward","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":40}}}`},
					{Type: LogTypeConsume, UserId: 2, ChannelId: 11, CreatedAt: now, Quota: 20, PromptTokens: 20, Other: `{"task_id":"order-forward","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":8}}}`},
					{Type: LogTypeRefund, UserId: 2, ChannelId: 11, CreatedAt: now + 1, Quota: 20, Other: `{"task_id":"order-forward","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":4}}}`},
					{Type: LogTypeRefund, UserId: 2, ChannelId: 12, CreatedAt: now + 1, Quota: 20, Other: `{"task_id":"order-reverse","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":4}}}`},
					{Type: LogTypeConsume, UserId: 2, ChannelId: 12, CreatedAt: now, Quota: 20, PromptTokens: 20, Other: `{"task_id":"order-reverse","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":8}}}`},
					{Type: LogTypeConsume, UserId: 2, ChannelId: 12, CreatedAt: now, Quota: 100, PromptTokens: 80, Other: `{"task_id":"order-reverse","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":40}}}`},
					{Type: LogTypeConsume, UserId: 3, ChannelId: 13, CreatedAt: now, Quota: 100, PromptTokens: 100, Other: `{"task_id":"multi","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":40}}}`},
					{Type: LogTypeConsume, UserId: 3, ChannelId: 13, CreatedAt: now, Quota: 20, PromptTokens: 20, Other: `{"task_id":"multi","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":8}}}`},
					{Type: LogTypeConsume, UserId: 3, ChannelId: 13, CreatedAt: now, Quota: 30, PromptTokens: 30, Other: `{"task_id":"multi","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":12}}}`},
					{Type: LogTypeRefund, UserId: 3, ChannelId: 13, CreatedAt: now + 1, Quota: 20, Other: `{"task_id":"multi","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":8}}}`},
					{Type: LogTypeConsume, UserId: 4, ChannelId: 14, CreatedAt: now, Quota: 100, PromptTokens: 100, Other: `{"task_id":"shared","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":40}}}`},
					{Type: LogTypeConsume, UserId: 5, ChannelId: 14, CreatedAt: now, Quota: 20, PromptTokens: 20, Other: `{"task_id":"shared","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":8}}}`},
					{Type: LogTypeRefund, UserId: 4, ChannelId: 14, CreatedAt: now + 1, Quota: 10, Other: `{"task_id":"shared","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":4}}}`},
					{Type: LogTypeConsume, UserId: 5, ChannelId: 15, CreatedAt: now, Quota: 100, PromptTokens: 100, Other: `{"task_id":"missing-supplement","billing_source":"wallet","admin_info":{"billing_detail":{"upstream_cost_quota":40}}}`},
					{Type: LogTypeConsume, UserId: 5, ChannelId: 15, CreatedAt: now, Quota: 20, PromptTokens: 20, Other: `{"task_id":"missing-supplement","billing_source":"wallet","pre_consumed_quota":100,"actual_quota":120}`},
				}).Error)

				rows, err := GetChannelProfit(t.Context(), now, now, "")
				require.NoError(t, err)
				require.Len(t, rows, 6)
				byID := make(map[int]*ChannelProfit, len(rows))
				for _, row := range rows {
					byID[row.ID] = row
				}

				full := byID[10]
				require.NotNil(t, full)
				assert.EqualValues(t, 1, full.Count)
				assert.EqualValues(t, 1, full.Covered)
				assert.Zero(t, full.Quota)
				assert.Zero(t, full.CoveredQuota)
				assert.Equal(t, 48.0, full.Cost)
				assert.Equal(t, -48.0, full.Profit)
				assert.EqualValues(t, 150, full.Input)
				assert.EqualValues(t, 30, full.Read)

				for _, id := range []int{11, 12} {
					row := byID[id]
					require.NotNil(t, row)
					assert.EqualValues(t, 1, row.Count)
					assert.EqualValues(t, 1, row.Covered)
					assert.EqualValues(t, 100, row.Quota)
					assert.EqualValues(t, 100, row.CoveredQuota)
					assert.Equal(t, 44.0, row.Cost)
					assert.Equal(t, 56.0, row.Profit)
					assert.EqualValues(t, 100, row.Input)
				}

				multiple := byID[13]
				require.NotNil(t, multiple)
				assert.EqualValues(t, 1, multiple.Count)
				assert.EqualValues(t, 1, multiple.Covered)
				assert.EqualValues(t, 130, multiple.Quota)
				assert.EqualValues(t, 130, multiple.CoveredQuota)
				assert.Equal(t, 52.0, multiple.Cost)
				assert.Equal(t, 78.0, multiple.Profit)
				assert.EqualValues(t, 150, multiple.Input)

				shared := byID[14]
				require.NotNil(t, shared)
				assert.EqualValues(t, 2, shared.Count)
				assert.EqualValues(t, 2, shared.Covered)
				assert.EqualValues(t, 110, shared.Quota)
				assert.EqualValues(t, 110, shared.CoveredQuota)
				assert.Equal(t, 44.0, shared.Cost)
				assert.Equal(t, 66.0, shared.Profit)
				assert.EqualValues(t, 120, shared.Input)

				missing := byID[15]
				require.NotNil(t, missing)
				assert.EqualValues(t, 1, missing.Count)
				assert.EqualValues(t, 120, missing.Quota)
				assert.Zero(t, missing.Covered)
				assert.Zero(t, missing.CoveredQuota)
				assert.Zero(t, missing.Cost)
				assert.Zero(t, missing.Profit)
				assert.EqualValues(t, 120, missing.Input)
			})

			t.Run("pre-window consumption refunded by billing id", func(t *testing.T) {
				db := setupLogAnalysisTestDB(t, dialect)
				start := time.Now().Unix() - 200
				end := seedChannelProfitBoundaryFixture(t, db, db, start)

				rows, err := GetChannelProfit(t.Context(), start, end, "")
				require.NoError(t, err)
				assertChannelProfitBoundaryResult(t, rows)
			})
		})
	}

	t.Run("sqlite separate log database", func(t *testing.T) {
		previousDB, previousLogDB := DB, LOG_DB
		previousMainType, previousLogType := common.MainDatabaseType(), common.LogDatabaseType()
		previousSQLitePath := common.SQLitePath
		dir := t.TempDir()
		t.Cleanup(func() {
			DB, LOG_DB = previousDB, previousLogDB
			common.SetDatabaseTypes(previousMainType, previousLogType)
			common.SQLitePath = previousSQLitePath
			initCol()
		})

		t.Setenv("CHANNEL_PROFIT_MAIN_DSN", "local")
		common.SQLitePath = filepath.Join(dir, "main.db")
		mainDB, mainType, err := chooseDB("CHANNEL_PROFIT_MAIN_DSN", false)
		require.NoError(t, err)
		mainSQLDB, err := mainDB.DB()
		require.NoError(t, err)
		t.Cleanup(func() { _ = mainSQLDB.Close() })

		t.Setenv("CHANNEL_PROFIT_LOG_DSN", "local")
		common.SQLitePath = filepath.Join(dir, "logs.db")
		logDB, logType, err := chooseDB("CHANNEL_PROFIT_LOG_DSN", true)
		require.NoError(t, err)
		logSQLDB, err := logDB.DB()
		require.NoError(t, err)
		t.Cleanup(func() { _ = logSQLDB.Close() })

		require.Equal(t, common.DatabaseTypeSQLite, mainType)
		require.Equal(t, common.DatabaseTypeSQLite, logType)
		require.NoError(t, mainDB.AutoMigrate(&Channel{}, &RequestBilling{}))
		require.NoError(t, logDB.AutoMigrate(&Log{}))
		assert.True(t, mainDB.Migrator().HasTable(&RequestBilling{}))
		assert.False(t, mainDB.Migrator().HasTable(&Log{}))
		assert.False(t, logDB.Migrator().HasTable(&RequestBilling{}))
		assert.False(t, logDB.Migrator().HasTable(&Channel{}))
		assert.True(t, logDB.Migrator().HasTable(&Log{}))

		DB, LOG_DB = mainDB, logDB
		common.SetDatabaseTypes(mainType, logType)
		initCol()
		start := time.Now().Unix() - 200
		end := seedChannelProfitBoundaryFixture(t, DB, LOG_DB, start)
		rows, err := GetChannelProfit(t.Context(), start, end, "")
		require.NoError(t, err)
		assertChannelProfitBoundaryResult(t, rows)
	})
}

func TestDashboardOverview(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			db := setupLogAnalysisTestDB(t, dialect)
			require.NoError(t, db.AutoMigrate(&Token{}, &User{}))
			t.Cleanup(func() { db.Migrator().DropTable(&Token{}, &User{}) })
			now := time.Now().Unix()
			require.NoError(t, db.Create(&[]User{{Id: 1, Username: "alice", AffCode: "first", RequestCount: 3}, {Id: 2, Username: "bob", AffCode: "second", RequestCount: 5}}).Error)
			require.NoError(t, db.Create(&[]Token{{UserId: 1, Key: "a"}, {UserId: 2, Key: "b", ExpiredTime: now - 10}}).Error)
			require.NoError(t, db.Create(&Channel{Name: "one", Status: common.ChannelStatusEnabled}).Error)
			require.NoError(t, LOG_DB.Create(&[]Log{
				{CreatedAt: now, UserId: 1, Type: LogTypeConsume, ModelName: "one", PromptTokens: 100, CompletionTokens: 8, Quota: 20, Other: `{"usage_semantic":"anthropic","cache_tokens":20,"billing_source":"wallet","admin_info":{"timing":{"response_completed_ms":350.5,"request_body_completed_ms":100.5},"billing_detail":{"upstream_cost_quota":0,"original_quota":40}}}`},
				{CreatedAt: now, UserId: 2, Type: LogTypeConsume, ModelName: "two", UseTime: 1, Quota: 5},
				{CreatedAt: now, UserId: 1, Type: LogTypeError, UseTime: 3},
				{CreatedAt: now, UserId: 1, Type: LogTypeError, ModelName: "one", UseTime: 20, Other: `{"billing_source":"wallet","admin_info":{"failed_usage":{"input_tokens":120},"billing_detail":{"upstream_cost_quota":9.25}}}`},
			}).Error)
			stats, personal, err := GetDashboardOverview(t.Context(), 1, false, now-100, now, nil)
			require.NoError(t, err)
			assert.Nil(t, stats.Admin)
			assert.EqualValues(t, 1, stats.Keys)
			assert.EqualValues(t, 3, stats.TotalRequests)
			assert.EqualValues(t, 1, stats.RPM)
			assert.EqualValues(t, 108, stats.TPM)
			require.NotNil(t, stats.AverageMS)
			// Client upload (request_body_completed_ms) is excluded: 350.5 - 100.5.
			assert.Equal(t, 250.0, *stats.AverageMS)
			require.Len(t, personal, 1)
			assert.EqualValues(t, 120, personal[0].Input)
			assert.EqualValues(t, 128, personal[0].TokenUsed)
			assert.Equal(t, "wallet", personal[0].BillingSource)
			encoded, err := common.Marshal(personal)
			require.NoError(t, err)
			assert.NotContains(t, string(encoded), "upstream_cost_quota")
			assert.Zero(t, personal[0].FailedUpstreamCost)
			assert.NotContains(t, string(encoded), "original_quota")
			assert.NotContains(t, string(encoded), "upstream_cost_count")
			assert.NotContains(t, string(encoded), "original_count")
			stats, all, err := GetDashboardOverview(t.Context(), 1, true, now-100, now, nil)
			require.NoError(t, err)
			require.NotNil(t, stats.Admin)
			assert.EqualValues(t, 2, stats.Admin.Users)
			assert.EqualValues(t, 1, stats.Admin.EnabledChannels)
			assert.EqualValues(t, 2, stats.Keys)
			assert.EqualValues(t, 1, stats.EnabledKeys)
			assert.EqualValues(t, 8, stats.TotalRequests)
			assert.Equal(t, 2, stats.Samples)
			require.Len(t, all, 2)
			for _, row := range all {
				if row.ModelName == "one" {
					assert.Equal(t, 9.25, row.FailedUpstreamCost)
					assert.Equal(t, 1, row.Count)
					assert.Equal(t, 1, row.UpstreamCount)
					assert.Equal(t, 20, row.Quota)
					require.NotNil(t, row.Upstream)
					assert.Zero(t, *row.Upstream)
					require.NotNil(t, row.Original)
					assert.EqualValues(t, 40, *row.Original)
				} else {
					assert.Nil(t, row.Upstream)
				}
			}
			hour := quotaDataBucketStart(now)
			_, incomplete, err := GetDashboardOverview(t.Context(), 1, true, now-100, now, []*QuotaData{
				{CreatedAt: hour, ModelName: "archived", Count: 2, TokenUsed: 42},
				{CreatedAt: hour, ModelName: "one", BillingSource: "wallet", Count: 3, TokenUsed: 200, CacheReadTokens: 50},
			})
			require.NoError(t, err)
			require.Len(t, incomplete, 3)
			for _, row := range incomplete {
				switch row.ModelName {
				case "archived":
					assert.Equal(t, 42, row.TokenUsed)
					assert.Zero(t, row.InputCount)
					assert.Nil(t, row.Original)
				case "one":
					assert.Equal(t, 3, row.Count)
					assert.Equal(t, 200, row.TokenUsed)
					assert.EqualValues(t, 50, row.CacheReadTokens)
					assert.Equal(t, 1, row.InputCount)
					require.NotNil(t, row.InputCacheRead)
					assert.EqualValues(t, 20, *row.InputCacheRead)
					require.NotNil(t, row.Original)
					assert.EqualValues(t, 40, *row.Original)
				}
			}
			_, legacy, err := GetDashboardOverview(t.Context(), 1, true, now-100, now, []*QuotaData{
				{CreatedAt: hour, ModelName: "one", Count: 1, TokenUsed: 108, Quota: 20, CacheReadTokens: 20},
			})
			require.NoError(t, err)
			require.Len(t, legacy, 2)
			for _, row := range legacy {
				if row.ModelName == "one" {
					assert.Equal(t, "wallet", row.BillingSource)
					assert.Equal(t, 1, row.Count)
					assert.EqualValues(t, 120, row.Input)
				}
			}

			logs := make([]Log, operationSampleLimit)
			for i := range logs {
				logs[i] = Log{CreatedAt: hour - 1, Type: LogTypeConsume, ModelName: "many", UserId: 2, PromptTokens: 10, CompletionTokens: 2, UseTime: 1, Other: `{"cache_tokens":7,"billing_source":"subscription","admin_info":{"billing_detail":{"original_quota":10,"upstream_cost_quota":0.5}}}`}
			}
			logs[0].Other = `{"billing_source":"subscription","cache_tokens":7}`
			require.NoError(t, db.CreateInBatches(logs, 100).Error)
			older := Log{CreatedAt: hour - 3601, Type: LogTypeConsume, ModelName: "older", UserId: 2, PromptTokens: 80, UseTime: 50, Other: `{"cache_tokens":40,"admin_info":{"billing_detail":{"original_quota":80,"upstream_cost_quota":4}}}`}
			require.NoError(t, db.Create(&older).Error)
			for _, olderCount := range []int{1, 1, 2} {
				if olderCount == 2 {
					older.Id = 0
					require.NoError(t, db.Create(&older).Error)
				}
				stats, rows, err := GetDashboardOverview(t.Context(), 1, true, hour-7200, hour-1, nil)
				require.NoError(t, err)
				assert.True(t, stats.Truncated)
				assert.Equal(t, operationSampleLimit, stats.Samples)
				require.NotNil(t, stats.AverageMS)
				assert.Equal(t, 1000.0, *stats.AverageMS)
				require.Len(t, rows, 2)
				for _, row := range rows {
					require.NotNil(t, row.Upstream)
					if row.ModelName == "older" {
						assert.EqualValues(t, 80*olderCount, row.Input)
						assert.EqualValues(t, 4*olderCount, *row.Upstream)
						continue
					}
					assert.Equal(t, operationSampleLimit, row.Count)
					assert.Equal(t, operationSampleLimit-1, row.UpstreamCount)
					assert.Equal(t, operationSampleLimit-1, row.OriginalCount)
					assert.EqualValues(t, 7*operationSampleLimit, row.CacheReadTokens)
					assert.EqualValues(t, 10*operationSampleLimit, row.Input)
					assert.EqualValues(t, (operationSampleLimit-1)*0.5, *row.Upstream)
					require.NotNil(t, row.Original)
					assert.EqualValues(t, (operationSampleLimit-1)*10, *row.Original)
				}
			}
		})
	}
}

func TestLogAnalysisOperations(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			db := setupLogAnalysisTestDB(t, dialect)
			if dialect == "sqlite" {
				var version string
				require.NoError(t, db.Raw("SELECT sqlite_version()").Scan(&version).Error)
				t.Log(version)
			}
			require.NoError(t, db.AutoMigrate(&Task{}))
			t.Cleanup(func() { db.Migrator().DropTable(&Task{}) })
			require.NoError(t, db.Create(&[]Task{{Status: TaskStatusQueued}, {Status: TaskStatusInProgress}, {Status: TaskStatusSuccess}}).Error)
			tasks, err := ActiveTaskCounts()
			require.NoError(t, err)
			assert.Equal(t, map[TaskStatus]int64{TaskStatusQueued: 1, TaskStatusInProgress: 1}, tasks)
			now := time.Now().Unix()
			require.NoError(t, db.Create(&[]Log{
				{CreatedAt: now, Type: LogTypeConsume, Group: "pool", IsStream: true, CompletionTokens: 20, Other: `{"upstream_sse_ms":12,"ttft_ms":30,"frt":100,"timing":{"request_body_completed_ms":170},"admin_info":{"use_channel":["1","1","2"],"timing":{"first_output_received_ms":200,"response_completed_ms":1200,"request_body_completed_ms":170}}}`},
				{CreatedAt: now, Type: LogTypeConsume, Group: "pool", UseTime: 2, CompletionTokens: 10},
				{CreatedAt: now, Type: LogTypeError, Group: "pool", ChannelId: 2, Other: `{"status_code":529}`},
				{CreatedAt: now, Type: LogTypeError, Group: "pool", ChannelId: 2, Other: `{"status_code":502}`},
				{CreatedAt: now, Type: LogTypeError, Group: "pool", Other: `{"status_code":403}`},
				{CreatedAt: now, Type: LogTypeConsume, Group: "other", UseTime: 10},
			}).Error)
			filter := LogAnalysisFilter{Start: now - 3599, End: now, Group: "pool", Operations: true, RealtimeMinutes: 1}
			result, err := GetLogAnalysis(filter)
			require.NoError(t, err)
			require.Len(t, result.Trend, 1)
			assert.EqualValues(t, 30, result.Trend[0].Tokens)
			assert.Equal(t, 1, result.Trend[0].Switches)
			ops := result.Operations
			require.Len(t, ops.RealtimeTrend, 1)
			assert.EqualValues(t, 30, ops.RealtimeTrend[0].Tokens)
			assert.Equal(t, 1, ops.ClientErrors)
			assert.Equal(t, 1, ops.UpstreamErrors)
			assert.Equal(t, 1, ops.UpstreamLimited)
			require.NotNil(t, ops.TTFT)
			assert.Equal(t, 12.0, ops.TTFT.P99)
			assert.Equal(t, 2000.0, ops.Duration.P99)
			// Upload time is excluded: (1200 - 170 + 2000) / 2.
			assert.Equal(t, 1515.0, ops.Duration.Avg)
			// Output speed still runs from the first output to the response end.
			assert.Equal(t, 12.5, ops.OutputTPS.Avg)
			filter.ChannelID = 3
			empty, err := GetLogAnalysis(filter)
			require.NoError(t, err)
			assert.Nil(t, empty.Operations.Duration)
			assert.Empty(t, empty.Operations.RealtimeTrend)
		})
	}
}

func TestParseLogAnalysisErrorRow(t *testing.T) {
	code, errorType, statusCode, sample := parseLogAnalysisErrorRow(logAnalysisErrorScanRow{
		Other:   `{"error_code":"bad_response_status_code","error_type":"openai_error","status_code":502}`,
		Content: "status_code=502, upstream failed",
	})
	assert.Equal(t, "bad_response_status_code", code)
	assert.Equal(t, "openai_error", errorType)
	assert.Equal(t, 502, statusCode)
	assert.Equal(t, "upstream failed", sample)

	code, errorType, statusCode, sample = parseLogAnalysisErrorRow(logAnalysisErrorScanRow{
		Other:   "",
		Content: "status_code=429, rate limited",
	})
	assert.Empty(t, code)
	assert.Empty(t, errorType)
	assert.Equal(t, 429, statusCode)
	assert.Equal(t, "rate limited", sample)

	_, _, statusCode, sample = parseLogAnalysisErrorRow(logAnalysisErrorScanRow{
		Other:   "{invalid",
		Content: "plain failure",
	})
	assert.Equal(t, 0, statusCode)
	assert.Equal(t, "plain failure", sample)

	longContent := "status_code=500, " + strings.Repeat("x", 200)
	_, _, _, sample = parseLogAnalysisErrorRow(logAnalysisErrorScanRow{Content: longContent})
	assert.Len(t, sample, 160)
}

func TestLogAnalysisPercentile(t *testing.T) {
	buckets := []int64{1, 1, 2, 2, 3, 3, 3, 3, 3, 3}
	assert.InDelta(t, 3.0, logAnalysisPercentile(buckets, 3, 0.5, 8), 0.0001)
	assert.InDelta(t, 10.0, logAnalysisPercentile(buckets, 3, 0.95, 8), 0.0001)
	assert.InDelta(t, 0.0, logAnalysisPercentile(buckets, 0, 0.95, 8), 0.0001)
	assert.InDelta(t, 42.0, logAnalysisPercentile([]int64{}, 1, 0.99, 42), 0.0001)
}

func TestLogAnalysisBucketExprDialects(t *testing.T) {
	original := common.LogDatabaseType()
	t.Cleanup(func() { common.SetLogDatabaseType(original) })

	common.SetLogDatabaseType(common.DatabaseTypeClickHouse)
	assert.Equal(t, "intDiv(created_at, 300) * 300", logAnalysisBucketExpr(300))
	common.SetLogDatabaseType(common.DatabaseTypeMySQL)
	assert.Equal(t, "FLOOR(created_at / 300) * 300", logAnalysisBucketExpr(300))
	common.SetLogDatabaseType(common.DatabaseTypePostgreSQL)
	assert.Equal(t, "(created_at / 300) * 300", logAnalysisBucketExpr(300))
	common.SetLogDatabaseType(common.DatabaseTypeSQLite)
	assert.Equal(t, "(created_at / 300) * 300", logAnalysisBucketExpr(300))
}

func TestLogAnalysisBucketSizeForRange(t *testing.T) {
	assert.EqualValues(t, 300, LogAnalysisBucketSizeForRange(0, 3600))
	assert.EqualValues(t, 3600, LogAnalysisBucketSizeForRange(0, 24*3600))
	assert.EqualValues(t, 86400, LogAnalysisBucketSizeForRange(0, 7*24*3600))
	assert.EqualValues(t, 7*24*3600, LogAnalysisBucketSizeForRange(0, 90*24*3600))
}
