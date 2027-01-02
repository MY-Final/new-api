package model

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	FreeGroupSettingOption         = "FreeGroupSetting"
	MaxFreeGroupRechargeTiers      = 20
	MaxFreeGroupRechargeWindowDays = 3650
	MaxFreeGroupDailyTokens        = 1_000_000_000_000
)

type FreeGroupRechargeTier struct {
	MinRechargeQuota int64 `json:"min_recharge_quota"`
	DailyLimit       int64 `json:"daily_limit"`
	DailyTokenLimit  int64 `json:"daily_token_limit,omitempty"`
}

type FreeGroupSetting struct {
	Enabled                   bool                    `json:"enabled"`
	Group                     string                  `json:"group"`
	DailyLimit                int64                   `json:"daily_limit"`
	UserLimit                 int64                   `json:"user_limit"`
	DailyTokenLimit           int64                   `json:"daily_token_limit,omitempty"`
	UserTokenLimit            int64                   `json:"user_token_limit,omitempty"`
	RechargeWindowDays        int                     `json:"recharge_window_days,omitempty"`
	SubscriberDailyLimit      int64                   `json:"subscriber_daily_limit,omitempty"`
	SubscriberDailyTokenLimit int64                   `json:"subscriber_daily_token_limit,omitempty"`
	RechargeTiers             []FreeGroupRechargeTier `json:"recharge_tiers,omitempty"`
	Weekly                    []FreeGroupWeeklySlot   `json:"weekly,omitempty"`
	Schedule                  []FreeGroupScheduleSlot `json:"schedule,omitempty"`
}

// FreeGroupWeeklySlot assigns a recurring weekday to a group. Weekday follows
// time.Weekday, where Sunday is 0.
type FreeGroupWeeklySlot struct {
	Weekday int    `json:"weekday"`
	Group   string `json:"group"`
}

// FreeGroupScheduleSlot overrides one calendar day and wins over Weekly.
type FreeGroupScheduleSlot struct {
	Date  string `json:"date"`
	Group string `json:"group"`
}

func ParseFreeGroupSetting(value string) (FreeGroupSetting, error) {
	var setting FreeGroupSetting
	if err := common.UnmarshalJsonStr(value, &setting); err != nil {
		return setting, err
	}
	if setting.DailyLimit < 0 || setting.DailyLimit > 1_000_000_000 ||
		setting.UserLimit < 0 || setting.UserLimit > 1_000_000_000 ||
		setting.DailyTokenLimit < 0 || setting.DailyTokenLimit > MaxFreeGroupDailyTokens ||
		setting.UserTokenLimit < 0 || setting.UserTokenLimit > MaxFreeGroupDailyTokens ||
		setting.RechargeWindowDays < 0 || setting.RechargeWindowDays > MaxFreeGroupRechargeWindowDays ||
		setting.SubscriberDailyLimit < 0 || setting.SubscriberDailyLimit > 1_000_000_000 ||
		setting.SubscriberDailyTokenLimit < 0 || setting.SubscriberDailyTokenLimit > MaxFreeGroupDailyTokens ||
		len(setting.RechargeTiers) > MaxFreeGroupRechargeTiers ||
		setting.Enabled && (setting.Group == "" || setting.Group == "auto" ||
			strings.TrimSpace(setting.Group) != setting.Group || (setting.DailyLimit == 0 && setting.DailyTokenLimit == 0)) {
		return setting, fmt.Errorf("invalid free group settings")
	}
	if len(setting.RechargeTiers) > 0 {
		thresholds := make(map[int64]struct{}, len(setting.RechargeTiers))
		for _, tier := range setting.RechargeTiers {
			if tier.MinRechargeQuota < 0 || tier.MinRechargeQuota > int64(common.MaxWalletQuota) ||
				tier.DailyLimit < 0 || tier.DailyLimit > 1_000_000_000 ||
				tier.DailyTokenLimit < 0 || tier.DailyTokenLimit > MaxFreeGroupDailyTokens {
				return setting, fmt.Errorf("invalid free group settings")
			}
			if _, ok := thresholds[tier.MinRechargeQuota]; ok {
				return setting, fmt.Errorf("invalid free group settings")
			}
			thresholds[tier.MinRechargeQuota] = struct{}{}
		}
		slices.SortFunc(setting.RechargeTiers, func(a, b FreeGroupRechargeTier) int {
			return cmp.Compare(a.MinRechargeQuota, b.MinRechargeQuota)
		})
	}
	if len(setting.Weekly) > 7 || len(setting.Schedule) > 366 {
		return setting, fmt.Errorf("invalid free group settings")
	}
	weekdays := make(map[int]struct{}, len(setting.Weekly))
	for _, slot := range setting.Weekly {
		if slot.Weekday < 0 || slot.Weekday > 6 ||
			slot.Group == "" || slot.Group == "auto" || strings.TrimSpace(slot.Group) != slot.Group {
			return setting, fmt.Errorf("invalid free group settings")
		}
		if _, ok := weekdays[slot.Weekday]; ok {
			return setting, fmt.Errorf("invalid free group settings")
		}
		weekdays[slot.Weekday] = struct{}{}
	}
	dates := make(map[string]struct{}, len(setting.Schedule))
	for _, slot := range setting.Schedule {
		date, err := time.Parse("2006-01-02", slot.Date)
		if err != nil || date.Format("2006-01-02") != slot.Date ||
			slot.Group == "" || slot.Group == "auto" || strings.TrimSpace(slot.Group) != slot.Group {
			return setting, fmt.Errorf("invalid free group settings")
		}
		if _, ok := dates[slot.Date]; ok {
			return setting, fmt.Errorf("invalid free group settings")
		}
		dates[slot.Date] = struct{}{}
	}
	return setting, nil
}

