package system_setting

import (
	"crypto/subtle"
	"net/url"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/config"
)

const (
	DefaultPublicMaxPromptTokens        = 20 * 1024 // 20K tokens
	DefaultPublicMaxOutputTokens        = 2048
	DefaultPublicIPRateLimitCount       = 60
	DefaultPublicIPRateLimitDurationMin = 1
	DefaultPublicIPMaxConcurrency       = 3
)

// PublicCredentialRule defines a custom public credential and its optional per-key overrides.
type PublicCredentialRule struct {
	Name                   string   `json:"name"`
	Key                    string   `json:"key"`
	Group                  string   `json:"group"`
	Groups                 []string `json:"groups"`
	AllowedModels          []string `json:"allowed_models"`
	MaxPromptTokens        int      `json:"max_prompt_tokens"`
	MaxOutputTokens        int      `json:"max_output_tokens"`
	IPRateLimitCount       int      `json:"ip_rate_limit_count"`
	IPRateLimitDurationMin int      `json:"ip_rate_limit_duration_min"`
	IPMaxConcurrency       int      `json:"ip_max_concurrency"`
}

// PublicRelaySettings configures anonymous/public credential access to free models.
type PublicRelaySettings struct {
	Enabled                bool                   `json:"enabled"`
	AllowEmptyKey          bool                   `json:"allow_empty_key"`
	BindUserId             int                    `json:"bind_user_id"`
	Group                  string                 `json:"group"`
	Groups                 []string               `json:"groups"`
	AllowedModels          []string               `json:"allowed_models"`
	MaxPromptTokens        int                    `json:"max_prompt_tokens"`
	MaxOutputTokens        int                    `json:"max_output_tokens"`
	IPRateLimitCount       int                    `json:"ip_rate_limit_count"`
	IPRateLimitDurationMin int                    `json:"ip_rate_limit_duration_min"`
	IPMaxConcurrency       int                    `json:"ip_max_concurrency"`
	Rules                  []PublicCredentialRule `json:"rules"`
}

// ResolvedPublicRule is the effective policy after merging rule overrides with defaults.
type ResolvedPublicRule struct {
	TokenName              string
	BindUserId             int
	Groups                 []string
	AllowedModels          map[string]bool
	MaxPromptTokens        int
	MaxOutputTokens        int
	IPRateLimitCount       int
	IPRateLimitDurationMin int
	IPMaxConcurrency       int
}

var defaultPublicRelaySettings = PublicRelaySettings{
	MaxPromptTokens:        DefaultPublicMaxPromptTokens,
	MaxOutputTokens:        DefaultPublicMaxOutputTokens,
	IPRateLimitCount:       DefaultPublicIPRateLimitCount,
	IPRateLimitDurationMin: DefaultPublicIPRateLimitDurationMin,
	IPMaxConcurrency:       DefaultPublicIPMaxConcurrency,
}

func init() {
	config.GlobalConfig.Register("public_relay", &defaultPublicRelaySettings)
}

func GetPublicRelaySettings() *PublicRelaySettings {
	return &defaultPublicRelaySettings
}

// MatchPublicCredential checks whether rawKey matches a configured public credential
// (including URL-unescaped form for non-ASCII keys).
func (s *PublicRelaySettings) MatchPublicCredential(rawKey string) (ResolvedPublicRule, bool) {
	if s == nil || !s.Enabled || s.BindUserId <= 0 {
		return ResolvedPublicRule{}, false
	}

	trimmed := strings.TrimSpace(rawKey)
	if trimmed == "" {
		if s.AllowEmptyKey {
			return s.resolveRule(PublicCredentialRule{}), true
		}
		return ResolvedPublicRule{}, false
	}

	candidates := []string{trimmed}
	if unescaped, err := url.QueryUnescape(trimmed); err == nil && unescaped != "" && unescaped != trimmed {
		candidates = append(candidates, strings.TrimSpace(unescaped))
	}

	for _, rule := range s.Rules {
		ruleKey := strings.TrimSpace(rule.Key)
		if ruleKey == "" {
			continue
		}
		for _, candidate := range candidates {
			if subtle.ConstantTimeCompare([]byte(candidate), []byte(ruleKey)) == 1 {
				return s.resolveRule(rule), true
			}
		}
	}

	return ResolvedPublicRule{}, false
}

