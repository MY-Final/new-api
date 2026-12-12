package model

import (
	"errors"
	"fmt"
	"math"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

const (
	MaxSubscriptionRouteGroups = 32
)

type SubscriptionPlanRouteGroup struct {
	Id        int     `json:"id"`
	PlanId    int     `json:"plan_id" gorm:"index;not null;uniqueIndex:idx_subscription_plan_route_group,priority:1"`
	GroupName string  `json:"group_name" gorm:"type:varchar(64);not null;uniqueIndex:idx_subscription_plan_route_group,priority:2"`
	Ratio     float64 `json:"ratio" gorm:"type:decimal(20,10);not null;default:0"`
	// CostRatio is the upstream cost multiplier for this route group. Zero
	// means the cost is unknown and is excluded from cost attribution.
	CostRatio float64 `json:"cost_ratio" gorm:"type:decimal(20,10);not null;default:0"`
	SortOrder int     `json:"sort_order" gorm:"not null;default:0"`
	CreatedAt int64   `json:"created_at" gorm:"bigint"`
	UpdatedAt int64   `json:"updated_at" gorm:"bigint"`
}

func (g *SubscriptionPlanRouteGroup) BeforeCreate(tx *gorm.DB) error {
	now := common.GetTimestamp()
	g.CreatedAt = now
	g.UpdatedAt = now
	return nil
}

func (g *SubscriptionPlanRouteGroup) BeforeUpdate(tx *gorm.DB) error {
	g.UpdatedAt = common.GetTimestamp()
	return nil
}

type UserSubscriptionRouteGroup struct {
	Id                 int     `json:"id"`
	UserSubscriptionId int     `json:"user_subscription_id" gorm:"index;not null;uniqueIndex:idx_user_subscription_route_group,priority:1"`
	GroupName          string  `json:"group_name" gorm:"type:varchar(64);not null;uniqueIndex:idx_user_subscription_route_group,priority:2"`
	Ratio              float64 `json:"ratio" gorm:"type:decimal(20,10);not null;default:0"`
	CostRatio          float64 `json:"cost_ratio" gorm:"type:decimal(20,10);not null;default:0"`
	SortOrder          int     `json:"sort_order" gorm:"not null;default:0"`
	CreatedAt          int64   `json:"created_at" gorm:"bigint"`
	UpdatedAt          int64   `json:"updated_at" gorm:"bigint"`
}

func (g *UserSubscriptionRouteGroup) BeforeCreate(tx *gorm.DB) error {
	now := common.GetTimestamp()
	g.CreatedAt = now
	g.UpdatedAt = now
	return nil
}

func (g *UserSubscriptionRouteGroup) BeforeUpdate(tx *gorm.DB) error {
	g.UpdatedAt = common.GetTimestamp()
	return nil
}

func NormalizeSubscriptionRouteGroups(groups []string) ([]string, error) {
	if len(groups) > MaxSubscriptionRouteGroups {
		return nil, fmt.Errorf("at most %d route groups are allowed", MaxSubscriptionRouteGroups)
	}
	result := make([]string, 0, len(groups))
	seen := make(map[string]struct{}, len(groups))
	for _, raw := range groups {
		group := strings.TrimSpace(raw)
		if group == "" {
			return nil, errors.New("subscription route group cannot be empty")
		}
		if len(group) > 64 {
			return nil, errors.New("subscription route group must not exceed 64 characters")
		}
		if group == "auto" {
			return nil, errors.New("auto cannot be used as a subscription route group")
		}
		if _, exists := seen[group]; exists {
			continue
		}
		seen[group] = struct{}{}
		result = append(result, group)
	}
	return result, nil
}

// NormalizeSubscriptionRouteGroupRatios keeps only ratios for selected groups.
// A zero ratio deliberately inherits the route group's normal multiplier.
func NormalizeSubscriptionRouteGroupRatios(groups []string, ratios map[string]float64) (map[string]float64, error) {
	normalizedGroups, err := NormalizeSubscriptionRouteGroups(groups)
	if err != nil {
		return nil, err
	}
	selected := make(map[string]struct{}, len(normalizedGroups))
	for _, group := range normalizedGroups {
		selected[group] = struct{}{}
	}
	for group, ratio := range ratios {
		if _, ok := selected[group]; !ok && ratio != 0 {
			return nil, fmt.Errorf("subscription route group ratio references unknown group %q", group)
		}
		if math.IsNaN(ratio) || math.IsInf(ratio, 0) || ratio < 0 {
			return nil, fmt.Errorf("subscription route group ratio for %q must be zero or positive", group)
		}
	}
	result := make(map[string]float64, len(normalizedGroups))
	for _, group := range normalizedGroups {
		result[group] = ratios[group]
	}
	return result, nil
}

// NormalizeSubscriptionRouteGroupCostRatios keeps upstream cost multipliers for
// selected groups only. Zero means the cost is unknown, and cost ratios never
// influence subscription billing.
func NormalizeSubscriptionRouteGroupCostRatios(groups []string, costRatios map[string]float64) (map[string]float64, error) {
	normalizedGroups, err := NormalizeSubscriptionRouteGroups(groups)
	if err != nil {
		return nil, err
	}
	selected := make(map[string]struct{}, len(normalizedGroups))
	for _, group := range normalizedGroups {
		selected[group] = struct{}{}
	}
	for group, ratio := range costRatios {
		if _, ok := selected[group]; !ok && ratio != 0 {
			return nil, fmt.Errorf("subscription route group cost ratio references unknown group %q", group)
		}
		if math.IsNaN(ratio) || math.IsInf(ratio, 0) || ratio < 0 {
			return nil, fmt.Errorf("subscription route group cost ratio for %q must be zero or positive", group)
		}
	}
	result := make(map[string]float64, len(normalizedGroups))
	for _, group := range normalizedGroups {
		result[group] = costRatios[group]
	}
	return result, nil
}

func ReplaceSubscriptionPlanRouteGroupsTx(tx *gorm.DB, planId int, groups []string) error {
	return ReplaceSubscriptionPlanRouteGroupsWithRatiosTx(tx, planId, groups, nil)
}

func ReplaceSubscriptionPlanRouteGroupsWithRatiosTx(tx *gorm.DB, planId int, groups []string, ratios map[string]float64) error {
	return ReplaceSubscriptionPlanRouteGroupsWithCostRatiosTx(tx, planId, groups, ratios, nil)
}

func ReplaceSubscriptionPlanRouteGroupsWithCostRatiosTx(tx *gorm.DB, planId int, groups []string, ratios map[string]float64, costRatios map[string]float64) error {
	if tx == nil || planId <= 0 {
		return errors.New("invalid plan route groups args")
	}
	normalized, err := NormalizeSubscriptionRouteGroups(groups)
	if err != nil {
		return err
	}
	normalizedRatios, err := NormalizeSubscriptionRouteGroupRatios(normalized, ratios)
	if err != nil {
		return err
	}
	normalizedCostRatios, err := NormalizeSubscriptionRouteGroupCostRatios(normalized, costRatios)
	if err != nil {
		return err
	}
	if err := tx.Where("plan_id = ?", planId).Delete(&SubscriptionPlanRouteGroup{}).Error; err != nil {
		return err
	}
	if len(normalized) == 0 {
		return nil
	}
	rows := make([]SubscriptionPlanRouteGroup, 0, len(normalized))
	for index, group := range normalized {
		rows = append(rows, SubscriptionPlanRouteGroup{
			PlanId:    planId,
			GroupName: group,
			Ratio:     normalizedRatios[group],
			CostRatio: normalizedCostRatios[group],
			SortOrder: index,
		})
	}
	return tx.Create(&rows).Error
}

func LoadSubscriptionPlanRouteGroupsTx(tx *gorm.DB, plan *SubscriptionPlan) error {
	if plan == nil || plan.Id <= 0 {
		return errors.New("invalid subscription plan")
	}
	if tx == nil {
		tx = DB
	}
	var rows []SubscriptionPlanRouteGroup
	if err := tx.Where("plan_id = ?", plan.Id).
		Order("sort_order asc, group_name asc, id asc").
		Find(&rows).Error; err != nil {
		return err
	}
	plan.RouteGroups = make([]string, 0, len(rows))
	plan.RouteGroupRatios = make(map[string]float64, len(rows))
	plan.RouteGroupCostRatios = make(map[string]float64, len(rows))
	for _, row := range rows {
		plan.RouteGroups = append(plan.RouteGroups, row.GroupName)
		plan.RouteGroupRatios[row.GroupName] = row.Ratio
		plan.RouteGroupCostRatios[row.GroupName] = row.CostRatio
	}
	plan.NormalizeDefaults()
	return nil
}

func HydrateSubscriptionPlansRouteGroups(plans []SubscriptionPlan) error {
	for index := range plans {
		if err := LoadSubscriptionPlanRouteGroupsTx(nil, &plans[index]); err != nil {
			return err
		}
	}
	return nil
}

func SnapshotPlanRouteGroupsTx(tx *gorm.DB, subscriptionId int, groups []string) error {
	return SnapshotPlanRouteGroupsWithRatiosTx(tx, subscriptionId, groups, nil)
}

func SnapshotPlanRouteGroupsWithRatiosTx(tx *gorm.DB, subscriptionId int, groups []string, ratios map[string]float64) error {
	return SnapshotPlanRouteGroupsWithCostRatiosTx(tx, subscriptionId, groups, ratios, nil)
}

func SnapshotPlanRouteGroupsWithCostRatiosTx(tx *gorm.DB, subscriptionId int, groups []string, ratios map[string]float64, costRatios map[string]float64) error {
	if tx == nil || subscriptionId <= 0 {
		return errors.New("invalid subscription route group snapshot args")
	}
	normalized, err := NormalizeSubscriptionRouteGroups(groups)
	if err != nil {
		return err
	}
	normalizedRatios, err := NormalizeSubscriptionRouteGroupRatios(normalized, ratios)
	if err != nil {
		return err
	}
	normalizedCostRatios, err := NormalizeSubscriptionRouteGroupCostRatios(normalized, costRatios)
	if err != nil {
		return err
	}
	if len(normalized) == 0 {
		return nil
	}
	rows := make([]UserSubscriptionRouteGroup, 0, len(normalized))
	for index, group := range normalized {
		rows = append(rows, UserSubscriptionRouteGroup{
			UserSubscriptionId: subscriptionId,
			GroupName:          group,
			Ratio:              normalizedRatios[group],
			CostRatio:          normalizedCostRatios[group],
			SortOrder:          index,
		})
	}
	return tx.Create(&rows).Error
}

func LoadUserSubscriptionRouteGroupsTx(tx *gorm.DB, subscriptionId int) ([]string, error) {
	rows, err := loadUserSubscriptionRouteGroupRowsTx(tx, subscriptionId)
	if err != nil {
		return nil, err
	}
	groups := make([]string, 0, len(rows))
	for _, row := range rows {
		groups = append(groups, row.GroupName)
	}
	return groups, nil
}

func LoadUserSubscriptionRouteGroupRatiosTx(tx *gorm.DB, subscriptionId int) (map[string]float64, error) {
	rows, err := loadUserSubscriptionRouteGroupRowsTx(tx, subscriptionId)
	if err != nil {
		return nil, err
	}
	ratios := make(map[string]float64, len(rows))
	for _, row := range rows {
		ratios[row.GroupName] = row.Ratio
	}
	return ratios, nil
}

func LoadUserSubscriptionRouteGroupCostRatiosTx(tx *gorm.DB, subscriptionId int) (map[string]float64, error) {
	rows, err := loadUserSubscriptionRouteGroupRowsTx(tx, subscriptionId)
	if err != nil {
		return nil, err
	}
	costRatios := make(map[string]float64, len(rows))
	for _, row := range rows {
		costRatios[row.GroupName] = row.CostRatio
	}
	return costRatios, nil
}

// SyncPlanRouteGroupRatiosTx propagates the plan's current subscription route
// multipliers to the snapshots of its subscriptions, so a price change also
// reaches users who already purchased. Only future requests are affected:
// settled RequestBilling rows keep their own snapshot. A zero ratio keeps
// inheriting the route group's normal multiplier.
func SyncPlanRouteGroupRatiosTx(tx *gorm.DB, planId int, ratios map[string]float64) error {
	if tx == nil || planId <= 0 {
		return errors.New("invalid plan route group ratio sync args")
	}
	groups := make([]string, 0, len(ratios))
	for group := range ratios {
		groups = append(groups, group)
	}
	normalizedRatios, err := NormalizeSubscriptionRouteGroupRatios(groups, ratios)
	if err != nil {
		return err
	}
	subscriptionIds := tx.Model(&UserSubscription{}).
		Select("id").
		Where("plan_id = ? AND (status IS NULL OR status <> ?)", planId, SubscriptionStatusQueued)
	for group, ratio := range normalizedRatios {
		if err := tx.Model(&UserSubscriptionRouteGroup{}).
			Where("user_subscription_id IN (?) AND group_name = ?", subscriptionIds, group).
			Update("ratio", ratio).Error; err != nil {
			return err
		}
	}
	return nil
}

// SyncPlanRouteGroupCostRatiosTx updates existing subscription snapshots after
// an administrator changes a plan's upstream cost multipliers. Only future
// requests are affected: settled RequestBilling rows keep their own snapshot.
func SyncPlanRouteGroupCostRatiosTx(tx *gorm.DB, planId int, costRatios map[string]float64) error {
	if tx == nil || planId <= 0 {
		return errors.New("invalid plan route group cost ratio sync args")
	}
	groups := make([]string, 0, len(costRatios))
	for group := range costRatios {
		groups = append(groups, group)
	}
	normalizedCostRatios, err := NormalizeSubscriptionRouteGroupCostRatios(groups, costRatios)
	if err != nil {
		return err
	}
	subscriptionIds := tx.Model(&UserSubscription{}).
		Select("id").
		Where("plan_id = ? AND (status IS NULL OR status <> ?)", planId, SubscriptionStatusQueued)
	for group, ratio := range normalizedCostRatios {
		if err := tx.Model(&UserSubscriptionRouteGroup{}).
			Where("user_subscription_id IN (?) AND group_name = ?", subscriptionIds, group).
			Update("cost_ratio", ratio).Error; err != nil {
			return err
		}
	}
	return nil
}

// SyncPlanRouteGroupsToSubscriptionsTx gives the plan's active subscriptions
// the route groups the plan gained after they were purchased. Only missing
// groups are added: a group an existing subscription already snapshotted keeps
// its own ratio and is never removed.
func SyncPlanRouteGroupsToSubscriptionsTx(tx *gorm.DB, planId int, groups []string, ratios map[string]float64, costRatios map[string]float64) error {
	if tx == nil || planId <= 0 {
		return errors.New("invalid plan route group sync args")
	}
	normalizedGroups, err := NormalizeSubscriptionRouteGroups(groups)
	if err != nil {
		return err
	}
	normalizedRatios, err := NormalizeSubscriptionRouteGroupRatios(normalizedGroups, ratios)
	if err != nil {
		return err
	}
	normalizedCostRatios, err := NormalizeSubscriptionRouteGroupCostRatios(normalizedGroups, costRatios)
	if err != nil {
		return err
	}
	if len(normalizedGroups) == 0 {
		return nil
	}
	var subscriptionIds []int
	if err := tx.Model(&UserSubscription{}).
		Where("plan_id = ? AND status = ? AND end_time > ?", planId, "active", common.GetTimestamp()).
		Pluck("id", &subscriptionIds).Error; err != nil {
		return err
	}
	if len(subscriptionIds) == 0 {
		return nil
	}
	var existing []UserSubscriptionRouteGroup
	if err := tx.Where("user_subscription_id IN ?", subscriptionIds).
		Find(&existing).Error; err != nil {
		return err
	}
	synced := make(map[int]map[string]struct{}, len(subscriptionIds))
	for _, row := range existing {
		if synced[row.UserSubscriptionId] == nil {
			synced[row.UserSubscriptionId] = make(map[string]struct{})
		}
		synced[row.UserSubscriptionId][row.GroupName] = struct{}{}
	}
	additions := make([]UserSubscriptionRouteGroup, 0, len(subscriptionIds)*len(normalizedGroups))
	for _, subscriptionId := range subscriptionIds {
		for index, group := range normalizedGroups {
			if _, ok := synced[subscriptionId][group]; ok {
				continue
			}
			additions = append(additions, UserSubscriptionRouteGroup{
				UserSubscriptionId: subscriptionId,
				GroupName:          group,
				Ratio:              normalizedRatios[group],
				CostRatio:          normalizedCostRatios[group],
				SortOrder:          index,
			})
		}
	}
	if len(additions) == 0 {
		return nil
	}
	return tx.Create(&additions).Error
}

func loadUserSubscriptionRouteGroupRowsTx(tx *gorm.DB, subscriptionId int) ([]UserSubscriptionRouteGroup, error) {
	if subscriptionId <= 0 {
		return nil, errors.New("invalid user subscription id")
	}
	if tx == nil {
		tx = DB
	}
	var rows []UserSubscriptionRouteGroup
	if err := tx.Where("user_subscription_id = ?", subscriptionId).
		Order("sort_order asc, group_name asc, id asc").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func HydrateUserSubscriptionRouteGroups(subscription *UserSubscription) error {
	if subscription == nil || subscription.Id <= 0 {
		return errors.New("invalid user subscription")
	}
	rows, err := loadUserSubscriptionRouteGroupRowsTx(nil, subscription.Id)
	if err != nil {
		return err
	}
	groups := make([]string, 0, len(rows))
	ratios := make(map[string]float64, len(rows))
	costRatios := make(map[string]float64, len(rows))
	for _, row := range rows {
		groups = append(groups, row.GroupName)
		ratios[row.GroupName] = row.Ratio
		costRatios[row.GroupName] = row.CostRatio
	}
	subscription.RouteGroups = groups
	subscription.RouteGroupRatios = ratios
	subscription.RouteGroupCostRatios = costRatios
	return nil
}

func GetActiveSubscriptionRouteGroups(userId int) ([]string, error) {
	if userId <= 0 {
		return nil, errors.New("invalid user id")
	}
	now := common.GetTimestamp()
	var subscriptions []UserSubscription
	if err := DB.Select("id").
		Where("user_id = ? AND status = ? AND end_time > ?", userId, "active", now).
		Order("end_time desc, id desc").
		Find(&subscriptions).Error; err != nil {
		return nil, err
	}
	if len(subscriptions) == 0 {
		return []string{}, nil
	}
	ids := make([]int, 0, len(subscriptions))
	for _, subscription := range subscriptions {
		ids = append(ids, subscription.Id)
	}
	var rows []UserSubscriptionRouteGroup
	if err := DB.Where("user_subscription_id IN ?", ids).
		Order("sort_order asc, group_name asc, id asc").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	groups := make([]string, 0, len(rows))
	seen := make(map[string]struct{}, len(rows))
	for _, row := range rows {
		if _, exists := seen[row.GroupName]; exists {
			continue
		}
		seen[row.GroupName] = struct{}{}
		groups = append(groups, row.GroupName)
	}
	return groups, nil
}

// GetActiveSubscriptionForRoute loads the active budget and output-limit
// snapshot used before pricing and forwarding one request.
func GetActiveSubscriptionForRoute(userId int, groupName string) (*UserSubscription, error) {
	if userId <= 0 || strings.TrimSpace(groupName) == "" {
		return nil, nil
	}
	if DB == nil {
		return nil, errors.New("subscription database is unavailable")
	}
	ids := DB.Model(&UserSubscriptionRouteGroup{}).
		Select("user_subscription_id").Where("group_name = ?", groupName)
	var subscription UserSubscription
	result := DB.Where("user_id = ? AND status = ? AND end_time > ? AND id IN (?)",
		userId, "active", common.GetTimestamp(), ids).
		Order("end_time asc, id asc").Limit(1).Find(&subscription)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		return nil, nil
	}
	if subscription.MaxOutputTokens <= 0 {
		subscription.MaxOutputTokens = DefaultSubscriptionMaxOutputTokens
	}
	var routeGroup UserSubscriptionRouteGroup
	if err := DB.Where("user_subscription_id = ? AND group_name = ?", subscription.Id, groupName).
		First(&routeGroup).Error; err != nil {
		return nil, err
	}
	subscription.RouteGroupRatios = map[string]float64{routeGroup.GroupName: routeGroup.Ratio}
	subscription.RouteGroupCostRatios = map[string]float64{routeGroup.GroupName: routeGroup.CostRatio}
	return &subscription, nil
}

func UserSubscriptionHasRouteGroupTx(tx *gorm.DB, subscriptionId int, groupName string) (bool, error) {
	if subscriptionId <= 0 {
		return false, errors.New("invalid user subscription id")
	}
	groupName = strings.TrimSpace(groupName)
	if groupName == "" {
		return false, nil
	}
	if tx == nil {
		tx = DB
	}
	var count int64
	if err := tx.Model(&UserSubscriptionRouteGroup{}).
		Where("user_subscription_id = ? AND group_name = ?", subscriptionId, groupName).
		Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}
