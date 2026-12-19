package controller

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/alicebob/miniredis/v2"
	"github.com/glebarez/sqlite"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestStatusProbeSettings(t *testing.T) {
	for _, dialect := range []common.DatabaseType{common.DatabaseTypeSQLite, common.DatabaseTypeMySQL, common.DatabaseTypePostgreSQL} {
		t.Run(string(dialect), func(t *testing.T) {
			var driver gorm.Dialector
			versionSQL := "SELECT version()"
			switch dialect {
			case common.DatabaseTypeMySQL:
				dsn := os.Getenv("GROUP_TEST_MYSQL")
				if dsn == "" {
					t.Skip("GROUP_TEST_MYSQL not configured")
				}
				driver = mysql.Open(dsn)
			case common.DatabaseTypePostgreSQL:
				dsn := os.Getenv("GROUP_TEST_POSTGRES")
				if dsn == "" {
					t.Skip("GROUP_TEST_POSTGRES not configured")
				}
				driver = postgres.Open(dsn)
			default:
				driver = sqlite.Open(filepath.Join(t.TempDir(), "probes.db"))
				versionSQL = "SELECT sqlite_version()"
			}
			db, err := gorm.Open(driver, &gorm.Config{})
			require.NoError(t, err)
			conn, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, conn.Close()) })
			var version string
			require.NoError(t, db.Raw(versionSQL).Scan(&version).Error)
			t.Logf("database version: %s", version)
			useLogExportDatabases(t, db, db, dialect, dialect)
			for _, table := range []any{&model.Option{}, &model.Channel{}, &model.Log{}} {
				require.False(t, db.Migrator().HasTable(table), "requires an empty test database")
				require.NoError(t, db.Migrator().CreateTable(table))
				t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(table)) })
			}
			require.NoError(t, db.Create(&model.Option{Key: "Other", Value: "unrelated"}).Error)
			const path = "/api/channel-status/probes"
			c, w := newAuthenticatedContext(t, http.MethodGet, path, nil, 1)
			GetStatusProbeSettings(c)
			assert.JSONEq(t, `{"enabled":false,"notify":false,"smart":false,"interval_minutes":15,"failure_threshold":3,"targets":[]}`, string(decodeAPIResponse(t, w).Data))
			target := statusProbeTarget{ChannelID: 1, Model: "gpt-4o-mini"}
			require.NoError(t, db.Create(&model.Channel{Id: 1, Type: constant.ChannelTypeOpenAI, Key: "private", Models: "gpt-4o-mini,gpt-image-1", Status: common.ChannelStatusEnabled}).Error)
			require.NoError(t, db.Create(&model.Channel{Id: 4, Type: constant.ChannelTypeNewAPI, Key: "private", Models: "gpt-6.3-astra,claude-sonnet-5-5,deepseek-v4.1-flash,kimi-k3.1-pro,glm-5.4,minimax-m4,gemini-2.5-flash-image", Status: common.ChannelStatusEnabled}).Error)
			for _, name := range []string{"gpt-6.3-astra", "claude-sonnet-5-5", "deepseek-v4.1-flash", "kimi-k3.1-pro", "glm-5.4", "minimax-m4"} {
				_, err := (statusProbeTarget{4, name}).channel(t.Context())
				assert.NoError(t, err, name)
			}
			_, err = (statusProbeTarget{4, "gemini-2.5-flash-image"}).channel(t.Context())
			assert.Error(t, err)
			settings := statusProbeSettings{Enabled: true, IntervalMinutes: 5, FailureThreshold: 2, Targets: []statusProbeTarget{target}}
			for _, targets := range [][]statusProbeTarget{nil, {target, target}, {{4, "gpt-6.3-astra"}, {4, "glm-5.4"}}, {{1, "gpt-image-1"}}, {{1, "gpt-4o"}}, {{2, target.Model}}} {
				invalid := settings
				invalid.Targets = targets
				c, w = newAuthenticatedContext(t, http.MethodPut, path, invalid, 1)
				UpdateStatusProbeSettings(c)
				assert.False(t, decodeAPIResponse(t, w).Success)
			}
			require.Error(t, model.UpdateOption(model.ChannelStatusProbesOption, "{}"))
			c, w = newAuthenticatedContext(t, http.MethodPost, "/api/channel-status/probe", statusProbeTarget{1, "gpt-image-1"}, 1)
			RunStatusProbe(c)
			assert.False(t, decodeAPIResponse(t, w).Success)
			c, w = newAuthenticatedContext(t, http.MethodPut, path, settings, 1)
			UpdateStatusProbeSettings(c)
			require.True(t, decodeAPIResponse(t, w).Success)
			state, old, err := readStatusProbeState(t.Context())
			require.NoError(t, err)
			assert.Equal(t, settings, state.Settings)
			t.Run("outcomes", func(t *testing.T) {
				logs := []model.Log{
					{ChannelId: 1, CreatedAt: 100, RequestId: "retry", Type: model.LogTypeError, Other: `{"status_code":502,"error_code":"private"}`},
					{ChannelId: 2, CreatedAt: 101, RequestId: "retry", Type: model.LogTypeConsume},
					{ChannelId: 1, CreatedAt: 102, Type: model.LogTypeError, Other: `{"error_code":"private"}`},
					{ChannelId: 1, CreatedAt: 103, Type: model.LogTypeError, TokenName: "Model showcase"},
				}
				for i := range logs {
					logs[i].Group, logs[i].ModelName = "traffic", target.Model
				}
				require.NoError(t, db.Create(&logs).Error)
				require.NoError(t, db.Model(&logs[2]).Update("request_id", nil).Error)
				for _, admin := range []bool{false, true} {
					var got [][3]string
					err := model.VisitChannelStatusRequests(t.Context(), []string{"traffic"}, 100, 103, admin, func(_ model.StatusRoute, _ int64, ok bool, _ int64, reason, category, id string) {
						assert.Equal(t, category == "", ok)
						got = append(got, [3]string{reason, category, id})
					})
					require.NoError(t, err)
					want := [][3]string{{"", "other", ""}, {"", "", "retry"}}
					if admin {
						want[0][0] = "Request failed"
						want = append(want, [3]string{"HTTP 502", "upstream", "retry"})
					}
					assert.Equal(t, want, got)
				}
			})
			t.Run("smart", func(t *testing.T) {
				oldErrors, oldConsume := constant.ErrorLogEnabled, common.LogConsumeEnabled
				t.Cleanup(func() { constant.ErrorLogEnabled, common.LogConsumeEnabled = oldErrors, oldConsume })
				constant.ErrorLogEnabled, common.LogConsumeEnabled = true, true
				state.Settings.Smart = true
				const now int64 = 10000
				const fast = `{"admin_info":{"timing":{"elapsed_at_log_ms":120}}}`
				assert.False(t, state.skipScheduled(t.Context(), 0, now))
				for _, id := range []string{"a", "b", "c", "d", "d", ""} {
					require.NoError(t, db.Create(&model.Log{ChannelId: 1, ModelName: target.Model, CreatedAt: now, RequestId: id, TokenId: 1, Type: model.LogTypeConsume, Other: fast}).Error)
				}
				for _, entry := range []model.Log{
					{ChannelId: 2, ModelName: target.Model, CreatedAt: now, RequestId: "wrong-channel", TokenId: 1},
					{ChannelId: 1, ModelName: "GPT-4O-MINI", CreatedAt: now, RequestId: "wrong-model", TokenId: 1},
					{ChannelId: 1, ModelName: target.Model, CreatedAt: now - 901, RequestId: "old", TokenId: 1},
					{ChannelId: 1, ModelName: target.Model, CreatedAt: now, RequestId: "test", TokenName: "Model test"},
				} {
					entry.Type, entry.Other = model.LogTypeConsume, fast
					require.NoError(t, db.Create(&entry).Error)
				}
				assert.False(t, state.skipScheduled(t.Context(), 0, now))
				require.NoError(t, db.Create(&model.Log{ChannelId: 1, ModelName: target.Model, CreatedAt: now, RequestId: "e", TokenId: 1, Type: model.LogTypeConsume, IsStream: true, Other: `{"stream_status":{"status":"ok"},"frt":250}`}).Error)
				assert.True(t, state.skipScheduled(t.Context(), 0, now))
				state.Failures[0] = 1
				assert.False(t, state.skipScheduled(t.Context(), 0, now))
				state.Failures[0] = 0
				constant.ErrorLogEnabled = false
				assert.False(t, state.skipScheduled(t.Context(), 0, now))
				constant.ErrorLogEnabled = true
				require.NoError(t, db.Create(&model.Log{ChannelId: 1, ModelName: target.Model, CreatedAt: now, RequestId: "ignored", TokenId: 1, Type: model.LogTypeError, Other: `{"error_code":"invalid_request","status_code":400}`}).Error)
				assert.True(t, state.skipScheduled(t.Context(), 0, now))
				policy, err := readStatusPolicy(t.Context())
				require.NoError(t, err)
				policy.SmartMinSamples, policy.ProbeIdle = 6, false
				encoded, err := common.Marshal(policy)
				require.NoError(t, err)
				require.NoError(t, db.Create(&model.Option{Key: model.ChannelStatusPolicyOption, Value: string(encoded)}).Error)
				assert.False(t, state.skipScheduled(t.Context(), 0, now), "ignored errors do not count as successes")
				assert.True(t, state.skipScheduled(t.Context(), 0, now+901))
				state.Failures[0] = 2
				assert.False(t, state.skipScheduled(t.Context(), 0, now+901), "recovery must still be checked")
				state.Failures[0] = 0
				policy.SmartMinSamples, policy.SlowMS = 5, 500
				encoded, err = common.Marshal(policy)
				require.NoError(t, err)
				require.NoError(t, db.Model(&model.Option{Key: model.ChannelStatusPolicyOption}).Update("value", string(encoded)).Error)
				assert.True(t, state.skipScheduled(t.Context(), 0, now))
				for _, tc := range []struct {
					other string
					skip  bool
				}{
					{`{"stream_status":{"status":"ok"}}`, false},
					{`{"stream_status":{"status":"ok","response_status":"incomplete"},"frt":120}`, false},
					{`{"stream_status":{"status":"ok"},"frt":120,"admin_info":{"timing":{"first_output_received_ms":500}}}`, false},
					{`{"stream_status":{"status":"ok"},"frt":499}`, true},
				} {
					entry := model.Log{ChannelId: 1, ModelName: target.Model, CreatedAt: now, RequestId: "f", TokenId: 1, Type: model.LogTypeConsume, IsStream: true, Other: tc.other}
					require.NoError(t, db.Create(&entry).Error)
					assert.Equal(t, tc.skip, state.skipScheduled(t.Context(), 0, now), tc.other)
					require.NoError(t, db.Delete(&entry).Error)
				}
				require.NoError(t, db.Delete(&model.Option{Key: model.ChannelStatusPolicyOption}).Error)
				assert.True(t, state.skipScheduled(t.Context(), 0, now))
				require.NoError(t, db.Create(&model.Log{ChannelId: 1, ModelName: target.Model, CreatedAt: now, RequestId: "e", TokenId: 1, Type: model.LogTypeError, Other: "{}"}).Error)
				assert.False(t, state.skipScheduled(t.Context(), 0, now))
			})
			state.Next = 123456
			claimed, ok := state.replace(t.Context(), old)
			require.True(t, ok)
			state.Next++
			_, ok = state.replace(t.Context(), old)
			assert.False(t, ok, "a second master cannot claim the same interval")
			settings.Enabled = false
			c, w = newAuthenticatedContext(t, http.MethodPut, path, settings, 1)
			UpdateStatusProbeSettings(c)
			require.True(t, decodeAPIResponse(t, w).Success)
			_, ok = state.replace(t.Context(), claimed)
			assert.False(t, ok, "an old scheduler cannot undo an admin change")
			for _, change := range []map[string]any{{"model_mapping": `{"gpt-4o-mini":"gpt-image-1"}`}, {"model_mapping": "", "param_override": `{"max_tokens":10000}`}, {"param_override": "", "status": common.ChannelStatusManuallyDisabled}} {
				require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", 1).Updates(change).Error)
				c, w = newAuthenticatedContext(t, http.MethodPost, "/api/channel-status/probe", target, 1)
				RunStatusProbe(c)
				assert.False(t, decodeAPIResponse(t, w).Success)
			}
			legacy := statusProbeState{Settings: settings, Failures: []int{1, 0, 2}}
			legacy.Settings.Targets = []statusProbeTarget{{4, "glm-5.4"}, {4, "minimax-m4"}, target}
			encoded, err := common.Marshal(legacy)
			require.NoError(t, err)
			require.NoError(t, db.Model(&model.Option{Key: statusProbeOption}).Update("value", string(encoded)).Error)
			restored, _, err := readStatusProbeState(t.Context())
			require.NoError(t, err)
			assert.Equal(t, []statusProbeTarget{{4, "glm-5.4"}, target}, restored.Settings.Targets)
			assert.Equal(t, []int{1, 2}, restored.Failures)
			t.Run("history", func(t *testing.T) {
				const path = "/api/channel-status/history"
				server := setupProbeHistoryRedis(t)
				require.Error(t, model.UpdateOption(model.ChannelStatusProbeHistoryOption, "{}"))
				var logs int64
				require.NoError(t, db.Model(&model.Log{}).Count(&logs).Error)
				now := time.Now().Unix()
				old := statusProbeSample{ChannelID: 1, Model: target.Model, At: now - 2*86400, Error: "Operation failed"}
				fresh := statusProbeSample{ChannelID: 1, Model: target.Model, At: now, OK: true}
				other := statusProbeSample{ChannelID: 4, Model: "glm-5.4", At: old.At, OK: true}
				for _, s := range []statusProbeSample{old, fresh, other} {
					storeStatusProbe(s)
				}
				c, w := newAuthenticatedContext(t, http.MethodGet, path, nil, 1)
				GetStatusProbeHistory(c)
				data := decodeAPIResponse(t, w).Data
				assert.Equal(t, int64(30), gjson.GetBytes(data, "retention_days").Int())
				assert.Equal(t, int64(2), gjson.GetBytes(data, "entries.0.count").Int())
				assert.Equal(t, int64(1), gjson.GetBytes(data, "entries.0.failed").Int())
				assert.Equal(t, now, gjson.GetBytes(data, "entries.0.latest_at").Int())
				assert.Equal(t, int64(1), gjson.GetBytes(data, "entries.0.older.1.count").Int())
				assert.Equal(t, int64(1), gjson.GetBytes(data, "entries.0.older.1.failed").Int())
				assert.Equal(t, old.At, gjson.GetBytes(data, "entries.0.older.1.latest_at").Int())
				assert.False(t, gjson.GetBytes(data, "entries.0.older.7").Exists())
				asOf := gjson.GetBytes(data, "as_of").Int()
				require.GreaterOrEqual(t, asOf, now)
				body := map[string]any{"channel_id": 1, "model": target.Model, "older_than_days": 1, "reset_failures": true, "confirm": true}
				for key, value := range body {
					delete(body, key)
					c, w = newAuthenticatedContext(t, http.MethodDelete, path, body, 1)
					ClearStatusProbeHistory(c)
					assert.False(t, decodeAPIResponse(t, w).Success, key)
					body[key] = value
				}
				body["as_of"] = asOf + 86400
				c, w = newAuthenticatedContext(t, http.MethodDelete, path, body, 1)
				ClearStatusProbeHistory(c)
				require.False(t, decodeAPIResponse(t, w).Success)
				body["as_of"] = asOf
				body["confirm"] = false
				c, w = newAuthenticatedContext(t, http.MethodDelete, path, body, 1)
				ClearStatusProbeHistory(c)
				require.False(t, decodeAPIResponse(t, w).Success)
				body["confirm"] = true
				c, w = newAuthenticatedContext(t, http.MethodDelete, path, body, 1)
				ClearStatusProbeHistory(c)
				require.True(t, decodeAPIResponse(t, w).Success)
				delete(body, "as_of")
				after, _, err := readStatusProbeState(t.Context())
				require.NoError(t, err)
				assert.Equal(t, []int{1, 0}, after.Failures)
				assert.Equal(t, restored.Settings, after.Settings)
				assert.Equal(t, restored.Next, after.Next)
				persisted := model.Option{Key: statusProbeOption}
				require.NoError(t, db.Take(&persisted).Error)
				var saved statusProbeState
				require.NoError(t, common.UnmarshalJsonStr(persisted.Value, &saved))
				assert.Equal(t, legacy.Settings, saved.Settings)
				assert.Equal(t, []int{1, 0, 0}, saved.Failures)
				_, ok := restored.replace(t.Context(), string(encoded))
				assert.False(t, ok)
				assert.Equal(t, int64(2), common.RDB.ZCard(t.Context(), probeHistoryKey).Val())
				// Another node was offline during the clear, then reconnects with a delayed write.
				probeHistory.version, probeHistory.samples = 0, []statusProbeSample{old, fresh, other}
				stale, err := common.Marshal(old)
				require.NoError(t, err)
				require.NoError(t, common.RDB.ZAdd(t.Context(), probeHistoryKey, &redis.Z{Member: string(stale), Score: float64(old.At)}).Err())
				rows, err := loadStatusProbes(t.Context(), 0)
				require.NoError(t, err)
				assert.ElementsMatch(t, []statusProbeSample{fresh, other}, rows)
				for _, days := range []int{2, 1, 30} {
					c, w = newAuthenticatedContext(t, http.MethodPut, path, map[string]any{"retention_days": days, "confirm": true}, 1)
					UpdateStatusProbeRetention(c)
					require.Equal(t, days != 2, decodeAPIResponse(t, w).Success)
				}
				rows, err = loadStatusProbes(t.Context(), 0)
				require.NoError(t, err)
				assert.Equal(t, []statusProbeSample{fresh}, rows)
				body["channel_id"], body["model"], body["older_than_days"], body["reset_failures"] = 0, "", 0, false
				server.SetError("ERR offline")
				c, w = newAuthenticatedContext(t, http.MethodDelete, path, body, 1)
				ClearStatusProbeHistory(c)
				require.True(t, decodeAPIResponse(t, w).Success)
				rows, err = loadStatusProbes(t.Context(), 0)
				require.NoError(t, err)
				assert.Empty(t, rows)
				server.SetError("")
				rows, err = loadStatusProbes(t.Context(), 0)
				require.NoError(t, err)
				assert.Empty(t, rows)
				assert.Zero(t, common.RDB.ZCard(t.Context(), probeHistoryKey).Val())
				version, err := statusProbeHistoryVersion(t.Context())
				require.NoError(t, err)
				assert.Equal(t, int64(4), version)
				storeStatusProbe(fresh)
				rows, err = loadStatusProbes(t.Context(), 0)
				require.NoError(t, err)
				assert.Equal(t, []statusProbeSample{fresh}, rows)
				var remaining int64
				require.NoError(t, db.Model(&model.Log{}).Count(&remaining).Error)
				assert.Equal(t, logs, remaining)
			})
		})
	}
}

