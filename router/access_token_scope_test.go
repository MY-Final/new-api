package router

import (
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// accessTokenExemptRoutes are /api routes that never reach dashboard
// authentication, so a personal access token has no rule to satisfy there.
var accessTokenExemptRoutes = []string{
	"POST /api/desktop/auth/start",
	"POST /api/desktop/auth/exchange",
	// Anonymous pages and setup.
	"GET /api/setup",
	"POST /api/setup",
	"GET /api/status",
	"GET /api/uptime/status",
	"GET /api/contact/qrcode",
	"GET /api/notice",
	"GET /api/notifications/stream",
	"GET /api/console-images/:id",
	"GET /api/user-agreement",
	"GET /api/privacy-policy",
	"GET /api/about",
	"GET /api/home_page_content",
	"GET /api/free_group/usage",
	"GET /api/free_group/schedule",
	"GET /api/showcase",
	"GET /api/showcase/runs/:id",
	"GET /api/invite_codes/public/:code",
	"GET /api/ratio_config",
	"GET /api/user/groups",

	// Anonymous account entry points.
	"GET /api/verification",
	"GET /api/reset_password",
	"POST /api/user/reset",
	"POST /api/user/register",
	"GET /api/user/login/encryption-key",
	"POST /api/user/login",
	"POST /api/user/login/2fa",
	"POST /api/user/login/verify",
	"POST /api/user/login/passkey/begin",
	"POST /api/user/login/passkey/finish",
	"POST /api/user/passkey/login/begin",
	"POST /api/user/passkey/login/finish",
	"GET /api/oauth/wechat",
	"GET /api/oauth/telegram/login",
	"GET /api/oauth/telegram/bind/:flow_token",

	// Browser session cookie endpoints.
	"POST /api/user/auth/refresh",
	"POST /api/user/auth/logout",

	// Payment callbacks.
	"POST /api/stripe/webhook",
	"POST /api/creem/webhook",
	"POST /api/waffo/webhook",
	"POST /api/waffo-pancake/webhook/:env",
	"GET /api/user/epay/notify",
	"POST /api/user/epay/notify",
	"GET /api/subscription/epay/notify",
	"POST /api/subscription/epay/notify",
	"GET /api/subscription/epay/return",
	"POST /api/subscription/epay/return",

	// API key authentication (TokenAuthReadOnly).
	"GET /api/usage/token/",
	"GET /api/log/token",
}

// accessTokenHelperRoutes are declared through handlePermissionRoute outside
// channelPermissionRoutes.
var accessTokenHelperRoutes = map[string]authz.Permission{
	"GET /api/task_plugin_options": authz.TaskPluginBind,
	"GET /api/audit":               authz.AuditRead,
}

func newAccessTokenScopeTestEngine(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	// A permission route that is also in the static table panics here.
	require.NotPanics(t, func() {
		SetApiRouter(engine)
		SetDashboardRouter(engine)
		SetRelayRouter(engine)
		SetTaskPluginProtocolRouter(engine)
		SetVideoRouter(engine)
		SetTaskRouter(engine)
	})
	return engine
}

func TestFreeGroupUserUsageRequiresAdministrator(t *testing.T) {
	engine := newAccessTokenScopeTestEngine(t)
	response := httptest.NewRecorder()
	engine.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/free_group/users", nil))
	assert.Equal(t, http.StatusUnauthorized, response.Code)
	rule, ok := middleware.AccessTokenRouteRule("GET /api/free_group/users")
	require.True(t, ok)
	assert.Equal(t, "user:read", rule.Scope())
}

func TestAccessTokenRouteRulesCoverEveryDashboardRoute(t *testing.T) {
	engine := newAccessTokenScopeTestEngine(t)
	exempt := map[string]bool{}
	for _, key := range accessTokenExemptRoutes {
		exempt[key] = true
	}
	registered := map[string]bool{}
	panel := map[string]bool{}
	for _, route := range engine.Routes() {
		if !strings.HasPrefix(route.Path, "/api/") && !strings.HasPrefix(route.Path, "/pg/") {
			continue
		}
		key := route.Method + " " + route.Path
		registered[key] = true
		if !exempt[key] {
			panel[key] = true
		}
	}
	for _, key := range accessTokenExemptRoutes {
		assert.True(t, registered[key], "exempt route %s is no longer registered", key)
	}

	declared := map[string]int{}
	for _, key := range middleware.AccessTokenRouteRuleKeys() {
		declared[key]++
	}
	for key := range panel {
		assert.Equal(t, 1, declared[key], "panel route %s must be declared exactly once", key)
	}
	for key := range declared {
		assert.True(t, panel[key], "declared route %s is not a registered panel route", key)
	}

	permissionRoutes := map[string]authz.Permission{}
	for _, route := range channelPermissionRoutes {
		permissionRoutes[route.method+" "+joinPaths("/api/channel", route.path)] = route.permission
	}
	for key, permission := range accessTokenHelperRoutes {
		permissionRoutes[key] = permission
	}
	for key, permission := range permissionRoutes {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, service.AccessTokenScopeOf(permission), rule.Scope(), key)
	}
}

