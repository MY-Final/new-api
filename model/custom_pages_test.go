package model

import (
	"fmt"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestParseCustomPagesNormalizesEntries(t *testing.T) {
	pages, err := ParseCustomPages(
		`[{"name":" 服务状态 ","url":" https://status.example.com ","adminOnly":true,"highlight":true}]`,
	)
	require.NoError(t, err)
	require.Len(t, pages, 1)
	assert.Equal(t, "服务状态", pages[0].Name)
	assert.Equal(t, "https://status.example.com", pages[0].URL)
	assert.True(t, pages[0].AdminOnly)
	assert.True(t, pages[0].Highlight)

	empty, err := ParseCustomPages("   ")
	require.NoError(t, err)
	assert.Empty(t, empty)
}

func TestParseCustomPagesRejectsInvalidEntries(t *testing.T) {
	cases := []struct {
		name  string
		value string
	}{
		{"object instead of array", `{"name":"status","url":"https://status.example.com"}`},
		{"blank name", `[{"name":"   ","url":"https://status.example.com"}]`},
		{"name with line break", `[{"name":"status\npage","url":"https://status.example.com"}]`},
		{"missing url", `[{"name":"status"}]`},
		{"javascript scheme", `[{"name":"status","url":"javascript:alert(1)"}]`},
		{"data scheme", `[{"name":"status","url":"data:text/html,hi"}]`},
		{"relative url", `[{"name":"status","url":"/internal/status"}]`},
		{"host without scheme", `[{"name":"status","url":"status.example.com"}]`},
		{
			"duplicate name",
			`[{"name":"status","url":"https://a.example.com"},{"name":" status ","url":"https://b.example.com"}]`,
		},
		{"unsupported highlight color", `[{"name":"status","url":"https://status.example.com","highlightColor":"url(https://evil.example)"}]`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseCustomPages(tc.value)
			require.Error(t, err)
		})
	}
}

func TestParseCustomPagesPreservesExpandedHighlightColors(t *testing.T) {
	for _, color := range []string{"", "blue", "green", "purple", "orange", "red", "cyan", "teal", "emerald", "lime", "pink", "rose", "indigo", "slate", "sunset", "ocean", "aurora", "rainbow"} {
		t.Run(color, func(t *testing.T) {
			encoded, err := common.Marshal([]CustomPage{{Name: "Status", URL: "https://status.example.com", Highlight: true, HighlightColor: color}})
			require.NoError(t, err)
			require.NoError(t, ValidateCustomPagesOption(string(encoded)))
			pages, err := ParseCustomPages(string(encoded))
			require.NoError(t, err)
			require.Len(t, pages, 1)
			assert.Equal(t, color, pages[0].HighlightColor)
		})
	}
}

func TestValidateOptionValueGuardsCustomPages(t *testing.T) {
	require.NoError(t, validateOptionValue(CustomPagesOptionKey, `[]`))
	require.NoError(t, validateOptionValue(CustomPagesOptionKey, ""))
	require.Error(t, validateOptionValue(
		CustomPagesOptionKey,
		`[{"name":"status","url":"javascript:alert(1)"}]`,
	))
}

func TestGetCustomPagesForRoleHidesAdminOnlyPages(t *testing.T) {
	raw := `[{"name":"Public status","url":"https://status.example.com"},` +
		`{"name":"Admin monitoring","url":"https://monitoring.example.com","adminOnly":true}]`

	common.OptionMapRWMutex.Lock()
	if common.OptionMap == nil {
		common.OptionMap = map[string]string{}
	}
	previous, hadPrevious := common.OptionMap[CustomPagesOptionKey]
	common.OptionMap[CustomPagesOptionKey] = raw
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		defer common.OptionMapRWMutex.Unlock()
		if hadPrevious {
			common.OptionMap[CustomPagesOptionKey] = previous
			return
		}
		delete(common.OptionMap, CustomPagesOptionKey)
	})

	userPages, err := GetCustomPagesForRole(common.RoleCommonUser)
	require.NoError(t, err)
	require.Len(t, userPages, 1)
	assert.Equal(t, "Public status", userPages[0].Name)

	adminPages, err := GetCustomPagesForRole(common.RoleAdminUser)
	require.NoError(t, err)
	require.Len(t, adminPages, 2)
	assert.Equal(t, "Admin monitoring", adminPages[1].Name)
}

