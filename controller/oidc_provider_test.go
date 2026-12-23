package controller

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/oauth2"
)

func TestOIDCProvider(t *testing.T) {
	const issuer = "https://accounts.example.com"
	const callback = "https://shop.example.com/callback"
	secret := oauth2.GenerateVerifier()
	studio := oauth2.GenerateVerifier()
	clients := fmt.Sprintf(`[{"client_id":"shop","name":"Store","secret_sha256":"%x","scopes":["openid","profile","email"],"redirect_uris":["%s"]},{"client_id":"studio","name":"Studio","secret_sha256":"%x","scopes":["openid"],"redirect_uris":["https://studio.example.com/cb"]}]`, sha256.Sum256([]byte(secret)), callback, sha256.Sum256([]byte(studio)))
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	file := t.TempDir() + "/key.pem"
	require.NoError(t, os.WriteFile(file, pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)}), 0600))
	p, err := service.NewOIDCIssuer(issuer, clients, file)
	require.NoError(t, err)
	old := service.LoginIssuer
	service.LoginIssuer = p
	t.Cleanup(func() { service.LoginIssuer = old })
	for _, kind := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(kind, func(t *testing.T) {
			dsn := os.Getenv("OIDC_" + strings.ToUpper(kind) + "_DSN")
			if kind != "sqlite" && dsn == "" {
				t.Skip("isolated database DSN required")
			}
			user, router := setupDesktopAuth(t, kind, dsn, false, false)
			require.NoError(t, model.DB.AutoMigrate(&model.UserVerifiedEmail{}))
			require.NoError(t, model.DB.Model(user).Update("email", "alice@example.com").Error)
			identity, session := createAccessTokenTestSession(t, user.Id, uuid.NewString())
			router.POST("/api/oidc/consent", OIDCEnabled, middleware.UserAuth(), OIDCConsent)
			router.POST("/oauth/token", OIDCEnabled, OIDCToken)
			router.GET("/oauth/userinfo", OIDCEnabled, OIDCUserInfo)
			verifier := oauth2.GenerateVerifier()
			q := url.Values{"client_id": {"shop"}, "redirect_uri": {callback}, "response_type": {"code"}, "scope": {"openid profile email"}, "state": {"state-1"}, "nonce": {"nonce-1"}, "code_challenge_method": {"S256"}, "code_challenge": {oauth2.S256ChallengeFromVerifier(verifier)}}
			for k, v := range map[string]string{"client_id": "studio", "nonce": "", "state": "", "response_type": "token", "code_challenge_method": "plain", "redirect_uri": callback + "/", "scope": "openid admin"} {
				original := q.Get(k)
				q.Set(k, v)
				_, err := p.Begin(q)
				assert.Error(t, err, k)
				q.Set(k, original)
			}
			decide := func(flow string, approve bool) string {
				post := func(body string) *httptest.ResponseRecorder {
					r := httptest.NewRequest("POST", "/api/oidc/consent", strings.NewReader(body))
					r.Header.Set("Authorization", "Bearer "+session)
					r.Header.Set("Content-Type", "application/json")
					r.Header.Set("Origin", issuer)
					w := httptest.NewRecorder()
					router.ServeHTTP(w, r)
					return w
				}
				data := desktopResponseData(t, post(fmt.Sprintf(`{"flow":%q}`, flow)))
				assert.Equal(t, "Store", data["name"])
				assert.Equal(t, 403, post(fmt.Sprintf(`{"flow":%q,"approve":true}`, flow)).Code)
				body := fmt.Sprintf(`{"flow":%q,"approve":%t,"confirmation":%q}`, flow, approve, data["confirmation"])
				decision := desktopResponseData(t, post(body))
				assert.Equal(t, 400, post(body).Code)
				u, err := url.Parse(decision["callback_url"].(string))
				require.NoError(t, err)
				assert.Equal(t, "state-1", u.Query().Get("state"))
				if !approve {
					assert.Equal(t, "access_denied", u.Query().Get("error"))
				}
				return u.Query().Get("code")
			}
			flow, err := p.Begin(q)
			require.NoError(t, err)
			assert.Empty(t, decide(flow, false))
			flow, err = p.Begin(q)
			require.NoError(t, err)
			code := decide(flow, true)
			require.NotEmpty(t, code)
			exchange := func(id, password, redirect, proof string) *httptest.ResponseRecorder {
				form := url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {redirect}, "code_verifier": {proof}}
				r := httptest.NewRequest("POST", "/oauth/token", strings.NewReader(form.Encode()))
				r.SetBasicAuth(id, password)
				r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
				w := httptest.NewRecorder()
				router.ServeHTTP(w, r)
				return w
			}
			assert.Equal(t, 401, exchange("shop", studio, callback, verifier).Code)
			assert.Equal(t, 400, exchange("studio", studio, callback, verifier).Code)
			assert.Equal(t, 400, exchange("shop", secret, callback+"/", verifier).Code)
			assert.Equal(t, 400, exchange("shop", secret, callback, oauth2.GenerateVerifier()).Code)
			res := exchange("shop", secret, callback, verifier)
			require.Equal(t, http.StatusOK, res.Code)
			var tokens map[string]any
			require.NoError(t, common.Unmarshal(res.Body.Bytes(), &tokens))
			access := tokens["access_token"].(string)
			info := accessTokenRequest(router, "GET", "/oauth/userinfo", access, "", "")
			assert.Equal(t, 200, info.Code)
			assert.Contains(t, info.Body.String(), user.Username)
			assert.NotContains(t, info.Body.String(), "email")
			assert.Equal(t, 400, exchange("shop", secret, callback, verifier).Code)
			assert.Equal(t, 401, accessTokenRequest(router, "GET", "/oauth/userinfo", access, "", "").Code)
			flow, err = p.Begin(q)
			require.NoError(t, err)
			code = decide(flow, true)
			require.NoError(t, model.DB.Model(&model.AuthFlow{}).Where("purpose = ?", "oidc_code").Update("expires_at", time.Now().Add(-time.Minute)).Error)
			assert.Equal(t, 400, exchange("shop", secret, callback, verifier).Code)
			flow, err = p.Begin(q)
			require.NoError(t, err)
			code = decide(flow, true)
			_, err = model.RevokeUserSession(user.Id, identity.SessionID, "test")
			require.NoError(t, err)
			assert.Equal(t, 400, exchange("shop", secret, callback, verifier).Code)
		})
	}
}