// Groups lists every group referenced by the default and the schedule so the
// option validator can reject groups that no longer exist.
func (setting FreeGroupSetting) Groups() []string {
	groups := make([]string, 0, 1+len(setting.Weekly)+len(setting.Schedule))
	if setting.Group != "" {
		groups = append(groups, setting.Group)
	}
	for _, slot := range setting.Weekly {
		groups = append(groups, slot.Group)
	}
	for _, slot := range setting.Schedule {
		groups = append(groups, slot.Group)
	}
	return groups
}

// LoadFreeGroupSetting reads the database so every node sees the same rules.
func LoadFreeGroupSetting() (FreeGroupSetting, error) {
	var option Option
	err := DB.Where(&Option{Key: FreeGroupSettingOption}).First(&option).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return FreeGroupSetting{}, nil
	}
	if err != nil {
		return FreeGroupSetting{}, err
	}
	return ParseFreeGroupSetting(option.Value)
}

// FreeGroupDailyUsage stores the shared counter under user ID zero and
// individual counters under the corresponding user ID.
type FreeGroupDailyUsage struct {
	Day            string `gorm:"primaryKey;size:10"`
	UserID         int    `gorm:"primaryKey;autoIncrement:false"`
	Count          int64  `gorm:"not null"`
	Tokens         int64  `gorm:"not null;default:0"`
	RejectedCount  int64  `gorm:"not null;default:0"`
	LastRejectedAt int64  `gorm:"not null;default:0"`
}

var errFreeGroupDailyLimit = errors.New("free group daily limit reached")

var freeGroupZone = time.FixedZone("UTC+8", 8*60*60)

func freeGroupDay(now time.Time) string {
	return now.In(freeGroupZone).Format("2006-01-02")
}

func freeGroupAssignment(setting FreeGroupSetting, now time.Time) (string, string) {
	if !setting.Enabled {
		return setting.Group, "default"
	}
	local := now.In(freeGroupZone)
	day := local.Format("2006-01-02")
	for _, slot := range setting.Schedule {
		if slot.Date == day {
			return slot.Group, "date"
		}
	}
	for _, slot := range setting.Weekly {
		if slot.Weekday == int(local.Weekday()) {
			return slot.Group, "weekly"
		}
	}
	return setting.Group, "default"
}

// ResolveFreeGroupSetting returns the group that is free on the given day.
// Date overrides win over weekly slots, and both win over the default group.
func ResolveFreeGroupSetting(setting FreeGroupSetting, now time.Time) FreeGroupSetting {
	setting.Group, _ = freeGroupAssignment(setting, now)
	return setting
}

