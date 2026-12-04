package controller

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func setupDesktopAuth(t *testing.T, kind, dsn string, upgrade, fullStartup bool) (*model.User, *gin.Engine) {
	t.Helper()
	db, isolatedDSN := newAuditTestDatabase(t, kind, dsn)
	oldDB, oldLogDB, oldRedis, oldSecret, oldAddress := model.DB, model.LOG_DB, common.RedisEnabled, common.SessionSecret, system_setting.ServerAddress
	oldMain, oldLog := common.MainDatabaseType(), common.LogDatabaseType()
	model.DB, model.LOG_DB, common.RedisEnabled = db, db, false
	common.SessionSecret = "desktop-tests-only-secret"
	system_setting.ServerAddress = "https://kuncode.example"
	dialect := common.DatabaseTypeSQLite
	if kind == "mysql" {
		dialect = common.DatabaseTypeMySQL
	}
	if kind == "postgres" {
		dialect = common.DatabaseTypePostgreSQL
	}
	common.SetDatabaseTypes(dialect, dialect)
	t.Cleanup(func() {
		model.DB, model.LOG_DB, common.RedisEnabled, common.SessionSecret, system_setting.ServerAddress = oldDB, oldLogDB, oldRedis, oldSecret, oldAddress
		common.SetDatabaseTypes(oldMain, oldLog)
	})
	if fullStartup {
		runDesktopDatabaseStartup(t, kind, isolatedDSN)
		db = model.DB
		model.LOG_DB = db
	}
	require.NoError(t, i18n.Init())
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.UserSession{}, &model.UserAccessToken{}, &model.AuthFlow{}, &model.Token{}, &model.Ability{}, &model.Log{}, &model.AuditLog{}, &model.Option{}, &model.TwoFA{}, &model.TwoFABackupCode{}, &model.PasskeyCredential{}, &model.UserOAuthBinding{}, &model.UserSubscription{}))
	user := &model.User{Username: "desktop-owner", Password: "placeholder", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", AffCode: "desktop-owner", AuthVersion: 1}
	require.NoError(t, db.Create(user).Error)
	require.NoError(t, db.Create(&model.Ability{Group: "default", Model: "coding-model", ChannelId: 1, Enabled: true}).Error)
	ordinary := &model.Token{UserId: user.Id, Name: "existing unrelated key", Key: "existing-key-must-remain", Status: common.TokenStatusEnabled, ExpiredTime: -1, UnlimitedQuota: true}
	require.NoError(t, db.Create(ordinary).Error)
	if upgrade {
		_, _ = createScopedAccessToken(t, user.Id, time.Now().Unix()+3600, "profile:read")
		require.NoError(t, db.Migrator().DropColumn(&model.UserAccessToken{}, "DesktopInstallationId"))
		require.NoError(t, db.Migrator().DropTable(&model.DesktopToolKey{}, &model.DesktopInstallation{}))
	}
	if fullStartup {
		runDesktopDatabaseStartup(t, kind, isolatedDSN)
		db = model.DB
		model.LOG_DB = db
	} else {
		for range 2 {
			require.NoError(t, db.AutoMigrate(&model.UserAccessToken{}, &model.DesktopInstallation{}, &model.DesktopToolKey{}))
		}
	}
	assert.True(t, db.Migrator().HasIndex(&model.DesktopInstallation{}, "idx_desktop_owner_install"))
	assert.True(t, db.Migrator().HasIndex(&model.DesktopToolKey{}, "idx_desktop_install_agent"))
	var preserved model.Token
	require.NoError(t, db.First(&preserved, ordinary.Id).Error)
	assert.Equal(t, ordinary.Key, preserved.Key)
	if upgrade {
		var count int64
		require.NoError(t, db.Model(&model.UserAccessToken{}).Count(&count).Error)
		assert.EqualValues(t, 1, count)
	}
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.POST("/api/desktop/auth/start", DesktopAuthStart)
	router.POST("/api/desktop/auth/exchange", DesktopAuthExchange)
	router.GET("/api/desktop/auth/request", middleware.UserAuth(), DesktopAuthRequest)
	router.POST("/api/desktop/auth/authorize", middleware.UserAuth(), DesktopAuthAuthorize)
	router.GET("/api/desktop/profile", middleware.UserAuth(), DesktopProfile)
	router.POST("/api/desktop/auth/logout", middleware.UserAuth(), DesktopAuthLogout)
	router.PUT("/api/desktop/tools/:agent", middleware.UserAuth(), DesktopConfigureTool)
	router.GET("/api/desktop/keys", middleware.UserAuth(), DesktopListKeys)
	router.POST("/api/desktop/keys", middleware.UserAuth(), DesktopCreateKey)
	router.GET("/api/desktop/keys/:id", middleware.UserAuth(), DesktopGetKey)
	router.PUT("/api/desktop/keys/:id", middleware.UserAuth(), DesktopUpdateKey)
	router.DELETE("/api/desktop/keys/:id", middleware.UserAuth(), DesktopDeleteKey)
	router.POST("/api/desktop/keys/rotate", middleware.UserAuth(), DesktopRotateKey)
	router.POST("/api/desktop/keys/:id/reveal", middleware.UserAuth(), DesktopRevealKey)
	router.GET("/api/user/self", middleware.UserAuth(), func(c *gin.Context) { common.ApiSuccess(c, gin.H{"id": c.GetInt("id")}) })
	router.GET("/api/user/checkin", middleware.UserAuth(), func(c *gin.Context) { common.ApiSuccess(c, gin.H{"status": "ready"}) })
	router.POST("/api/user/checkin", middleware.UserAuth(), middleware.TurnstileCheck("checkin"), func(c *gin.Context) { common.ApiSuccess(c, gin.H{"status": "done"}) })
	router.GET("/api/subscription/self", middleware.UserAuth(), GetSubscriptionSelf)
	router.GET("/api/subscription/plans", middleware.UserAuth(), GetSubscriptionPlans)
	router.GET("/api/subscription/self/usage", middleware.UserAuth(), func(c *gin.Context) { common.ApiSuccess(c, gin.H{}) })
	router.POST("/api/user/pay", middleware.UserAuth(), func(c *gin.Context) { common.ApiSuccess(c, nil) })
	router.GET("/api/token/", middleware.UserAuth(), func(c *gin.Context) { common.ApiSuccess(c, nil) })
	return user, router
}

