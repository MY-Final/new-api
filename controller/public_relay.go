package controller

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
)

func GetPublicRelayConfig(c *gin.Context) {
	settings := *system_setting.GetPublicRelaySettings()
	settings.Groups = settings.EffectiveGroups()
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "",
		"data":    settings,
	})
}

func UpdatePublicRelayConfig(c *gin.Context) {
	var req system_setting.PublicRelaySettings
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ApiError(c, err)
		return
	}
	if req.Enabled && req.BindUserId <= 0 {
		c.JSON(http.StatusOK, gin.H{
			"success": false,
			"message": "bind_user_id must be greater than 0 when public relay is enabled",
		})
		return
	}
	if req.MaxPromptTokens <= 0 {
		req.MaxPromptTokens = system_setting.DefaultPublicMaxPromptTokens
	}
	if req.MaxOutputTokens <= 0 {
		req.MaxOutputTokens = system_setting.DefaultPublicMaxOutputTokens
	}
	if req.IPRateLimitCount <= 0 {
		req.IPRateLimitCount = system_setting.DefaultPublicIPRateLimitCount
	}
	if req.IPRateLimitDurationMin <= 0 {
		req.IPRateLimitDurationMin = system_setting.DefaultPublicIPRateLimitDurationMin
	}
	if req.IPMaxConcurrency <= 0 {
		req.IPMaxConcurrency = system_setting.DefaultPublicIPMaxConcurrency
	}
	if req.Groups == nil {
		req.Groups = req.EffectiveGroups()
	}
	if req.AllowedModels == nil {
		req.AllowedModels = []string{}
	}
	if req.Rules == nil {
		req.Rules = []system_setting.PublicCredentialRule{}
	}

	optionMap, err := req.ToOptionMap()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if err := model.UpdateOptionsBulk(optionMap); err != nil {
		common.ApiError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "",
		"data":    system_setting.GetPublicRelaySettings(),
	})
}

func GetPublicRelayStats(c *gin.Context) {
	startTimestamp, _ := strconv.ParseInt(c.Query("start_timestamp"), 10, 64)
	endTimestamp, _ := strconv.ParseInt(c.Query("end_timestamp"), 10, 64)

	stats, err := model.GetPublicRelayStats(startTimestamp, endTimestamp)
	if err != nil {
		common.ApiError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "",
		"data":    stats,
	})
}

func GetPublicRelayGroupModels(c *gin.Context) {
	rawGroups := strings.TrimSpace(c.Query("groups"))
	if rawGroups == "" {
		c.JSON(http.StatusOK, gin.H{
			"success": true,
			"message": "",
			"data":    []string{},
		})
		return
	}

	groups := make([]string, 0)
	for g := range strings.SplitSeq(rawGroups, ",") {
		if trimmed := strings.TrimSpace(g); trimmed != "" {
			groups = append(groups, trimmed)
		}
	}

	models := service.GetGroupsEnabledModels(groups)
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "",
		"data":    models,
	})
}