func TestTransformLegacyChannelDetectionSeedsCustomPages(t *testing.T) {
	value, err := transformLegacyChannelDetection(" https://relaypulse.example.com ")
	require.NoError(t, err)

	pages, err := ParseCustomPages(value)
	require.NoError(t, err)
	require.Len(t, pages, 1)
	assert.Equal(t, "Channel Detection", pages[0].Name)
	assert.Equal(t, "https://relaypulse.example.com", pages[0].URL)
	assert.False(t, pages[0].AdminOnly)

	_, err = transformLegacyChannelDetection("relaypulse.example.com")
	require.Error(t, err)
}

func TestMigrateLegacyCustomPagesWritesOptionAndDropsLegacyKey(t *testing.T) {
	db := useFrontendOptionMigrationDB(t)
	require.NoError(t, db.Create(&Option{
		Key:   LegacyChannelDetectionOptionKey,
		Value: "https://relaypulse.example.com",
	}).Error)

	require.NoError(t, MigrateLegacyCustomPages())

	pages, err := ParseCustomPages(requireOptionValue(t, db, CustomPagesOptionKey))
	require.NoError(t, err)
	require.Len(t, pages, 1)
	assert.Equal(t, "Channel Detection", pages[0].Name)
	assert.Equal(t, "https://relaypulse.example.com", pages[0].URL)
	requireOptionMissing(t, db, LegacyChannelDetectionOptionKey)

	// Idempotent: a second startup must not touch the stored configuration.
	before, err := AllOption()
	require.NoError(t, err)
	require.NoError(t, MigrateLegacyCustomPages())
	after, err := AllOption()
	require.NoError(t, err)
	assert.ElementsMatch(t, before, after)
}

func TestMigrateLegacyCustomPagesKeepsConfiguredPages(t *testing.T) {
	db := useFrontendOptionMigrationDB(t)
	configured := `[{"name":"Status","url":"https://status.example.com","adminOnly":false}]`
	require.NoError(t, db.Create([]Option{
		{Key: CustomPagesOptionKey, Value: configured},
		{Key: LegacyChannelDetectionOptionKey, Value: "https://relaypulse.example.com"},
	}).Error)

	require.NoError(t, MigrateLegacyCustomPages())

	assert.Equal(t, configured, requireOptionValue(t, db, CustomPagesOptionKey))
	requireOptionMissing(t, db, LegacyChannelDetectionOptionKey)
}

func TestMigrateLegacyCustomPagesKeepsInvalidLegacyValue(t *testing.T) {
	db := useFrontendOptionMigrationDB(t)
	require.NoError(t, db.Create(&Option{
		Key:   LegacyChannelDetectionOptionKey,
		Value: "not-a-url",
	}).Error)

	require.NoError(t, MigrateLegacyCustomPages())

	requireOptionMissing(t, db, CustomPagesOptionKey)
	assert.Equal(t, "not-a-url", requireOptionValue(t, db, LegacyChannelDetectionOptionKey))
}

// withOptionMap swaps the process-wide option map for the test and restores it.
func withOptionMap(t *testing.T, values map[string]string) {
	t.Helper()
	common.OptionMapRWMutex.Lock()
	previous := common.OptionMap
	common.OptionMap = values
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = previous
		common.OptionMapRWMutex.Unlock()
	})
}