func TestOIDCProviderAdminSettings(t *testing.T) {
	setupDesktopAuth(t, "sqlite", "", false, false)
	gin.SetMode(gin.TestMode)
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}, &model.AuditLog{}, &model.SystemTask{}))
	oldIssuer := service.CurrentLoginIssuer()
	common.OptionMapRWMutex.Lock()
	oldOptionMap := common.OptionMap
	common.OptionMap = make(map[string]string)
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		service.SetLoginIssuer(oldIssuer)
		common.OptionMapRWMutex.Lock()
		common.OptionMap = oldOptionMap
		common.OptionMapRWMutex.Unlock()
	})

	request := func(method, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/option/oidc-provider", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = r
		if method == http.MethodGet {
			GetOIDCProviderSettings(c)
		} else {
			UpdateOIDCProviderSettings(c)
		}
		return w
	}

	get := request(http.MethodGet, "")
	require.Equal(t, http.StatusOK, get.Code)
	var initial struct {
		Success bool `json:"success"`
		Data    struct {
			Enabled       bool  `json:"enabled"`
			Clients       []any `json:"clients"`
			HasPrivateKey bool  `json:"has_private_key"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(get.Body.Bytes(), &initial))
	require.True(t, initial.Success)
	require.False(t, initial.Data.Enabled)
	require.False(t, initial.Data.HasPrivateKey)
	require.Empty(t, initial.Data.Clients)

	secret := oauth2.GenerateVerifier()
	callback := "https://shop.example.com/api/v1/auth/newapi/callback"
	createBody := fmt.Sprintf(`{"enabled":true,"issuer":"https://accounts.example.com","clients":[{"client_id":"shop","name":"Store","client_secret":%q,"redirect_uris":[%q],"scopes":["openid","profile","email"]}],"private_key":""}`, secret, callback)
	created := request(http.MethodPut, createBody)
	require.Equal(t, http.StatusOK, created.Code, created.Body.String())
	assert.NotContains(t, created.Body.String(), secret)
	assert.NotContains(t, created.Body.String(), "PRIVATE KEY")
	var createdEnvelope struct {
		Success bool `json:"success"`
		Data    struct {
			Enabled       bool `json:"enabled"`
			HasPrivateKey bool `json:"has_private_key"`
			Clients       []struct {
				ClientID  string `json:"client_id"`
				HasSecret bool   `json:"has_secret"`
			} `json:"clients"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(created.Body.Bytes(), &createdEnvelope))
	require.True(t, createdEnvelope.Success, created.Body.String())
	require.True(t, createdEnvelope.Data.Enabled)
	require.True(t, createdEnvelope.Data.HasPrivateKey)
	require.Len(t, createdEnvelope.Data.Clients, 1)
	require.True(t, createdEnvelope.Data.Clients[0].HasSecret)
	require.NotNil(t, service.CurrentLoginIssuer())
	require.True(t, service.CurrentLoginIssuer().Authenticate("shop", secret))
	require.False(t, service.CurrentLoginIssuer().Authenticate("shop", "wrong-secret"))
	firstKeyID := service.CurrentLoginIssuer().KeyID

	updateBody := fmt.Sprintf(`{"enabled":true,"issuer":"https://accounts.example.com","clients":[{"client_id":"shop","name":"Store","client_secret":"","redirect_uris":[%q],"scopes":["openid","profile"]}],"private_key":""}`, callback)
	updated := request(http.MethodPut, updateBody)
	require.Equal(t, http.StatusOK, updated.Code, updated.Body.String())
	require.NotNil(t, service.CurrentLoginIssuer())
	require.True(t, service.CurrentLoginIssuer().Authenticate("shop", secret))
	require.Equal(t, firstKeyID, service.CurrentLoginIssuer().KeyID)
}
