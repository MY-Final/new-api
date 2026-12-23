package system_setting

import (
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
)

const (
	OIDCProviderEnabledOption    = "oidc_provider.enabled"
	OIDCProviderIssuerOption     = "oidc_provider.issuer"
	OIDCProviderClientsOption    = "oidc_provider.clients"
	OIDCProviderPrivateKeyOption = "oidc_provider.private_key"
)

type OIDCProviderClient struct {
	ClientID     string   `json:"client_id"`
	Name         string   `json:"name"`
	SecretSHA256 string   `json:"secret_sha256"`
	RedirectURIs []string `json:"redirect_uris"`
	Scopes       []string `json:"scopes"`
}

type OIDCProviderSettings struct {
	Enabled    bool
	Issuer     string
	Clients    []OIDCProviderClient
	PrivateKey string
}

func OIDCProviderSettingsSnapshot() OIDCProviderSettings {
	common.OptionMapRWMutex.RLock()
	enabled, _ := strconv.ParseBool(common.OptionMap[OIDCProviderEnabledOption])
	issuer := strings.TrimSpace(common.OptionMap[OIDCProviderIssuerOption])
	rawClients := strings.TrimSpace(common.OptionMap[OIDCProviderClientsOption])
	privateKey := strings.TrimSpace(common.OptionMap[OIDCProviderPrivateKeyOption])
	common.OptionMapRWMutex.RUnlock()

	var clients []OIDCProviderClient
	if rawClients != "" {
		_ = common.UnmarshalJsonStr(rawClients, &clients)
	}
	return OIDCProviderSettings{
		Enabled:    enabled,
		Issuer:     issuer,
		Clients:    clients,
		PrivateKey: privateKey,
	}
}

func (s OIDCProviderSettings) HasStoredConfig() bool {
	return s.Enabled || s.Issuer != "" || len(s.Clients) > 0 || s.PrivateKey != ""
}

func (s OIDCProviderSettings) ClientsJSON() (string, error) {
	if s.Clients == nil {
		s.Clients = []OIDCProviderClient{}
	}
	data, err := common.Marshal(s.Clients)
	if err != nil {
		return "", err
	}
	return string(data), nil
}
