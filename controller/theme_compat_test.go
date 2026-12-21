package controller

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/console_setting"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestUpdateOptionRejectsRetiredFrontendTheme(t *testing.T) {
	response := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(response)
	context.Request = httptest.NewRequest(
		http.MethodPut,
		"/api/option/",
		strings.NewReader(`{"key":"theme.frontend","value":"classic"}`),
	)

	UpdateOption(context)

	assert.Equal(t, http.StatusOK, response.Code)
	assert.JSONEq(t, `{"success":false,"message":"The Classic frontend has been removed. The theme can only be set to default","message_key":"The Classic frontend has been removed. The theme can only be set to default"}`, response.Body.String())
}

func TestGetStatusAdvertisesDefaultDashboard(t *testing.T) {
	previousMap := common.OptionMap
	common.OptionMap = map[string]string{}
	t.Cleanup(func() { common.OptionMap = previousMap })
	response := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(response)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/status", nil)

	GetStatus(context)

	var payload struct {
		Success bool           `json:"success"`
		Data    map[string]any `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &payload))
	assert.True(t, payload.Success)
	assert.Equal(t, "default", payload.Data["theme"])
}

func TestConsoleModulesAreIndependentlyConfigurable(t *testing.T) {
	settings := console_setting.GetConsoleSetting()
	saved := *settings
	t.Cleanup(func() { *settings = saved })
	modules := []string{
		"quick_connect_enabled", "quick_actions_enabled", "setup_guide_enabled",
		"usage_summary_enabled", "spending_overview_enabled", "free_quota_panel_enabled", "service_activity_enabled",
	}
	for _, disabled := range modules {
		*settings = saved
		require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{"console_setting." + disabled: "false"}))
		response := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(response)
		context.Request = httptest.NewRequest(http.MethodGet, "/api/status", nil)
		GetStatus(context)
		var payload struct {
			Data map[string]any `json:"data"`
		}
		require.NoError(t, common.Unmarshal(response.Body.Bytes(), &payload))
		for _, module := range modules {
			assert.Equal(t, module != disabled, payload.Data[module], "module %s when disabling %s", module, disabled)
		}
	}
}

func TestAPIBaseURLsAreValidatedAndExposedByStatus(t *testing.T) {
	valid := `[{"name":"默认","url":"https://kuncode.120403.xyz"},{"name":"直连","url":"https://wcnmb.fun"}]`
	require.NoError(t, system_setting.ValidateAPIBaseURLs(valid))
	require.NoError(t, system_setting.ValidateAPIBaseURLs("https://legacy.example.com\nhttps://legacy-two.example.com"))
	for _, invalid := range []string{
		"javascript:alert(1)",
		"https://user:password@example.com",
		"https://example.com?token=secret",
		"https://example.com#fragment",
		`[{"name":"Broken"`,
		`[{"name":"","url":""}]`,
		`[{"name":"` + strings.Repeat("长", 51) + `","url":"https://example.com"}]`,
	} {
		assert.Error(t, system_setting.ValidateAPIBaseURLs(invalid), invalid)
	}
	invalidResponse := httptest.NewRecorder()
	invalidContext, _ := gin.CreateTestContext(invalidResponse)
	invalidContext.Request = httptest.NewRequest(
		http.MethodPut,
		"/api/option/",
		strings.NewReader(`{"key":"ApiBaseURLs","value":"javascript:alert(1)"}`),
	)
	UpdateOption(invalidContext)
	var invalidPayload struct {
		Success bool `json:"success"`
	}
	require.NoError(t, common.Unmarshal(invalidResponse.Body.Bytes(), &invalidPayload))
	assert.False(t, invalidPayload.Success)

	previousMap := common.OptionMap
	common.OptionMap = map[string]string{system_setting.APIBaseURLsOptionKey: valid}
	t.Cleanup(func() { common.OptionMap = previousMap })
	response := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(response)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/status", nil)

	GetStatus(context)

	var payload struct {
		Success bool `json:"success"`
		Data    struct {
			APIBaseURLs      []string                         `json:"api_base_urls"`
			APIBaseEndpoints []system_setting.APIBaseEndpoint `json:"api_base_endpoints"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &payload))
	require.True(t, payload.Success)
	assert.Equal(t, []string{"https://kuncode.120403.xyz", "https://wcnmb.fun"}, payload.Data.APIBaseURLs)
	assert.Equal(t, []system_setting.APIBaseEndpoint{
		{Name: "默认", URL: "https://kuncode.120403.xyz"},
		{Name: "直连", URL: "https://wcnmb.fun"},
	}, payload.Data.APIBaseEndpoints)
}
