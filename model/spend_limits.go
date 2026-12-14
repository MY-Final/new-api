package model

import (
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"gorm.io/gorm"
)

func (token *Token) SaveWithBudget(create bool, budget *dto.SpendWindows) error {
	if budget == nil || create && *budget == (dto.SpendWindows{}) {
		if create {
			return token.Insert()
		}
		return token.Update()
	}
	for _, value := range []int{budget.FiveHours, budget.Day, budget.Week} {
		if value < 0 || common.ValidateWalletQuota(value) != nil {
			return common.NewMessage("Invalid parameters")
		}
	}
	err := DB.Transaction(func(tx *gorm.DB) error {
		settings, err := userSettingForUpdate(tx, token.UserId)
		if err != nil {
			return err
		}
		if create {
			if err := tx.Create(token).Error; err != nil {
				return err
			}
		} else if err := token.updateWithTx(tx); err != nil {
			return err
		}
		if settings.TokenBudgets == nil {
			settings.TokenBudgets = make(map[int]dto.SpendWindows)
		}
		if *budget == (dto.SpendWindows{}) {
			delete(settings.TokenBudgets, token.Id)
		} else {
			settings.TokenBudgets[token.Id] = *budget
		}
		return saveUserSetting(tx, token.UserId, settings)
	})
	if err != nil {
		return err
	}
	return PublishUserAuthCache(token.UserId)
}

func TokenWindowUsage(userID int, ids []int, now time.Time) (map[int]dto.SpendWindows, error) {
	usage := make(map[int]dto.SpendWindows)
	if len(ids) == 0 {
		return usage, nil
	}
	var rows []struct {
		TokenID   int
		FiveHours int
		DayUsage  int
		WeekUsage int
	}
	query := consumedRequestBillingQuery(DB.Model(&RequestBilling{})).Where("user_id = ? AND token_id IN ? AND created_at > ?", userID, ids, now.Add(-7*24*time.Hour).Unix())
	err := query.Select(`token_id,
 SUM(CASE WHEN created_at > ? THEN quota - refunded_quota ELSE 0 END) AS five_hours,
 SUM(CASE WHEN created_at > ? THEN quota - refunded_quota ELSE 0 END) AS day_usage,
 SUM(quota - refunded_quota) AS week_usage`, now.Add(-5*time.Hour).Unix(), now.Add(-24*time.Hour).Unix()).Group("token_id").Scan(&rows).Error
	for _, row := range rows {
		usage[row.TokenID] = dto.SpendWindows{FiveHours: row.FiveHours, Day: row.DayUsage, Week: row.WeekUsage}
	}
	return usage, err
}

func GroupDailySpend(userID int, group string, now time.Time) (int, error) {
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	var used int
	err := consumedRequestBillingQuery(DB.Model(&RequestBilling{})).Where("user_id = ? AND created_at >= ?", userID, start.Unix()).Where(map[string]any{"group": group}).Select("COALESCE(SUM(quota - refunded_quota),0)").Scan(&used).Error
	return used, err
}