func TestPerfMetricsRoutePermissions(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserAccessToken{}, &model.AuditLog{}, &model.PerfMetric{}, &model.Log{}, &model.Option{}, &model.Ability{}, &model.Channel{}, &model.UserSubscription{}))
	engine := gin.New()
	SetApiRouter(engine)
	const dashboard = "/api/data/perf-metrics/summary"
	const groupHealth = "/api/token/group-health"
	for _, tc := range []struct {
		name, path, scope string
		role, want        int
	}{
		{"guest", dashboard, "", 0, http.StatusUnauthorized},
		{"member", dashboard, "log:read", common.RoleCommonUser, http.StatusForbidden},
		{"admin-profile", dashboard, "profile:read", common.RoleAdminUser, http.StatusForbidden},
		{"admin-log", dashboard, "log:read", common.RoleAdminUser, http.StatusOK},
		{"group-guest", groupHealth, "", 0, http.StatusUnauthorized},
		{"group-profile", groupHealth, "profile:read", common.RoleCommonUser, http.StatusForbidden},
		{"group-key", groupHealth, "api_key:read", common.RoleCommonUser, http.StatusOK},
		{"categories-guest", "/api/token/group-categories", "", 0, http.StatusUnauthorized},
		{"status-guest", "/api/channel-status", "", 0, http.StatusUnauthorized},
		{"status-read", "/api/channel-status?hours=168", "channel_status:read", common.RoleRootUser, http.StatusOK},
		{"status-unrelated", "/api/channel-status", "profile:read", common.RoleRootUser, http.StatusForbidden},
		{"status-admin-read", "/api/channel-status/admin", "channel_status:read", common.RoleRootUser, http.StatusOK},
		{"visibility-member", "/api/channel-status/visibility", "channel_status:read", common.RoleCommonUser, http.StatusForbidden},
		{"visibility-guest", "/api/channel-status/visibility", "", 0, http.StatusUnauthorized},
		{"admin-status-guest", "/api/channel-status/admin", "", 0, http.StatusUnauthorized},
		{"probe-guest", "/api/channel-status/probes", "", 0, http.StatusUnauthorized},
		{"categories-profile", "/api/token/group-categories", "profile:read", common.RoleCommonUser, http.StatusForbidden},
		{"categories-key", "/api/token/group-categories", "api_key:read", common.RoleCommonUser, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			if tc.role != 0 {
				user := model.User{Username: tc.name, AffCode: tc.name, Role: tc.role, Group: "default", Status: common.UserStatusEnabled}
				require.NoError(t, model.DB.Create(&user).Error)
				suffix, err := common.GenerateRandomCharsKey(43)
				require.NoError(t, err)
				raw := model.AccessTokenPrefix + suffix
				token := model.UserAccessToken{Name: tc.name, TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
				require.NoError(t, token.SetScopes([]string{tc.scope}))
				require.NoError(t, model.CreateUserAccessToken(user.Id, &token, service.AccessTokenMaxPerUser))
				req.Header.Set("Authorization", "Bearer "+raw)
			}
			recorder := httptest.NewRecorder()
			engine.ServeHTTP(recorder, req)
			assert.Equal(t, tc.want, recorder.Code)
			assert.Contains(t, recorder.Header().Get("Cache-Control"), "no-store")
		})
	}
}

