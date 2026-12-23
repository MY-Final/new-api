package service

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/oauth2"
)

type OIDCClient struct {
	ID           string   `json:"client_id"`
	Name         string   `json:"name"`
	SecretHash   string   `json:"secret_sha256"`
	RedirectURIs []string `json:"redirect_uris"`
	Scopes       []string `json:"scopes"`
}

type OIDCIssuer struct {
	Issuer  string
	clients map[string]OIDCClient
	key     *rsa.PrivateKey
	KeyID   string
}

var (
	LoginIssuer     *OIDCIssuer
	loginIssuerMu   sync.RWMutex
	ErrOIDCRequest  = errors.New("invalid OIDC request")
	clientIDPattern = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,64}$`)
	verifierPattern = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)
)

func CurrentLoginIssuer() *OIDCIssuer {
	loginIssuerMu.RLock()
	defer loginIssuerMu.RUnlock()
	return LoginIssuer
}

func SetLoginIssuer(issuer *OIDCIssuer) {
	loginIssuerMu.Lock()
	LoginIssuer = issuer
	loginIssuerMu.Unlock()
}

func NewOIDCIssuer(issuer, clients, keyFile string) (*OIDCIssuer, error) {
	if issuer == "" && clients == "" && keyFile == "" {
		return nil, nil
	}
	pemData, err := os.ReadFile(keyFile)
	if err != nil {
		return nil, errors.New("cannot read OIDC_PROVIDER_KEY_FILE")
	}
	return NewOIDCIssuerFromPEM(issuer, clients, string(pemData))
}

func NewOIDCIssuerFromPEM(issuer, clients, keyPEM string) (*OIDCIssuer, error) {
	if issuer == "" && clients == "" && keyPEM == "" {
		return nil, nil
	}
	origin, err := common.NormalizeOrigin(issuer)
	if err != nil || origin != issuer || !secureOIDCURL(issuer) {
		return nil, errors.New("invalid OIDC_PROVIDER_ISSUER")
	}
	var entries []OIDCClient
	if common.UnmarshalJsonStr(clients, &entries) != nil || len(entries) == 0 {
		return nil, errors.New("invalid OIDC_PROVIDER_CLIENTS")
	}
	p := &OIDCIssuer{Issuer: issuer, clients: make(map[string]OIDCClient)}
	seen := map[string]bool{}
	for _, c := range entries {
		digest, err := hex.DecodeString(c.SecretHash)
		if err != nil || len(digest) != sha256.Size || seen[string(digest)] || !clientIDPattern.MatchString(c.ID) || p.clients[c.ID].ID != "" || strings.TrimSpace(c.Name) == "" || len(c.RedirectURIs) == 0 || !slices.Contains(c.Scopes, "openid") {
			return nil, errors.New("invalid or duplicate OIDC client configuration")
		}
		seen[string(digest)] = true
		for _, s := range c.Scopes {
			if s != "openid" && s != "profile" && s != "email" {
				return nil, errors.New("unsupported OIDC scope")
			}
		}
		for _, uri := range c.RedirectURIs {
			if !secureOIDCURL(uri) || seen[uri] {
				return nil, errors.New("invalid or duplicate OIDC redirect URI")
			}
			seen[uri] = true
		}
		p.clients[c.ID] = c
	}
	p.key, err = jwt.ParseRSAPrivateKeyFromPEM([]byte(strings.TrimSpace(keyPEM)))
	if err != nil || p.key.N.BitLen() < 2048 || p.key.E != 65537 || p.key.Validate() != nil {
		return nil, errors.New("invalid OIDC signing key")
	}
	digest := sha256.Sum256(p.key.N.Bytes())
	p.KeyID = base64.RawURLEncoding.EncodeToString(digest[:16])
	return p, nil
}

func GenerateOIDCProviderKey() (string, error) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return "", err
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return "", err
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), nil
}

func InitOIDCProvider() error {
	settings := system_setting.OIDCProviderSettingsSnapshot()
	if !settings.HasStoredConfig() {
		p, err := NewOIDCIssuer(os.Getenv("OIDC_PROVIDER_ISSUER"), os.Getenv("OIDC_PROVIDER_CLIENTS"), os.Getenv("OIDC_PROVIDER_KEY_FILE"))
		if err != nil {
			return err
		}
		SetLoginIssuer(p)
		return nil
	}
	if !settings.Enabled {
		SetLoginIssuer(nil)
		return nil
	}
	clientsJSON, err := settings.ClientsJSON()
	if err != nil {
		return err
	}
	p, err := NewOIDCIssuerFromPEM(settings.Issuer, clientsJSON, settings.PrivateKey)
	if err != nil {
		return err
	}
	SetLoginIssuer(p)
	return nil
}

func ReloadOIDCProviderFromSettings() error {
	settings := system_setting.OIDCProviderSettingsSnapshot()
	if !settings.Enabled {
		SetLoginIssuer(nil)
		return nil
	}
	clientsJSON, err := settings.ClientsJSON()
	if err != nil {
		return err
	}
	p, err := NewOIDCIssuerFromPEM(settings.Issuer, clientsJSON, settings.PrivateKey)
	if err != nil {
		return err
	}
	SetLoginIssuer(p)
	return nil
}

func secureOIDCURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "*#?\\\r\n\t ") || u.String() != raw {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http" && slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, u.Hostname())
}

func (p *OIDCIssuer) PublicJWK() map[string]string {
	return map[string]string{"kty": "RSA", "use": "sig", "alg": "RS256", "kid": p.KeyID, "n": base64.RawURLEncoding.EncodeToString(p.key.N.Bytes()), "e": "AQAB"}
}

func (p *OIDCIssuer) Authenticate(id, secret string) bool {
	client, ok := p.clients[id]
	if !ok || len(secret) < 32 {
		return false
	}
	digest := sha256.Sum256([]byte(secret))
	expected, _ := hex.DecodeString(client.SecretHash)
	return subtle.ConstantTimeCompare(digest[:], expected) == 1
}

func (p *OIDCIssuer) Client(r model.OIDCRequest) (OIDCClient, bool) {
	c, ok := p.clients[r.ClientID]
	if !ok || p.Issuer != r.Issuer || !slices.Contains(c.RedirectURIs, r.RedirectURI) || !slices.Contains(strings.Fields(r.Scope), "openid") {
		return OIDCClient{}, false
	}
	for s := range strings.FieldsSeq(r.Scope) {
		if !slices.Contains(c.Scopes, s) {
			return OIDCClient{}, false
		}
	}
	return c, true
}

func (p *OIDCIssuer) Begin(q url.Values) (string, error) {
	for _, values := range q {
		if len(values) != 1 {
			return "", ErrOIDCRequest
		}
	}
	if q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" || (q.Get("response_mode") != "" && q.Get("response_mode") != "query") || (q.Get("prompt") != "" && q.Get("prompt") != "consent") || q.Has("request") || q.Has("request_uri") || q.Has("max_age") {
		return "", ErrOIDCRequest
	}
	r := model.OIDCRequest{Issuer: p.Issuer, ClientID: q.Get("client_id"), RedirectURI: q.Get("redirect_uri"), Scope: q.Get("scope"), State: q.Get("state"), Nonce: q.Get("nonce"), Challenge: q.Get("code_challenge")}
	challenge, err := base64.RawURLEncoding.Strict().DecodeString(r.Challenge)
	if _, ok := p.Client(r); !ok || err != nil || len(challenge) != 32 || len(r.Challenge) != 43 || len(r.State) == 0 || len(r.State) > 1024 || len(r.Nonce) == 0 || len(r.Nonce) > 256 || len(r.Scope) > 128 {
		return "", ErrOIDCRequest
	}
	payload, err := common.Marshal(r)
	if err != nil {
		return "", err
	}
	flow, _, err := model.CreateAuthFlow(model.AuthFlowCreate{Purpose: model.OIDCRequestPurpose, Provider: r.ClientID, Payload: string(payload), ExpiresAt: time.Now().Add(10 * time.Minute)})
	return flow, err
}

func (p *OIDCIssuer) Claims(grant model.OIDCGrant) (jwt.MapClaims, error) {
	if _, ok := p.Client(grant.Request); !ok {
		return nil, ErrOIDCRequest
	}
	_, user, err := ValidateLoginSession(grant.Identity)
	if err != nil {
		return nil, err
	}
	claims := jwt.MapClaims{"sub": strconv.Itoa(user.Id)}
	scopes := strings.Fields(grant.Request.Scope)
	if slices.Contains(scopes, "profile") {
		claims["preferred_username"] = user.Username
		claims["name"] = user.Username
	}
	if slices.Contains(scopes, "email") && user.Email != "" {
		verified, err := model.IsEmailVerifiedForUser(user.Id, user.Email)
		if err != nil {
			return nil, err
		}
		if verified {
			claims["email"], claims["email_verified"] = user.Email, true
		}
	}
	return claims, nil
}

func (p *OIDCIssuer) Exchange(clientID, code, redirect, verifier string) (map[string]any, error) {
	if !verifierPattern.MatchString(verifier) || len(code) != 43 {
		return nil, ErrOIDCRequest
	}
	access, grant, err := model.ExchangeOIDCCode(code, p.Issuer, clientID, redirect, oauth2.S256ChallengeFromVerifier(verifier))
	if err != nil {
		return nil, err
	}
	claims, err := p.Claims(grant)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	hash := sha256.Sum256([]byte(access))
	claims["iss"], claims["aud"], claims["nonce"] = p.Issuer, clientID, grant.Request.Nonce
	claims["iat"], claims["exp"] = now.Unix(), now.Add(model.OIDCAccessLifetime).Unix()
	claims["at_hash"] = base64.RawURLEncoding.EncodeToString(hash[:16])
	jwtToken := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	jwtToken.Header["kid"] = p.KeyID
	signed, err := jwtToken.SignedString(p.key)
	if err != nil {
		return nil, err
	}
	return map[string]any{"token_type": "Bearer", "access_token": access, "id_token": signed, "expires_in": int(model.OIDCAccessLifetime.Seconds()), "scope": grant.Request.Scope}, nil
}
