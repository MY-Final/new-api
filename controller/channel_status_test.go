package controller

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/alicebob/miniredis/v2"
	"github.com/glebarez/sqlite"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestChannelStatusDashboard(t *testing.T) {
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
				driver = sqlite.Open(filepath.Join(t.TempDir(), "status.db"))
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
			for _, table := range []any{&model.Option{}, &model.Channel{}, &model.Ability{}, &model.UserSubscription{}, &model.Log{}} {
				require.False(t, db.Migrator().HasTable(table), "requires an empty test database")
				require.NoError(t, db.Migrator().CreateTable(table))
				t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(table)) })
			}
			configureTokenAutoGroupsTest(t, "5", `["default","vip"]`)
			require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"vip":2,"private":3,"auto":1}`))
			for i := 1; i <= 3; i++ {
				status := common.ChannelStatusEnabled
				if i == 3 {
					status = common.ChannelStatusManuallyDisabled
				}
				require.NoError(t, db.Create(&model.Channel{Id: i, Name: "internal", Key: "secret", Status: status, Type: constant.ChannelTypeNewAPI, Models: "gpt-4o,gpt-4.1,gpt-x", TestModel: common.GetPointer("gpt-4.1")}).Error)
			}
			require.NoError(t, db.Create(&[]model.Ability{
				{Group: "default", Model: "gpt-x", ChannelId: 1, Enabled: true},
				{Group: "default", Model: "gpt-x", ChannelId: 2, Enabled: true},
				{Group: "default", Model: "disabled", ChannelId: 3, Enabled: true},
				{Group: "vip", Model: "unavailable", ChannelId: 1, Enabled: false},
				{Group: "private", Model: "gpt-x", ChannelId: 1, Enabled: true},
				{Group: "private", Model: "gpt-4o", ChannelId: 1, Enabled: true},
				{Group: "private", Model: "gpt-4.1", ChannelId: 1, Enabled: true},
				{Group: "auto", Model: "gpt-x", ChannelId: 1, Enabled: true},
			}).Error)
			config, err := model.LoadModelCategories(t.Context())
			require.NoError(t, err)
			config.Categories[0].Visible = false
			config.Overrides = map[string][]string{"2": {"claude", "gemini"}}
			_, err = model.SaveModelCategories(t.Context(), config)
			require.NoError(t, err)
			now := time.Now().Unix()
			probeHistory.Lock()
			previous := probeHistory.samples
			probeHistory.samples = []statusProbeSample{
				{At: now - 20, ChannelID: 1, Model: "gpt-x", Error: "Operation failed"},
				{At: now - 10, ChannelID: 2, Model: "gpt-x", OK: true, TtftMs: 80},
			}
			probeHistory.Unlock()
			t.Cleanup(func() {
				probeHistory.Lock()
				probeHistory.samples = previous
				probeHistory.Unlock()
			})
			logs := []model.Log{
				{ChannelId: 1, CreatedAt: now - 80, RequestId: "retry", Type: model.LogTypeError},
				{ChannelId: 2, CreatedAt: now - 80, RequestId: "retry", Type: model.LogTypeConsume, IsStream: true, Other: `{"frt":70,"admin_info":{"timing":{"first_output_received_ms":100}}}`},
				{ChannelId: 1, CreatedAt: now - 60, Type: model.LogTypeConsume, IsStream: true, Other: `{"frt":200,"stream_status":{"status":"error","end_error":"secret"}}`},
				{ChannelId: 1, CreatedAt: now - 1200, Type: model.LogTypeError, Content: "secret", IsStream: true, Other: `{"frt":600}`},
				{ChannelId: 1, CreatedAt: now - 60, Type: model.LogTypeConsume, TokenName: "Model test"},
				{ChannelId: 3, CreatedAt: now - 60, Type: model.LogTypeConsume},
				{ChannelId: 1, CreatedAt: now - 4000, Type: model.LogTypeConsume},
				{ChannelId: 1, CreatedAt: now + 600, Type: model.LogTypeError},
			}
			for i := range logs {
				logs[i].Group, logs[i].ModelName = "default", "gpt-x"
			}
			require.NoError(t, db.Create(&logs).Error)
			const path = "/api/channel-status?hours=1"
			ctx, w := newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, path, nil, 101)
			common.SetContextKey(ctx, constant.ContextKeyUserSetting, dto.UserSetting{GroupRates: map[string]float64{"default": 0.75}})
			GetChannelStatus(ctx)
			response := decodeAPIResponse(t, w)
			require.True(t, response.Success, response.Message)
			for _, hidden := range []string{"channel_id", "channel_name", "internal", "secret", "last_error", "patterns", "overrides", "claude", "retry", "Operation failed"} {
				assert.NotContains(t, string(response.Data), hidden)
			}
			var data channelStatus
			require.NoError(t, common.Unmarshal(response.Data, &data))
			require.Len(t, data.Targets, 1)
			target := data.Targets[0]
			assert.Equal(t, 0.75, target.Ratio)
			assert.Equal(t, 300.0, target.WindowTtftMs)
			assert.Equal(t, 200.0, target.P50TtftMs)
			assert.InDelta(t, 560, target.P95TtftMs, 0.001)
			assert.Equal(t, 3, target.TimingSamples)
			assert.Empty(t, target.ErrorCounts)
			assert.Empty(t, target.IgnoredCounts)
			require.Len(t, target.Categories, 2)
			assert.Equal(t, "gpt", target.Categories[0].ID)
			assert.Equal(t, "gemini", target.Categories[1].ID)
			require.Len(t, target.Requests, 12)
			require.Len(t, target.Probes, 12)
			assert.Equal(t, statusBucket{At: data.Now - 300, Total: 2, Failed: 1, TtftMs: 80}, target.Probes[11])
			total, failed := 0, 0
			for i, b := range target.Requests {
				assert.Equal(t, data.Now-3600+int64(i)*300, b.At)
				assert.Equal(t, b.At, target.Probes[i].At)
				total += b.Total
				failed += b.Failed
			}
			assert.Equal(t, 3, total)
			assert.Equal(t, 2, failed)
			assert.Equal(t, statusBucket{At: data.Now - 900, Total: 2, Failed: 1, TtftMs: 150}, target.Recent)
			for _, window := range []struct {
				query string
				count int
				step  int64
			}{{"", 24, 3600}, {"?hours=168", 28, 21600}} {
				ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, "/api/channel-status"+window.query, nil, 101)
				GetChannelStatus(ctx)
				var history channelStatus
				require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &history))
				require.Len(t, history.Targets, 1)
				series := history.Targets[0].Requests
				require.Len(t, series, window.count)
				total := 0
				for i, b := range series {
					assert.Equal(t, history.Now-int64(window.count-i)*window.step, b.At)
					total += b.Total
				}
				assert.Equal(t, 4, total)
			}
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, "/api/channel-status?hours=999", nil, 101)
			GetChannelStatus(ctx)
			assert.Equal(t, http.StatusBadRequest, w.Code)
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, path+"&admin=true", nil, 101)
			ctx.Set("role", common.RoleCommonUser)
			GetChannelStatus(ctx)
			public := decodeAPIResponse(t, w)
			require.True(t, public.Success)
			for _, field := range []string{"channel_id", "channel_name", "last_error", "probe_supported", "private", "error_counts", "ignored_counts", "smart_min_samples", "probe_idle", "ignored_errors", "logging"} {
				assert.NotContains(t, string(public.Data), field)
			}
			const adminPath = "/api/channel-status/admin?hours=1"
			require.NoError(t, db.Create(&model.Log{Group: "private", ModelName: "gpt-4o", ChannelId: 1, CreatedAt: now - 15, Type: model.LogTypeConsume}).Error)
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, adminPath, nil, 101)
			ctx.Set("role", common.RoleCommonUser)
			GetAdminChannelStatus(ctx)
			assert.Equal(t, http.StatusForbidden, w.Code)
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, adminPath, nil, 1)
			ctx.Set("role", common.RoleRootUser)
			GetAdminChannelStatus(ctx)
			response = decodeAPIResponse(t, w)
			require.True(t, response.Success, response.Message)
			assert.NotContains(t, string(response.Data), "secret")
			var admin channelStatus
			require.NoError(t, common.Unmarshal(response.Data, &admin))
			require.Len(t, admin.Targets, 2)
			assert.Equal(t, 1, admin.Targets[0].ChannelID)
			assert.Equal(t, "internal", admin.Targets[0].ChannelName)
			assert.Equal(t, "Operation failed", admin.Targets[0].LastError)
			assert.Equal(t, 1, admin.Targets[0].Probes[11].Failed)
			require.NotNil(t, admin.Targets[0].LastProbe)
			assert.False(t, admin.Targets[0].LastProbe.OK)
			assert.Equal(t, "gpt-4.1", admin.Targets[0].Model)
			assert.ElementsMatch(t, []string{"gpt-4o", "gpt-4.1"}, admin.Targets[0].ProbeModels)
			assert.ElementsMatch(t, []string{"gpt-x", "gpt-4.1", "gpt-4o"}, admin.Targets[0].Models)
			assert.Equal(t, 3, admin.Targets[0].Recent.Total)
			assert.Equal(t, 2, admin.Targets[0].Recent.Failed, "a successful fallback must not hide the original channel failure")
			assert.Equal(t, 1, admin.Targets[1].Recent.Total)
			assert.Equal(t, []string{"default", "private"}, admin.Targets[0].Groups)
			require.NoError(t, db.Create(&model.Log{Group: "default", ModelName: "gpt-x", ChannelId: 2, CreatedAt: now - 450, Type: model.LogTypeError, Other: `{"status_code":429,"error_code":"secret"}`}).Error)
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, adminPath, nil, 1)
			ctx.Set("role", common.RoleRootUser)
			GetAdminChannelStatus(ctx)
			require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &admin))
			assert.Equal(t, "HTTP 429", admin.Targets[1].LastError)

			server := miniredis.RunT(t)
			client := redis.NewClient(&redis.Options{Addr: server.Addr()})
			oldEnabled, oldClient := common.RedisEnabled, common.RDB
			common.RedisEnabled, common.RDB = true, client
			t.Cleanup(func() {
				common.RedisEnabled, common.RDB = oldEnabled, oldClient
				_ = client.Close()
			})
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, path, nil, 101)
			common.SetContextKey(ctx, constant.ContextKeyUserSetting, dto.UserSetting{GroupRates: map[string]float64{"default": 0.75}})
			GetChannelStatus(ctx)
			require.True(t, decodeAPIResponse(t, w).Success)
			require.NoError(t, db.Create(&model.Log{Group: "default", ModelName: "gpt-x", ChannelId: 1, CreatedAt: now - 5, Type: model.LogTypeConsume}).Error)
			for _, expected := range []int{3, 4} {
				ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, path, nil, 102)
				GetChannelStatus(ctx)
				var cached channelStatus
				require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &cached))
				require.Len(t, cached.Targets, 1)
				assert.Equal(t, 1.0, cached.Targets[0].Ratio)
				assert.Equal(t, expected, cached.Targets[0].Recent.Total)
				if expected == 3 {
					server.FastForward(30 * time.Second)
				}
			}

			const visibilityPath = "/api/channel-status/visibility"
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, visibilityPath, nil, 1)
			GetStatusVisibility(ctx)
			var choices struct{ Options, Selected []statusPair }
			require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &choices))
			require.Len(t, choices.Options, 4)
			assert.Equal(t, choices.Options, choices.Selected)
			require.Error(t, model.UpdateOption(model.ChannelStatusVisibilityOption, "[]"))
			for _, tc := range []struct {
				pairs   []statusPair
				success bool
				count   int
			}{
				{[]statusPair{{"private", "gpt-x"}}, true, 0},
				{[]statusPair{{"default", "disabled"}}, false, 0},
				{[]statusPair{{"default", "gpt-x"}}, true, 1},
				{nil, false, 1},
				{[]statusPair{}, true, 0},
			} {
				ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodPut, visibilityPath, map[string]any{"selected": tc.pairs}, 1)
				UpdateStatusVisibility(ctx)
				require.Equal(t, tc.success, decodeAPIResponse(t, w).Success)
				ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, path, nil, 102)
				GetChannelStatus(ctx)
				var view channelStatus
				require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &view))
				assert.Len(t, view.Targets, tc.count)
			}
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, adminPath, nil, 1)
			ctx.Set("role", common.RoleRootUser)
			GetAdminChannelStatus(ctx)
			require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &admin))
			assert.Len(t, admin.Targets, 2)

			settings := statusProbeSettings{Enabled: true, IntervalMinutes: 5, FailureThreshold: 2, Targets: []statusProbeTarget{{ChannelID: 1, Model: "gpt-4o"}}}
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodPut, "/api/channel-status/probes", settings, 1)
			UpdateStatusProbeSettings(ctx)
			require.True(t, decodeAPIResponse(t, w).Success)
			policy, err := readStatusPolicy(t.Context())
			require.NoError(t, err)
			view, err := loadChannelStatus(t.Context(), []string{"private"}, false, false, 12, 300, now, policy)
			require.NoError(t, err)
			require.Len(t, view.Targets, 3)
			for _, row := range view.Targets {
				assert.Equal(t, row.Model == "gpt-4o", row.ProbeEnabled)
				assert.Empty(t, row.ProbeModels)
			}

			// The administrator must be able to curate even hidden groups that
			// are outside the account's own routing scope.
			require.NoError(t, db.Create(&[]model.Log{
				{Group: "private", ModelName: "gpt-4o", ChannelId: 1, CreatedAt: now - 650, Type: model.LogTypeError, Other: `{"status_code":400,"error_code":"context_length_exceeded"}`},
				{Group: "private", ModelName: "gpt-4o", ChannelId: 1, CreatedAt: now - 1800, Type: model.LogTypeError, Other: `{"status_code":503}`, RequestId: "late-retry"},
				{Group: "private", ModelName: "gpt-4o", ChannelId: 1, CreatedAt: now - 500, Type: model.LogTypeConsume, IsStream: true, Other: `{"frt":200}`},
			}).Error)
			const usagePath = "/api/channel-status/usage?hours=168"
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, usagePath, nil, 1)
			ctx.Set("role", common.RoleRootUser)
			GetStatusUsage(ctx)
			var usage channelStatus
			require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &usage))
			require.Len(t, usage.Targets, 4)
			var chosen *statusTarget
			for i := range usage.Targets {
				if usage.Targets[i].Group == "private" && usage.Targets[i].Model == "gpt-4o" {
					chosen = &usage.Targets[i]
				}
			}
			require.NotNil(t, chosen)
			assert.Equal(t, 2, chosen.Recent.Total)
			require.NotNil(t, chosen.TrafficTotal)
			assert.Equal(t, 4, *chosen.TrafficTotal)
			assert.Equal(t, 1, chosen.ErrorCounts["upstream"])
			assert.Equal(t, 1, chosen.IgnoredCounts["client"])
			require.NoError(t, db.Create(&model.Log{Group: "private", ModelName: "gpt-4o", ChannelId: 1, CreatedAt: now - 1, Type: model.LogTypeConsume, IsStream: true, Other: `{"frt":400}`, RequestId: "late-retry"}).Error)
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, usagePath, nil, 1)
			ctx.Set("role", common.RoleRootUser)
			GetStatusUsage(ctx)
			var retried channelStatus
			require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &retried))
			require.Len(t, retried.Targets, 4)
			for _, row := range retried.Targets {
				if row.Group == "private" && row.Model == "gpt-4o" {
					require.NotNil(t, row.TrafficTotal)
					assert.Equal(t, 4, *row.TrafficTotal)
					assert.Empty(t, row.ErrorCounts)
					assert.Equal(t, 3, row.Recent.Total)
					assert.Zero(t, row.Recent.Failed)
					assert.Equal(t, 300.0, row.P50TtftMs)
					assert.Equal(t, 390.0, row.P95TtftMs)
				}
			}
			const policyPath = "/api/channel-status/policy"
			require.Error(t, model.UpdateOption(model.ChannelStatusPolicyOption, "{}"))
			policy.ProbeIdle = false
			policy.IgnoredErrors = []string{}
			policy.Healthy = 99
			policy.SlowMS, policy.CriticalMS = 200, 400
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodPut, policyPath, policy, 1)
			UpdateStatusPolicy(ctx)
			require.True(t, decodeAPIResponse(t, w).Success)
			invalid := policy
			invalid.Critical = invalid.Warning
			for _, bad := range []any{invalid, map[string]any{"healthy": 100}} {
				ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodPut, policyPath, bad, 1)
				UpdateStatusPolicy(ctx)
				assert.False(t, decodeAPIResponse(t, w).Success)
			}
			stored, err := readStatusPolicy(t.Context())
			require.NoError(t, err)
			assert.Equal(t, policy, stored)
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, usagePath, nil, 1)
			ctx.Set("role", common.RoleRootUser)
			GetStatusUsage(ctx)
			var changed channelStatus
			require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &changed))
			assert.Equal(t, 99, changed.Policy.Healthy)
			for _, row := range changed.Targets {
				if row.Group == "private" && row.Model == "gpt-4o" {
					assert.Equal(t, 4, row.Recent.Total)
					assert.Equal(t, 2, row.SlowSamples)
					assert.Equal(t, 1, row.CriticalSamples)
					assert.Equal(t, 1, row.ErrorCounts["client"])
					assert.Empty(t, row.IgnoredCounts)
				}
			}
		})
	}
}
