package system_setting

import (
	"net/url"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestMatchPublicCredential(t *testing.T) {
	settings := &PublicRelaySettings{
		Enabled:         true,
		AllowEmptyKey:   false,
		BindUserId:      42,
		Group:           "public-free",
		AllowedModels:   []string{"gpt-4o-mini", "deepseek-chat"},
		MaxPromptTokens: DefaultPublicMaxPromptTokens,
		Rules: []PublicCredentialRule{
			{
				Key: "我要QQㄋㄟㄋㄟ好喝到咩噗茶",
			},
			{
				Key:             "哎呦，你干嘛",
				Groups:          []string{"public-vip", "public-free"},
				AllowedModels:   []string{"claude-3-haiku"},
				MaxPromptTokens: 10240,
				MaxOutputTokens: 1024,
			},
			{
				Key: "sk-custom-with-dashes",
			},
		},
	}

	t.Run("disabled rejects all keys", func(t *testing.T) {
		disabled := *settings
		disabled.Enabled = false
		_, ok := disabled.MatchPublicCredential("我要QQㄋㄟㄋㄟ好喝到咩噗茶")
		assert.False(t, ok)
	})

	t.Run("matches custom unicode key and applies 20K default", func(t *testing.T) {
		rule, ok := settings.MatchPublicCredential("我要QQㄋㄟㄋㄟ好喝到咩噗茶")
		require.True(t, ok)
		assert.Equal(t, 42, rule.BindUserId)
		assert.Equal(t, []string{"public-free"}, rule.Groups)
		assert.Equal(t, 20*1024, rule.MaxPromptTokens)
		assert.Equal(t, DefaultPublicMaxOutputTokens, rule.MaxOutputTokens)
		assert.True(t, rule.AllowedModels["gpt-4o-mini"])
		assert.True(t, rule.AllowedModels["deepseek-chat"])
	})

	t.Run("matches URL-escaped unicode key", func(t *testing.T) {
		escaped := url.QueryEscape("哎呦，你干嘛")
		rule, ok := settings.MatchPublicCredential(escaped)
		require.True(t, ok)
		assert.Equal(t, []string{"public-vip", "public-free"}, rule.Groups)
		assert.Equal(t, 10240, rule.MaxPromptTokens)
		assert.Equal(t, 1024, rule.MaxOutputTokens)
		assert.True(t, rule.AllowedModels["claude-3-haiku"])
		assert.False(t, rule.AllowedModels["gpt-4o-mini"])
	})

	t.Run("matches key containing sk- prefix and dashes intact", func(t *testing.T) {
		rule, ok := settings.MatchPublicCredential("sk-custom-with-dashes")
		require.True(t, ok)
		assert.Equal(t, []string{"public-free"}, rule.Groups)
	})

	t.Run("rejects unknown or empty key when AllowEmptyKey is false", func(t *testing.T) {
		_, ok := settings.MatchPublicCredential("")
		assert.False(t, ok)
		_, ok = settings.MatchPublicCredential("unknown-key")
		assert.False(t, ok)
	})

	t.Run("allows empty key when AllowEmptyKey is true", func(t *testing.T) {
		allowEmpty := *settings
		allowEmpty.AllowEmptyKey = true
		rule, ok := allowEmpty.MatchPublicCredential("   ")
		require.True(t, ok)
		assert.Equal(t, []string{"public-free"}, rule.Groups)
		assert.Equal(t, 20*1024, rule.MaxPromptTokens)
	})
}
