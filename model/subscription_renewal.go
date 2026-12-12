package model

import (
	"errors"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var ErrSubscriptionChanged = common.NewMessage("Your current subscription has changed. Refresh and confirm the renewal again.")

func (plan *SubscriptionPlan) ResolveFundingTerms() error {
	plan.NormalizeDefaults()
	switch plan.RenewalPolicy {
	case SubscriptionRenewalLegacy, SubscriptionRenewalQueue, SubscriptionRenewalImmediate:
	default:
		return common.NewMessage("Invalid subscription renewal policy")
	}
	if !plan.MatchBalanceQuota {
		return nil
	}
	if plan.PriceAmount <= 0 || plan.Currency != "CNY" || len(plan.QuotaWindows) != 0 {
		return common.NewMessage("Matching quota requires a positive CNY price and no rolling windows")
	}
	amount, err := calcSubscriptionBalanceQuota(plan.PriceAmount)
	if err != nil {
		return err
	}
	if amount <= 0 {
		return common.NewMessage("Plan amount is too low")
	}
	plan.TotalAmount = int64(amount)
	if plan.RenewalPolicy == SubscriptionRenewalLegacy {
		plan.RenewalPolicy = SubscriptionRenewalImmediate
	}
	plan.UpgradeGroup = ""
	plan.DowngradeGroup = ""
	plan.AllowBalancePay = common.GetPointer(true)
	plan.QuotaResetPeriod = SubscriptionResetNever
	plan.QuotaResetCustomSeconds = 0
	return nil
}

func subscriptionPurchasePlanTx(tx *gorm.DB, planId int) (*SubscriptionPlan, error) {
	var plan SubscriptionPlan
	if err := lockForUpdate(tx).First(&plan, planId).Error; err != nil {
		return nil, err
	}
	if err := LoadSubscriptionPlanRouteGroupsTx(tx, &plan); err != nil {
		return nil, err
	}
	if len(plan.RouteGroups) == 0 {
		return nil, common.NewMessage("At least one subscription route group is required")
	}
	if err := LoadSubscriptionPlanQuotaWindowsTx(tx, &plan); err != nil {
		return nil, err
	}
	if err := plan.ResolveFundingTerms(); err != nil {
		return nil, err
	}
	return &plan, nil
}

func SubscriptionPurchaseCounts(userId int) (map[int]int64, error) {
	if userId <= 0 {
		return nil, errors.New("invalid user id")
	}
	var rows []struct {
		PlanId    int
		Purchases int64
	}
	if err := DB.Model(&SubscriptionOrder{}).Select("plan_id, COUNT(*) AS purchases").
		Where("user_id = ? AND status = ?", userId, common.TopUpStatusSuccess).Group("plan_id").Scan(&rows).Error; err != nil {
		return nil, err
	}
	counts := make(map[int]int64, len(rows))
	for _, row := range rows {
		counts[row.PlanId] = row.Purchases
	}
	return counts, nil
}

func checkSubscriptionPurchaseLimitTx(tx *gorm.DB, userId int, plan *SubscriptionPlan) error {
	if plan.MaxPurchasePerUser <= 0 {
		return nil
	}
	var count int64
	reservationStart := getDBTimestampTx(tx) - int64(time.Hour/time.Second)
	if err := tx.Model(&SubscriptionOrder{}).
		Where("user_id = ? AND plan_id = ?", userId, plan.Id).
		Where("status = ? OR (status = ? AND create_time > ?)", common.TopUpStatusSuccess, common.TopUpStatusPending, reservationStart).
		Count(&count).Error; err != nil {
		return err
	}
	if count >= int64(plan.MaxPurchasePerUser) {
		return common.NewMessage("Purchase limit for this plan has been reached")
	}
	return nil
}

func dueSubscriptions(tx *gorm.DB, now int64) *gorm.DB {
	table := clause.Table{Name: clause.CurrentTable}
	return tx.Model(&UserSubscription{}).Where("status = ?", "active").Where(`(end_time > 0 AND end_time <= ?) OR
		(end_time > ? AND amount_total > 0 AND amount_used >= amount_total AND next_reset_time = 0
		AND quota_reset_period IN ? AND EXISTS (
			SELECT 1 FROM ? AS waiting WHERE waiting.user_id = ?.user_id
			AND waiting.plan_id = ?.plan_id AND waiting.status = ?
		))`, now, now, []string{"", SubscriptionResetNever}, table, table, table, SubscriptionStatusQueued)
}

func subscriptionTotalExhaustedTx(tx *gorm.DB, sub *UserSubscription) (bool, error) {
	if sub.AmountTotal <= 0 || sub.AmountUsed < sub.AmountTotal || sub.NextResetTime > 0 {
		return false, nil
	}
	if sub.QuotaResetPeriod == "" {
		var plan SubscriptionPlan
		if err := tx.Select("quota_reset_period").First(&plan, sub.PlanId).Error; err != nil {
			return false, err
		}
		sub.QuotaResetPeriod = NormalizeResetPeriod(plan.QuotaResetPeriod)
	}
	if sub.QuotaResetPeriod != SubscriptionResetNever {
		return false, nil
	}
	windows, err := LoadUserSubscriptionQuotaWindowsTx(tx, sub.Id)
	if err != nil || len(windows) > 0 {
		return false, err
	}
	reserved, err := subscriptionHasReservationsTx(tx, sub.Id)
	return !reserved, err
}

func subscriptionHasReservationsTx(tx *gorm.DB, subscriptionId int) (bool, error) {
	var reserved int64
	err := tx.Model(&SubscriptionPreConsumeRecord{}).
		Where("user_subscription_id = ? AND status <> ? AND finalized_at = 0 AND usage_quota > 0", subscriptionId, SubscriptionUsageStatusRefunded).
		Count(&reserved).Error
	return reserved > 0, err
}

func renewLegacySubscriptionTx(tx *gorm.DB, current *UserSubscription, plan *SubscriptionPlan, now int64, source string) error {
	end, err := calcPlanEndTime(time.Unix(current.EndTime, 0), plan)
	if err != nil {
		return err
	}
	if end <= current.EndTime {
		return common.NewMessage("Invalid parameters")
	}
	current.PlanTitle = plan.Title
	current.AllowWalletOverflow = false
	current.RouteGroups, err = LoadUserSubscriptionRouteGroupsTx(tx, current.Id)
	if err != nil {
		return err
	}
	current.RouteGroupRatios, err = LoadUserSubscriptionRouteGroupRatiosTx(tx, current.Id)
	if err != nil {
		return err
	}
	current.RouteGroupCostRatios, err = LoadUserSubscriptionRouteGroupCostRatiosTx(tx, current.Id)
	if err != nil {
		return err
	}
	reserved, err := subscriptionHasReservationsTx(tx, current.Id)
	if err != nil {
		return err
	}
	current.EndTime = end
	if !reserved {
		return resetUserSubscriptionTx(tx, current, plan, now, true)
	}
	// Keep pending charges and refunds attached to the previous period.
	windows, err := LoadUserSubscriptionQuotaWindowsTx(tx, current.Id)
	if err != nil {
		return err
	}
	if err := tx.Model(&UserSubscription{}).Where("id = ?", current.Id).
		Updates(map[string]any{"status": "expired", "end_time": now}).Error; err != nil {
		return err
	}
	current.Id, current.StartTime, current.AmountUsed = 0, now, 0
	current.Source = source
	if current.QuotaResetPeriod == "" {
		current.QuotaResetPeriod = NormalizeResetPeriod(plan.QuotaResetPeriod)
		current.QuotaResetCustomSeconds = plan.QuotaResetCustomSeconds
	}
	current.LastResetTime = 0
	current.NextResetTime = calcNextResetTime(time.Unix(now, 0), current.cyclePlan(), end)
	if current.NextResetTime > 0 {
		current.LastResetTime = now
	}
	if err := tx.Create(current).Error; err != nil {
		return err
	}
	if len(windows) > 0 {
		for index := range windows {
			windows[index].Id = 0
			windows[index].UserSubscriptionId = current.Id
		}
		if err := tx.Create(&windows).Error; err != nil {
			return err
		}
	}
	return SnapshotPlanRouteGroupsWithCostRatiosTx(tx, current.Id, current.RouteGroups, current.RouteGroupRatios, current.RouteGroupCostRatios)
}

func (sub *UserSubscription) cyclePlan() *SubscriptionPlan {
	return &SubscriptionPlan{
		DurationUnit: sub.DurationUnit, DurationValue: sub.DurationValue, CustomSeconds: sub.CustomSeconds,
		QuotaResetPeriod: sub.QuotaResetPeriod, QuotaResetCustomSeconds: sub.QuotaResetCustomSeconds,
	}
}

func activateSubscriptionTx(tx *gorm.DB, sub *UserSubscription, now int64) (string, error) {
	sub.Status = "active"
	sub.NextResetTime = calcNextResetTime(time.Unix(sub.StartTime, 0), sub.cyclePlan(), sub.EndTime)
	if sub.NextResetTime > 0 {
		sub.LastResetTime = sub.StartTime
	}
	if sub.UpgradeGroup == "" {
		return "", nil
	}
	current, err := getUserGroupByIdTx(tx, sub.UserId)
	if err != nil {
		return "", err
	}
	var prior UserSubscription
	if err := tx.Select("prev_user_group", "upgrade_group").
		Where("user_id = ? AND status = ? AND end_time > ? AND upgrade_group <> ''", sub.UserId, "active", now).
		Order("start_time desc, id desc").Limit(1).Find(&prior).Error; err != nil {
		return "", err
	}
	// Every overlapping upgrade keeps the original group, not an intermediate tier.
	if prior.UpgradeGroup == current && prior.PrevUserGroup != "" {
		sub.PrevUserGroup = prior.PrevUserGroup
	} else if current != sub.UpgradeGroup {
		sub.PrevUserGroup = current
	}
	if current == sub.UpgradeGroup {
		return "", nil
	}
	return sub.UpgradeGroup, tx.Model(&User{}).Where("id = ?", sub.UserId).Update("group", sub.UpgradeGroup).Error
}

func scheduleSubscriptionQueueTx(tx *gorm.DB, userId, planId int, now int64) (string, error) {
	var waiting []UserSubscription
	if err := lockForUpdate(tx).Where("user_id = ? AND plan_id = ? AND status = ?", userId, planId, SubscriptionStatusQueued).
		Order("id asc").Find(&waiting).Error; err != nil || len(waiting) == 0 {
		return "", err
	}
	var active UserSubscription
	if err := lockForUpdate(tx).Select("end_time").Where("user_id = ? AND plan_id = ? AND status = ? AND end_time > ?", userId, planId, "active", now).
		Order("end_time desc, id desc").Limit(1).Find(&active).Error; err != nil {
		return "", err
	}
	start := max(active.EndTime, now)
	group := ""
	for _, sub := range waiting {
		end, err := calcPlanEndTime(time.Unix(start, 0), sub.cyclePlan())
		if err != nil {
			return "", err
		}
		if end <= start {
			return "", common.NewMessage("Invalid parameters")
		}
		if start == now || start != sub.StartTime || end != sub.EndTime {
			sub.StartTime, sub.EndTime = start, end
			if start == now {
				group, err = activateSubscriptionTx(tx, &sub, now)
				if err != nil {
					return "", err
				}
			}
			if err := tx.Save(&sub).Error; err != nil {
				return "", err
			}
		}
		start = end
	}
	return group, nil
}

func recordSubscriptionRenewal(userId int, title string, mutation *UserSubscriptionMutation) {
	if mutation == nil || !mutation.Renewed {
		return
	}
	sub := mutation.Subscription
	if mutation.Queued {
		RecordLog(userId, LogTypeSystem, common.NewMessage("Subscription queued: {{plan}}, estimated start: {{start}}", map[string]any{
			"plan": title, "start": time.Unix(sub.StartTime, 0).Format(time.RFC3339),
		}))
		return
	}
	RecordLog(userId, LogTypeSystem, common.NewMessage("Subscription renewed: {{plan}}, expires: {{end}}", map[string]any{
		"plan": strings.TrimSpace(title), "end": time.Unix(sub.EndTime, 0).Format(time.RFC3339),
	}))
}