func TestChannelStatusVisibilityScopes(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserAccessToken{}, &model.AuditLog{}, &model.Channel{}))
	engine := gin.New()
	SetApiRouter(engine)
	user := model.User{Username: "status-owner", AffCode: "status-owner", Role: common.RoleRootUser, Group: "default", Status: common.UserStatusEnabled}
	require.NoError(t, model.DB.Create(&user).Error)
	_, err := service.NormalizeAccessTokenScopes(user.Id, common.RoleCommonUser, []string{"channel_status:write"})
	require.ErrorIs(t, err, service.ErrAccessTokenScopeForbidden)
	const path = "/api/channel-status/visibility"
	for _, tc := range []struct {
		scope, method    string
		expired, revoked bool
		want             int
	}{
		{scope: "channel_status:read", method: http.MethodGet, want: http.StatusOK},
		{scope: "channel_status:read", method: http.MethodPut, want: http.StatusForbidden},
		{scope: "channel_status:write", method: http.MethodGet, want: http.StatusForbidden},
		{scope: "channel:write", method: http.MethodPut, want: http.StatusForbidden},
		{scope: "channel_status:write", method: http.MethodPut, expired: true, want: http.StatusUnauthorized},
		{scope: "channel_status:write", method: http.MethodPut, revoked: true, want: http.StatusUnauthorized},
		{scope: "channel_status:write", method: http.MethodPut, want: http.StatusOK},
	} {
		suffix, err := common.GenerateRandomCharsKey(43)
		require.NoError(t, err)
		raw := model.AccessTokenPrefix + suffix
		scopes, err := service.NormalizeAccessTokenScopes(user.Id, user.Role, []string{tc.scope})
		require.NoError(t, err)
		grant := model.UserAccessToken{Name: "status", TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
		if tc.expired {
			grant.ExpiresAt = time.Now().Unix() - 1
		}
		require.NoError(t, grant.SetScopes(scopes))
		require.NoError(t, model.CreateUserAccessToken(user.Id, &grant, service.AccessTokenMaxPerUser))
		if tc.revoked {
			_, err = model.DeleteUserAccessToken(user.Id, grant.Id)
			require.NoError(t, err)
		}
		req := httptest.NewRequest(tc.method, path, strings.NewReader(`{"selected":[]}`))
		req.Header.Set("Authorization", "Bearer "+raw)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		require.Equal(t, tc.want, w.Code, "%+v", tc)
		if tc.want == http.StatusOK {
			require.Contains(t, w.Body.String(), `"success":true`)
		}
		var rows []model.Option
		require.NoError(t, model.DB.Where(&model.Option{Key: model.ChannelStatusVisibilityOption}).Find(&rows).Error)
		if tc.want == http.StatusOK && tc.method == http.MethodPut {
			require.Len(t, rows, 1)
			assert.Equal(t, "[]", rows[0].Value)
		} else {
			assert.Empty(t, rows)
		}
	}
}