type FreeGroupScheduleDay struct {
	Date       string `json:"date"`
	Group      string `json:"group"`
	Source     string `json:"source"`
	Enabled    bool   `json:"enabled"`
	DailyLimit int64  `json:"daily_limit"`
	UserLimit  int64  `json:"user_limit"`
}

// FreeGroupSchedule resolves every day in the inclusive range so clients can
// render the roster without duplicating the override rules.
func FreeGroupSchedule(setting FreeGroupSetting, from, to time.Time) []FreeGroupScheduleDay {
	days := make([]FreeGroupScheduleDay, 0, int(to.Sub(from).Hours()/24)+1)
	for day := from; !day.After(to); day = day.AddDate(0, 0, 1) {
		group, source := freeGroupAssignment(setting, day)
		days = append(days, FreeGroupScheduleDay{
			Date:       day.In(freeGroupZone).Format("2006-01-02"),
			Group:      group,
			Source:     source,
			Enabled:    setting.Enabled,
			DailyLimit: setting.DailyLimit,
			UserLimit:  setting.UserLimit,
		})
	}
	return days
}

func FreeGroupDailyCount(now time.Time) (int64, error) {
	count, _, err := freeGroupDailyStats(now, 0)
	return count, err
}

func FreeGroupDailyStats(now time.Time) (count int64, tokens int64, err error) {
	return freeGroupDailyStats(now, 0)
}

func FreeGroupUserDailyCount(now time.Time, userID int) (int64, error) {
	if userID <= 0 {
		return 0, nil
	}
	count, _, err := freeGroupDailyStats(now, userID)
	return count, err
}

func FreeGroupUserDailyStats(now time.Time, userID int) (count int64, tokens int64, err error) {
	if userID <= 0 {
		return 0, 0, nil
	}
	return freeGroupDailyStats(now, userID)
}

func freeGroupDailyStats(now time.Time, userID int) (int64, int64, error) {
	var usage FreeGroupDailyUsage
	err := DB.Where("day = ? AND user_id = ?", freeGroupDay(now), userID).First(&usage).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, 0, nil
	}
	return usage.Count, usage.Tokens, err
}

type FreeGroupUserUsage struct {
	UserID                int    `json:"user_id"`
	Username              string `json:"username"`
	Count                 int64  `json:"count"`
	Tokens                int64  `json:"tokens"`
	RejectedCount         int64  `json:"rejected_count"`
	LastRejectedAt        int64  `json:"last_rejected_at"`
	Limit                 int64  `json:"limit,omitempty"`
	Remaining             int64  `json:"remaining,omitempty"`
	TokenLimit            int64  `json:"token_limit,omitempty"`
	TokensRemaining       int64  `json:"tokens_remaining,omitempty"`
	Locked                bool   `json:"locked,omitempty"`
	PaidRechargeQuota     *int64 `json:"paid_recharge_quota,omitempty"`
	TierMinRechargeQuota  *int64 `json:"tier_min_recharge_quota,omitempty"`
	HasActiveSubscription bool   `json:"has_active_subscription,omitempty"`
	SubscriberApplied     bool   `json:"subscriber_applied,omitempty"`
}

// ListFreeGroupUserUsage returns the same reserved calls used by the limiter.
func ListFreeGroupUserUsage(day, username string, page *common.PageInfo) ([]FreeGroupUserUsage, int64, error) {
	query := DB.Table("free_group_daily_usages AS f").
		Joins("LEFT JOIN users AS u ON u.id = f.user_id").
		Where("f.day = ? AND f.user_id > ?", day, 0)
	if username != "" {
		query = query.Where("u.username LIKE ?", "%"+username+"%")
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	items := make([]FreeGroupUserUsage, 0)
	err := query.Select("f.user_id, COALESCE(u.username, '') AS username, f.count, f.tokens, f.rejected_count, f.last_rejected_at").
		Order("f.count DESC, f.tokens DESC, f.user_id ASC").
		Offset(page.GetStartIdx()).Limit(page.GetPageSize()).Scan(&items).Error
	return items, total, err
}

func RecordFreeGroupRejection(now time.Time, userID int) error {
	usage := FreeGroupDailyUsage{
		Day: freeGroupDay(now), UserID: userID, RejectedCount: 1, LastRejectedAt: now.Unix(),
	}
	rejectedCount := clause.Column{Table: clause.CurrentTable, Name: "rejected_count"}
	lastRejectedAt := clause.Column{Table: clause.CurrentTable, Name: "last_rejected_at"}
	return DB.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "day"}, {Name: "user_id"}},
		DoUpdates: clause.Assignments(map[string]any{
			"rejected_count":   gorm.Expr("? + 1", rejectedCount),
			"last_rejected_at": gorm.Expr("CASE WHEN ? < ? THEN ? ELSE ? END", lastRejectedAt, now.Unix(), now.Unix(), lastRejectedAt),
		}),
	}).Create(&usage).Error
}

