package controller

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func GetGroups(c *gin.Context) {
	userGroup := c.DefaultQuery("user_group", "default")
	groupNames := make([]string, 0)
	defaults := ratio_setting.GetGroupRatioCopy()
	for groupName := range defaults {
		groupNames = append(groupNames, groupName)
		defaults[groupName] = service.GetUserGroupRatio(userGroup, groupName)
	}
	c.JSON(http.StatusOK, gin.H{
		"success":             true,
		"message":             "",
		"data":                groupNames,
		"default_group_rates": defaults,
	})
}

func GetUserGroups(c *gin.Context) {
	userGroup := ""
	// /api/user/groups is public, so anonymous requests have no user id and use the public groups
	userId := c.GetInt("id")
	if userId > 0 {
		userGroup, _ = model.GetUserGroup(userId, false)
	}
	settings, _ := common.GetContextKeyType[dto.UserSetting](c, constant.ContextKeyUserSetting)
	common.ApiSuccess(c, usableGroupsForUser(userGroup, userId, settings))
}

func usableGroupsForUser(userGroup string, userId int, settings dto.UserSetting) map[string]map[string]any {
	usableGroups := make(map[string]map[string]any)
	userUsableGroups := service.GetUserUsableGroupsForUser(userGroup, userId)
	for groupName := range ratio_setting.GetGroupRatioCopy() {
		// UserUsableGroups contains the groups that the user can use
		if desc, ok := userUsableGroups[groupName]; ok {
			base := service.GetUserGroupRatio(userGroup, groupName)
			usableGroups[groupName] = map[string]any{
				"ratio": base,
				"desc":  desc,
			}
			if rate, ok := settings.GroupRates[groupName]; userId > 0 && ok {
				usableGroups[groupName]["ratio"] = rate
				usableGroups[groupName]["original_ratio"] = base
			}
		}
	}
	if _, ok := userUsableGroups["auto"]; ok {
		usableGroups["auto"] = map[string]any{
			"ratio": "auto",
			"desc":  setting.GetUsableGroupDescription("auto"),
		}
	}
	return usableGroups
}

func GroupUsers(c *gin.Context) {
	group := c.Query("group")
	if !ratio_setting.ContainsGroupRatio(group) {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	page := common.GetPageQuery(c)
	query := model.DB.Model(&model.User{}).Select("id", "username", "setting")
	if search := strings.TrimSpace(c.Query("keyword")); search != "" {
		id, _ := strconv.Atoi(search)
		query = query.Where("id = ? OR username LIKE ?", id, "%"+search+"%")
	}
	var users []model.User
	items := []gin.H{}
	var count int64
	if c.Query("overrides") == "true" {
		err := query.Where("setting LIKE ? OR setting LIKE ?", `%"group_limits"%`, `%"group_rates"%`).FindInBatches(&users, 500, func(tx *gorm.DB, batch int) error {
			for _, user := range users {
				settings := user.GetSetting()
				_, priced := settings.GroupRates[group]
				_, limited := settings.GroupLimits[group]
				if !priced && !limited {
					continue
				}
				count++
				if count > int64(page.GetStartIdx()) && len(items) < page.GetPageSize() {
					items = append(items, groupUserRow(user, group, settings))
				}
			}
			return nil
		}).Error
		if err != nil {
			common.ApiError(c, err)
			return
		}
	} else {
		if err := query.Session(&gorm.Session{}).Count(&count).Error; err != nil {
			common.ApiError(c, err)
			return
		}
		if err := query.Order("id").Offset(page.GetStartIdx()).Limit(page.GetPageSize()).Find(&users).Error; err != nil {
			common.ApiError(c, err)
			return
		}
		for _, user := range users {
			items = append(items, groupUserRow(user, group, user.GetSetting()))
		}
	}
	var channels []string
	ids := model.DB.Model(&model.Ability{}).Select("channel_id").Where(map[string]any{"group": group, "enabled": true})
	if err := model.DB.Model(&model.Channel{}).Where("id IN (?)", ids).Order("id").Pluck("name", &channels).Error; err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, gin.H{"items": items, "total": count, "channels": channels, "models": model.GetGroupEnabledModels(group)})
}

func groupUserRow(user model.User, group string, settings dto.UserSetting) gin.H {
	return gin.H{"id": user.Id, "username": user.Username, "rate": settings.GroupRates[group], "limits": settings.GroupLimits[group]}
}

func SaveGroupUser(c *gin.Context) {
	var input struct {
		ID     int             `json:"id"`
		Group  string          `json:"group"`
		Rate   *float64        `json:"rate"`
		Limits *dto.GroupLimit `json:"limits"`
	}
	if err := common.DecodeJson(c.Request.Body, &input); err != nil || input.ID <= 0 || input.Limits == nil || input.Group == "auto" || !ratio_setting.ContainsGroupRatio(input.Group) {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	saveUserGroupPolicy(c, input.ID, map[string]*float64{input.Group: input.Rate}, map[string]dto.GroupLimit{input.Group: *input.Limits},
		map[string]any{"group": input.Group, "rate": input.Rate, "limits": input.Limits})
}

func UpdateUserGroupPolicy(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	var input struct {
		Rates  map[string]*float64       `json:"group_rates"`
		Limits map[string]dto.GroupLimit `json:"group_limits"`
	}
	if err != nil || id <= 0 || common.DecodeJson(c.Request.Body, &input) != nil || (len(input.Rates) == 0 && len(input.Limits) == 0) {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	user, err := model.GetUserById(id, false)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if !canManageTargetRole(c.GetInt("role"), user.Role) {
		common.ApiErrorT(c, "No permission to update users of same or higher permission level")
		return
	}
	saveUserGroupPolicy(c, id, input.Rates, input.Limits, map[string]any{"group_rates": input.Rates, "group_limits": input.Limits})
}

func saveUserGroupPolicy(c *gin.Context, id int, rates map[string]*float64, limits map[string]dto.GroupLimit, audit map[string]any) {
	err := model.DB.Transaction(func(tx *gorm.DB) error {
		return model.UpdateUserGroupPolicyWithTx(tx, id, rates, limits)
	})
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if err := model.PublishUserAuthCache(id); err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAuditFor(c, id, "user.update", audit)
	common.ApiSuccess(c, nil)
}