func TestSeedShopCustomPageSeedsEffectiveValueOnce(t *testing.T) {
	db := useFrontendOptionMigrationDB(t)
	shopURL := "https://pay.example.com/shop/abc"
	require.NoError(t, db.Create(&Option{Key: LegacyShopOptionKey, Value: shopURL}).Error)
	// The effective value comes from the option map, which also carries the
	// code-level default during a real startup.
	withOptionMap(t, map[string]string{LegacyShopOptionKey: shopURL})

	require.NoError(t, SeedShopCustomPage())

	pages, err := ParseCustomPages(requireOptionValue(t, db, CustomPagesOptionKey))
	require.NoError(t, err)
	require.Len(t, pages, 1)
	assert.Equal(t, "Shop", pages[0].Name)
	assert.Equal(t, shopURL, pages[0].URL)
	assert.False(t, pages[0].AdminOnly)
	assert.True(t, pages[0].Highlight, "the shop entry keeps its sidebar highlight")
	requireOptionMissing(t, db, LegacyShopOptionKey)
	assert.Equal(t, "true", requireOptionValue(t, db, shopPageMigrationMarkerKey))

	common.OptionMapRWMutex.RLock()
	_, stillLoaded := common.OptionMap[LegacyShopOptionKey]
	common.OptionMapRWMutex.RUnlock()
	assert.False(t, stillLoaded, "the retired option is dropped from memory")

	// The marker makes it one-time: an administrator removing the entry must not
	// see it resurrected on the next startup.
	require.NoError(t, UpdateOption(CustomPagesOptionKey, "[]"))
	require.NoError(t, SeedShopCustomPage())

	pages, err = ParseCustomPages(requireOptionValue(t, db, CustomPagesOptionKey))
	require.NoError(t, err)
	assert.Empty(t, pages)
}

func TestSeedShopCustomPageKeepsAnExistingEntry(t *testing.T) {
	db := useFrontendOptionMigrationDB(t)
	shopURL := "https://pay.example.com/shop/abc"
	configured := `[{"name":"Shop","url":"` + shopURL + `","adminOnly":false,"highlight":true}]`
	require.NoError(t, db.Create([]Option{
		{Key: CustomPagesOptionKey, Value: configured},
		{Key: LegacyShopOptionKey, Value: shopURL},
	}).Error)
	withOptionMap(t, map[string]string{
		LegacyShopOptionKey:  shopURL,
		CustomPagesOptionKey: configured,
	})

	require.NoError(t, SeedShopCustomPage())

	assert.Equal(t, configured, requireOptionValue(t, db, CustomPagesOptionKey))
	requireOptionMissing(t, db, LegacyShopOptionKey)
}

func TestSeedShopCustomPageSkipsWhenNothingConfigured(t *testing.T) {
	db := useFrontendOptionMigrationDB(t)
	withOptionMap(t, map[string]string{})

	require.NoError(t, SeedShopCustomPage())

	requireOptionMissing(t, db, CustomPagesOptionKey)
	assert.Equal(t, "true", requireOptionValue(t, db, shopPageMigrationMarkerKey))
}

func TestParseCustomPagesValidatesIconsLimitsAndHexColors(t *testing.T) {
	for _, tc := range []struct{ name, raw, wantError string }{
		{"URL with credentials", `[{"name":"Bad","url":"https://user:pass@example.com"}]`, "URL cannot include credentials"},
		{"URL with username only", `[{"name":"Bad","url":"https://user@example.com"}]`, "URL cannot include credentials"},
		{"duplicate URL", `[{"name":"A","url":"https://example.com"},{"name":"B","url":"https://EXAMPLE.com"}]`, "URL is used more than once"},
		{"unsupported icon", `[{"name":"A","url":"https://example.com","icon":"evil"}]`, "unsupported icon"},
		{"short hex color", `[{"name":"A","url":"https://example.com","highlightColor":"#12345"}]`, "unsupported highlight color"},
		{"invalid hex color", `[{"name":"A","url":"https://example.com","highlightColor":"#GGGGGG"}]`, "unsupported highlight color"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseCustomPages(tc.raw)
			require.ErrorContains(t, err, tc.wantError)
		})
	}

	pages, err := ParseCustomPages(`[{"name":"Hex","url":"https://example.com","highlight":true,"highlightColor":"#A1B2C3","icon":"globe"}]`)
	require.NoError(t, err)
	require.Len(t, pages, 1)
	assert.Equal(t, "#a1b2c3", pages[0].HighlightColor)
	assert.Equal(t, "globe", pages[0].Icon)

	tooMany := make([]CustomPage, maxCustomPages+1)
	for i := range tooMany {
		tooMany[i] = CustomPage{Name: fmt.Sprintf("Page %d", i), URL: fmt.Sprintf("https://example.com/%d", i)}
	}
	raw, err := common.Marshal(tooMany)
	require.NoError(t, err)
	_, err = ParseCustomPages(string(raw))
	require.ErrorContains(t, err, "at most 50 custom pages")
}
