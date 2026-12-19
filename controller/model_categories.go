package controller

import (
	"errors"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
)

func GetModelCategories(c *gin.Context) {
	config, err := model.LoadModelCategories(c.Request.Context())
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
		return
	}
	common.ApiSuccess(c, config)
}

func UpdateModelCategories(c *gin.Context) {
	var config model.ModelCategoryConfig
	if err := common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20), &config); err != nil || !config.Valid() {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	saved, err := model.SaveModelCategories(c.Request.Context(), config)
	if errors.Is(err, model.ErrCategoryConflict) {
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Conflict"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
		return
	}
	common.ApiSuccess(c, saved)
}

func GetTokenGroupCategories(c *gin.Context) {
	userGroup, err := getTokenRequestUserGroup(c)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
		return
	}
	var groups []string
	for group := range service.GetUserUsableGroupsForUser(userGroup, c.GetInt("id")) {
		if group != "" && group != "auto" && ratio_setting.ContainsGroupRatio(group) {
			groups = append(groups, group)
		}
	}
	config, err := model.LoadModelCategories(c.Request.Context())
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
		return
	}
	result, err := config.ForGroups(c.Request.Context(), groups)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
		return
	}
	common.ApiSuccess(c, result)
}