type FreeGroupNextTier struct {
	MinRechargeQuota int64 `json:"min_recharge_quota"`
	DailyLimit       int64 `json:"daily_limit"`
	DailyTokenLimit  int64 `json:"daily_token_limit,omitempty"`
	RemainingQuota   int64 `json:"remaining_quota"`
}

type FreeGroupUserEntitlement struct {
	HasTierRules              bool
	EffectiveLimit            int64
	EffectiveTokenLimit       int64
	Locked                    bool
	PaidRechargeQuota         int64
	MatchedTierThreshold      *int64
	RechargeWindowDays        int
	HasActiveSubscription     bool
	SubscriberApplied         bool
	SubscriberDailyLimit      int64
	SubscriberDailyTokenLimit int64
	NextTier                  *FreeGroupNextTier
}

// UserHasActiveSubscription reports whether the user currently holds an active,
// unexpired subscription.
func UserHasActiveSubscription(userID int, nowUnix int64) (bool, error) {
	if DB == nil || userID <= 0 {
		return false, nil
	}
	var count int64
	err := DB.Model(&UserSubscription{}).
		Where("user_id = ? AND status = ? AND (end_time = 0 OR end_time > ?)", userID, "active", nowUnix).
		Limit(1).
		Count(&count).Error
	return count > 0, err
}

// UserHasActiveSubscriptionMap returns which users in userIDs currently hold
// an active, unexpired subscription.
func UserHasActiveSubscriptionMap(userIDs []int, nowUnix int64) (map[int]bool, error) {
	active := make(map[int]bool, len(userIDs))
	if DB == nil || len(userIDs) == 0 {
		return active, nil
	}
	var ids []int
	err := DB.Model(&UserSubscription{}).
		Distinct("user_id").
		Where("user_id IN ? AND status = ? AND (end_time = 0 OR end_time > ?)", userIDs, "active", nowUnix).
		Pluck("user_id", &ids).Error
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		active[id] = true
	}
	return active, nil
}