func (s *PublicRelaySettings) resolveRule(rule PublicCredentialRule) ResolvedPublicRule {
	groups := normalizeGroups(rule.Groups, rule.Group)
	if len(groups) == 0 {
		groups = normalizeGroups(s.Groups, s.Group)
	}

	modelsSlice := rule.AllowedModels
	if len(modelsSlice) == 0 {
		modelsSlice = s.AllowedModels
	}
	allowedModels := make(map[string]bool, len(modelsSlice))
	for _, m := range modelsSlice {
		if trimmed := strings.TrimSpace(m); trimmed != "" {
			allowedModels[trimmed] = true
		}
	}

	tokenName := "public"
	if name := strings.TrimSpace(rule.Name); name != "" {
		tokenName = "public:" + name
	}

	return ResolvedPublicRule{
		TokenName:              tokenName,
		BindUserId:             s.BindUserId,
		Groups:                 groups,
		AllowedModels:          allowedModels,
		MaxPromptTokens:        firstPositive(rule.MaxPromptTokens, s.MaxPromptTokens, DefaultPublicMaxPromptTokens),
		MaxOutputTokens:        firstPositive(rule.MaxOutputTokens, s.MaxOutputTokens, DefaultPublicMaxOutputTokens),
		IPRateLimitCount:       firstPositive(rule.IPRateLimitCount, s.IPRateLimitCount, DefaultPublicIPRateLimitCount),
		IPRateLimitDurationMin: firstPositive(rule.IPRateLimitDurationMin, s.IPRateLimitDurationMin, DefaultPublicIPRateLimitDurationMin),
		IPMaxConcurrency:       firstPositive(rule.IPMaxConcurrency, s.IPMaxConcurrency, DefaultPublicIPMaxConcurrency),
	}
}

func normalizeGroups(groups []string, legacyGroup string) []string {
	seen := make(map[string]struct{}, len(groups)+1)
	result := make([]string, 0, len(groups)+1)
	for _, g := range groups {
		trimmed := strings.TrimSpace(g)
		if trimmed == "" || trimmed == "auto" {
			continue
		}
		if _, ok := seen[trimmed]; !ok {
			seen[trimmed] = struct{}{}
			result = append(result, trimmed)
		}
	}
	if len(result) == 0 {
		if trimmed := strings.TrimSpace(legacyGroup); trimmed != "" && trimmed != "auto" {
			result = append(result, trimmed)
		}
	}
	return result
}

// EffectiveGroups returns the normalized default groups (with legacy Group fallback).
func (s *PublicRelaySettings) EffectiveGroups() []string {
	if s == nil {
		return []string{}
	}
	return normalizeGroups(s.Groups, s.Group)
}

// ToOptionMap serializes PublicRelaySettings into option key/value strings for UpdateOptionsBulk.
func (s *PublicRelaySettings) ToOptionMap() (map[string]string, error) {
	groups := normalizeGroups(s.Groups, s.Group)
	groupsJSON, err := common.Marshal(groups)
	if err != nil {
		return nil, err
	}
	legacyGroup := ""
	if len(groups) > 0 {
		legacyGroup = groups[0]
	}
	allowedModelsJSON, err := common.Marshal(s.AllowedModels)
	if err != nil {
		return nil, err
	}
	rulesJSON, err := common.Marshal(s.Rules)
	if err != nil {
		return nil, err
	}
	return map[string]string{
		"public_relay.enabled":                    strconv.FormatBool(s.Enabled),
		"public_relay.allow_empty_key":            strconv.FormatBool(s.AllowEmptyKey),
		"public_relay.bind_user_id":               strconv.Itoa(s.BindUserId),
		"public_relay.group":                      legacyGroup,
		"public_relay.groups":                     string(groupsJSON),
		"public_relay.allowed_models":             string(allowedModelsJSON),
		"public_relay.max_prompt_tokens":          strconv.Itoa(s.MaxPromptTokens),
		"public_relay.max_output_tokens":          strconv.Itoa(s.MaxOutputTokens),
		"public_relay.ip_rate_limit_count":        strconv.Itoa(s.IPRateLimitCount),
		"public_relay.ip_rate_limit_duration_min": strconv.Itoa(s.IPRateLimitDurationMin),
		"public_relay.ip_max_concurrency":         strconv.Itoa(s.IPMaxConcurrency),
		"public_relay.rules":                      string(rulesJSON),
	}, nil
}

func firstPositive(values ...int) int {
	for _, v := range values {
		if v > 0 {
			return v
		}
	}
	return 0
}
