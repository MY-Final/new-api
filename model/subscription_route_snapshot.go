package model

import (
	"errors"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"

	"github.com/gin-gonic/gin"
)

// userSubscriptionRouteSnapshot caches one request's view of the user's active
// subscriptions and their route groups. It is built once per request and reused
// by authentication, subscription endpoint validation, concurrency limits, and
// pre-forward billing, replacing several identical database round trips.
const userSubscriptionRouteSnapshotKey = "user_subscription_route_snapshot"

// ActiveSubscriptionRoute is the subset of an active subscription that decides
// whether a route group is covered and what budget applies to one request.
type ActiveSubscriptionRoute struct {
	SubscriptionId  int
	MaxOutputTokens int
	MaxConcurrency  int
	Ratio           float64
	CostRatio       float64
}

type userSubscriptionRouteSnapshot struct {
	UserId       int
	NextExpiry   int64
	HasExhausted bool
	WalletPolicy SubscriptionWalletPolicy
	RouteGroups  []string
	Groups       map[string][]ActiveSubscriptionRoute
}

type SubscriptionWalletPolicy struct {
	hasHistory       bool
	HasActive        bool
	blocked          bool
	lastExpiry       int64
	lastCancellation int64
}

func (policy *SubscriptionWalletPolicy) Observe(subscription *UserSubscription, now int64) {
	policy.hasHistory = true
	if subscription.Status == "active" && subscription.EndTime > now {
		policy.HasActive = true
		return
	}
	if subscription.EndTime <= 0 || subscription.EndTime > now {
		policy.blocked = true
		return
	}
	switch subscription.Status {
	case "active", "expired":
		policy.lastExpiry = max(policy.lastExpiry, subscription.EndTime)
	case "cancelled":
		policy.lastCancellation = max(policy.lastCancellation, subscription.EndTime)
	default:
		policy.blocked = true
	}
}

func (policy SubscriptionWalletPolicy) WalletAfterExpiry() bool {
	return !policy.HasActive && !policy.blocked && policy.lastExpiry > policy.lastCancellation
}

func (policy SubscriptionWalletPolicy) AllowsWallet() bool {
	return !policy.hasHistory || policy.WalletAfterExpiry()
}

// getUserSubscriptionRouteSnapshot returns the request-scoped subscription
// snapshot. The snapshot is stored on the gin context, so it is scoped to one
// request and never serves a later request stale subscription state.
func getUserSubscriptionRouteSnapshot(c *gin.Context, userId int) (*userSubscriptionRouteSnapshot, error) {
	if userId <= 0 {
		return nil, errors.New("invalid user id")
	}
	if c != nil {
		if value, ok := c.Get(userSubscriptionRouteSnapshotKey); ok {
			if snapshot, ok := value.(*userSubscriptionRouteSnapshot); ok && snapshot != nil && snapshot.UserId == userId {
				return snapshot, nil
			}
		}
	}
	snapshot, err := loadUserSubscriptionRouteSnapshot(userId)
	if err != nil {
		return nil, err
	}
	if c != nil {
		c.Set(userSubscriptionRouteSnapshotKey, snapshot)
	}
	return snapshot, nil
}

// invalidateUserSubscriptionRouteSnapshot drops the request-scoped snapshot so
// the next lookup reloads after a subscription expiry changed route coverage.
func invalidateUserSubscriptionRouteSnapshot(c *gin.Context) {
	if c != nil {
		c.Set(userSubscriptionRouteSnapshotKey, (*userSubscriptionRouteSnapshot)(nil))
	}
}

func loadUserSubscriptionRouteSnapshot(userId int) (*userSubscriptionRouteSnapshot, error) {
	if DB == nil {
		return nil, errors.New("subscription database is unavailable")
	}
	snapshot := &userSubscriptionRouteSnapshot{
		UserId:      userId,
		RouteGroups: make([]string, 0),
		Groups:      make(map[string][]ActiveSubscriptionRoute),
	}
	var subscriptions []UserSubscription
	latest := DB.Model(&UserSubscription{}).Select("MAX(end_time)").Where("user_id = ?", userId)
	if err := DB.Select("id", "status", "end_time", "max_output_tokens", "max_concurrency", "amount_total", "amount_used", "next_reset_time").
		Where("user_id = ? AND (status NOT IN ? OR status IS NULL OR end_time = (?) OR end_time <= 0 OR end_time IS NULL)", userId, []string{"expired", "cancelled"}, latest).
		Order("end_time asc, id asc").
		Find(&subscriptions).Error; err != nil {
		return nil, err
	}
	if len(subscriptions) == 0 {
		return snapshot, nil
	}
	now := common.GetTimestamp()
	active := make([]UserSubscription, 0, len(subscriptions))
	for _, subscription := range subscriptions {
		snapshot.WalletPolicy.Observe(&subscription, now)
		if subscription.Status != "active" {
			continue
		}
		// Active rows that already passed their end time still need the expiry
		// check, so they contribute NextExpiry but no route coverage.
		if subscription.EndTime > 0 && (snapshot.NextExpiry == 0 || subscription.EndTime < snapshot.NextExpiry) {
			snapshot.NextExpiry = subscription.EndTime
		}
		if subscription.EndTime > now {
			if subscription.AmountTotal > 0 && subscription.AmountUsed >= subscription.AmountTotal && subscription.NextResetTime == 0 {
				snapshot.HasExhausted = true
			}
			active = append(active, subscription)
		}
	}
	if len(active) > 0 {
		ids := make([]int, 0, len(active))
		for _, subscription := range active {
			ids = append(ids, subscription.Id)
		}
		var rows []UserSubscriptionRouteGroup
		if err := DB.Where("user_subscription_id IN ?", ids).
			Order("sort_order asc, group_name asc, id asc").
			Find(&rows).Error; err != nil {
			return nil, err
		}

		rowsBySubscription := make(map[int]map[string]UserSubscriptionRouteGroup, len(active))
		seenGroups := make(map[string]struct{}, len(rows))
		for _, row := range rows {
			if rowsBySubscription[row.UserSubscriptionId] == nil {
				rowsBySubscription[row.UserSubscriptionId] = make(map[string]UserSubscriptionRouteGroup)
			}
			rowsBySubscription[row.UserSubscriptionId][row.GroupName] = row
			if _, exists := seenGroups[row.GroupName]; exists {
				continue
			}
			seenGroups[row.GroupName] = struct{}{}
			snapshot.RouteGroups = append(snapshot.RouteGroups, row.GroupName)
		}

		for _, subscription := range active {
			outputLimit := subscription.MaxOutputTokens
			if outputLimit <= 0 {
				outputLimit = DefaultSubscriptionMaxOutputTokens
			}
			for groupName, row := range rowsBySubscription[subscription.Id] {
				snapshot.Groups[groupName] = append(snapshot.Groups[groupName], ActiveSubscriptionRoute{
					SubscriptionId:  subscription.Id,
					MaxOutputTokens: outputLimit,
					MaxConcurrency:  subscription.MaxConcurrency,
					Ratio:           row.Ratio,
					CostRatio:       row.CostRatio,
				})
			}
		}
	}
	return snapshot, nil
}

