package model_setting

import "github.com/QuantumNous/new-api/setting/config"

// GrokSettings defines Grok model configuration.
type GrokSettings struct {
	ViolationDeductionEnabled bool     `json:"violation_deduction_enabled"`
	ViolationDeductionAmount  float64  `json:"violation_deduction_amount"`
	ViolationStatusCodes      []int    `json:"violation_status_codes"`
	ViolationErrorKeywords    []string `json:"violation_error_keywords"`
}

var defaultGrokSettings = GrokSettings{
	ViolationDeductionEnabled: true,
	ViolationDeductionAmount:  0.05,
	ViolationStatusCodes:      []int{},
	ViolationErrorKeywords:    []string{},
}

var grokSettings = defaultGrokSettings

func init() {
	config.GlobalConfig.Register("grok", &grokSettings)
}

func GetGrokSettings() *GrokSettings {
	return &grokSettings
}
