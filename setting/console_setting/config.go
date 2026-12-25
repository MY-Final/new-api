package console_setting

import "github.com/QuantumNous/new-api/setting/config"

type ConsoleSetting struct {
	ApiInfo                   string `json:"api_info"`                    // 控制台 API 信息 (JSON 数组字符串)
	UptimeKumaGroups          string `json:"uptime_kuma_groups"`          // Uptime Kuma 分组配置 (JSON 数组字符串)
	Announcements             string `json:"announcements"`               // 系统公告 (JSON 数组字符串)
	FAQ                       string `json:"faq"`                         // 常见问题 (JSON 数组字符串)
	ApiInfoEnabled            bool   `json:"api_info_enabled"`            // 是否启用 API 信息面板
	UptimeKumaEnabled         bool   `json:"uptime_kuma_enabled"`         // 是否启用 Uptime Kuma 面板
	AnnouncementsEnabled      bool   `json:"announcements_enabled"`       // 是否启用系统公告面板
	AnnouncementsPreviewCount int    `json:"announcements_preview_count"` // 概览页默认展示公告数量
	FAQEnabled                bool   `json:"faq_enabled"`                 // 是否启用常见问答面板
	QuickConnectEnabled       bool   `json:"quick_connect_enabled"`
	QuickActionsEnabled       bool   `json:"quick_actions_enabled"`
	SetupGuideEnabled         bool   `json:"setup_guide_enabled"`
	UsageSummaryEnabled       bool   `json:"usage_summary_enabled"`
	SpendingOverviewEnabled   bool   `json:"spending_overview_enabled"`
	FreeQuotaPanelEnabled     bool   `json:"free_quota_panel_enabled"`
	ServiceActivityEnabled    bool   `json:"service_activity_enabled"`
}

// 默认配置
var defaultConsoleSetting = ConsoleSetting{
	ApiInfo:                   "",
	UptimeKumaGroups:          "",
	Announcements:             "",
	FAQ:                       "",
	ApiInfoEnabled:            true,
	UptimeKumaEnabled:         true,
	AnnouncementsEnabled:      true,
	AnnouncementsPreviewCount: 3,
	FAQEnabled:                true,
	QuickConnectEnabled:       true,
	QuickActionsEnabled:       true,
	SetupGuideEnabled:         true,
	UsageSummaryEnabled:       true,
	SpendingOverviewEnabled:   true,
	FreeQuotaPanelEnabled:     true,
	ServiceActivityEnabled:    true,
}

// 全局实例
var consoleSetting = defaultConsoleSetting

func init() {
	// 注册到全局配置管理器，键名为 console_setting
	config.GlobalConfig.Register("console_setting", &consoleSetting)
}

// GetConsoleSetting 获取 ConsoleSetting 配置实例
func GetConsoleSetting() *ConsoleSetting {
	return &consoleSetting
}
