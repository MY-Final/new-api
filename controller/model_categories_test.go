package controller

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestModelCategories(t *testing.T) {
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
				driver = sqlite.Open(filepath.Join(t.TempDir(), "categories.db"))
				versionSQL = "SELECT sqlite_version()"
			}
			db, err := gorm.Open(driver, &gorm.Config{})
			require.NoError(t, err)
			connection, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, connection.Close()) })
			var version string
			require.NoError(t, db.Raw(versionSQL).Scan(&version).Error)
			t.Logf("database version: %s", version)
			useLogExportDatabases(t, db, db, dialect, dialect)
			for _, table := range []any{&model.Option{}, &model.Channel{}, &model.Ability{}, &model.UserSubscription{}} {
				require.False(t, db.Migrator().HasTable(table), "requires an empty test database")
				require.NoError(t, db.Migrator().CreateTable(table))
				t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(table)) })
			}
			configureTokenAutoGroupsTest(t, "5", `["default","vip"]`)
			require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"default":"Default","vip":"VIP","auto":"Auto","unpriced":"Unpriced"}`))
			require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"vip":1,"private":1,"auto":1}`))
			for id := 1; id <= 4; id++ {
				status := common.ChannelStatusEnabled
				if id == 4 {
					status = common.ChannelStatusManuallyDisabled
				}
				require.NoError(t, db.Create(&model.Channel{Id: id, Key: "channel-secret", Status: status}).Error)
			}
			require.NoError(t, db.Create(&[]model.Ability{
				{Group: "default", ChannelId: 1, Model: "vendor/CLAUDE.+[x]v2", Enabled: true},
				{Group: "default", ChannelId: 1, Model: "Exact", Enabled: true},
				{Group: "default", ChannelId: 2, Model: "gemini", Enabled: true},
				{Group: "vip", ChannelId: 3, Model: "gemini", Enabled: true},
				{Group: "vip", ChannelId: 1, Model: "EXACT", Enabled: true},
				{Group: "vip", ChannelId: 1, Model: "vendor/claude12x", Enabled: true},
				{Group: "vip", ChannelId: 4, Model: "gemini", Enabled: true},
				{Group: "vip", ChannelId: 1, Model: "gemini", Enabled: false},
				{Group: "VIP", ChannelId: 1, Model: "gemini-private", Enabled: true},
				{Group: "private", ChannelId: 1, Model: "gemini", Enabled: true},
				{Group: "auto", ChannelId: 1, Model: "gemini", Enabled: true},
				{Group: "unpriced", ChannelId: 1, Model: "gemini", Enabled: true},
			}).Error)
			const adminPath = "/api/models/categories"
			ctx, w := newAuthenticatedContext(t, http.MethodGet, adminPath, nil, 1)
			GetModelCategories(ctx)
			var config model.ModelCategoryConfig
			require.NoError(t, common.Unmarshal(decodeAPIResponse(t, w).Data, &config))
			require.NotEmpty(t, config.Revision)
			require.Len(t, config.Categories, 7)
			config.Categories[0].Patterns = []string{"vendor/claude.+[x]*"}
			config.Categories[1].Models = []string{"Exact"}
			config.Categories[1].Sort = 0
			config.Categories[4].Visible = false
			config.Categories[5].Enabled = false
			config.Overrides = map[string][]string{"2": {"grok", "kimi", "glm"}, "3": {}}
			ctx, w = newAuthenticatedContext(t, http.MethodPut, adminPath, config, 1)
			UpdateModelCategories(ctx)
			response := decodeAPIResponse(t, w)
			require.True(t, response.Success, response.Message)
			var saved model.ModelCategoryConfig
			require.NoError(t, common.Unmarshal(response.Data, &saved))
			require.NotEqual(t, config.Revision, saved.Revision)
			ctx, w = newAuthenticatedContext(t, http.MethodPut, adminPath, config, 1)
			UpdateModelCategories(ctx)
			assert.Equal(t, http.StatusConflict, w.Code)
			config.Revision = ""
			ctx, w = newAuthenticatedContext(t, http.MethodPut, adminPath, config, 1)
			UpdateModelCategories(ctx)
			assert.Equal(t, http.StatusBadRequest, w.Code)
			require.Error(t, model.UpdateOption("ModelCategories", "{}"))
			model.ReloadOptionFromDatabase("ModelCategories")
			assert.NotContains(t, common.OptionMap, "ModelCategories")
			loaded, err := model.LoadModelCategories(t.Context())
			require.NoError(t, err)
			require.Equal(t, saved, loaded)
			const userPath = "/api/token/group-categories?group=private"
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, userPath, nil, 101)
			GetTokenGroupCategories(ctx)
			want := model.GroupCategories{Categories: []model.CategoryLabel{saved.Categories[1].CategoryLabel, saved.Categories[0].CategoryLabel, saved.Categories[6].CategoryLabel}, Groups: map[string][]string{"default": {"gpt", "claude", "grok"}, "vip": {}}}
			expected, err := common.Marshal(want)
			require.NoError(t, err)
			assert.JSONEq(t, string(expected), string(decodeAPIResponse(t, w).Data))
			delete(saved.Overrides, "3")
			ctx, w = newAuthenticatedContext(t, http.MethodPut, adminPath, saved, 1)
			UpdateModelCategories(ctx)
			require.True(t, decodeAPIResponse(t, w).Success)
			ctx, w = newAuthenticatedContext(t, http.MethodPut, adminPath, loaded, 1)
			UpdateModelCategories(ctx)
			assert.Equal(t, http.StatusConflict, w.Code)
			require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", 2).Update("status", common.ChannelStatusManuallyDisabled).Error)
			ctx, w = newTokenAutoGroupsAuthenticatedContext(t, http.MethodGet, userPath, nil, 101)
			GetTokenGroupCategories(ctx)
			want.Groups["vip"] = []string{"gemini"}
			want.Groups["default"] = []string{"gpt", "claude"}
			want.Categories[2] = saved.Categories[2].CategoryLabel
			expected, err = common.Marshal(want)
			require.NoError(t, err)
			assert.JSONEq(t, string(expected), string(decodeAPIResponse(t, w).Data))
		})
	}
}
