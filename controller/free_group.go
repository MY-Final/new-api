package controller

import (
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

type freeGroupUsageResponse struct {
	Enabled                   bool                          `json:"enabled"`
	Group                     string                        `json:"group"`
	DailyLimit                int64                         `json:"daily_limit"`
	Used                      int64                         `json:"used"`
	Remaining                 int64                         `json:"remaining"`
	DailyTokenLimit           int64                         `json:"daily_token_limit,omitempty"`
	TokensUsed                int64                         `json:"tokens_used,omitempty"`
	TokensRemaining           int64                         `json:"tokens_remaining,omitempty"`
	RechargeWindowDays        int                           `json:"recharge_window_days,omitempty"`
	SubscriberDailyLimit      int64                         `json:"subscriber_daily_limit,omitempty"`
	SubscriberDailyTokenLimit int64                         `json:"subscriber_daily_token_limit,omitempty"`
	RechargeTiers             []model.FreeGroupRechargeTier `json:"recharge_tiers,omitempty"`
	User                      *freeGroupUserUsageResponse   `json:"user,omitempty"`
}

type freeGroupUserUsageResponse struct {
	Limit                 int64                    `json:"limit"`
	Used                  int64                    `json:"used"`
	Remaining             int64                    `json:"remaining"`
	TokenLimit            int64                    `json:"token_limit,omitempty"`
	TokensUsed            int64                    `json:"tokens_used,omitempty"`
	TokensRemaining       int64                    `json:"tokens_remaining,omitempty"`
	Locked                bool                     `json:"locked,omitempty"`
	PaidRechargeQuota     *int64                   `json:"paid_recharge_quota,omitempty"`
	HasActiveSubscription bool                     `json:"has_active_subscription,omitempty"`
	NextTier              *model.FreeGroupNextTier `json:"next_tier,omitempty"`
}

const freeGroupScheduleMaxDays = 93

func GetFreeGroupUserUsage(c *gin.Context) {
	zone := time.FixedZone("UTC+8", 8*60*60)
	today := time.Now().In(zone).Format("2006-01-02")
	day := strings.TrimSpace(c.Query("day"))
	if day == "" {
		day = today
	}
	date, err := time.ParseInLocation("2006-01-02", day, zone)
	if err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	page := common.GetPageQuery(c)
	if page.Page < 1 || page.PageSize < 1 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	setting, err := model.LoadFreeGroupSetting()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	setting = model.ResolveFreeGroupSetting(setting, date)
	used, tokensUsed, err := model.FreeGroupDailyStats(date)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	items, total, err := model.ListFreeGroupUserUsage(day, strings.TrimSpace(c.Query("username")), page)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	hasTierRules := len(setting.RechargeTiers) > 0 || setting.SubscriberDailyLimit > 0 || setting.SubscriberDailyTokenLimit > 0
	if day == today && setting.Enabled && len(items) > 0 {
		userIDs := make([]int, len(items))
		for i := range items {
			userIDs[i] = items[i].UserID
		}
		entitlements, err := model.ResolveFreeGroupUserEntitlements(setting, userIDs, time.Now())
		if err != nil {
			common.ApiError(c, err)
			return
		}
		for i := range items {
			ent := entitlements[items[i].UserID]
			items[i].Limit = ent.EffectiveLimit
			if !ent.Locked && ent.EffectiveLimit > 0 {
				items[i].Remaining = max(ent.EffectiveLimit-items[i].Count, 0)
			}
			items[i].TokenLimit = ent.EffectiveTokenLimit
			if !ent.Locked && ent.EffectiveTokenLimit > 0 {
				items[i].TokensRemaining = max(ent.EffectiveTokenLimit-items[i].Tokens, 0)
			}
			items[i].Locked = ent.Locked
			items[i].TierMinRechargeQuota = ent.MatchedTierThreshold
			items[i].HasActiveSubscription = ent.HasActiveSubscription
			items[i].SubscriberApplied = ent.SubscriberApplied
			if len(setting.RechargeTiers) > 0 {
				paid := ent.PaidRechargeQuota
				items[i].PaidRechargeQuota = &paid
			}
		}
	}
	common.ApiSuccess(c, gin.H{
		"day": day, "today": today, "enabled": setting.Enabled, "group": setting.Group,
		"daily_limit": setting.DailyLimit, "user_limit": setting.UserLimit,
		"daily_token_limit": setting.DailyTokenLimit, "user_token_limit": setting.UserTokenLimit,
		"has_tier_rules": hasTierRules,
		"used":           used, "tokens_used": tokensUsed, "items": items, "total": total,
	})
}

func GetFreeGroupUsage(c *gin.Context) {
	setting, err := model.LoadFreeGroupSetting()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	now := time.Now()
	setting = model.ResolveFreeGroupSetting(setting, now)
	used, tokensUsed, err := model.FreeGroupDailyStats(now)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	var userUsage *freeGroupUserUsageResponse
	if userID := c.GetInt("id"); userID > 0 {
		userUsed, userTokensUsed, err := model.FreeGroupUserDailyStats(now, userID)
		if err != nil {
			common.ApiError(c, err)
			return
		}
		entitlement, err := model.ResolveFreeGroupUserEntitlement(setting, userID, now)
		if err != nil {
			common.ApiError(c, err)
			return
		}
		userLimit := entitlement.EffectiveLimit
		userRemaining := int64(0)
		if !entitlement.Locked && userLimit > 0 {
			userRemaining = max(userLimit-userUsed, 0)
		}
		userTokenLimit := entitlement.EffectiveTokenLimit
		userTokensRemaining := int64(0)
		if !entitlement.Locked && userTokenLimit > 0 {
			userTokensRemaining = max(userTokenLimit-userTokensUsed, 0)
		}
		userUsage = &freeGroupUserUsageResponse{
			Limit:                 userLimit,
			Used:                  userUsed,
			Remaining:             userRemaining,
			TokenLimit:            userTokenLimit,
			TokensUsed:            userTokensUsed,
			TokensRemaining:       userTokensRemaining,
			Locked:                entitlement.Locked,
			HasActiveSubscription: entitlement.HasActiveSubscription,
			NextTier:              entitlement.NextTier,
		}
		if len(setting.RechargeTiers) > 0 {
			paid := entitlement.PaidRechargeQuota
			userUsage.PaidRechargeQuota = &paid
		}
	}
	tokensRemaining := int64(0)
	if setting.DailyTokenLimit > 0 {
		tokensRemaining = max(setting.DailyTokenLimit-tokensUsed, 0)
	}
	common.ApiSuccess(c, freeGroupUsageResponse{
		Enabled:                   setting.Enabled,
		Group:                     setting.Group,
		DailyLimit:                setting.DailyLimit,
		Used:                      used,
		Remaining:                 max(setting.DailyLimit-used, 0),
		DailyTokenLimit:           setting.DailyTokenLimit,
		TokensUsed:                tokensUsed,
		TokensRemaining:           tokensRemaining,
		RechargeWindowDays:        setting.RechargeWindowDays,
		SubscriberDailyLimit:      setting.SubscriberDailyLimit,
		SubscriberDailyTokenLimit: setting.SubscriberDailyTokenLimit,
		RechargeTiers:             setting.RechargeTiers,
		User:                      userUsage,
	})
}

func GetFreeGroupSchedule(c *gin.Context) {
	zone := time.FixedZone("UTC+8", 8*60*60)
	now := time.Now().In(zone)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, zone)
	from, to := today, today.AddDate(0, 0, 30)
	if raw := strings.TrimSpace(c.Query("from")); raw != "" {
		parsed, err := time.ParseInLocation("2006-01-02", raw, zone)
		if err != nil {
			common.ApiErrorT(c, "Invalid parameters")
			return
		}
		from = parsed
	}
	if raw := strings.TrimSpace(c.Query("to")); raw != "" {
		parsed, err := time.ParseInLocation("2006-01-02", raw, zone)
		if err != nil {
			common.ApiErrorT(c, "Invalid parameters")
			return
		}
		to = parsed
	}
	if to.Before(from) || int(to.Sub(from).Hours()/24)+1 > freeGroupScheduleMaxDays {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	setting, err := model.LoadFreeGroupSetting()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	todaySetting := model.ResolveFreeGroupSetting(setting, now)
	tomorrowSetting := model.ResolveFreeGroupSetting(setting, now.AddDate(0, 0, 1))
	common.ApiSuccess(c, gin.H{
		"today":          today.Format("2006-01-02"),
		"tomorrow":       today.AddDate(0, 0, 1).Format("2006-01-02"),
		"enabled":        setting.Enabled,
		"default_group":  setting.Group,
		"today_group":    todaySetting.Group,
		"tomorrow_group": tomorrowSetting.Group,
		"days":           model.FreeGroupSchedule(setting, from, to),
	})
}