func computeFreeGroupUserEntitlement(setting FreeGroupSetting, paid int64, hasSub bool) FreeGroupUserEntitlement {
	if len(setting.RechargeTiers) == 0 && setting.SubscriberDailyLimit <= 0 && setting.SubscriberDailyTokenLimit <= 0 {
		return FreeGroupUserEntitlement{
			EffectiveLimit:      setting.UserLimit,
			EffectiveTokenLimit: setting.UserTokenLimit,
		}
	}

	entitlement := FreeGroupUserEntitlement{
		HasTierRules:              true,
		PaidRechargeQuota:         paid,
		RechargeWindowDays:        setting.RechargeWindowDays,
		HasActiveSubscription:     hasSub,
		SubscriberDailyLimit:      setting.SubscriberDailyLimit,
		SubscriberDailyTokenLimit: setting.SubscriberDailyTokenLimit,
	}

	if len(setting.RechargeTiers) > 0 {
		var tierLimit, tierTokenLimit int64
		bestThreshold := int64(-1)
		for _, tier := range setting.RechargeTiers {
			if entitlement.PaidRechargeQuota >= tier.MinRechargeQuota && tier.MinRechargeQuota > bestThreshold {
				bestThreshold = tier.MinRechargeQuota
				tierLimit = tier.DailyLimit
				tierTokenLimit = tier.DailyTokenLimit
			}
		}
		if bestThreshold >= 0 {
			threshold := bestThreshold
			entitlement.MatchedTierThreshold = &threshold
		}
		entitlement.EffectiveLimit = tierLimit
		entitlement.EffectiveTokenLimit = tierTokenLimit
		if entitlement.HasActiveSubscription {
			if setting.SubscriberDailyLimit > entitlement.EffectiveLimit {
				entitlement.EffectiveLimit = setting.SubscriberDailyLimit
				entitlement.SubscriberApplied = true
			}
			if setting.SubscriberDailyTokenLimit > entitlement.EffectiveTokenLimit {
				entitlement.EffectiveTokenLimit = setting.SubscriberDailyTokenLimit
				entitlement.SubscriberApplied = true
			}
		}
		entitlement.Locked = entitlement.EffectiveLimit == 0 && entitlement.EffectiveTokenLimit == 0
	} else {
		entitlement.EffectiveLimit = setting.UserLimit
		entitlement.EffectiveTokenLimit = setting.UserTokenLimit
		if entitlement.HasActiveSubscription {
			if entitlement.EffectiveLimit > 0 && setting.SubscriberDailyLimit > entitlement.EffectiveLimit {
				entitlement.EffectiveLimit = setting.SubscriberDailyLimit
				entitlement.SubscriberApplied = true
			}
			if entitlement.EffectiveTokenLimit > 0 && setting.SubscriberDailyTokenLimit > entitlement.EffectiveTokenLimit {
				entitlement.EffectiveTokenLimit = setting.SubscriberDailyTokenLimit
				entitlement.SubscriberApplied = true
			}
		}
	}

	for _, tier := range setting.RechargeTiers {
		improvesCalls := tier.DailyLimit > entitlement.EffectiveLimit
		improvesTokens := tier.DailyTokenLimit > entitlement.EffectiveTokenLimit
		if tier.MinRechargeQuota > entitlement.PaidRechargeQuota && (improvesCalls || improvesTokens) {
			if entitlement.NextTier == nil || tier.MinRechargeQuota < entitlement.NextTier.MinRechargeQuota {
				entitlement.NextTier = &FreeGroupNextTier{
					MinRechargeQuota: tier.MinRechargeQuota,
					DailyLimit:       tier.DailyLimit,
					DailyTokenLimit:  tier.DailyTokenLimit,
					RemainingQuota:   tier.MinRechargeQuota - entitlement.PaidRechargeQuota,
				}
			}
		}
	}

	return entitlement
}

// ResolveFreeGroupUserEntitlement computes a user's effective daily free-group
// call and token limits from configured recharge tiers and optional
// active-subscription entitlement. When neither recharge tiers nor subscriber
// limits are configured, it falls back directly to setting.UserLimit /
// setting.UserTokenLimit with no extra DB queries.
func ResolveFreeGroupUserEntitlement(setting FreeGroupSetting, userID int, now time.Time) (FreeGroupUserEntitlement, error) {
	if len(setting.RechargeTiers) == 0 && setting.SubscriberDailyLimit <= 0 && setting.SubscriberDailyTokenLimit <= 0 {
		return computeFreeGroupUserEntitlement(setting, 0, false), nil
	}

	var paid int64
	if len(setting.RechargeTiers) > 0 {
		var sinceUnix int64
		if setting.RechargeWindowDays > 0 {
			sinceUnix = now.Unix() - int64(setting.RechargeWindowDays)*86400
		}
		var err error
		paid, err = UserPaidRechargeQuota(userID, sinceUnix)
		if err != nil {
			return FreeGroupUserEntitlement{}, err
		}
	}

	var hasSub bool
	if setting.SubscriberDailyLimit > 0 || setting.SubscriberDailyTokenLimit > 0 {
		var err error
		hasSub, err = UserHasActiveSubscription(userID, now.Unix())
		if err != nil {
			return FreeGroupUserEntitlement{}, err
		}
	}

	return computeFreeGroupUserEntitlement(setting, paid, hasSub), nil
}