func TestChannelStatusPolicyAndUsageScopes(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserAccessToken{}, &model.AuditLog{}, &model.Channel{}, &model.Log{}))
	require.NoError(t, model.EnsureLegacyAccessTokenRetireAt(time.Now().Unix()))
	legacy := "status-legacy-token"
	user := model.User{Username: "policy-owner", AffCode: "policy-owner", Role: common.RoleRootUser, Group: "default", Status: common.UserStatusEnabled, AccessToken: &legacy}
	require.NoError(t, model.DB.Create(&user).Error)
	engine := gin.New()
	SetApiRouter(engine)
	probeScopes := []string{"channel_status:probe", "channel_status:history", "channel_status:group_probe_schedule"}
	_, err := service.NormalizeAccessTokenScopes(user.Id, user.Role, probeScopes)
	require.NoError(t, err)
	_, err = service.NormalizeAccessTokenScopes(user.Id, common.RoleCommonUser, probeScopes)
	require.ErrorIs(t, err, service.ErrAccessTokenScopeForbidden)
	const body = `{"healthy":99,"warning":80,"critical":60,"min_samples":2,"slow_ms":1000,"critical_ms":2000,"ignored_errors":[],"smart_min_samples":3,"probe_idle":false}`
	for _, tc := range []struct {
		method, path, scope string
		want                int
	}{
		{http.MethodGet, "policy", "", http.StatusForbidden},
		{http.MethodGet, "usage", "", http.StatusForbidden},
		{http.MethodPut, "policy", "", http.StatusForbidden},
		{http.MethodGet, "policy", "channel_status:write", http.StatusForbidden},
		{http.MethodGet, "usage", "channel:read", http.StatusForbidden},
		{http.MethodPut, "policy", "channel_status:read", http.StatusForbidden},
		{http.MethodPut, "policy", "channel:write", http.StatusForbidden},
		{http.MethodGet, "usage", "channel_status:read", http.StatusOK},
		{http.MethodGet, "group-probes", "channel_status:read", http.StatusOK},
		{http.MethodPut, "group-probes", "channel_status:write", http.StatusForbidden},
		{http.MethodPost, "group-probes/run", "channel_status:group_probe_schedule", http.StatusForbidden},
		{http.MethodPost, "group-probes/clear", "channel_status:probe", http.StatusForbidden},
		{http.MethodPut, "group-probes", "", http.StatusForbidden},
		{http.MethodGet, "history", "channel_status:read", http.StatusOK},
		{http.MethodGet, "history", "channel_status:write", http.StatusForbidden},
		{http.MethodPost, "probe/batch", "channel_status:write", http.StatusForbidden},
		{http.MethodPost, "probe/batch", "channel_status:history", http.StatusForbidden},
		{http.MethodDelete, "history", "channel_status:probe", http.StatusForbidden},
		{http.MethodPut, "history/retention", "channel_status:write", http.StatusForbidden},
		{http.MethodDelete, "history", "", http.StatusForbidden},
		{http.MethodPost, "probe/batch", "", http.StatusForbidden},
		{http.MethodPut, "history/retention", "channel_status:history", http.StatusOK},
		{http.MethodDelete, "history", "channel_status:history", http.StatusOK},
		{http.MethodPost, "probe/batch", "channel_status:probe", http.StatusOK},
		{http.MethodPut, "policy", "channel_status:write", http.StatusOK},
		{http.MethodGet, "policy", "channel_status:read", http.StatusOK},
	} {
		raw := legacy
		if tc.scope != "" {
			suffix, err := common.GenerateRandomCharsKey(43)
			require.NoError(t, err)
			raw = model.AccessTokenPrefix + suffix
			grant := model.UserAccessToken{Name: "policy", TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
			require.NoError(t, grant.SetScopes([]string{tc.scope}))
			require.NoError(t, model.CreateUserAccessToken(user.Id, &grant, service.AccessTokenMaxPerUser))
		}
		payload := body
		switch tc.path {
		case "history/retention":
			payload = `{"retention_days":15,"confirm":true}`
		case "history":
			payload = `{"channel_id":0,"model":"","older_than_days":7,"reset_failures":false,"confirm":true}`
		case "probe/batch":
			payload = `{"targets":[{"channel_id":1,"model":"gpt-4o"}],"confirm":false}`
		}
		req := httptest.NewRequest(tc.method, "/api/channel-status/"+tc.path, strings.NewReader(payload))
		req.Header.Set("Authorization", "Bearer "+raw)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		require.Equal(t, tc.want, w.Code, "%+v: %s", tc, w.Body.String())
		if tc.want == http.StatusForbidden {
			assert.Contains(t, w.Body.String(), "ACCESS_TOKEN_SCOPE_DENIED")
		} else if tc.path == "probe/batch" {
			assert.Contains(t, w.Body.String(), `"success":false`, "Even with an explicit probe grant, a batch requires confirmation")
		} else {
			assert.Contains(t, w.Body.String(), `"success":true`)
		}
	}
}

