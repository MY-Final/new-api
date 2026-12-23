package controller

import (
	"crypto/subtle"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

func OIDCEnabled(c *gin.Context) {
	if service.CurrentLoginIssuer() == nil {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	setAuthNoStore(c)
	c.Header("Referrer-Policy", "no-referrer")
	c.Header("Pragma", "no-cache")
}

func OIDCDiscovery(c *gin.Context) {
	issuer := service.CurrentLoginIssuer().Issuer
	c.JSON(200, gin.H{
		"issuer": issuer, "authorization_endpoint": issuer + "/oauth/authorize", "token_endpoint": issuer + "/oauth/token", "userinfo_endpoint": issuer + "/oauth/userinfo", "jwks_uri": issuer + "/oauth/jwks.json",
		"response_types_supported": []string{"code"}, "response_modes_supported": []string{"query"}, "grant_types_supported": []string{"authorization_code"}, "subject_types_supported": []string{"public"},
		"scopes_supported": []string{"openid", "profile", "email"}, "code_challenge_methods_supported": []string{"S256"}, "id_token_signing_alg_values_supported": []string{"RS256"},
		"token_endpoint_auth_methods_supported": []string{"client_secret_basic"}, "claims_supported": []string{"iss", "sub", "aud", "exp", "iat", "nonce", "at_hash", "preferred_username", "name", "email", "email_verified"},
	})
}

func OIDCJWKS(c *gin.Context) {
	c.JSON(200, gin.H{"keys": []map[string]string{service.CurrentLoginIssuer().PublicJWK()}})
}

func OIDCAuthorize(c *gin.Context) {
	issuer := service.CurrentLoginIssuer()
	q, err := url.ParseQuery(c.Request.URL.RawQuery)
	if err != nil {
		c.JSON(400, gin.H{"error": "invalid_request"})
		return
	}
	flow, err := issuer.Begin(q)
	if err != nil {
		c.JSON(400, gin.H{"error": "invalid_request"})
		return
	}
	c.Redirect(http.StatusFound, issuer.Issuer+"/oidc/consent?flow="+flow)
}

func OIDCConsent(c *gin.Context) {
	identity, ok := requireBrowserSession(c)
	if !ok {
		return
	}
	issuer := service.CurrentLoginIssuer()
	var input struct {
		Flow         string `json:"flow"`
		Approve      *bool  `json:"approve"`
		Confirmation string `json:"confirmation"`
	}
	if c.GetHeader("Origin") != issuer.Issuer || c.ContentType() != "application/json" || common.DecodeJson(c.Request.Body, &input) != nil || len(input.Flow) != 43 {
		c.JSON(400, gin.H{"error": "invalid_request"})
		return
	}
	r, err := model.GetOIDCRequest(input.Flow)
	client, valid := issuer.Client(r)
	if err != nil || !valid {
		c.JSON(400, gin.H{"error": "invalid_request"})
		return
	}
	// Bind approval to the session and the exact request shown on the consent page.
	confirmation := common.GenerateHMACWithKey([]byte("oidc-consent:"+common.SessionSecret), identity.SessionID+":"+input.Flow)
	if input.Approve == nil {
		callback, _ := url.Parse(r.RedirectURI)
		common.ApiSuccess(c, gin.H{"name": client.Name, "origin": callback.Scheme + "://" + callback.Host, "scopes": strings.Fields(r.Scope), "username": c.GetString("username"), "confirmation": confirmation})
		return
	}
	if subtle.ConstantTimeCompare([]byte(input.Confirmation), []byte(confirmation)) != 1 {
		c.JSON(403, gin.H{"error": "access_denied"})
		return
	}
	code, err := model.DecideOIDCRequest(input.Flow, r, identity, *input.Approve)
	if err != nil {
		c.JSON(400, gin.H{"error": "invalid_request"})
		return
	}
	q := url.Values{"state": {r.State}}
	if *input.Approve {
		q.Set("code", code)
	} else {
		q.Set("error", "access_denied")
	}
	recordUserSecurityAudit(c, identity.UserID, "oidc.authorize", map[string]any{"client_id": client.ID, "approved": *input.Approve, "scope": r.Scope})
	common.ApiSuccess(c, gin.H{"callback_url": r.RedirectURI + "?" + q.Encode()})
}

func OIDCToken(c *gin.Context) {
	issuer := service.CurrentLoginIssuer()
	id, secret, ok := c.Request.BasicAuth()
	secret, decodeErr := url.QueryUnescape(secret)
	if !ok || decodeErr != nil || len(c.Request.Header.Values("Authorization")) != 1 || !issuer.Authenticate(id, secret) {
		c.Header("WWW-Authenticate", `Basic realm="oidc"`)
		c.JSON(401, gin.H{"error": "invalid_client"})
		return
	}
	mediaType, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || mediaType != "application/x-www-form-urlencoded" || c.Request.ParseForm() != nil || c.Request.URL.RawQuery != "" {
		c.JSON(400, gin.H{"error": "invalid_request"})
		return
	}
	form := c.Request.PostForm
	for k, v := range form {
		if len(v) != 1 || !slices.Contains([]string{"grant_type", "code", "redirect_uri", "code_verifier", "client_id"}, k) {
			c.JSON(400, gin.H{"error": "invalid_request"})
			return
		}
	}
	if form.Has("client_id") && form.Get("client_id") != id {
		c.JSON(400, gin.H{"error": "invalid_request"})
		return
	}
	if form.Get("grant_type") != "authorization_code" {
		c.JSON(400, gin.H{"error": "unsupported_grant_type"})
		return
	}
	result, err := issuer.Exchange(id, form.Get("code"), form.Get("redirect_uri"), form.Get("code_verifier"))
	if err != nil {
		c.JSON(400, gin.H{"error": "invalid_grant"})
		return
	}
	c.JSON(200, result)
}

func OIDCUserInfo(c *gin.Context) {
	issuer := service.CurrentLoginIssuer()
	parts := strings.Fields(c.GetHeader("Authorization"))
	if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") && len(parts[1]) == 43 && len(c.Request.Header.Values("Authorization")) == 1 {
		grant, err := model.GetOIDCGrant(parts[1])
		if err == nil {
			if claims, err := issuer.Claims(grant); err == nil {
				c.JSON(200, claims)
				return
			}
		}
	}
	c.Header("WWW-Authenticate", `Bearer error="invalid_token"`)
	c.JSON(401, gin.H{"error": "invalid_token"})
}