func TestStatusProbeOutcomeCategories(t *testing.T) {
	for _, tc := range []struct {
		kind            int
		other, category string
	}{
		{model.LogTypeConsume, `{"stream_status":{"status":"ok","response_status":"completed"}}`, ""},
		{model.LogTypeConsume, `{"stream_status":{"status":"ok","response_status":"cancelled"}}`, "cancelled"},
		{model.LogTypeConsume, `{"stream_status":{"status":"error","end_reason":"client_gone"}}`, "cancelled"},
		{model.LogTypeConsume, `{"stream_status":{"status":"error","end_reason":"timeout"}}`, "timeout"},
		{model.LogTypeConsume, `{"stream_status":{"response_status":"failed","end_error":"private"}}`, "stream"},
		{model.LogTypeConsume, `{"empty_failure":true,"stream_status":{"status":"error"}}`, "empty"},
		{model.LogTypeError, `{"admin_info":{"request_policy":[{"decision":{"reason":"request_cancelled"}}]},"status_code":500}`, "cancelled"},
		{model.LogTypeError, `{"status_code":400,"error_code":"prompt_blocked"}`, "policy"},
		{model.LogTypeError, `{"status_code":400}`, "other"},
		{model.LogTypeError, `{"status_code":400,"error_type":"upstream_error"}`, "upstream"},
		{model.LogTypeError, `{"status_code":422}`, "client"},
		{model.LogTypeError, `{"status_code":401}`, "auth"},
		{model.LogTypeError, `{"status_code":429}`, "rate_limit"},
		{model.LogTypeError, `{"status_code":504}`, "timeout"},
		{model.LogTypeError, `{"status_code":502,"error_code":"invalid_request"}`, "upstream"},
		{model.LogTypeError, `{"error_code":"private timeout details","error_type":"private"}`, "other"},
	} {
		assert.Equal(t, tc.category, model.ChannelStatusCategory(tc.kind, gjson.Parse(tc.other)), tc.other)
	}
}

