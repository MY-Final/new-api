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