// ResolveFreeGroupUserEntitlements resolves effective daily entitlements for a
// batch of users using constant-count database queries.
func ResolveFreeGroupUserEntitlements(setting FreeGroupSetting, userIDs []int, now time.Time) (map[int]FreeGroupUserEntitlement, error) {
	result := make(map[int]FreeGroupUserEntitlement, len(userIDs))
	if len(userIDs) == 0 {
		return result, nil
	}
	if len(setting.RechargeTiers) == 0 && setting.SubscriberDailyLimit <= 0 && setting.SubscriberDailyTokenLimit <= 0 {
		base := computeFreeGroupUserEntitlement(setting, 0, false)
		for _, id := range userIDs {
			result[id] = base
		}
		return result, nil
	}

	var paidMap map[int]int64
	if len(setting.RechargeTiers) > 0 {
		var sinceUnix int64
		if setting.RechargeWindowDays > 0 {
			sinceUnix = now.Unix() - int64(setting.RechargeWindowDays)*86400
		}
		var err error
		paidMap, err = UserPaidRechargeQuotaMap(userIDs, sinceUnix)
		if err != nil {
			return nil, err
		}
	}

	var subMap map[int]bool
	if setting.SubscriberDailyLimit > 0 || setting.SubscriberDailyTokenLimit > 0 {
		var err error
		subMap, err = UserHasActiveSubscriptionMap(userIDs, now.Unix())
		if err != nil {
			return nil, err
		}
	}

	for _, id := range userIDs {
		result[id] = computeFreeGroupUserEntitlement(setting, paidMap[id], subMap[id])
	}
	return result, nil
}

// ReserveFreeGroupDailyCall atomically reserves one call from both call limits.
// A zero user limit disables the individual limit.
func ReserveFreeGroupDailyCall(now time.Time, userID int, globalLimit, userLimit int64) (bool, error) {
	return ReserveFreeGroupDailyUsage(now, userID, globalLimit, userLimit, 0, 0)
}

// ReserveFreeGroupDailyUsage atomically reserves one call while checking both
// call-count limits and accumulated token limits for the site (user_id=0) and
// the requesting user. A zero limit disables that dimension.
func ReserveFreeGroupDailyUsage(now time.Time, userID int, globalLimit, userLimit, globalTokenLimit, userTokenLimit int64) (bool, error) {
	if userID <= 0 || (globalLimit <= 0 && globalTokenLimit <= 0) ||
		globalLimit < 0 || userLimit < 0 || globalTokenLimit < 0 || userTokenLimit < 0 {
		return false, errors.New("invalid free group daily limit")
	}
	day := freeGroupDay(now)
	err := DB.Transaction(func(tx *gorm.DB) error {
		for _, id := range []int{0, userID} {
			usage := FreeGroupDailyUsage{Day: day, UserID: id}
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&usage).Error; err != nil {
				return err
			}
			callLimit := globalLimit
			tokenLimit := globalTokenLimit
			if id != 0 {
				callLimit = userLimit
				tokenLimit = userTokenLimit
			}
			query := tx.Model(&FreeGroupDailyUsage{}).Where("day = ? AND user_id = ?", day, id)
			if callLimit > 0 {
				query = query.Where("count < ?", callLimit)
			}
			if tokenLimit > 0 {
				query = query.Where("tokens < ?", tokenLimit)
			}
			result := query.UpdateColumn("count", gorm.Expr("count + ?", 1))
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != 1 {
				return errFreeGroupDailyLimit
			}
		}
		return nil
	})
	if errors.Is(err, errFreeGroupDailyLimit) {
		return false, nil
	}
	return err == nil, err
}

// AddFreeGroupDailyTokens atomically adds settled total tokens to both the
// shared site counter (user_id=0) and the user's daily counter.
func AddFreeGroupDailyTokens(day string, userID int, tokens int64) error {
	if DB == nil || day == "" || userID <= 0 || tokens <= 0 {
		return nil
	}
	tokensCol := clause.Column{Table: clause.CurrentTable, Name: "tokens"}
	return DB.Transaction(func(tx *gorm.DB) error {
		for _, id := range []int{0, userID} {
			usage := FreeGroupDailyUsage{Day: day, UserID: id, Tokens: tokens}
			if err := tx.Clauses(clause.OnConflict{
				Columns: []clause.Column{{Name: "day"}, {Name: "user_id"}},
				DoUpdates: clause.Assignments(map[string]any{
					"tokens": gorm.Expr("? + ?", tokensCol, tokens),
				}),
			}).Create(&usage).Error; err != nil {
				return err
			}
		}
		return nil
	})
}