func TestStatusProbeNotifications(t *testing.T) {
	s := statusProbeState{Settings: statusProbeSettings{FailureThreshold: 2}, Failures: []int{0}}
	for _, tc := range []struct {
		ok    bool
		event string
	}{{false, ""}, {true, ""}, {false, ""}, {false, "channel.probe_failed"}, {false, ""}, {true, "channel.probe_recovered"}, {true, ""}} {
		assert.Equal(t, tc.event, s.observe(0, tc.ok))
	}
}

func TestStatusProbeIsolatedFromConsumeLogs(t *testing.T) {
	t.Setenv("TEST_CHANNEL_SQL_DSN", "")
	userID := setupChannelCreateTest(t)
	client, err := service.GetHttpClientWithProxySettings("", dto.ChannelSettings{})
	require.NoError(t, err)
	previous := client.Transport
	t.Cleanup(func() { client.Transport = previous })
	target := statusProbeTarget{ChannelID: 1, Model: "gpt-4o-mini"}
	ch := &model.Channel{Id: 1, Type: constant.ChannelTypeOpenAI, Key: "private", Models: target.Model, Status: common.ChannelStatusEnabled, BaseURL: common.GetPointer("https://probe.invalid")}
	client.Transport = emailHTTPTransport(func(r *http.Request) (*http.Response, error) {
		_, bounded := r.Context().Deadline()
		assert.True(t, bounded)
		var req dto.GeneralOpenAIRequest
		require.NoError(t, common.DecodeJson(r.Body, &req))
		assert.Equal(t, target.Model, req.Model)
		assert.Equal(t, common.GetPointer(uint(16)), req.MaxTokens)
		assert.Equal(t, common.GetPointer(true), req.Stream)
		body := `data: {"id":"chatcmpl-1","model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"hi"}}]}` + "\n\ndata: [DONE]\n\n"
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	previousTimeout := constant.StreamingTimeout
	constant.StreamingTimeout = 30
	t.Cleanup(func() { constant.StreamingTimeout = previousTimeout })
	s := target.run(t.Context(), ch, userID)
	require.True(t, s.OK)
	var count int64
	require.NoError(t, model.LOG_DB.Model(&model.Log{}).Count(&count).Error)
	assert.Zero(t, count)
	client.Transport = emailHTTPTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 401, Body: io.NopCloser(strings.NewReader("private upstream details"))}, nil
	})
	s = target.run(t.Context(), ch, userID)
	assert.False(t, s.OK)
	assert.Equal(t, "Operation failed", s.Error)
}