// Use the production startup path on isolated databases, never the user's configured database.
func runDesktopDatabaseStartup(t *testing.T, kind, isolatedDSN string) {
	t.Helper()
	oldPath, oldMaster := common.SQLitePath, common.IsMasterNode
	t.Cleanup(func() { common.SQLitePath, common.IsMasterNode = oldPath, oldMaster })
	common.IsMasterNode = true
	if kind == "sqlite" {
		common.SQLitePath = isolatedDSN
		t.Setenv("SQL_DSN", "")
	} else {
		t.Setenv("SQL_DSN", isolatedDSN)
	}
	t.Setenv("LOG_SQL_DSN", "")
	for range 2 {
		require.NoError(t, model.InitDB())
		pool, err := model.DB.DB()
		require.NoError(t, err)
		t.Cleanup(func() { require.NoError(t, pool.Close()) })
	}
	var version string
	query := "SELECT version()"
	if kind == "sqlite" {
		query = "SELECT sqlite_version()"
	}
	require.NoError(t, model.DB.Raw(query).Scan(&version).Error)
	t.Logf("%s startup/migration version: %s", kind, version)
}

func desktopResponseData(t *testing.T, response *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	require.Equal(t, 200, response.Code, response.Body.String())
	var envelope struct {
		Success bool
		Data    map[string]any
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &envelope))
	require.True(t, envelope.Success, response.Body.String())
	return envelope.Data
}

func desktopAuthorizationCode(t *testing.T, router *gin.Engine, user *model.User, installID string) (string, string) {
	return clientAuthorizationCode(t, router, user, model.DesktopClientID, installID)
}

func clientAuthorizationCode(t *testing.T, router *gin.Engine, user *model.User, clientID, installID string, groups ...string) (string, string) {
	t.Helper()
	selectedGroup := ""
	if len(groups) > 0 {
		selectedGroup = groups[0]
	}
	identity, jwt := createAccessTokenTestSession(t, user.Id, uuid.NewString())
	verifier := strings.Repeat("v", 43)
	digest := sha256.Sum256([]byte(verifier))
	input := model.DesktopRequest{ClientId: clientID, InstallationId: installID, DeviceName: "test device", RedirectURI: "http://127.0.0.1:31415/callback", State: strings.Repeat("s", 43), CodeChallenge: base64.RawURLEncoding.EncodeToString(digest[:]), CodeChallengeMethod: "S256"}
	body, err := common.Marshal(input)
	require.NoError(t, err)
	start := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/auth/start", "", "", string(body)))
	authorizeURL, err := url.Parse(start["authorization_url"].(string))
	require.NoError(t, err)
	flow := authorizeURL.Query().Get("flow")
	data := desktopResponseData(t, accessTokenRequest(router, "GET", "/api/desktop/auth/request?flow="+flow, jwt, "", ""))
	require.Equal(t, clientID, data["client_id"])
	proofContext, err := common.Marshal(service.DesktopAuthorizeContext{RequestID: int64(data["request_id"].(float64)), Group: selectedGroup})
	require.NoError(t, err)
	proof := issueSecurityEnrollmentProof(t, identity, service.VerificationOperation{Scope: service.VerificationScopeDesktopAuthorize, Context: proofContext}, service.VerificationMethodPassword)
	decisionBody, err := common.Marshal(map[string]any{"flow": flow, "approve": true, "group": selectedGroup})
	require.NoError(t, err)
	decision := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/auth/authorize", jwt, proof, string(decisionBody)))
	callback, err := url.Parse(decision["callback_url"].(string))
	require.NoError(t, err)
	assert.Equal(t, input.State, callback.Query().Get("state"))
	assert.NotContains(t, callback.RawQuery, "nap_")
	return callback.Query().Get("code"), verifier
}

func clientExchange(t *testing.T, router *gin.Engine, code, verifier string) map[string]any {
	t.Helper()
	body, err := common.Marshal(map[string]string{"code": code, "code_verifier": verifier, "redirect_uri": "http://127.0.0.1:31415/callback"})
	require.NoError(t, err)
	return desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/auth/exchange", "", "", string(body)))
}

func desktopExchange(t *testing.T, router *gin.Engine, code, verifier string) string {
	t.Helper()
	return clientExchange(t, router, code, verifier)["token"].(string)
}

