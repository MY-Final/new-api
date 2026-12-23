package controller

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
)

type oidcProviderClientInput struct {
	ClientID     string   `json:"client_id"`
	Name         string   `json:"name"`
	ClientSecret string   `json:"client_secret"`
	RedirectURIs []string `json:"redirect_uris"`
	Scopes       []string `json:"scopes"`
}

type oidcProviderSettingsInput struct {
	Enabled    bool                      `json:"enabled"`
	Issuer     string                    `json:"issuer"`
	Clients    []oidcProviderClientInput `json:"clients"`
	PrivateKey string                    `json:"private_key"`
}

func oidcProviderSettingsPayload(settings system_setting.OIDCProviderSettings) gin.H {
	clients := make([]gin.H, 0, len(settings.Clients))
	for _, client := range settings.Clients {
		clients = append(clients, gin.H{
			"client_id":     client.ClientID,
			"name":          client.Name,
			"redirect_uris": client.RedirectURIs,
			"scopes":        client.Scopes,
			"has_secret":    strings.TrimSpace(client.SecretSHA256) != "",
		})
	}
	return gin.H{
		"enabled":         settings.Enabled,
		"issuer":          settings.Issuer,
		"clients":         clients,
		"has_private_key": strings.TrimSpace(settings.PrivateKey) != "",
	}
}

func GetOIDCProviderSettings(c *gin.Context) {
	common.ApiSuccess(c, oidcProviderSettingsPayload(system_setting.OIDCProviderSettingsSnapshot()))
}

func UpdateOIDCProviderSettings(c *gin.Context) {
	var request oidcProviderSettingsInput
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	current := system_setting.OIDCProviderSettingsSnapshot()
	existingSecrets := make(map[string]string, len(current.Clients))
	for _, client := range current.Clients {
		existingSecrets[client.ClientID] = client.SecretSHA256
	}

	issuer := strings.TrimSpace(request.Issuer)
	clients := make([]system_setting.OIDCProviderClient, 0, len(request.Clients))
	for _, input := range request.Clients {
		clientID := strings.TrimSpace(input.ClientID)
		name := strings.TrimSpace(input.Name)
		if clientID == "" {
			common.ApiErrorT(c, "Client ID is required")
			return
		}
		if name == "" {
			common.ApiErrorT(c, "Client name is required")
			return
		}
		secretHash := existingSecrets[clientID]
		if secret := strings.TrimSpace(input.ClientSecret); secret != "" {
			if len(secret) < 32 {
				common.ApiErrorT(c, "Client secret must be at least 32 characters")
				return
			}
			digest := sha256.Sum256([]byte(secret))
			secretHash = hex.EncodeToString(digest[:])
		}
		if secretHash == "" {
			common.ApiErrorT(c, "Client secret is required for new clients")
			return
		}
		redirectURIs := make([]string, 0, len(input.RedirectURIs))
		for _, uri := range input.RedirectURIs {
			if trimmed := strings.TrimSpace(uri); trimmed != "" {
				redirectURIs = append(redirectURIs, trimmed)
			}
		}
		if len(redirectURIs) == 0 {
			common.ApiErrorT(c, "At least one redirect URI is required")
			return
		}
		scopes := make([]string, 0, len(input.Scopes))
		seenScopes := make(map[string]bool, len(input.Scopes))
		for _, scope := range input.Scopes {
			trimmed := strings.TrimSpace(scope)
			if trimmed != "" && !seenScopes[trimmed] {
				seenScopes[trimmed] = true
				scopes = append(scopes, trimmed)
			}
		}
		if len(scopes) == 0 {
			scopes = []string{"openid", "profile", "email"}
		}
		clients = append(clients, system_setting.OIDCProviderClient{
			ClientID:     clientID,
			Name:         name,
			SecretSHA256: secretHash,
			RedirectURIs: redirectURIs,
			Scopes:       scopes,
		})
	}
	if request.Enabled && issuer == "" {
		common.ApiErrorT(c, "Issuer is required")
		return
	}
	if request.Enabled && len(clients) == 0 {
		common.ApiErrorT(c, "At least one OIDC client is required")
		return
	}

	privateKey := strings.TrimSpace(request.PrivateKey)
	if privateKey == "" {
		privateKey = current.PrivateKey
	}
	if privateKey == "" && (request.Enabled || issuer != "" || len(clients) > 0) {
		generated, err := service.GenerateOIDCProviderKey()
		if err != nil {
			common.ApiError(c, err)
			return
		}
		privateKey = generated
	}
	next := system_setting.OIDCProviderSettings{
		Enabled:    request.Enabled,
		Issuer:     issuer,
		Clients:    clients,
		PrivateKey: privateKey,
	}
	clientsJSON, err := next.ClientsJSON()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if request.Enabled || issuer != "" || len(clients) > 0 {
		if _, err := service.NewOIDCIssuerFromPEM(issuer, clientsJSON, privateKey); err != nil {
			common.ApiErrorT(c, "Invalid OIDC provider configuration: {{error}}", map[string]any{"error": err.Error()})
			return
		}
	}
	enabled := "false"
	if request.Enabled {
		enabled = "true"
	}
	if err := model.UpdateOptionsBulk(map[string]string{
		system_setting.OIDCProviderEnabledOption:    enabled,
		system_setting.OIDCProviderIssuerOption:     issuer,
		system_setting.OIDCProviderClientsOption:    clientsJSON,
		system_setting.OIDCProviderPrivateKeyOption: privateKey,
	}); err != nil {
		common.ApiError(c, err)
		return
	}
	if err := service.ReloadOIDCProviderFromSettings(); err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "option.update", map[string]any{
		"key": "oidc_provider.config",
	})
	common.ApiSuccess(c, oidcProviderSettingsPayload(next))
}