func setupProbeHistoryRedis(t *testing.T) *miniredis.Miniredis {
	t.Helper()
	server := miniredis.RunT(t)
	oldVersion := probeHistory.version
	probeHistory.version = 0
	oldRedis, oldEnabled, oldSamples := common.RDB, common.RedisEnabled, probeHistory.samples
	common.RDB = redis.NewClient(&redis.Options{Addr: server.Addr(), MaxRetries: -1})
	common.RedisEnabled = true
	probeHistory.samples = nil
	t.Cleanup(func() {
		_ = common.RDB.Close()
		probeHistory.version = oldVersion
		common.RDB, common.RedisEnabled, probeHistory.samples = oldRedis, oldEnabled, oldSamples
	})
	return server
}

func TestStatusProbeHistory(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "history.db")), &gorm.Config{})
	require.NoError(t, err)
	conn, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, conn.Close()) })
	useLogExportDatabases(t, db, db, common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	require.NoError(t, db.Migrator().CreateTable(&model.Option{}))
	server := setupProbeHistoryRedis(t)
	now := time.Now().Unix()
	s := statusProbeSample{ChannelID: 1, Model: "gpt-4o-mini", At: now, OK: true, TtftMs: 23}
	storeStatusProbe(s)
	assert.Equal(t, 30*24*time.Hour, server.TTL(probeHistoryKey))
	rows, err := loadStatusProbes(t.Context(), now)
	require.NoError(t, err)
	assert.Equal(t, []statusProbeSample{s}, rows)
	probeHistory.samples = nil
	rows, err = loadStatusProbes(t.Context(), now)
	require.NoError(t, err)
	assert.Equal(t, []statusProbeSample{s}, rows)
	// At confirmation both samples are older than one day, but only the one
	// strictly before the preview cutoff was selected.
	boundary := s
	boundary.At = now - 2*86400
	older := boundary
	older.At--
	storeStatusProbe(boundary)
	storeStatusProbe(older)
	c, w := newAuthenticatedContext(t, http.MethodDelete, "/api/channel-status/history", map[string]any{
		"channel_id": 0, "model": "", "older_than_days": 1, "as_of": now - 86400, "reset_failures": false, "confirm": true,
	}, 1)
	ClearStatusProbeHistory(c)
	require.True(t, decodeAPIResponse(t, w).Success)
	rows, err = loadStatusProbes(t.Context(), 0)
	require.NoError(t, err)
	assert.ElementsMatch(t, []statusProbeSample{s, boundary}, rows)
	server.Close()
	storeStatusProbe(s)
	rows, err = loadStatusProbes(t.Context(), now)
	require.NoError(t, err)
	assert.Equal(t, []statusProbeSample{s}, rows)
	rows, err = loadStatusProbes(t.Context(), now+1)
	require.NoError(t, err)
	assert.Empty(t, rows)
}
