package controller

import (
	"fmt"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/console_setting"
	"github.com/gin-gonic/gin"
)

func UserAnnouncements(c *gin.Context) {
	items, err := model.UserAnnouncements(c.GetInt("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, items)
}

func ReadAnnouncements(c *gin.Context) {
	var input struct {
		Keys []string `json:"keys"`
	}
	if common.DecodeJson(c.Request.Body, &input) != nil || len(input.Keys) == 0 || len(input.Keys) > 100 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	if err := model.MarkAnnouncementsRead(c.GetInt("id"), input.Keys); err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, nil)
}

func AnnouncementReaders(c *gin.Context) {
	page := common.GetPageQuery(c)
	for _, item := range console_setting.GetAnnouncements() {
		if fmt.Sprint(item["id"]) != c.Query("id") || !console_setting.ValidAudience(item) {
			continue
		}
		rounds, _, _ := console_setting.AnnouncementRounds(item, common.GetTimestamp())
		key := rounds[0].Key
		if at := c.Query("at"); at != "" {
			key = ""
			for _, round := range rounds {
				if fmt.Sprint(round.At) == at {
					key = round.Key
					break
				}
			}
			if key == "" {
				break
			}
		}
		items, read, total, err := model.AnnouncementRoundReaders(item, key, page.GetStartIdx(), page.GetPageSize(), c.Query("filter"))
		if err != nil {
			common.ApiError(c, err)
			return
		}
		common.ApiSuccess(c, gin.H{"items": items, "read": read, "total": total, "rounds": rounds})
		return
	}
	common.ApiErrorT(c, "Invalid parameters")
}