func TestChannelStatusMemberSession(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserSession{}, &model.AuditLog{}, &model.Channel{}, &model.Log{}))
	user := model.User{Username: "status-member", AffCode: "status-member", Role: common.RoleCommonUser, Group: "default", Status: common.UserStatusEnabled}
	require.NoError(t, model.DB.Create(&user).Error)
	now := time.Now().Unix()
	session := &model.UserSession{SID: "status-member-session", UserID: user.Id, Version: 1, UserAuthVersion: user.AuthVersion, Status: model.UserSessionStatusActive, RefreshHash: "status-test", LoginMethod: "password", LastActiveAt: now, ExpiresAt: now + 3600}
	require.NoError(t, model.CreateUserSession(session))
	access, _, err := service.IssueAccessToken(service.AuthIdentity{UserID: user.Id, SessionID: session.SID, UserAuthVersion: user.AuthVersion, SessionVersion: session.Version})
	require.NoError(t, err)
	engine := gin.New()
	SetApiRouter(engine)
	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/api/channel-status", http.StatusOK},
		{http.MethodGet, "/api/channel-status?hours=recent", http.StatusOK},
		{http.MethodGet, "/api/channel-status/history", http.StatusForbidden},
		{http.MethodGet, "/api/channel-status/group-probes", http.StatusForbidden},
		{http.MethodPut, "/api/channel-status/group-probes", http.StatusForbidden},
		{http.MethodPost, "/api/channel-status/group-probes/run", http.StatusForbidden},
		{http.MethodPost, "/api/channel-status/group-probes/clear", http.StatusForbidden},
		{http.MethodDelete, "/api/channel-status/history", http.StatusForbidden},
		{http.MethodPut, "/api/channel-status/history/retention", http.StatusForbidden},
		{http.MethodPost, "/api/channel-status/probe/batch", http.StatusForbidden},
		{http.MethodGet, "/api/channel-status/admin", http.StatusForbidden},
		{http.MethodGet, "/api/channel-status/usage", http.StatusForbidden},
		{http.MethodGet, "/api/channel-status/policy", http.StatusForbidden},
		{http.MethodPut, "/api/channel-status/policy", http.StatusForbidden},
		{http.MethodGet, "/api/channel-status/visibility", http.StatusForbidden},
		{http.MethodPut, "/api/channel-status/visibility", http.StatusForbidden},
		{http.MethodGet, "/api/channel-status/probes", http.StatusForbidden},
		{http.MethodPut, "/api/channel-status/probes", http.StatusForbidden},
		{http.MethodPost, "/api/channel-status/probe", http.StatusForbidden},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set("Authorization", "Bearer "+access)
		w := httptest.NewRecorder()
		engine.ServeHTTP(w, req)
		assert.Equal(t, tc.want, w.Code, "%s %s", tc.method, tc.path)
		assert.Contains(t, w.Header().Get("Cache-Control"), "no-store")
	}
}

