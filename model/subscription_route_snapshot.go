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
	SubscriptionId      int
	MaxOutputTokens     int
	AllowWalletOverflow bool
	Ratio               float64
	CostRatio           float64
}

type subscriptionRouteSnapshotEntry struct {
	SubscriptionId      int
	MaxOutputTokens     int
	MaxConcurrency      int
	AllowWalletOverflow bool
	Ratio               float64
	CostRatio           float64
}

type userSubscriptionRouteSnapshot struct {
	UserId      int
	NextExpiry  int64
	RouteGroups []string
	Groups      map[string][]subscriptionRouteSnapshotEntry
}

func (s *userSubscriptionRouteSnapshot) activeSubscriptionRoute(group string) *ActiveSubscriptionRoute {
	entries := s.Groups[group]
	if len(entries) == 0 {
		return nil
	}
	entry := entries[0]
	return &ActiveSubscriptionRoute{
		SubscriptionId:      entry.SubscriptionId,
		MaxOutputTokens:     entry.MaxOutputTokens,
		AllowWalletOverflow: entry.AllowWalletOverflow,
		Ratio:               entry.Ratio,
		CostRatio:           entry.CostRatio,
	}
}

func (s *userSubscriptionRouteSnapshot) concurrencyForGroup(group string) (int, int) {
	entries := s.Groups[group]
	for _, entry := range entries {
		if entry.MaxConcurrency > 0 {
			return entry.SubscriptionId, entry.MaxConcurrency
		}
	}
	if len(entries) > 0 {
		return entries[0].SubscriptionId, 0
	}
	return 0, 0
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
	snapshot := &userSubscriptionRouteSnapshot{
		UserId:      userId,
		RouteGroups: make([]string, 0),
		Groups:      make(map[string][]subscriptionRouteSnapshotEntry),
	}
	var subscriptions []UserSubscription
	if err := DB.Select("id", "end_time", "max_output_tokens", "max_concurrency", "allow_wallet_overflow").
		Where("user_id = ? AND status = ?", userId, "active").
		Order("end_time desc, id desc").
		Find(&subscriptions).Error; err != nil {
		return nil, err
	}
	if len(subscriptions) == 0 {
		return snapshot, nil
	}

	now := common.GetTimestamp()
	active := make([]UserSubscription, 0, len(subscriptions))
	for _, subscription := range subscriptions {
		// Active rows that already passed their end time still need the expiry
		// check, so they contribute NextExpiry but no route coverage.
		if subscription.EndTime > 0 && (snapshot.NextExpiry == 0 || subscription.EndTime < snapshot.NextExpiry) {
			snapshot.NextExpiry = subscription.EndTime
		}
		if subscription.EndTime > now {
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

		// Subscriptions are ordered by end_time desc, id desc, so appending in
		// this order keeps the newest subscription first for each group.
		for _, subscription := range active {
			outputLimit := subscription.MaxOutputTokens
			if outputLimit <= 0 {
				outputLimit = DefaultSubscriptionMaxOutputTokens
			}
			for groupName, row := range rowsBySubscription[subscription.Id] {
				snapshot.Groups[groupName] = append(snapshot.Groups[groupName], subscriptionRouteSnapshotEntry{
					SubscriptionId:      subscription.Id,
					MaxOutputTokens:     outputLimit,
					MaxConcurrency:      subscription.MaxConcurrency,
					AllowWalletOverflow: subscription.AllowWalletOverflow,
					Ratio:               row.Ratio,
					CostRatio:           row.CostRatio,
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

// GetActiveSubscriptionRouteWithContext returns the newest active subscription
// covering the group together with its request budget snapshot.
func GetActiveSubscriptionRouteWithContext(c *gin.Context, userId int, groupName string) (*ActiveSubscriptionRoute, error) {
	groupName = strings.TrimSpace(groupName)
	if userId <= 0 || groupName == "" {
		return nil, nil
	}
	if c == nil {
		subscription, err := GetActiveSubscriptionForRoute(userId, groupName)
		if err != nil || subscription == nil {
			return nil, err
		}
		outputLimit := subscription.MaxOutputTokens
		if outputLimit <= 0 {
			outputLimit = DefaultSubscriptionMaxOutputTokens
		}
		return &ActiveSubscriptionRoute{
			SubscriptionId:      subscription.Id,
			MaxOutputTokens:     outputLimit,
			AllowWalletOverflow: subscription.AllowWalletOverflow,
			Ratio:               subscription.RouteGroupRatios[groupName],
			CostRatio:           subscription.RouteGroupCostRatios[groupName],
		}, nil
	}
	snapshot, err := getUserSubscriptionRouteSnapshot(c, userId)
	if err != nil {
		return nil, err
	}
	return snapshot.activeSubscriptionRoute(groupName), nil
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
	groupName = strings.TrimSpace(groupName)
	if userId <= 0 || groupName == "" {
		return 0, 0, nil
	}
	if c == nil {
		return GetActiveSubscriptionConcurrency(userId, groupName)
	}
	snapshot, err := getUserSubscriptionRouteSnapshot(c, userId)
	if err != nil {
		return 0, 0, err
	}
	subscriptionId, limit := snapshot.concurrencyForGroup(groupName)
	return subscriptionId, limit, nil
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
			if snapshot.NextExpiry == 0 || snapshot.NextExpiry > common.GetTimestamp()+subscriptionExpiryClockMarginSeconds {
				return 0, nil
			}
		}
	}
	expired, err := ExpireDueSubscriptionsForUser(userId)
	invalidateUserSubscriptionRouteSnapshot(c)
	return expired, err
}