func TestDesktopAuthorizationLifecycle(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	installID := uuid.NewString()
	code, verifier := desktopAuthorizationCode(t, router, user, installID)
	bad := accessTokenRequest(router, "POST", "/api/desktop/auth/exchange", "", "", `{"code":"`+code+`","code_verifier":"`+strings.Repeat("x", 43)+`","redirect_uri":"http://127.0.0.1:31415/callback"}`)
	assert.Equal(t, 400, bad.Code)
	pat := desktopExchange(t, router, code, verifier)
	replay := accessTokenRequest(router, "POST", "/api/desktop/auth/exchange", "", "", `{"code":"`+code+`","code_verifier":"`+verifier+`","redirect_uri":"http://127.0.0.1:31415/callback"}`)
	assert.Equal(t, 400, replay.Code)
	assert.Equal(t, 200, accessTokenRequest(router, "GET", "/api/user/self", pat, "", "").Code)
	profile := desktopResponseData(t, accessTokenRequest(router, "GET", "/api/desktop/profile", pat, "", ""))
	assert.Equal(t, "newapi", profile["provider"])
	profileUser := profile["user"].(map[string]any)
	assert.Equal(t, "desktop-owner", profileUser["username"])
	// The desktop contract is intentionally narrower than the dashboard DTO.
	for _, omitted := range []string{"permissions", "aff_code", "setting", "stripe_customer"} {
		assert.NotContains(t, profileUser, omitted)
	}
	quota := profile["quota"].(map[string]any)
	assert.Positive(t, quota["quota_per_unit"])
	assert.Contains(t, quota, "balance")
	assert.Contains(t, quota, "used")
	assert.Equal(t, 403, accessTokenRequest(router, "GET", "/api/token/", pat, "", "").Code)
	first := desktopResponseData(t, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", pat, "", `{"model":"coding-model"}`))
	second := desktopResponseData(t, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", pat, "", `{"model":"coding-model"}`))
	assert.Equal(t, first["id"], second["id"])
	assert.Equal(t, first["key"], second["key"])
	assert.Equal(t, 409, accessTokenRequest(router, "PUT", "/api/desktop/tools/unrelated", pat, "", `{"model":"coding-model"}`).Code)
	code2, verifier2 := desktopAuthorizationCode(t, router, user, installID)
	pat2 := desktopExchange(t, router, code2, verifier2)
	assert.Equal(t, 401, accessTokenRequest(router, "GET", "/api/user/self", pat, "", "").Code)
	third := desktopResponseData(t, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", pat2, "", `{"model":"coding-model"}`))
	assert.Equal(t, first["key"], third["key"])
	require.NoError(t, model.DB.Model(&model.Token{}).Where("id = ?", int(first["id"].(float64))).Update("status", common.TokenStatusDisabled).Error)
	replacement := desktopResponseData(t, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", pat2, "", `{"model":"coding-model"}`))
	assert.NotEqual(t, first["id"], replacement["id"])
	assert.NotEqual(t, first["key"], replacement["key"])
	repeated := desktopResponseData(t, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", pat2, "", `{"model":"coding-model"}`))
	assert.Equal(t, replacement["key"], repeated["key"])
	assert.Equal(t, 200, accessTokenRequest(router, "POST", "/api/desktop/auth/logout", pat2, "", "").Code)
	var configured model.Token
	require.NoError(t, model.DB.First(&configured, int(replacement["id"].(float64))).Error)
	assert.Equal(t, common.TokenStatusEnabled, configured.Status)
	assert.Equal(t, 401, accessTokenRequest(router, "GET", "/api/user/self", pat2, "", "").Code)
}

func TestMagpieBrowserAuthorizationLifecycle(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	oldTurnstile := common.TurnstileCheckEnabled
	common.TurnstileCheckEnabled = true
	t.Cleanup(func() { common.TurnstileCheckEnabled = oldTurnstile })

	installID := uuid.NewString()
	code, verifier := clientAuthorizationCode(t, router, user, model.MagpieClientID, installID, "vip")
	first := clientExchange(t, router, code, verifier)
	assert.Equal(t, model.MagpieClientID, first["client_id"])
	assert.Equal(t, "vip", first["group"])
	assert.Equal(t, first["token"], first["access_token"])
	firstPAT := first["access_token"].(string)
	firstAPIKey := first["api_key"].(string)
	require.True(t, strings.HasPrefix(firstAPIKey, "sk-"))
	assert.NotEmpty(t, first["expires_at"])

	var pat model.UserAccessToken
	require.NoError(t, model.DB.Where("token_hash = ?", model.AccessTokenFingerprint(firstPAT)).First(&pat).Error)
	assert.Equal(t, []string{"profile:read", "wallet:read", "wallet:write"}, pat.GetScopes())

	var installation model.DesktopInstallation
	require.NoError(t, model.DB.Where("user_id = ? AND client_installation_id = ?", user.Id, "magpie:"+installID).First(&installation).Error)
	assert.Equal(t, pat.Id, installation.AccessTokenId)

	var binding model.DesktopToolKey
	require.NoError(t, model.DB.Where("installation_id = ? AND agent = ?", installation.Id, model.MagpieAPITokenAgent).First(&binding).Error)
	var apiToken model.Token
	require.NoError(t, model.DB.First(&apiToken, binding.TokenId).Error)
	assert.Equal(t, "vip", apiToken.Group)
	assert.True(t, apiToken.AllowUserQuotaQuery)
	assert.True(t, apiToken.UnlimitedQuota)

	assert.Equal(t, 200, accessTokenRequest(router, "GET", "/api/user/self", firstPAT, "", "").Code)
	assert.Equal(t, 200, accessTokenRequest(router, "GET", "/api/user/checkin", firstPAT, "", "").Code)
	assert.Equal(t, 200, accessTokenRequest(router, "POST", "/api/user/checkin", firstPAT, "", "").Code, "Magpie tokens use their installation as the check-in anti-abuse proof")
	assert.Equal(t, 200, accessTokenRequest(router, "GET", "/api/subscription/self", firstPAT, "", "").Code)
	assert.Equal(t, 200, accessTokenRequest(router, "GET", "/api/subscription/plans", firstPAT, "", "").Code)
	assert.Equal(t, 403, accessTokenRequest(router, "GET", "/api/subscription/self/usage", firstPAT, "", "").Code)
	assert.Equal(t, 403, accessTokenRequest(router, "GET", "/api/token/", firstPAT, "", "").Code)
	assert.Equal(t, 403, accessTokenRequest(router, "POST", "/api/user/pay", firstPAT, "", "").Code)
	require.NoError(t, model.DB.Where(&model.Token{Key: strings.TrimPrefix(firstAPIKey, "sk-")}).First(&model.Token{}).Error)

	code, verifier = clientAuthorizationCode(t, router, user, model.MagpieClientID, installID, "vip")
	second := clientExchange(t, router, code, verifier)
	secondPAT := second["access_token"].(string)
	secondAPIKey := second["api_key"].(string)
	assert.NotEqual(t, firstPAT, secondPAT)
	assert.NotEqual(t, firstAPIKey, secondAPIKey)
	assert.Equal(t, 401, accessTokenRequest(router, "GET", "/api/user/self", firstPAT, "", "").Code)
	assert.Error(t, model.DB.Where(&model.Token{Key: strings.TrimPrefix(firstAPIKey, "sk-")}).First(&model.Token{}).Error)
	require.NoError(t, model.DB.Where(&model.Token{Key: strings.TrimPrefix(secondAPIKey, "sk-")}).First(&model.Token{}).Error)
	var rebound model.DesktopToolKey
	require.NoError(t, model.DB.Where("installation_id = ? AND agent = ?", installation.Id, model.MagpieAPITokenAgent).First(&rebound).Error)
	assert.Equal(t, apiToken.Id, rebound.TokenId, "reauthorization rotates the key without accumulating token rows")

	assert.Equal(t, 200, accessTokenRequest(router, "POST", "/api/desktop/auth/logout", secondPAT, "", "").Code)
	assert.Equal(t, 401, accessTokenRequest(router, "GET", "/api/user/self", secondPAT, "", "").Code)
	assert.Error(t, model.DB.Where(&model.Token{Key: strings.TrimPrefix(secondAPIKey, "sk-")}).First(&model.Token{}).Error)
	var remainingBindings int64
	require.NoError(t, model.DB.Model(&model.DesktopToolKey{}).Where("installation_id = ?", installation.Id).Count(&remainingBindings).Error)
	assert.Zero(t, remainingBindings)
}

// A Magpie PAT may read and reissue only its own installation's /v1 key: the
// key in place rotates without a new row, a second installation's PAT cannot
// reach it, and a deleted key (the console case) is signed again by the same
// route.
func TestMagpieAccessTokenManagesItsOwnKey(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	installID := uuid.NewString()
	code, verifier := clientAuthorizationCode(t, router, user, model.MagpieClientID, installID, "vip")
	first := clientExchange(t, router, code, verifier)
	pat := first["access_token"].(string)
	apiKey := first["api_key"].(string)

	var installation model.DesktopInstallation
	require.NoError(t, model.DB.Where("user_id = ? AND client_installation_id = ?", user.Id, "magpie:"+installID).First(&installation).Error)
	var binding model.DesktopToolKey
	require.NoError(t, model.DB.Where("installation_id = ? AND agent = ?", installation.Id, model.MagpieAPITokenAgent).First(&binding).Error)
	firstTokenID := binding.TokenId

	// The usage card's live group reads its own key.
	listed := accessTokenRequest(router, "GET", "/api/desktop/keys", pat, "", "")
	assert.Equal(t, 200, listed.Code, listed.Body.String())
	assert.Contains(t, listed.Body.String(), model.MaskTokenKey(strings.TrimPrefix(apiKey, "sk-")))
	// ...and only its own key. The account's other keys (the unrelated one the
	// setup wrote, any dashboard key) are not what the user approved.
	assert.NotContains(t, listed.Body.String(), model.MaskTokenKey("existing-key-must-remain"))
	assert.Contains(t, listed.Body.String(), `"total":1`)
	assert.Equal(t, 200, accessTokenRequest(router, "GET", fmt.Sprintf("/api/desktop/keys/%d", firstTokenID), pat, "", "").Code)
	var foreign model.Token
	require.NoError(t, model.DB.Where("name = ?", "existing unrelated key").First(&foreign).Error)
	assert.Equal(t, 403, accessTokenRequest(router, "GET", fmt.Sprintf("/api/desktop/keys/%d", foreign.Id), pat, "", "").Code,
		"a Magpie PAT cannot read a key that is not its own")

	// The same user's second installation is a different device. Its own PAT
	// reissues *its* key, never this device's: the route names the
	// installation from the PAT and takes no key id.
	otherCode, otherVerifier := clientAuthorizationCode(t, router, user, model.MagpieClientID, uuid.NewString(), "vip")
	other := clientExchange(t, router, otherCode, otherVerifier)
	otherPAT := other["access_token"].(string)
	var otherBinding model.DesktopToolKey
	require.NoError(t, model.DB.Where("agent = ?", model.MagpieAPITokenAgent).Where("installation_id <> ?", installation.Id).First(&otherBinding).Error)
	otherRotated := accessTokenRequest(router, "POST", "/api/desktop/keys/rotate", otherPAT, "", "")
	require.Equal(t, 200, otherRotated.Code, otherRotated.Body.String())
	require.NoError(t, model.DB.Where("installation_id = ? AND agent = ?", installation.Id, model.MagpieAPITokenAgent).First(&binding).Error)
	assert.Equal(t, firstTokenID, binding.TokenId, "the other device's PAT left this device's key alone")
	assert.NotEqual(t, otherBinding.TokenId, binding.TokenId)

	var before int64
	require.NoError(t, model.DB.Model(&model.Token{}).Where("user_id = ?", user.Id).Count(&before).Error)
	// Reissuing keeps one row and one binding; the old key stops working.
	rotated := accessTokenRequest(router, "POST", "/api/desktop/keys/rotate", pat, "", "")
	require.Equal(t, 200, rotated.Code, rotated.Body.String())
	data := desktopResponseData(t, rotated)
	assert.Equal(t, float64(firstTokenID), data["id"])
	newKey := data["key"].(string)
	require.True(t, strings.HasPrefix(newKey, "sk-"))
	assert.NotEqual(t, apiKey, newKey)
	var rebound model.DesktopToolKey
	require.NoError(t, model.DB.Where("installation_id = ? AND agent = ?", installation.Id, model.MagpieAPITokenAgent).First(&rebound).Error)
	assert.Equal(t, firstTokenID, rebound.TokenId, "reissuing rotates the key without accumulating token rows")
	var after int64
	require.NoError(t, model.DB.Model(&model.Token{}).Where("user_id = ?", user.Id).Count(&after).Error)
	assert.EqualValues(t, before, after, "reissuing rotates the key without adding a row")
	assert.Equal(t, "vip", data["group"], "a live key keeps the group the user chose for it")

	// The old key is dead after the reissue; the new one is the row's.
	assert.Error(t, model.DB.Where(&model.Token{Key: strings.TrimPrefix(apiKey, "sk-")}).First(&model.Token{}).Error)
	require.NoError(t, model.DB.Where(&model.Token{Key: strings.TrimPrefix(newKey, "sk-")}).First(&model.Token{}).Error)

	// The console case: the user deleted the key, and the binding row went with
	// it, as DeleteUserAccessToken leaves it. The same PAT signs one again.
	require.NoError(t, model.DB.Delete(&model.Token{}, firstTokenID).Error)
	require.NoError(t, model.DB.Where("installation_id = ? AND agent = ?", installation.Id, model.MagpieAPITokenAgent).Delete(&model.DesktopToolKey{}).Error)
	again := accessTokenRequest(router, "POST", "/api/desktop/keys/rotate", pat, "", "")
	require.Equal(t, 200, again.Code, again.Body.String())
	signed := desktopResponseData(t, again)["key"].(string)
	require.True(t, strings.HasPrefix(signed, "sk-"))
	assert.NotEqual(t, newKey, signed)
	require.NoError(t, model.DB.Where(&model.Token{Key: strings.TrimPrefix(signed, "sk-")}).First(&model.Token{}).Error)
	require.NoError(t, model.DB.Model(&model.Token{}).Where("user_id = ?", user.Id).Count(&after).Error)
	assert.EqualValues(t, before, after, "the deleted key's row is gone and one new key took its place")

	// A dashboard PAT of the same user is not the installation's, even with a
	// desktop key scope written into it: the installation must name it.
	dashboardPAT, _ := createScopedAccessToken(t, user.Id, time.Now().Unix()+3600, "profile:read", model.DesktopKeysWriteScope)
	assert.Equal(t, 401, accessTokenRequest(router, "POST", "/api/desktop/keys/rotate", dashboardPAT, "", "").Code)

	// A key the user disabled in the console is not signed again behind their
	// back: the plugin presses this by itself after a 401. The console-deletion
	// case above re-signed a new row, so the live key is the binding's.
	var live model.DesktopToolKey
	require.NoError(t, model.DB.Where("installation_id = ? AND agent = ?", installation.Id, model.MagpieAPITokenAgent).First(&live).Error)
	require.NoError(t, model.DB.Model(&model.Token{}).Where("id = ?", live.TokenId).Update("status", common.TokenStatusDisabled).Error)
	disabled := accessTokenRequest(router, "POST", "/api/desktop/keys/rotate", pat, "", "")
	assert.Equal(t, 409, disabled.Code, disabled.Body.String())
	assert.Contains(t, disabled.Body.String(), "DESKTOP_KEY_DISABLED")
	var kept model.Token
	require.NoError(t, model.DB.First(&kept, live.TokenId).Error)
	assert.Equal(t, common.TokenStatusDisabled, kept.Status, "a disabled key stays disabled")
	require.NoError(t, model.DB.Model(&model.Token{}).Where("id = ?", live.TokenId).Update("status", common.TokenStatusEnabled).Error)

	// The model layer refuses a PAT that is not the one the installation is
	// signed in with, independent of the middleware: a device reauthorized
	// since leaves its old PAT unable to rotate the key.
	var signedIn model.UserAccessToken
	require.NoError(t, model.DB.Where("token_hash = ?", model.AccessTokenFingerprint(pat)).First(&signedIn).Error)
	_, err := model.RotateMagpieAPIToken(signedIn.Id+1, user.Id, installation.Id, user.Group)
	assert.ErrorIs(t, err, model.ErrDesktopAuthorization)

	// Once the Magpie PAT itself is revoked, the route refuses it.
	require.NoError(t, model.DB.Model(&model.UserAccessToken{}).Where("token_hash = ?", model.AccessTokenFingerprint(pat)).Update("expires_at", time.Now().Unix()-1).Error)
	assert.Equal(t, 401, accessTokenRequest(router, "POST", "/api/desktop/keys/rotate", pat, "", "").Code)
}

// Signing the key again takes its row count under the transaction's own
// handle. On the global DB the count waits on the transaction that holds the
// only connection (SQLite configured with SQL_MAX_OPEN_CONNS=1), which is the
// user's whole gateway, not just a test.
func TestRotateMagpieAPITokenWithOneConnection(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	installID := uuid.NewString()
	code, verifier := clientAuthorizationCode(t, router, user, model.MagpieClientID, installID, "vip")
	first := clientExchange(t, router, code, verifier)
	require.NotEmpty(t, first["access_token"])

	var installation model.DesktopInstallation
	require.NoError(t, model.DB.Where("user_id = ? AND client_installation_id = ?", user.Id, "magpie:"+installID).First(&installation).Error)
	var binding model.DesktopToolKey
	require.NoError(t, model.DB.Where("installation_id = ? AND agent = ?", installation.Id, model.MagpieAPITokenAgent).First(&binding).Error)
	var pat model.UserAccessToken
	require.NoError(t, model.DB.Where("desktop_installation_id = ?", installation.Id).First(&pat).Error)
	// The console-deletion case: the binding names a row that is gone, so the
	// route counts the account's keys before it creates one.
	require.NoError(t, model.DB.Delete(&model.Token{}, binding.TokenId).Error)

	pool, err := model.DB.DB()
	require.NoError(t, err)
	require.NoError(t, pool.Close())
	db, err := gorm.Open(sqlite.Open(t.TempDir()+"/one-connection.db"), &gorm.Config{})
	require.NoError(t, err)
	single, err := db.DB()
	require.NoError(t, err)
	single.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.UserAccessToken{}, &model.DesktopInstallation{}, &model.DesktopToolKey{}, &model.Token{}))
	t.Cleanup(func() { require.NoError(t, single.Close()) })
	model.DB = db
	// The installation and owner rows are what the route checks; the binding
	// and the keys are read on this database.
	require.NoError(t, db.Create(&model.User{Id: user.Id, Username: user.Username, Status: common.UserStatusEnabled, Group: user.Group, AuthVersion: user.AuthVersion}).Error)
	require.NoError(t, db.Create(&model.UserAccessToken{Id: pat.Id, UserId: user.Id, DesktopInstallationId: installation.Id, ExpiresAt: time.Now().Unix() + 3600}).Error)
	require.NoError(t, db.Create(&model.DesktopInstallation{Id: installation.Id, UserId: user.Id, ClientInstallationId: "magpie:" + installID, AccessTokenId: pat.Id, AuthVersion: user.AuthVersion}).Error)
	require.NoError(t, db.Create(&model.DesktopToolKey{InstallationId: installation.Id, Agent: model.MagpieAPITokenAgent, TokenId: binding.TokenId}).Error)

	rotated, err := model.RotateMagpieAPIToken(pat.Id, user.Id, installation.Id, user.Group)
	require.NoError(t, err)
	require.NotNil(t, rotated)
	assert.NotZero(t, rotated.Id)
	assert.NotEmpty(t, rotated.GetFullKey())
}

func TestMagpieAuthorizationRejectsUnavailableGroup(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	_, jwt := createAccessTokenTestSession(t, user.Id, uuid.NewString())
	verifier := strings.Repeat("v", 43)
	digest := sha256.Sum256([]byte(verifier))
	input := model.DesktopRequest{
		ClientId:            model.MagpieClientID,
		InstallationId:      uuid.NewString(),
		DeviceName:          "test device",
		RedirectURI:         "http://127.0.0.1:31415/callback",
		State:               strings.Repeat("s", 43),
		CodeChallenge:       base64.RawURLEncoding.EncodeToString(digest[:]),
		CodeChallengeMethod: "S256",
	}
	body, err := common.Marshal(input)
	require.NoError(t, err)
	start := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/auth/start", "", "", string(body)))
	authorizationURL, err := url.Parse(start["authorization_url"].(string))
	require.NoError(t, err)
	flow := authorizationURL.Query().Get("flow")
	decision, err := common.Marshal(map[string]any{
		"flow":    flow,
		"approve": true,
		"group":   "not-a-user-group",
	})
	require.NoError(t, err)
	response := accessTokenRequest(router, "POST", "/api/desktop/auth/authorize", jwt, "", string(decision))
	assert.Equal(t, 400, response.Code)
	assert.Contains(t, response.Body.String(), "DESKTOP_GROUP_INVALID")
}

func TestMagpieExchangeRechecksSelectedGroup(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	originalGroups := setting.UserUsableGroups2JSONString()
	t.Cleanup(func() {
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(originalGroups))
	})

	code, verifier := clientAuthorizationCode(
		t,
		router,
		user,
		model.MagpieClientID,
		uuid.NewString(),
		"vip",
	)
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"default":"Default group"}`))

	body, err := common.Marshal(map[string]string{
		"code":          code,
		"code_verifier": verifier,
		"redirect_uri":  "http://127.0.0.1:31415/callback",
	})
	require.NoError(t, err)
	response := accessTokenRequest(router, "POST", "/api/desktop/auth/exchange", "", "", string(body))
	assert.Equal(t, 400, response.Code)
	assert.Contains(t, response.Body.String(), "DESKTOP_GROUP_INVALID")
}

func TestMagpieSecurityProofIsBoundToSelectedGroup(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	identity, jwt := createAccessTokenTestSession(t, user.Id, uuid.NewString())
	verifier := strings.Repeat("v", 43)
	digest := sha256.Sum256([]byte(verifier))
	input := model.DesktopRequest{
		ClientId:            model.MagpieClientID,
		InstallationId:      uuid.NewString(),
		DeviceName:          "test device",
		RedirectURI:         "http://127.0.0.1:31415/callback",
		State:               strings.Repeat("s", 43),
		CodeChallenge:       base64.RawURLEncoding.EncodeToString(digest[:]),
		CodeChallengeMethod: "S256",
	}
	body, err := common.Marshal(input)
	require.NoError(t, err)
	start := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/auth/start", "", "", string(body)))
	authorizationURL, err := url.Parse(start["authorization_url"].(string))
	require.NoError(t, err)
	flow := authorizationURL.Query().Get("flow")
	request := desktopResponseData(t, accessTokenRequest(router, "GET", "/api/desktop/auth/request?flow="+flow, jwt, "", ""))
	context, err := common.Marshal(service.DesktopAuthorizeContext{
		RequestID: int64(request["request_id"].(float64)),
		Group:     "vip",
	})
	require.NoError(t, err)
	proof := issueSecurityEnrollmentProof(
		t,
		identity,
		service.VerificationOperation{
			Scope:   service.VerificationScopeDesktopAuthorize,
			Context: context,
		},
		service.VerificationMethodPassword,
	)
	decision, err := common.Marshal(map[string]any{
		"flow":    flow,
		"approve": true,
		"group":   "default",
	})
	require.NoError(t, err)
	assert.Equal(t, 403, accessTokenRequest(router, "POST", "/api/desktop/auth/authorize", jwt, proof, string(decision)).Code)
}

func TestDesktopAuthorizationRejectsInvalidAuthority(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	code, verifier := desktopAuthorizationCode(t, router, user, uuid.NewString())
	require.NoError(t, model.DB.Model(&model.AuthFlow{}).Where("purpose = ?", model.DesktopCodePurpose).Update("expires_at", time.Now().Add(-time.Second)).Error)
	assert.Equal(t, 400, accessTokenRequest(router, "POST", "/api/desktop/auth/exchange", "", "", `{"code":"`+code+`","code_verifier":"`+verifier+`","redirect_uri":"http://127.0.0.1:31415/callback"}`).Code)
	code, verifier = desktopAuthorizationCode(t, router, user, uuid.NewString())
	pat := desktopExchange(t, router, code, verifier)
	require.NoError(t, model.DB.Model(&model.User{}).Where("id = ?", user.Id).Update("auth_version", 2).Error)
	assert.Equal(t, 401, accessTokenRequest(router, "GET", "/api/user/self", pat, "", "").Code)
	assert.Equal(t, 401, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", pat, "", `{"model":"coding-model"}`).Code)
	ordinary, _ := createScopedAccessToken(t, user.Id, time.Now().Unix()+3600, model.DesktopConfigureScope)
	assert.Equal(t, 401, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", ordinary, "", `{"model":"coding-model"}`).Code)
}

func TestDesktopDatabaseMatrix(t *testing.T) {
	for _, database := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "DESKTOP_MYSQL_DSN"}, {"postgres", "DESKTOP_POSTGRES_DSN"}} {
		for _, upgrade := range []bool{false, true} {
			name := database.kind
			if upgrade {
				name += "-upgrade"
			} else {
				name += "-fresh"
			}
			t.Run(name, func(t *testing.T) {
				dsn := os.Getenv(database.env)
				if database.env != "" && dsn == "" {
					t.Skip("Set " + database.env + " to a loopback database for the real migration matrix.")
				}
				user, router := setupDesktopAuth(t, database.kind, dsn, upgrade, true)
				code, verifier := desktopAuthorizationCode(t, router, user, uuid.NewString())
				pat := desktopExchange(t, router, code, verifier)
				for _, agent := range []string{"codex", "claude", "opencode"} {
					desktopResponseData(t, accessTokenRequest(router, "PUT", "/api/desktop/tools/"+agent, pat, "", `{"model":"coding-model"}`))
				}
				code, verifier = clientAuthorizationCode(t, router, user, model.MagpieClientID, uuid.NewString())
				magpie := clientExchange(t, router, code, verifier)
				assert.Equal(t, model.MagpieClientID, magpie["client_id"])
				assert.Contains(t, magpie, "api_key")
				var installation model.DesktopInstallation
				require.NoError(t, model.DB.Where("user_id = ?", user.Id).First(&installation).Error)
				duplicate := model.DesktopInstallation{UserId: user.Id, ClientInstallationId: installation.ClientInstallationId}
				assert.Error(t, model.DB.Create(&duplicate).Error, "account/installation uniqueness must survive migration")
				duplicateKey := model.DesktopToolKey{InstallationId: installation.Id, Agent: "codex"}
				assert.Error(t, model.DB.Create(&duplicateKey).Error, "installation/agent uniqueness must survive migration")
			})
		}
	}
}

func TestDesktopRejectsUnboundProofAndDenialConsumesRequest(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	identity, jwt := createAccessTokenTestSession(t, user.Id, uuid.NewString())
	verifier := strings.Repeat("v", 43)
	digest := sha256.Sum256([]byte(verifier))
	request := model.DesktopRequest{ClientId: model.DesktopClientID, InstallationId: uuid.NewString(), DeviceName: "Windows", RedirectURI: "http://127.0.0.1:31415/callback", State: strings.Repeat("s", 43), CodeChallenge: base64.RawURLEncoding.EncodeToString(digest[:]), CodeChallengeMethod: "S256"}
	body, err := common.Marshal(request)
	require.NoError(t, err)
	start := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/auth/start", "", "", string(body)))
	authorizationURL, err := url.Parse(start["authorization_url"].(string))
	require.NoError(t, err)
	flow := authorizationURL.Query().Get("flow")
	data := desktopResponseData(t, accessTokenRequest(router, "GET", "/api/desktop/auth/request?flow="+flow, jwt, "", ""))
	decision := `{"flow":"` + flow + `","approve":true}`
	assert.Equal(t, 403, accessTokenRequest(router, "POST", "/api/desktop/auth/authorize", jwt, "", decision).Code)
	context, err := common.Marshal(service.DesktopAuthorizeContext{RequestID: int64(data["request_id"].(float64)) + 1})
	require.NoError(t, err)
	proof := issueSecurityEnrollmentProof(t, identity, service.VerificationOperation{Scope: service.VerificationScopeDesktopAuthorize, Context: context}, service.VerificationMethodPassword)
	assert.Equal(t, 403, accessTokenRequest(router, "POST", "/api/desktop/auth/authorize", jwt, proof, decision).Code)
	denied := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/auth/authorize", jwt, "", `{"flow":"`+flow+`","approve":false}`))
	callback, err := url.Parse(denied["callback_url"].(string))
	require.NoError(t, err)
	assert.Equal(t, "access_denied", callback.Query().Get("error"))
	assert.Empty(t, callback.Query().Get("code"))
	assert.Equal(t, 400, accessTokenRequest(router, "POST", "/api/desktop/auth/authorize", jwt, "", decision).Code)
	startedAgain := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/auth/start", "", "", string(body)))
	expiredURL, err := url.Parse(startedAgain["authorization_url"].(string))
	require.NoError(t, err)
	expiredFlow := expiredURL.Query().Get("flow")
	require.NoError(t, model.DB.Model(&model.AuthFlow{}).Where("purpose = ?", model.DesktopRequestPurpose).Update("expires_at", time.Now().Add(-time.Second)).Error)
	assert.Equal(t, 400, accessTokenRequest(router, "GET", "/api/desktop/auth/request?flow="+expiredFlow, jwt, "", "").Code)
	assert.Equal(t, 400, accessTokenRequest(router, "POST", "/api/desktop/auth/authorize", jwt, "", `{"flow":"`+expiredFlow+`","approve":true}`).Code)
}

func TestDesktopCallbackValidationAndSessionRevocation(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	code, verifier := desktopAuthorizationCode(t, router, user, uuid.NewString())
	assert.Equal(t, 400, accessTokenRequest(router, "POST", "/api/desktop/auth/exchange", "", "", `{"code":"`+code+`","code_verifier":"`+verifier+`","redirect_uri":"http://127.0.0.1:31416/callback"}`).Code)
	require.NoError(t, model.DB.Model(&model.UserSession{}).Where("user_id = ?", user.Id).Update("revoked_at", time.Now().Unix()).Error)
	assert.Equal(t, 400, accessTokenRequest(router, "POST", "/api/desktop/auth/exchange", "", "", `{"code":"`+code+`","code_verifier":"`+verifier+`","redirect_uri":"http://127.0.0.1:31415/callback"}`).Code)
	for _, callback := range []string{"https://remote.example/callback", "http://localhost:31415/callback", "http://127.0.0.1:80/callback", "http://127.0.0.1:31415/wrong", "http://user@127.0.0.1:31415/callback", "http://127.0.0.1:31415/callback?token=secret", "http://127.0.0.1:31415/callback?", "http://127.0.0.1:31415/%63allback"} {
		digest := sha256.Sum256([]byte(verifier))
		body, err := common.Marshal(model.DesktopRequest{ClientId: model.DesktopClientID, InstallationId: uuid.NewString(), DeviceName: "Windows", RedirectURI: callback, State: strings.Repeat("s", 43), CodeChallenge: base64.RawURLEncoding.EncodeToString(digest[:]), CodeChallengeMethod: "S256"})
		require.NoError(t, err)
		assert.Equal(t, 400, accessTokenRequest(router, "POST", "/api/desktop/auth/start", "", "", string(body)).Code)
	}
}

func TestDesktopAuthorizationUsesConfiguredPublicAddress(t *testing.T) {
	_, router := setupDesktopAuth(t, "sqlite", "", false, false)
	digest := sha256.Sum256([]byte(strings.Repeat("v", 43)))
	body, err := common.Marshal(model.DesktopRequest{ClientId: model.DesktopClientID, InstallationId: uuid.NewString(), DeviceName: "Windows", RedirectURI: "http://127.0.0.1:31415/callback", State: strings.Repeat("s", 43), CodeChallenge: base64.RawURLEncoding.EncodeToString(digest[:]), CodeChallengeMethod: "S256"})
	require.NoError(t, err)
	for _, address := range []string{"http://127.0.0.1:3000", "http://localhost:3000", "https://kuncode.example"} {
		system_setting.ServerAddress = address
		data := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/auth/start", "", "", string(body)))
		assert.True(t, strings.HasPrefix(data["authorization_url"].(string), address+"/desktop/authorize?"))
	}
	for _, address := range []string{"http://remote.example", "https://user:password@remote.example", "https://remote.example?token=secret"} {
		system_setting.ServerAddress = address
		assert.Equal(t, 503, accessTokenRequest(router, "POST", "/api/desktop/auth/start", "", "", string(body)).Code)
	}
}

func TestDesktopToolKeysAreIsolatedByAccountInstallationAndAgent(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	other := &model.User{Username: "desktop-other", Password: "placeholder", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", AffCode: "desktop-other", AuthVersion: 1}
	require.NoError(t, model.DB.Create(other).Error)
	var keys []string
	var installations []model.DesktopInstallation
	for _, owner := range []*model.User{user, user, other} {
		code, verifier := desktopAuthorizationCode(t, router, owner, uuid.NewString())
		pat := desktopExchange(t, router, code, verifier)
		var installation model.DesktopInstallation
		require.NoError(t, model.DB.Where("user_id = ? AND access_token_id = (SELECT id FROM user_access_tokens WHERE token_hash = ?)", owner.Id, model.AccessTokenFingerprint(pat)).First(&installation).Error)
		installations = append(installations, installation)
		for _, agent := range []string{"codex", "claude", "opencode"} {
			data := desktopResponseData(t, accessTokenRequest(router, "PUT", "/api/desktop/tools/"+agent, pat, "", `{"model":"coding-model"}`))
			key := data["key"].(string)
			assert.NotContains(t, keys, key)
			keys = append(keys, key)
		}
		assert.Equal(t, 400, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", pat, "", `{"model":"unavailable-model"}`).Code)
	}
	for _, target := range installations[1:] {
		_, err := model.ConfigureDesktopTool(target.Id, installations[0].AccessTokenId, "codex", "coding-model", "default", []string{"coding-model"}, 100)
		assert.Error(t, err, "a desktop PAT cannot configure another account or installation")
	}
	var ordinary model.Token
	require.NoError(t, model.DB.Where("name = ?", "existing unrelated key").First(&ordinary).Error)
	assert.Equal(t, "existing-key-must-remain", ordinary.Key)
}

func TestDesktopKeyCenterLifecycle(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	code, verifier := desktopAuthorizationCode(t, router, user, uuid.NewString())
	pat := desktopExchange(t, router, code, verifier)

	// Listing starts with only the unrelated key created by the fixture.
	list := desktopResponseData(t, accessTokenRequest(router, "GET", "/api/desktop/keys", pat, "", ""))
	items := list["items"].([]any)
	require.Len(t, items, 1)
	first := items[0].(map[string]any)
	assert.Equal(t, "existing unrelated key", first["name"])
	assert.NotContains(t, first["masked_key"].(string), "existing-key-must-remain")

	// Creating a key returns the plaintext exactly once.
	created := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/keys", pat, "", `{"name":"my key","group":"default","model_limits":["coding-model"]}`))
	raw := created["key"].(string)
	assert.NotEmpty(t, raw)
	keyID := int(created["id"].(float64))

	// The list must never expose the plaintext again.
	list = desktopResponseData(t, accessTokenRequest(router, "GET", "/api/desktop/keys", pat, "", ""))
	encoded, err := common.Marshal(list)
	require.NoError(t, err)
	assert.NotContains(t, string(encoded), raw)

	// Reveal is a separate, explicit action.
	revealed := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/keys/"+strconv.Itoa(keyID)+"/reveal", pat, "", ""))
	assert.Equal(t, raw, revealed["key"])

	// Renaming and regrouping through the desktop API.
	updated := desktopResponseData(t, accessTokenRequest(router, "PUT", "/api/desktop/keys/"+strconv.Itoa(keyID), pat, "", `{"name":"renamed","group":"default","model_limits":[]}`))
	assert.Equal(t, "renamed", updated["name"])
	assert.EqualValues(t, false, updated["model_limits_enabled"])

	// Binding the key to a coding tool marks it as in use.
	bound := desktopResponseData(t, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", pat, "", `{"token_id":`+strconv.Itoa(keyID)+`,"group":"default","models":["coding-model"]}`))
	assert.Equal(t, raw, bound["key"])
	var binding model.DesktopToolKey
	require.NoError(t, model.DB.Where("agent = ?", "codex").First(&binding).Error)
	assert.Equal(t, keyID, binding.TokenId)

	// A key that is still bound cannot be deleted.
	inUse := accessTokenRequest(router, "DELETE", "/api/desktop/keys/"+strconv.Itoa(keyID), pat, "", "")
	assert.Equal(t, 409, inUse.Code)
	assert.Contains(t, inUse.Body.String(), "DESKTOP_KEY_IN_USE")

	// After unbinding the key it can be deleted.
	require.NoError(t, model.DB.Where("agent = ?", "codex").Delete(&model.DesktopToolKey{}).Error)
	assert.Equal(t, 200, accessTokenRequest(router, "DELETE", "/api/desktop/keys/"+strconv.Itoa(keyID), pat, "", "").Code)
	var remaining int64
	require.NoError(t, model.DB.Model(&model.Token{}).Where("id = ?", keyID).Count(&remaining).Error)
	assert.EqualValues(t, 0, remaining)
}

func TestDesktopKeysAreIsolatedByOwner(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	other := &model.User{Username: "desktop-other", Password: "placeholder", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", AffCode: "desktop-other", AuthVersion: 1}
	require.NoError(t, model.DB.Create(other).Error)

	ownerCode, ownerVerifier := desktopAuthorizationCode(t, router, user, uuid.NewString())
	ownerPat := desktopExchange(t, router, ownerCode, ownerVerifier)
	created := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/keys", ownerPat, "", `{"name":"owner key","group":"default","model_limits":[]}`))
	keyID := int(created["id"].(float64))

	otherCode, otherVerifier := desktopAuthorizationCode(t, router, other, uuid.NewString())
	otherPat := desktopExchange(t, router, otherCode, otherVerifier)

	// Another account cannot see, reveal, rename, delete, or bind the key.
	otherList := desktopResponseData(t, accessTokenRequest(router, "GET", "/api/desktop/keys", otherPat, "", ""))
	assert.Empty(t, otherList["items"].([]any))
	assert.Equal(t, 404, accessTokenRequest(router, "POST", "/api/desktop/keys/"+strconv.Itoa(keyID)+"/reveal", otherPat, "", "").Code)
	assert.Equal(t, 404, accessTokenRequest(router, "PUT", "/api/desktop/keys/"+strconv.Itoa(keyID), otherPat, "", `{"name":"stolen","group":"default"}`).Code)
	assert.Equal(t, 404, accessTokenRequest(router, "DELETE", "/api/desktop/keys/"+strconv.Itoa(keyID), otherPat, "", "").Code)
	assert.Equal(t, 409, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", otherPat, "", `{"token_id":`+strconv.Itoa(keyID)+`,"group":"default","models":[]}`).Code)
}

func TestDesktopKeyGroupAndModelValidation(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	code, verifier := desktopAuthorizationCode(t, router, user, uuid.NewString())
	pat := desktopExchange(t, router, code, verifier)

	// Unknown group is rejected.
	assert.Equal(t, 400, accessTokenRequest(router, "POST", "/api/desktop/keys", pat, "", `{"name":"k","group":"nope","model_limits":[]}`).Code)
	// A model that the group does not enable is rejected.
	assert.Equal(t, 400, accessTokenRequest(router, "POST", "/api/desktop/keys", pat, "", `{"name":"k","group":"default","model_limits":["unavailable-model"]}`).Code)
	// Binding with a model the group does not enable is rejected too.
	created := desktopResponseData(t, accessTokenRequest(router, "POST", "/api/desktop/keys", pat, "", `{"name":"k","group":"default","model_limits":[]}`))
	keyID := int(created["id"].(float64))
	assert.Equal(t, 400, accessTokenRequest(router, "PUT", "/api/desktop/tools/codex", pat, "", `{"token_id":`+strconv.Itoa(keyID)+`,"group":"default","models":["unavailable-model"]}`).Code)
}

func TestDesktopKeyRoutesRequireWriteScope(t *testing.T) {
	user, router := setupDesktopAuth(t, "sqlite", "", false, false)
	readOnly, _ := createScopedAccessToken(t, user.Id, time.Now().Unix()+3600, "desktop_keys:read")
	// The route rule rejects a write call that lacks the write scope before the
	// handler runs, even though the token carries the read scope.
	writeDenied := accessTokenRequest(router, "POST", "/api/desktop/keys", readOnly, "", `{"name":"k","group":"default","model_limits":[]}`)
	assert.Equal(t, 403, writeDenied.Code, writeDenied.Body.String())
	// A read call passes the scope gate but fails closed because this PAT is not
	// a desktop installation token.
	readAllowed := accessTokenRequest(router, "GET", "/api/desktop/keys", readOnly, "", "")
	assert.Equal(t, 401, readAllowed.Code, readAllowed.Body.String())
}