func TestForkManagementRoutesRequireSession(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserAccessToken{}, &model.AuditLog{}))
	user := model.User{Username: "fork-root", AffCode: "fork-root", Role: common.RoleRootUser, Group: "default", Status: common.UserStatusEnabled}
	require.NoError(t, model.DB.Create(&user).Error)
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	raw := model.AccessTokenPrefix + suffix
	token := model.UserAccessToken{Name: "fork management", TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
	require.NoError(t, token.SetScopes([]string{"billing:read", "profile:read", "option:write", "channel_status:read", "channel_status:write"}))
	require.NoError(t, model.CreateUserAccessToken(user.Id, &token, service.AccessTokenMaxPerUser))
	engine := gin.New()
	SetApiRouter(engine)
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/api/showcase/admin/plans"},
		{http.MethodGet, "/api/models/categories"},
		{http.MethodGet, "/api/channel-status/probes"},
		{http.MethodPut, "/api/channel-status/probes"},
		{http.MethodPost, "/api/channel-status/probe"},
		{http.MethodPut, "/api/models/categories"},
		{http.MethodGet, "/api/showcase/admin/models"},
		{http.MethodPost, "/api/showcase/admin/plans"},
		{http.MethodDelete, "/api/showcase/admin/plans/1"},
		{http.MethodPost, "/api/showcase/admin/plans/1/run"},
		{http.MethodGet, "/api/subscription/admin/users/" + strconv.Itoa(user.Id) + "/subscriptions/usage"},
	} {
		t.Run(route.method+" "+route.path, func(t *testing.T) {
			request := httptest.NewRequest(route.method, route.path, nil)
			request.Header.Set("Authorization", "Bearer "+raw)
			response := httptest.NewRecorder()
			engine.ServeHTTP(response, request)
			assert.Equal(t, http.StatusForbidden, response.Code)
			assert.Contains(t, response.Body.String(), "AUTH_SESSION_REQUIRED")
		})
	}
}

func TestAccessTokenCatalogCoversEveryPermission(t *testing.T) {
	catalog := service.AccessTokenCatalog(1, common.RoleRootUser)
	scopes := map[string]bool{}
	resources := map[string]int{}
	for _, group := range catalog {
		for _, resource := range group.Resources {
			resources[resource.Resource]++
			for _, action := range resource.Actions {
				scopes[resource.Resource+":"+action.Action] = true
			}
		}
	}
	for _, permission := range authz.AllPermissions() {
		assert.True(t, scopes[service.AccessTokenScopeOf(permission)], "root catalog lacks %s", service.AccessTokenScopeOf(permission))
	}
	for resource, count := range resources {
		assert.Equal(t, 1, count, "resource %s appears in more than one catalog entry", resource)
	}
}

func TestAccessTokenVerificationScopesAreAllListed(t *testing.T) {
	files, err := filepath.Glob("../service/*.go")
	require.NoError(t, err)
	fileSet := token.NewFileSet()
	var scopes []string
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		parsed, err := parser.ParseFile(fileSet, file, nil, 0)
		require.NoError(t, err)
		for _, declaration := range parsed.Decls {
			general, ok := declaration.(*ast.GenDecl)
			if !ok || general.Tok != token.CONST {
				continue
			}
			for _, spec := range general.Specs {
				value := spec.(*ast.ValueSpec)
				for i, name := range value.Names {
					if !strings.HasPrefix(name.Name, "VerificationScope") || i >= len(value.Values) {
						continue
					}
					literal, ok := value.Values[i].(*ast.BasicLit)
					require.True(t, ok, name.Name)
					scope, err := strconv.Unquote(literal.Value)
					require.NoError(t, err)
					scopes = append(scopes, scope)
				}
			}
		}
	}
	require.NotEmpty(t, scopes)
	for _, scope := range scopes {
		_, listed := service.AccessTokenVerificationScope(scope)
		assert.True(t, listed, "verification scope %s has no access token rule", scope)
	}
}