// GetActiveSubscriptionRouteGroupsWithContext returns the route groups unlocked
// by the user's active subscriptions, reusing the request snapshot when present.
func GetActiveSubscriptionRouteGroupsWithContext(c *gin.Context, userId int) ([]string, error) {
	if c == nil {
		return GetActiveSubscriptionRouteGroups(userId)
	}
	snapshot, err := getUserSubscriptionRouteSnapshot(c, userId)
	if err != nil {
		return nil, err
	}
	return slices.Clone(snapshot.RouteGroups), nil
}

func HasSubscriptionHistoryWithContext(c *gin.Context, userId int) (bool, error) {
	policy, err := SubscriptionWalletPolicyWithContext(c, userId)
	return policy.hasHistory, err
}

func SubscriptionWalletPolicyWithContext(c *gin.Context, userId int) (SubscriptionWalletPolicy, error) {
	snapshot, err := getUserSubscriptionRouteSnapshot(c, userId)
	if err != nil {
		return SubscriptionWalletPolicy{}, err
	}
	return snapshot.WalletPolicy, nil
}

func GetActiveSubscriptionRoutesWithContext(c *gin.Context, userId int, groupName string) ([]ActiveSubscriptionRoute, error) {
	groupName = strings.TrimSpace(groupName)
	if userId <= 0 || groupName == "" {
		return nil, nil
	}
	snapshot, err := getUserSubscriptionRouteSnapshot(c, userId)
	if err != nil {
		return nil, err
	}
	return slices.Clone(snapshot.Groups[groupName]), nil
}

func GetActiveSubscriptionRouteWithContext(c *gin.Context, userId int, groupName string) (*ActiveSubscriptionRoute, error) {
	routes, err := GetActiveSubscriptionRoutesWithContext(c, userId, groupName)
	if err != nil || len(routes) == 0 {
		return nil, err
	}
	return &routes[0], nil
}

// HasActiveSubscriptionForGroupWithContext reports whether an active
// subscription covers the group, reusing the request snapshot when present.
func HasActiveSubscriptionForGroupWithContext(c *gin.Context, userId int, groupName string) (bool, error) {
	groupName = strings.TrimSpace(groupName)
	if userId <= 0 || groupName == "" {
		return false, nil
	}
	if c == nil {
		return HasActiveSubscriptionForGroup(userId, groupName)
	}
	snapshot, err := getUserSubscriptionRouteSnapshot(c, userId)
	if err != nil {
		return false, err
	}
	return len(snapshot.Groups[groupName]) > 0, nil
}

// GetActiveSubscriptionConcurrencyWithContext returns the subscription
// concurrency limit that applies to the group, reusing the request snapshot.
func GetActiveSubscriptionConcurrencyWithContext(c *gin.Context, userId int, groupName string) (int, int, error) {
	route, err := GetActiveSubscriptionRouteWithContext(c, userId, groupName)
	if err != nil || route == nil {
		return 0, 0, err
	}
	return route.SubscriptionId, route.MaxConcurrency, nil
}

// subscriptionExpiryClockMarginSeconds absorbs small clock differences between
// the application and the database so a due downgrade is not skipped just
// because the application clock has not reached end_time yet.
const subscriptionExpiryClockMarginSeconds = 5

// ExpireDueSubscriptionsForUserWithContext skips the per-request expiry scan
// while the snapshot knows the next end time, and refreshes the snapshot after
// an expiry run so route coverage matches the committed state.
func ExpireDueSubscriptionsForUserWithContext(c *gin.Context, userId int) (int, error) {
	if c != nil {
		if snapshot, err := getUserSubscriptionRouteSnapshot(c, userId); err == nil && snapshot != nil {
			if !snapshot.HasExhausted && (snapshot.NextExpiry == 0 || snapshot.NextExpiry > common.GetTimestamp()+subscriptionExpiryClockMarginSeconds) {
				return 0, nil
			}
		}
	}
	expired, err := ExpireDueSubscriptionsForUser(userId)
	invalidateUserSubscriptionRouteSnapshot(c)
	return expired, err
}
