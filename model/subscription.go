package model

import (
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/pkg/cachex"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/samber/hot"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

const (
	DefaultSubscriptionMaxOutputTokens = 4096
	MaxSubscriptionOutputTokens        = math.MaxInt32 / 2
)

// Subscription duration units
const (
	SubscriptionDurationYear   = "year"
	SubscriptionDurationMonth  = "month"
	SubscriptionDurationDay    = "day"
	SubscriptionDurationHour   = "hour"
	SubscriptionDurationCustom = "custom"
)

// Subscription quota reset period
const (
	SubscriptionResetNever   = "never"
	SubscriptionResetDaily   = "daily"
	SubscriptionResetWeekly  = "weekly"
	SubscriptionResetMonthly = "monthly"
	SubscriptionResetCustom  = "custom"
)

var (
	ErrSubscriptionOrderNotFound      = errors.New("subscription order not found")
	ErrSubscriptionOrderStatusInvalid = errors.New("subscription order status invalid")
	ErrSubscriptionPlanInUse          = common.NewMessage("Subscription plans that have user subscriptions or orders cannot be deleted. Disable the plan instead.")
)

const (
	subscriptionPlanCacheNamespace     = "new-api:subscription_plan:v1"
	subscriptionPlanInfoCacheNamespace = "new-api:subscription_plan_info:v1"
)

var (
	subscriptionPlanCacheOnce     sync.Once
	subscriptionPlanInfoCacheOnce sync.Once

	subscriptionPlanCache     *cachex.HybridCache[SubscriptionPlan]
	subscriptionPlanInfoCache *cachex.HybridCache[SubscriptionPlanInfo]
)

func subscriptionPlanCacheTTL() time.Duration {
	ttlSeconds := common.GetEnvOrDefault("SUBSCRIPTION_PLAN_CACHE_TTL", 300)
	if ttlSeconds <= 0 {
		ttlSeconds = 300
	}
	return time.Duration(ttlSeconds) * time.Second
}

func subscriptionPlanInfoCacheTTL() time.Duration {
	ttlSeconds := common.GetEnvOrDefault("SUBSCRIPTION_PLAN_INFO_CACHE_TTL", 120)
	if ttlSeconds <= 0 {
		ttlSeconds = 120
	}
	return time.Duration(ttlSeconds) * time.Second
}

func subscriptionPlanCacheCapacity() int {
	capacity := common.GetEnvOrDefault("SUBSCRIPTION_PLAN_CACHE_CAP", 5000)
	if capacity <= 0 {
		capacity = 5000
	}
	return capacity
}

func subscriptionPlanInfoCacheCapacity() int {
	capacity := common.GetEnvOrDefault("SUBSCRIPTION_PLAN_INFO_CACHE_CAP", 10000)
	if capacity <= 0 {
		capacity = 10000
	}
	return capacity
}

func getSubscriptionPlanCache() *cachex.HybridCache[SubscriptionPlan] {
	subscriptionPlanCacheOnce.Do(func() {
		ttl := subscriptionPlanCacheTTL()
		subscriptionPlanCache = cachex.NewHybridCache[SubscriptionPlan](cachex.HybridCacheConfig[SubscriptionPlan]{
			Namespace: cachex.Namespace(subscriptionPlanCacheNamespace),
			Redis:     common.RDB,
			RedisEnabled: func() bool {
				return common.RedisEnabled && common.RDB != nil
			},
			RedisCodec: cachex.JSONCodec[SubscriptionPlan]{},
			Memory: func() *hot.HotCache[string, SubscriptionPlan] {
				return hot.NewHotCache[string, SubscriptionPlan](hot.LRU, subscriptionPlanCacheCapacity()).
					WithTTL(ttl).
					WithJanitor().
					Build()
			},
		})
	})
	return subscriptionPlanCache
}

func getSubscriptionPlanInfoCache() *cachex.HybridCache[SubscriptionPlanInfo] {
	subscriptionPlanInfoCacheOnce.Do(func() {
		ttl := subscriptionPlanInfoCacheTTL()
		subscriptionPlanInfoCache = cachex.NewHybridCache[SubscriptionPlanInfo](cachex.HybridCacheConfig[SubscriptionPlanInfo]{
			Namespace: cachex.Namespace(subscriptionPlanInfoCacheNamespace),
			Redis:     common.RDB,
			RedisEnabled: func() bool {
				return common.RedisEnabled && common.RDB != nil
			},
			RedisCodec: cachex.JSONCodec[SubscriptionPlanInfo]{},
			Memory: func() *hot.HotCache[string, SubscriptionPlanInfo] {
				return hot.NewHotCache[string, SubscriptionPlanInfo](hot.LRU, subscriptionPlanInfoCacheCapacity()).
					WithTTL(ttl).
					WithJanitor().
					Build()
			},
		})
	})
	return subscriptionPlanInfoCache
}

func subscriptionPlanCacheKey(id int) string {
	if id <= 0 {
		return ""
	}
	return strconv.Itoa(id)
}

// InvalidateSubscriptionPlanCache drops a plan written on this node from the
// cache and tells the other nodes to drop their copies.
func InvalidateSubscriptionPlanCache(planId int) {
	if planId <= 0 {
		return
	}
	cache := getSubscriptionPlanCache()
	_, _ = cache.DeleteMany([]string{subscriptionPlanCacheKey(planId)})
	infoCache := getSubscriptionPlanInfoCache()
	_ = infoCache.Purge()
	BumpSyncTopic(SyncTopicSubscriptionPlans)
}

// PurgeSubscriptionPlanCache drops every cached plan, so the next reads load
// them from the database.
func PurgeSubscriptionPlanCache() error {
	if err := getSubscriptionPlanCache().Purge(); err != nil {
		return err
	}
	return getSubscriptionPlanInfoCache().Purge()
}

func DeleteSubscriptionPlan(planId int) error {
	if planId <= 0 {
		return errors.New("invalid plan id")
	}
	err := DB.Transaction(func(tx *gorm.DB) error {
		var plan SubscriptionPlan
		if err := lockForUpdate(tx).
			Select("id").
			Where("id = ?", planId).
			First(&plan).Error; err != nil {
			return err
		}

		var subscriptionCount int64
		if err := tx.Model(&UserSubscription{}).
			Where("plan_id = ?", planId).
			Count(&subscriptionCount).Error; err != nil {
			return err
		}
		if subscriptionCount > 0 {
			return ErrSubscriptionPlanInUse
		}

		var orderCount int64
		if err := tx.Model(&SubscriptionOrder{}).
			Where("plan_id = ?", planId).
			Count(&orderCount).Error; err != nil {
			return err
		}
		if orderCount > 0 {
			return ErrSubscriptionPlanInUse
		}

		if err := tx.Where("plan_id = ?", planId).
			Delete(&SubscriptionPlanQuotaWindow{}).Error; err != nil {
			return err
		}
		if err := tx.Where("plan_id = ?", planId).
			Delete(&SubscriptionPlanRouteGroup{}).Error; err != nil {
			return err
		}
		result := tx.Where("id = ?", planId).Delete(&SubscriptionPlan{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return nil
	})
	if err != nil {
		return err
	}
	InvalidateSubscriptionPlanCache(planId)
	return nil
}

// Subscription plan
type SubscriptionPlan struct {
	Id int `json:"id"`

	Title    string `json:"title" gorm:"type:varchar(128);not null"`
	Subtitle string `json:"subtitle" gorm:"type:varchar(255);default:''"`

	// Display money amount (follow existing code style: float64 for money)
	PriceAmount float64 `json:"price_amount" gorm:"type:decimal(10,6);not null;default:0"`
	Currency    string  `json:"currency" gorm:"type:varchar(8);not null;default:'CNY'"`

	DurationUnit  string `json:"duration_unit" gorm:"type:varchar(16);not null;default:'month'"`
	DurationValue int    `json:"duration_value" gorm:"type:int;not null;default:1"`
	CustomSeconds int64  `json:"custom_seconds" gorm:"type:bigint;not null;default:0"`

	Enabled bool `json:"enabled" gorm:"not null"`
	// EnabledExplicit distinguishes an explicit false from a missing value.
	// It is request-only state and is never persisted.
	EnabledExplicit bool `json:"-" gorm:"-:all"`
	SortOrder       int  `json:"sort_order" gorm:"type:int;default:0"`

	AllowBalancePay *bool `json:"allow_balance_pay"`

	// Allow falling back to wallet balance after subscription quota is exhausted (empty = true)
	AllowWalletOverflow *bool `json:"allow_wallet_overflow"`

	StripePriceId         string `json:"stripe_price_id" gorm:"type:varchar(128);default:''"`
	CreemProductId        string `json:"creem_product_id" gorm:"type:varchar(128);default:''"`
	WaffoPancakeProductId string `json:"waffo_pancake_product_id" gorm:"type:varchar(128);default:''"`

	// Max purchases per user (0 = unlimited)
	MaxPurchasePerUser int `json:"max_purchase_per_user" gorm:"type:int;default:0"`

	// Maximum concurrent requests for one user while this plan is active.
	// 0 means no plan-level concurrency limit.
	MaxConcurrency  int `json:"max_concurrency" gorm:"type:int;not null;default:0"`
	MaxOutputTokens int `json:"max_output_tokens" gorm:"type:int;not null;default:0"`

	// Upgrade user group after purchase (empty = no change)
	UpgradeGroup string `json:"upgrade_group" gorm:"type:varchar(64);default:''"`

	// Downgrade user group on expiry (empty = revert to the group held before purchase)
	DowngradeGroup string `json:"downgrade_group" gorm:"type:varchar(64);default:''"`

	// Total quota (amount in quota units, 0 = unlimited)
	TotalAmount int64 `json:"total_amount" gorm:"type:bigint;not null;default:0"`

	// Quota reset period for plan
	QuotaResetPeriod        string `json:"quota_reset_period" gorm:"type:varchar(16);default:'never'"`
	QuotaResetCustomSeconds int64  `json:"quota_reset_custom_seconds" gorm:"type:bigint;default:0"`

	// Rolling quota windows. An empty list keeps the legacy TotalAmount and
	// QuotaResetPeriod behavior. Non-empty lists are authoritative.
	QuotaWindows []SubscriptionQuotaWindow `json:"quota_windows" gorm:"-:all"`

	// Route groups whose channels can consume this subscription. The upgrade
	// group is only the account qualification group and may have no channels.
	RouteGroups []string `json:"route_groups" gorm:"-:all"`
	// Optional per-route-group multipliers used only for subscription quota.
	// Zero inherits the route group's normal multiplier.
	RouteGroupRatios map[string]float64 `json:"route_group_ratios" gorm:"-:all"`
	// Optional per-route-group upstream cost multipliers used by the business
	// overview. Zero means the cost is unknown and is excluded from estimates.
	RouteGroupCostRatios map[string]float64 `json:"route_group_cost_ratios" gorm:"-:all"`

	CreatedAt int64 `json:"created_at" gorm:"bigint"`
	UpdatedAt int64 `json:"updated_at" gorm:"bigint"`
}

func (p *SubscriptionPlan) UnmarshalJSON(data []byte) error {
	type planAlias SubscriptionPlan
	*p = SubscriptionPlan{}
	aux := struct {
		*planAlias
		Enabled *bool `json:"enabled"`
	}{
		planAlias: (*planAlias)(p),
	}
	if err := common.Unmarshal(data, &aux); err != nil {
		return err
	}
	if aux.Enabled != nil {
		p.Enabled = *aux.Enabled
		p.EnabledExplicit = true
	}
	return nil
}

func (p *SubscriptionPlan) BeforeCreate(tx *gorm.DB) error {
	if !p.EnabledExplicit {
		p.Enabled = true
	}
	now := common.GetTimestamp()
	p.CreatedAt = now
	p.UpdatedAt = now
	return nil
}

func (p *SubscriptionPlan) BeforeUpdate(tx *gorm.DB) error {
	p.UpdatedAt = common.GetTimestamp()
	return nil
}

func (p *SubscriptionPlan) NormalizeDefaults() {
	if p.MaxOutputTokens <= 0 {
		p.MaxOutputTokens = DefaultSubscriptionMaxOutputTokens
	}
	if p.AllowBalancePay == nil {
		p.AllowBalancePay = common.GetPointer(true)
	}
	if p.AllowWalletOverflow == nil {
		p.AllowWalletOverflow = common.GetPointer(true)
	}
}

// Subscription order (payment -> webhook -> create UserSubscription)
type SubscriptionOrder struct {
	Id     int     `json:"id"`
	UserId int     `json:"user_id" gorm:"index"`
	PlanId int     `json:"plan_id" gorm:"index"`
	Money  float64 `json:"money"`

	TradeNo         string `json:"trade_no" gorm:"unique;type:varchar(255);index"`
	PaymentMethod   string `json:"payment_method" gorm:"type:varchar(50)"`
	PaymentProvider string `json:"payment_provider" gorm:"type:varchar(50);default:''"`
	Status          string `json:"status"`
	CreateTime      int64  `json:"create_time"`
	CompleteTime    int64  `json:"complete_time"`

	ProviderPayload string `json:"provider_payload" gorm:"type:text"`
}

func (o *SubscriptionOrder) Insert() error {
	if o.CreateTime == 0 {
		o.CreateTime = common.GetTimestamp()
	}
	return DB.Create(o).Error
}

func (o *SubscriptionOrder) Update() error {
	return DB.Save(o).Error
}

func GetSubscriptionOrderByTradeNo(tradeNo string) *SubscriptionOrder {
	if tradeNo == "" {
		return nil
	}
	var order SubscriptionOrder
	if err := DB.Where("trade_no = ?", tradeNo).First(&order).Error; err != nil {
		return nil
	}
	return &order
}

// User subscription instance
type UserSubscription struct {
	Id     int `json:"id"`
	UserId int `json:"user_id" gorm:"index;index:idx_user_sub_active,priority:1"`
	PlanId int `json:"plan_id" gorm:"index"`

	AmountTotal int64 `json:"amount_total" gorm:"type:bigint;not null;default:0"`
	AmountUsed  int64 `json:"amount_used" gorm:"type:bigint;not null;default:0"`
	// API responses replace AmountUsed with settled usage. These response-only
	// fields expose the in-flight reservation and the persisted total.
	AmountReserved         int64 `json:"amount_reserved" gorm:"-:all"`
	AmountUsedWithReserved int64 `json:"amount_used_with_reserved,omitempty" gorm:"-:all"`

	StartTime int64  `json:"start_time" gorm:"bigint"`
	EndTime   int64  `json:"end_time" gorm:"bigint;index;index:idx_user_sub_active,priority:3"`
	Status    string `json:"status" gorm:"type:varchar(32);index;index:idx_user_sub_active,priority:2"` // active/expired/cancelled

	Source string `json:"source" gorm:"type:varchar(32);default:'order'"` // order/admin

	LastResetTime int64 `json:"last_reset_time" gorm:"type:bigint;default:0"`
	NextResetTime int64 `json:"next_reset_time" gorm:"type:bigint;default:0;index"`

	UpgradeGroup  string `json:"upgrade_group" gorm:"type:varchar(64);default:''"`
	PrevUserGroup string `json:"prev_user_group" gorm:"type:varchar(64);default:''"`

	// Downgrade target group on expiry (snapshot from plan; empty = revert to PrevUserGroup)
	DowngradeGroup string `json:"downgrade_group" gorm:"type:varchar(64);default:''"`

	// Whether wallet fallback is allowed after this subscription's quota is exhausted (snapshot from plan)
	AllowWalletOverflow bool `json:"allow_wallet_overflow"`

	// Plan-level concurrency is snapshotted at purchase time.
	MaxConcurrency  int `json:"max_concurrency" gorm:"type:int;not null;default:0"`
	MaxOutputTokens int `json:"max_output_tokens" gorm:"type:int;not null;default:0"`

	// Allowed routing groups are snapshotted at purchase time.
	RouteGroups []string `json:"route_groups" gorm:"-:all"`
	// Subscription-only route multipliers are snapshotted with RouteGroups.
	RouteGroupRatios map[string]float64 `json:"route_group_ratios" gorm:"-:all"`
	// Upstream cost multipliers snapshotted with RouteGroups. Internal only:
	// these must never be exposed through user-facing subscription APIs.
	RouteGroupCostRatios map[string]float64 `json:"-" gorm:"-:all"`

	// Computed rolling quota state returned by subscription APIs.
	QuotaWindows []SubscriptionQuotaWindowUsage `json:"quota_windows" gorm:"-:all"`

	CreatedAt int64 `json:"created_at" gorm:"bigint"`
	UpdatedAt int64 `json:"updated_at" gorm:"bigint"`
}

func (s *UserSubscription) BeforeCreate(tx *gorm.DB) error {
	now := common.GetTimestamp()
	s.CreatedAt = now
	s.UpdatedAt = now
	return nil
}

func (s *UserSubscription) BeforeUpdate(tx *gorm.DB) error {
	s.UpdatedAt = common.GetTimestamp()
	return nil
}

type SubscriptionSummary struct {
	Subscription *UserSubscription `json:"subscription"`
}

type SubscriptionResetResult struct {
	PlanId           int    `json:"plan_id"`
	MatchedCount     int    `json:"matched_count"`
	ResetCount       int    `json:"reset_count"`
	UserCount        int    `json:"user_count"`
	AdvanceResetTime bool   `json:"advance_reset_time"`
	PlanTitle        string `json:"-"`
	AffectedUserIds  []int  `json:"-"`
}

func calcPlanEndTime(start time.Time, plan *SubscriptionPlan) (int64, error) {
	if plan == nil {
		return 0, errors.New("plan is nil")
	}
	if plan.DurationValue <= 0 && plan.DurationUnit != SubscriptionDurationCustom {
		return 0, errors.New("duration_value must be > 0")
	}
	switch plan.DurationUnit {
	case SubscriptionDurationYear:
		return start.AddDate(plan.DurationValue, 0, 0).Unix(), nil
	case SubscriptionDurationMonth:
		return start.AddDate(0, plan.DurationValue, 0).Unix(), nil
	case SubscriptionDurationDay:
		return start.Add(time.Duration(plan.DurationValue) * 24 * time.Hour).Unix(), nil
	case SubscriptionDurationHour:
		return start.Add(time.Duration(plan.DurationValue) * time.Hour).Unix(), nil
	case SubscriptionDurationCustom:
		if plan.CustomSeconds <= 0 {
			return 0, errors.New("custom_seconds must be > 0")
		}
		return start.Add(time.Duration(plan.CustomSeconds) * time.Second).Unix(), nil
	default:
		return 0, fmt.Errorf("invalid duration_unit: %s", plan.DurationUnit)
	}
}

func NormalizeResetPeriod(period string) string {
	switch strings.TrimSpace(period) {
	case SubscriptionResetDaily, SubscriptionResetWeekly, SubscriptionResetMonthly, SubscriptionResetCustom:
		return strings.TrimSpace(period)
	default:
		return SubscriptionResetNever
	}
}

func calcNextResetTime(base time.Time, plan *SubscriptionPlan, endUnix int64) int64 {
	if plan == nil {
		return 0
	}
	period := NormalizeResetPeriod(plan.QuotaResetPeriod)
	if period == SubscriptionResetNever {
		return 0
	}
	var next time.Time
	switch period {
	case SubscriptionResetDaily:
		next = time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, base.Location()).
			AddDate(0, 0, 1)
	case SubscriptionResetWeekly:
		// Align to next Monday 00:00
		weekday := int(base.Weekday()) // Sunday=0
		// Convert to Monday=1..Sunday=7
		if weekday == 0 {
			weekday = 7
		}
		daysUntil := 8 - weekday
		next = time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, base.Location()).
			AddDate(0, 0, daysUntil)
	case SubscriptionResetMonthly:
		// Align to first day of next month 00:00
		next = time.Date(base.Year(), base.Month(), 1, 0, 0, 0, 0, base.Location()).
			AddDate(0, 1, 0)
	case SubscriptionResetCustom:
		if plan.QuotaResetCustomSeconds <= 0 {
			return 0
		}
		next = base.Add(time.Duration(plan.QuotaResetCustomSeconds) * time.Second)
	default:
		return 0
	}
	if endUnix > 0 && next.Unix() > endUnix {
		return 0
	}
	return next.Unix()
}

func GetSubscriptionPlanById(id int) (*SubscriptionPlan, error) {
	return getSubscriptionPlanByIdTx(nil, id)
}

func getSubscriptionPlanByIdTx(tx *gorm.DB, id int) (*SubscriptionPlan, error) {
	if id <= 0 {
		return nil, errors.New("invalid plan id")
	}
	key := subscriptionPlanCacheKey(id)
	if key != "" {
		if cached, found, err := getSubscriptionPlanCache().Get(key); err == nil && found {
			cached.NormalizeDefaults()
			return &cached, nil
		}
	}
	var plan SubscriptionPlan
	query := DB
	if tx != nil {
		query = tx
	}
	if err := query.Where("id = ?", id).First(&plan).Error; err != nil {
		return nil, err
	}
	if err := LoadSubscriptionPlanQuotaWindowsTx(query, &plan); err != nil {
		return nil, err
	}
	if err := LoadSubscriptionPlanRouteGroupsTx(query, &plan); err != nil {
		return nil, err
	}
	plan.NormalizeDefaults()
	_ = getSubscriptionPlanCache().SetWithTTL(key, plan, subscriptionPlanCacheTTL())
	return &plan, nil
}

func CountUserSubscriptionsByPlan(userId int, planId int) (int64, error) {
	if userId <= 0 || planId <= 0 {
		return 0, errors.New("invalid userId or planId")
	}
	var count int64
	if err := DB.Model(&UserSubscription{}).
		Where("user_id = ? AND plan_id = ?", userId, planId).
		Count(&count).Error; err != nil {
		return 0, err
	}
	return count, nil
}

func getUserGroupByIdTx(tx *gorm.DB, userId int) (string, error) {
	if userId <= 0 {
		return "", errors.New("invalid userId")
	}
	if tx == nil {
		tx = DB
	}
	var group string
	if err := lockForUpdate(tx).Model(&User{}).Where("id = ?", userId).Select(commonGroupCol).Find(&group).Error; err != nil {
		return "", err
	}
	return group, nil
}

func downgradeUserGroupForSubscriptionTx(tx *gorm.DB, sub *UserSubscription, now int64) (string, error) {
	if tx == nil || sub == nil {
		return "", errors.New("invalid downgrade args")
	}
	downgradeGroup := strings.TrimSpace(sub.DowngradeGroup)
	upgradeGroup := strings.TrimSpace(sub.UpgradeGroup)
	// Nothing to do if neither an explicit downgrade target nor an upgrade snapshot exists.
	if downgradeGroup == "" && upgradeGroup == "" {
		return "", nil
	}
	currentGroup, err := getUserGroupByIdTx(tx, sub.UserId)
	if err != nil {
		return "", err
	}
	// If another active upgraded subscription exists, keep the current group.
	var activeSub UserSubscription
	activeQuery := tx.Where("user_id = ? AND status = ? AND end_time > ? AND id <> ? AND upgrade_group <> ''",
		sub.UserId, "active", now, sub.Id).
		Order("end_time desc, id desc").
		Limit(1).
		Find(&activeSub)
	if activeQuery.Error != nil {
		return "", activeQuery.Error
	}
	if activeQuery.RowsAffected > 0 {
		return "", nil
	}
	// Determine the downgrade target: an explicit downgrade group takes precedence,
	// otherwise revert to the group held before purchase (legacy behavior).
	target := downgradeGroup
	if target == "" {
		// Legacy behavior: only revert when the subscription actually elevated the user.
		if currentGroup != upgradeGroup {
			return "", nil
		}
		target = strings.TrimSpace(sub.PrevUserGroup)
	}
	if target == "" || target == currentGroup {
		return "", nil
	}
	if err := tx.Model(&User{}).Where("id = ?", sub.UserId).
		Update("group", target).Error; err != nil {
		return "", err
	}
	return target, nil
}

type UserSubscriptionMutation struct {
	Subscription *UserSubscription
	Renewed      bool
	GroupChanged bool
}

var ErrActiveSubscriptionConflict = errors.New("An active subscription with remaining quota already exists for another plan")

// userSubscriptionExhaustedTx reports whether a subscription has no spendable
// quota left. A finite lifetime total is authoritative; otherwise every
// rolling window must be full.
func userSubscriptionExhaustedTx(tx *gorm.DB, sub *UserSubscription, now int64) (bool, error) {
	if sub == nil {
		return false, errors.New("invalid subscription")
	}
	if sub.AmountTotal > 0 {
		return sub.AmountUsed >= sub.AmountTotal, nil
	}
	windows, err := LoadUserSubscriptionQuotaWindowsTx(tx, sub.Id)
	if err != nil {
		return false, err
	}
	if len(windows) == 0 {
		return false, nil
	}
	for _, window := range windows {
		used, _, err := subscriptionUsageSinceTx(tx, sub.Id, now-window.WindowSeconds)
		if err != nil {
			return false, err
		}
		if used < window.QuotaLimit {
			return false, nil
		}
	}
	return true, nil
}

func UpsertUserSubscriptionFromPlanTx(tx *gorm.DB, userId int, plan *SubscriptionPlan, source string) (*UserSubscriptionMutation, error) {
	return upsertUserSubscriptionFromPlanTx(tx, userId, plan, source, false)
}

// upsertUserSubscriptionFromPlanTx creates, renews, or replaces a user's
// subscription. replaceExisting lets a caller switch away from an active plan
// that still has quota; the old subscription's remaining quota is forfeited.
func upsertUserSubscriptionFromPlanTx(tx *gorm.DB, userId int, plan *SubscriptionPlan, source string, replaceExisting bool) (*UserSubscriptionMutation, error) {
	if tx == nil {
		return nil, errors.New("tx is nil")
	}
	if plan == nil || plan.Id == 0 {
		return nil, errors.New("invalid plan")
	}
	if userId <= 0 {
		return nil, errors.New("invalid user id")
	}
	var lockedUser User
	if err := lockForUpdate(tx).Select("id").Where("id = ?", userId).First(&lockedUser).Error; err != nil {
		return nil, err
	}
	var storedPlan SubscriptionPlan
	if err := lockForUpdate(tx).
		Select("id").
		Where("id = ?", plan.Id).
		First(&storedPlan).Error; err != nil {
		return nil, err
	}
	nowUnix := getDBTimestampTx(tx)
	now := time.Unix(nowUnix, 0)
	_, expiredGroup, err := expireDueSubscriptionsForUserTx(tx, userId, nowUnix)
	if err != nil {
		return nil, err
	}

	var active []UserSubscription
	if err := lockForUpdate(tx).
		Where("user_id = ? AND status = ? AND end_time > ?", userId, "active", nowUnix).
		Order("end_time asc, id asc").
		Find(&active).Error; err != nil {
		return nil, err
	}
	if len(active) > 1 {
		return nil, ErrActiveSubscriptionConflict
	}
	if len(active) == 1 {
		current := &active[0]
		if current.PlanId != plan.Id {
			exhausted, err := userSubscriptionExhaustedTx(tx, current, nowUnix)
			if err != nil {
				return nil, err
			}
			if !exhausted && !replaceExisting {
				return nil, ErrActiveSubscriptionConflict
			}
			// The current plan is used up, so the purchase replaces it. End the
			// old subscription and restore its group before the new plan sets
			// its own upgrade group and previous-group snapshot.
			if err := tx.Model(current).Updates(map[string]any{
				"status":     "expired",
				"end_time":   nowUnix,
				"updated_at": nowUnix,
			}).Error; err != nil {
				return nil, err
			}
			downgradedGroup, err := downgradeUserGroupForSubscriptionTx(tx, current, nowUnix)
			if err != nil {
				return nil, err
			}
			if expiredGroup == "" {
				expiredGroup = downgradedGroup
			}
		} else {
			base := now
			if current.EndTime > base.Unix() {
				base = time.Unix(current.EndTime, 0)
			}
			endUnix, err := calcPlanEndTime(base, plan)
			if err != nil {
				return nil, err
			}
			current.EndTime = endUnix
			// Renewing starts a fresh quota period. Marking the previous period's
			// pre-consume rows as refunded clears the rolling windows exactly, while
			// resetting AmountUsed clears the legacy single-pool quota.
			if err := LoadSubscriptionPlanQuotaWindowsTx(tx, plan); err != nil {
				return nil, err
			}
			if err := resetUserSubscriptionTx(tx, current, plan, nowUnix, true); err != nil {
				return nil, err
			}
			routeGroups, err := LoadUserSubscriptionRouteGroupsTx(tx, current.Id)
			if err != nil {
				return nil, err
			}
			routeGroupRatios, err := LoadUserSubscriptionRouteGroupRatiosTx(tx, current.Id)
			if err != nil {
				return nil, err
			}
			routeGroupCostRatios, err := LoadUserSubscriptionRouteGroupCostRatiosTx(tx, current.Id)
			if err != nil {
				return nil, err
			}
			current.RouteGroups = routeGroups
			current.RouteGroupRatios = routeGroupRatios
			current.RouteGroupCostRatios = routeGroupCostRatios
			return &UserSubscriptionMutation{Subscription: current, Renewed: true, GroupChanged: expiredGroup != ""}, nil
		}
	}

	if err := LoadSubscriptionPlanRouteGroupsTx(tx, plan); err != nil {
		return nil, err
	}
	if len(plan.RouteGroups) == 0 {
		return nil, common.NewMessage("At least one subscription route group is required")
	}
	if err := LoadSubscriptionPlanQuotaWindowsTx(tx, plan); err != nil {
		return nil, err
	}
	outputLimit := plan.MaxOutputTokens
	if outputLimit <= 0 {
		outputLimit = DefaultSubscriptionMaxOutputTokens
	}
	if outputLimit > MaxSubscriptionOutputTokens {
		return nil, common.NewMessage("Subscription output token limit is invalid")
	}

	if plan.MaxPurchasePerUser > 0 {
		var count int64
		if err := tx.Model(&UserSubscription{}).
			Where("user_id = ? AND plan_id = ?", userId, plan.Id).
			Count(&count).Error; err != nil {
			return nil, err
		}
		if count >= int64(plan.MaxPurchasePerUser) {
			return nil, common.NewMessage("Purchase limit for this plan has been reached")
		}
	}
	endUnix, err := calcPlanEndTime(now, plan)
	if err != nil {
		return nil, err
	}
	resetBase := now
	nextReset := calcNextResetTime(resetBase, plan, endUnix)
	lastReset := int64(0)
	if nextReset > 0 {
		lastReset = now.Unix()
	}
	upgradeGroup := strings.TrimSpace(plan.UpgradeGroup)
	prevGroup := ""
	if upgradeGroup != "" {
		currentGroup, err := getUserGroupByIdTx(tx, userId)
		if err != nil {
			return nil, err
		}
		if currentGroup != upgradeGroup {
			prevGroup = currentGroup
			if err := tx.Model(&User{}).Where("id = ?", userId).
				Update("group", upgradeGroup).Error; err != nil {
				return nil, err
			}
		}
	}
	allowWalletOverflow := true
	if plan.AllowWalletOverflow != nil {
		allowWalletOverflow = *plan.AllowWalletOverflow
	}
	sub := &UserSubscription{
		UserId:              userId,
		PlanId:              plan.Id,
		AmountTotal:         plan.TotalAmount,
		AmountUsed:          0,
		StartTime:           now.Unix(),
		EndTime:             endUnix,
		Status:              "active",
		Source:              source,
		LastResetTime:       lastReset,
		NextResetTime:       nextReset,
		UpgradeGroup:        upgradeGroup,
		PrevUserGroup:       prevGroup,
		DowngradeGroup:      strings.TrimSpace(plan.DowngradeGroup),
		AllowWalletOverflow: allowWalletOverflow,
		MaxConcurrency:      max(plan.MaxConcurrency, 0),
		MaxOutputTokens:     outputLimit,
		CreatedAt:           common.GetTimestamp(),
		UpdatedAt:           common.GetTimestamp(),
	}
	if err := tx.Create(sub).Error; err != nil {
		return nil, err
	}
	if err := SnapshotPlanQuotaWindowsTx(tx, sub.Id, plan.QuotaWindows); err != nil {
		return nil, err
	}
	if err := SnapshotPlanRouteGroupsWithCostRatiosTx(tx, sub.Id, plan.RouteGroups, plan.RouteGroupRatios, plan.RouteGroupCostRatios); err != nil {
		return nil, err
	}
	routeGroups, err := LoadUserSubscriptionRouteGroupsTx(tx, sub.Id)
	if err != nil {
		return nil, err
	}
	routeGroupRatios, err := LoadUserSubscriptionRouteGroupRatiosTx(tx, sub.Id)
	if err != nil {
		return nil, err
	}
	routeGroupCostRatios, err := LoadUserSubscriptionRouteGroupCostRatiosTx(tx, sub.Id)
	if err != nil {
		return nil, err
	}
	sub.RouteGroups = routeGroups
	sub.RouteGroupRatios = routeGroupRatios
	sub.RouteGroupCostRatios = routeGroupCostRatios
	return &UserSubscriptionMutation{Subscription: sub, GroupChanged: expiredGroup != "" || prevGroup != ""}, nil
}

func CreateUserSubscriptionFromPlanTx(tx *gorm.DB, userId int, plan *SubscriptionPlan, source string) (*UserSubscription, error) {
	result, err := UpsertUserSubscriptionFromPlanTx(tx, userId, plan, source)
	if err != nil {
		return nil, err
	}
	return result.Subscription, nil
}

func refreshSubscriptionUserGroupCache(userId int, operation string) {
	if err := RefreshUserGroupCache(userId); err != nil {
		common.SysError(common.LogText("failed to refresh user group cache after %s for user %d: %v", operation, userId, err))
	}
}

// Complete a subscription order (idempotent). Creates a UserSubscription snapshot from the plan.
// expectedPaymentProvider guards against cross-gateway callback attacks (empty skips the check).
// actualPaymentMethod updates the order's PaymentMethod to reflect the real payment type used (empty skips update).
func CompleteSubscriptionOrder(tradeNo string, providerPayload string, expectedPaymentProvider string, actualPaymentMethod string) error {
	if tradeNo == "" {
		return errors.New("tradeNo is empty")
	}
	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}
	var logUserId int
	var logPlanTitle string
	var logMoney float64
	var logPaymentMethod string
	var groupChanged bool
	err := DB.Transaction(func(tx *gorm.DB) error {
		var order SubscriptionOrder
		if err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(&order).Error; err != nil {
			return ErrSubscriptionOrderNotFound
		}
		if expectedPaymentProvider != "" && order.PaymentProvider != expectedPaymentProvider {
			return ErrPaymentMethodMismatch
		}
		if order.Status == common.TopUpStatusSuccess {
			return nil
		}
		if order.Status != common.TopUpStatusPending {
			return ErrSubscriptionOrderStatusInvalid
		}
		plan, err := GetSubscriptionPlanById(order.PlanId)
		if err != nil {
			return err
		}
		if !plan.Enabled {
			// still allow completion for already purchased orders
		}
		// 锁定用户行：并发完成同一用户的不同订单（包括多实例部署下）时，
		// 使 CreateUserSubscriptionFromPlanTx 的 MaxPurchasePerUser 检查按用户串行。
		var userRow User
		if err := lockForUpdate(tx).Select("id").Where("id = ?", order.UserId).First(&userRow).Error; err != nil {
			return err
		}
		mutation, err := upsertUserSubscriptionFromPlanTx(tx, order.UserId, plan, "order", true)
		if err != nil {
			return err
		}
		groupChanged = mutation.GroupChanged
		if err := upsertSubscriptionTopUpTx(tx, &order); err != nil {
			return err
		}
		order.Status = common.TopUpStatusSuccess
		order.CompleteTime = common.GetTimestamp()
		if providerPayload != "" {
			order.ProviderPayload = providerPayload
		}
		if actualPaymentMethod != "" && order.PaymentMethod != actualPaymentMethod {
			order.PaymentMethod = actualPaymentMethod
		}
		if err := tx.Save(&order).Error; err != nil {
			return err
		}
		logUserId = order.UserId
		logPlanTitle = plan.Title
		logMoney = order.Money
		logPaymentMethod = order.PaymentMethod
		return nil
	})
	if err != nil {
		return err
	}
	if groupChanged && logUserId > 0 {
		refreshSubscriptionUserGroupCache(logUserId, common.LogText("subscription payment completion"))
	}
	if logUserId > 0 {
		RecordLog(logUserId, LogTypeTopup, common.NewMessage("Subscription purchased, plan: {{plan}}, payment amount: {{amount}}, payment method: {{method}}", map[string]any{
			"plan":   logPlanTitle,
			"amount": fmt.Sprintf("%.2f", logMoney),
			"method": logPaymentMethod,
		}))
	}
	return nil
}

func upsertSubscriptionTopUpTx(tx *gorm.DB, order *SubscriptionOrder) error {
	if tx == nil || order == nil {
		return errors.New("invalid subscription order")
	}
	now := common.GetTimestamp()
	var topup TopUp
	if err := tx.Where("trade_no = ?", order.TradeNo).First(&topup).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			topup = TopUp{
				UserId:        order.UserId,
				Amount:        0,
				Money:         order.Money,
				TradeNo:       order.TradeNo,
				PaymentMethod: order.PaymentMethod,
				CreateTime:    order.CreateTime,
				CompleteTime:  now,
				Status:        common.TopUpStatusSuccess,
				Source:        TopUpSourceSubscription,
				CreditedQuota: 0,
			}
			return tx.Create(&topup).Error
		}
		return err
	}
	topup.Money = order.Money
	if topup.PaymentMethod == "" {
		topup.PaymentMethod = order.PaymentMethod
	} else if topup.PaymentMethod != order.PaymentMethod {
		return ErrPaymentMethodMismatch
	}
	if topup.CreateTime == 0 {
		topup.CreateTime = order.CreateTime
	}
	topup.CompleteTime = now
	topup.Status = common.TopUpStatusSuccess
	topup.Source = TopUpSourceSubscription
	topup.CreditedQuota = 0
	return tx.Save(&topup).Error
}

func ExpireSubscriptionOrder(tradeNo string, expectedPaymentProvider string) error {
	if tradeNo == "" {
		return errors.New("tradeNo is empty")
	}
	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		var order SubscriptionOrder
		if err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(&order).Error; err != nil {
			return ErrSubscriptionOrderNotFound
		}
		if expectedPaymentProvider != "" && order.PaymentProvider != expectedPaymentProvider {
			return ErrPaymentMethodMismatch
		}
		if order.Status != common.TopUpStatusPending {
			return nil
		}
		order.Status = common.TopUpStatusExpired
		order.CompleteTime = common.GetTimestamp()
		return tx.Save(&order).Error
	})
}

// Admin bind (no payment). Creates a UserSubscription from a plan.
func AdminBindSubscription(userId int, planId int, sourceNote string) (*common.Message, error) {
	if userId <= 0 || planId <= 0 {
		return nil, errors.New("invalid userId or planId")
	}
	plan, err := GetSubscriptionPlanById(planId)
	if err != nil {
		return nil, err
	}
	groupChanged := false
	err = DB.Transaction(func(tx *gorm.DB) error {
		// 与 CompleteSubscriptionOrder 一致：先锁用户行，再做购买次数检查。
		var userRow User
		if err := lockForUpdate(tx).Select("id").Where("id = ?", userId).First(&userRow).Error; err != nil {
			return err
		}
		mutation, err := upsertUserSubscriptionFromPlanTx(tx, userId, plan, "admin", true)
		if err == nil {
			groupChanged = mutation.GroupChanged
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	if groupChanged {
		refreshSubscriptionUserGroupCache(userId, common.LogText("admin subscription creation"))
		if plan.UpgradeGroup != "" {
			return common.NewMessage("User group will be upgraded to {{group}}", map[string]any{"group": plan.UpgradeGroup}), nil
		}
	}
	return nil, nil
}

func calcSubscriptionBalanceQuota(priceAmount float64) (int, error) {
	if priceAmount <= 0 {
		return 0, nil
	}
	if common.QuotaPerUnit <= 0 {
		return 0, common.NewMessage("Quota unit is misconfigured")
	}
	// Plan prices are denominated in the configured display currency, while
	// wallet quota is stored as USD units. Convert the price to USD first so a
	// ¥30 plan costs the same as topping up ¥30, not USD 30.
	rate := operation_setting.GetUsdToCurrencyRate(operation_setting.USDExchangeRate)
	if rate <= 0 {
		rate = 1
	}
	quota := decimal.NewFromFloat(priceAmount).
		Div(decimal.NewFromFloat(rate)).
		Mul(decimal.NewFromFloat(common.QuotaPerUnit)).
		Ceil()
	return common.WalletQuotaFromDecimalStrict(quota)
}

// PurchaseSubscriptionWithBalance creates or renews a subscription by
// deducting the user's wallet quota.
func PurchaseSubscriptionWithBalance(userId int, planId int, replaceExisting bool) (*UserSubscriptionMutation, error) {
	if userId <= 0 || planId <= 0 {
		return nil, errors.New("invalid userId or planId")
	}

	var logPlanTitle string
	var logMoney float64
	var chargedQuota int
	var chargedAllocation QuotaAllocation
	var groupChanged bool
	var mutation *UserSubscriptionMutation
	err := DB.Transaction(func(tx *gorm.DB) error {
		plan, err := getSubscriptionPlanByIdTx(tx, planId)
		if err != nil {
			return err
		}
		if !plan.Enabled {
			return common.NewMessage("Subscription plan is not enabled")
		}
		if plan.PriceAmount < 0 {
			return common.NewMessage("Price cannot be negative")
		}
		if plan.AllowBalancePay != nil && !*plan.AllowBalancePay {
			return common.NewMessage("This plan does not allow balance redemption")
		}
		if strings.ToUpper(strings.TrimSpace(plan.Currency)) != "CNY" {
			return common.NewMessage("Balance payment is available only for CNY plans")
		}

		requiredQuota, err := calcSubscriptionBalanceQuota(plan.PriceAmount)
		if err != nil {
			return err
		}

		var user User
		if err := lockForUpdate(tx).Where("id = ?", userId).First(&user).Error; err != nil {
			return err
		}
		if user.BonusQuota == 0 && user.PaidQuota == 0 && user.Quota != 0 {
			user.PaidQuota = user.Quota
		}
		if requiredQuota > 0 && user.Quota < requiredQuota {
			return common.NewMessage("Insufficient balance")
		}
		if requiredQuota > 0 {
			bonus := user.BonusQuota
			if bonus < 0 {
				bonus = 0
			}
			if bonus > requiredQuota {
				bonus = requiredQuota
			}
			chargedAllocation = QuotaAllocation{Bonus: bonus, Paid: requiredQuota - bonus}
			if err := tx.Model(&User{}).Where("id = ?", userId).
				Updates(map[string]interface{}{
					"quota":       gorm.Expr("quota - ?", requiredQuota),
					"bonus_quota": gorm.Expr("bonus_quota - ?", chargedAllocation.Bonus),
					"paid_quota":  gorm.Expr("paid_quota - ?", chargedAllocation.Paid),
				}).Error; err != nil {
				return err
			}
		}

		purchase, err := upsertUserSubscriptionFromPlanTx(tx, userId, plan, PaymentMethodBalance, replaceExisting)
		if err != nil {
			return err
		}
		mutation = purchase

		now := common.GetTimestamp()
		tradeNo := fmt.Sprintf("SUBBALUSR%dNO%s%d", userId, common.GetRandomString(6), time.Now().UnixNano())
		order := &SubscriptionOrder{
			UserId:          userId,
			PlanId:          plan.Id,
			Money:           plan.PriceAmount,
			TradeNo:         tradeNo,
			PaymentMethod:   PaymentMethodBalance,
			PaymentProvider: PaymentProviderBalance,
			Status:          common.TopUpStatusSuccess,
			CreateTime:      now,
			CompleteTime:    now,
			ProviderPayload: fmt.Sprintf("charged_quota=%d", requiredQuota),
		}
		if err := tx.Create(order).Error; err != nil {
			return err
		}

		logPlanTitle = plan.Title
		logMoney = plan.PriceAmount
		chargedQuota = requiredQuota
		groupChanged = purchase.GroupChanged
		return nil
	})
	if err != nil {
		return nil, err
	}

	if chargedQuota > 0 {
		if _, err := cacheApplyUserQuotaSourceDelta(userId, QuotaAllocation{Bonus: -chargedAllocation.Bonus, Paid: -chargedAllocation.Paid}); err != nil {
			common.SysLog(common.LogText("failed to decrease user quota cache after subscription balance purchase: %s", err.Error()))
		}
	}
	if groupChanged {
		refreshSubscriptionUserGroupCache(userId, common.LogText("subscription balance purchase"))
	}
	if mutation != nil && mutation.Subscription != nil {
		if err := PopulateUserSubscriptionUsageForResponse(mutation.Subscription, common.GetTimestamp()); err != nil {
			common.SysError(common.LogText("failed to load purchased subscription usage: %s", err.Error()))
		}
	}
	RecordLog(userId, LogTypeTopup, common.NewMessage("Subscription purchased with balance, plan: {{plan}}, payment amount: {{amount}}, quota deducted: {{quota}}", map[string]any{
		"plan":   logPlanTitle,
		"amount": fmt.Sprintf("%.2f", logMoney),
		"quota":  chargedQuota,
	}))
	return mutation, nil
}

// GetAllActiveUserSubscriptions returns all active subscriptions for a user.
func GetAllActiveUserSubscriptions(userId int) ([]SubscriptionSummary, error) {
	if userId <= 0 {
		return nil, errors.New("invalid userId")
	}
	now := common.GetTimestamp()
	var subs []UserSubscription
	err := DB.Where("user_id = ? AND status = ? AND end_time > ?", userId, "active", now).
		Order("end_time desc, id desc").
		Find(&subs).Error
	if err != nil {
		return nil, err
	}
	return buildSubscriptionSummaries(subs), nil
}

// HasActiveUserSubscription returns whether the user has any active subscription.
// This is a lightweight existence check to avoid heavy pre-consume transactions.
func HasActiveUserSubscription(userId int) (bool, error) {
	if userId <= 0 {
		return false, errors.New("invalid userId")
	}
	now := common.GetTimestamp()
	var count int64
	if err := DB.Model(&UserSubscription{}).
		Where("user_id = ? AND status = ? AND end_time > ?", userId, "active", now).
		Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

// HasActiveSubscriptionForGroup returns whether the user has an active
// subscription that unlocks the given routing group.
func HasActiveSubscriptionForGroup(userId int, usingGroup string) (bool, error) {
	if userId <= 0 {
		return false, errors.New("invalid userId")
	}
	usingGroup = strings.TrimSpace(usingGroup)
	if usingGroup == "" {
		return false, nil
	}
	now := common.GetTimestamp()
	var count int64
	routeSubscriptionIDs := DB.Model(&UserSubscriptionRouteGroup{}).
		Select("user_subscription_id").
		Where("group_name = ?", usingGroup)
	if err := DB.Model(&UserSubscription{}).
		Where("user_id = ? AND status = ? AND end_time > ? AND id IN (?)",
			userId, "active", now, routeSubscriptionIDs).
		Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

// GetActiveSubscriptionConcurrency returns the snapshotted concurrency limit
// for the active subscription that unlocks the current routing group.
func GetActiveSubscriptionConcurrency(userId int, usingGroup string) (int, int, error) {
	if userId <= 0 {
		return 0, 0, errors.New("invalid user id")
	}
	now := common.GetTimestamp()
	usingGroup = strings.TrimSpace(usingGroup)
	if usingGroup == "" {
		return 0, 0, nil
	}
	routeSubscriptionIDs := DB.Model(&UserSubscriptionRouteGroup{}).
		Select("user_subscription_id").
		Where("group_name = ?", usingGroup)
	var subscriptions []UserSubscription
	if err := DB.Where("user_id = ? AND status = ? AND end_time > ? AND id IN (?)",
		userId, "active", now, routeSubscriptionIDs).
		Order("end_time desc, id desc").
		Find(&subscriptions).Error; err != nil {
		return 0, 0, err
	}
	for _, subscription := range subscriptions {
		if subscription.MaxConcurrency > 0 {
			return subscription.Id, subscription.MaxConcurrency, nil
		}
	}
	if len(subscriptions) > 0 {
		return subscriptions[0].Id, 0, nil
	}
	return 0, 0, nil
}

// UserActiveSubscriptionsAllowWalletOverflow returns whether wallet balance may be used
// after the user's subscription quota is exhausted. A single active subscription that
// disallows wallet overflow (allow_wallet_overflow = false) blocks the fallback.
func UserActiveSubscriptionsAllowWalletOverflow(userId int) (bool, error) {
	if userId <= 0 {
		return false, errors.New("invalid userId")
	}
	now := common.GetTimestamp()
	var strictCount int64
	if err := DB.Model(&UserSubscription{}).
		Where("user_id = ? AND status = ? AND end_time > ? AND allow_wallet_overflow = ?",
			userId, "active", now, false).
		Count(&strictCount).Error; err != nil {
		return false, err
	}
	return strictCount == 0, nil
}

// GetAllUserSubscriptions returns all subscriptions (active and expired) for a user.
func GetAllUserSubscriptions(userId int) ([]SubscriptionSummary, error) {
	if userId <= 0 {
		return nil, errors.New("invalid userId")
	}
	var subs []UserSubscription
	err := DB.Where("user_id = ?", userId).
		Order("end_time desc, id desc").
		Find(&subs).Error
	if err != nil {
		return nil, err
	}
	return buildSubscriptionSummaries(subs), nil
}

func buildSubscriptionSummaries(subs []UserSubscription) []SubscriptionSummary {
	if len(subs) == 0 {
		return []SubscriptionSummary{}
	}
	result := make([]SubscriptionSummary, 0, len(subs))
	now := common.GetTimestamp()
	for _, sub := range subs {
		subCopy := sub
		if err := PopulateUserSubscriptionUsageForResponse(&subCopy, now); err != nil {
			common.SysError(common.LogText("failed to load subscription usage for %d: %s", subCopy.Id, err.Error()))
		}
		if err := HydrateUserSubscriptionRouteGroups(&subCopy); err != nil {
			common.SysError(common.LogText("failed to load subscription route groups for %d: %s", subCopy.Id, err.Error()))
		}
		result = append(result, SubscriptionSummary{
			Subscription: &subCopy,
		})
	}
	return result
}

// subscriptionReservedQuota returns quota held by requests that have not
// reached a terminal billing state. Reservations older than the current reset
// cycle do not belong to the subscription's displayed usage.
func subscriptionReservedQuota(subscriptionId int, since int64) (int64, error) {
	if subscriptionId <= 0 {
		return 0, errors.New("invalid userSubscriptionId")
	}
	query := DB.Model(&SubscriptionPreConsumeRecord{}).
		Select("COALESCE(SUM(usage_quota), 0)").
		Where("user_subscription_id = ? AND status <> ? AND finalized_at = 0",
			subscriptionId, SubscriptionUsageStatusRefunded)
	if since > 0 {
		query = query.Where("created_at >= ?", since)
	}
	var reserved int64
	if err := query.Scan(&reserved).Error; err != nil {
		return 0, err
	}
	return max(reserved, 0), nil
}

// PopulateUserSubscriptionUsageForResponse fills the computed usage state
// returned by subscription APIs. It rewrites AmountUsed on the response copy,
// so callers must not persist the result.
func PopulateUserSubscriptionUsageForResponse(subscription *UserSubscription, now int64) error {
	if subscription == nil || subscription.Id <= 0 {
		return errors.New("invalid user subscription")
	}
	if err := PopulateSubscriptionQuotaWindowUsage(subscription, now); err != nil {
		return err
	}
	if subscription.AmountUsedWithReserved == 0 {
		subscription.AmountUsedWithReserved = subscription.AmountUsed
	}
	reserved, err := subscriptionReservedQuota(subscription.Id, subscription.LastResetTime)
	if err != nil {
		return err
	}
	subscription.AmountReserved = reserved
	subscription.AmountUsed = max(subscription.AmountUsedWithReserved-reserved, 0)
	return nil
}

// AdminInvalidateUserSubscription marks a user subscription as cancelled and ends it immediately.
func AdminInvalidateUserSubscription(userSubscriptionId int) (*common.Message, error) {
	if userSubscriptionId <= 0 {
		return nil, errors.New("invalid userSubscriptionId")
	}
	var owner UserSubscription
	if err := DB.Select("user_id").Where("id = ?", userSubscriptionId).First(&owner).Error; err != nil {
		return nil, err
	}
	now := common.GetTimestamp()
	cacheGroup := ""
	downgradeGroup := ""
	var userId int
	err := DB.Transaction(func(tx *gorm.DB) error {
		var lockedUser User
		if err := lockForUpdate(tx).Select("id").Where("id = ?", owner.UserId).First(&lockedUser).Error; err != nil {
			return err
		}
		var sub UserSubscription
		if err := lockForUpdate(tx).
			Where("id = ?", userSubscriptionId).First(&sub).Error; err != nil {
			return err
		}
		userId = sub.UserId
		if err := tx.Model(&sub).Updates(map[string]any{
			"status":     "cancelled",
			"end_time":   now,
			"updated_at": now,
		}).Error; err != nil {
			return err
		}
		target, err := downgradeUserGroupForSubscriptionTx(tx, &sub, now)
		if err != nil {
			return err
		}
		if target != "" {
			cacheGroup = target
			downgradeGroup = target
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if cacheGroup != "" && userId > 0 {
		refreshSubscriptionUserGroupCache(userId, common.LogText("admin subscription update"))
	}
	if downgradeGroup != "" {
		return common.NewMessage("User group will be reverted to {{group}}", map[string]any{"group": downgradeGroup}), nil
	}
	return nil, nil
}

// AdminDeleteUserSubscription hard-deletes a user subscription.
func AdminDeleteUserSubscription(userSubscriptionId int) (*common.Message, error) {
	if userSubscriptionId <= 0 {
		return nil, errors.New("invalid userSubscriptionId")
	}
	var owner UserSubscription
	if err := DB.Select("user_id").Where("id = ?", userSubscriptionId).First(&owner).Error; err != nil {
		return nil, err
	}
	now := common.GetTimestamp()
	cacheGroup := ""
	downgradeGroup := ""
	var userId int
	err := DB.Transaction(func(tx *gorm.DB) error {
		var lockedUser User
		if err := lockForUpdate(tx).Select("id").Where("id = ?", owner.UserId).First(&lockedUser).Error; err != nil {
			return err
		}
		var sub UserSubscription
		if err := lockForUpdate(tx).
			Where("id = ?", userSubscriptionId).First(&sub).Error; err != nil {
			return err
		}
		userId = sub.UserId
		target, err := downgradeUserGroupForSubscriptionTx(tx, &sub, now)
		if err != nil {
			return err
		}
		if target != "" {
			cacheGroup = target
			downgradeGroup = target
		}
		if err := tx.Where("id = ?", userSubscriptionId).Delete(&UserSubscription{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_subscription_id = ?", userSubscriptionId).
			Delete(&UserSubscriptionRouteGroup{}).Error; err != nil {
			return err
		}
		if err := tx.Where("user_subscription_id = ?", userSubscriptionId).
			Delete(&UserSubscriptionQuotaWindow{}).Error; err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if cacheGroup != "" && userId > 0 {
		refreshSubscriptionUserGroupCache(userId, common.LogText("admin subscription deletion"))
	}
	if downgradeGroup != "" {
		return common.NewMessage("User group will be reverted to {{group}}", map[string]any{"group": downgradeGroup}), nil
	}
	return nil, nil
}

func resetUserSubscriptionTx(tx *gorm.DB, sub *UserSubscription, plan *SubscriptionPlan, now int64, advanceResetTime bool) error {
	if tx == nil || sub == nil || plan == nil {
		return errors.New("invalid reset args")
	}
	if len(plan.QuotaWindows) > 0 {
		if err := tx.Model(&SubscriptionPreConsumeRecord{}).
			Where("user_subscription_id = ? AND status <> ?", sub.Id, SubscriptionUsageStatusRefunded).
			Updates(map[string]any{
				"status":      SubscriptionUsageStatusRefunded,
				"usage_quota": 0,
				"updated_at":  common.GetTimestamp(),
			}).Error; err != nil {
			return err
		}
	}
	sub.AmountUsed = 0
	if advanceResetTime {
		nextReset := calcNextResetTime(time.Unix(now, 0), plan, sub.EndTime)
		sub.NextResetTime = nextReset
		if nextReset > 0 {
			sub.LastResetTime = now
		} else {
			sub.LastResetTime = 0
		}
	}
	return tx.Save(sub).Error
}

func buildSubscriptionResetResult(plan *SubscriptionPlan, subs []UserSubscription, advanceResetTime bool) *SubscriptionResetResult {
	userIds := make([]int, 0, len(subs))
	seenUsers := make(map[int]struct{}, len(subs))
	for _, sub := range subs {
		if _, ok := seenUsers[sub.UserId]; ok {
			continue
		}
		seenUsers[sub.UserId] = struct{}{}
		userIds = append(userIds, sub.UserId)
	}
	return &SubscriptionResetResult{
		PlanId:           plan.Id,
		MatchedCount:     len(subs),
		ResetCount:       len(subs),
		UserCount:        len(userIds),
		AdvanceResetTime: advanceResetTime,
		PlanTitle:        plan.Title,
		AffectedUserIds:  userIds,
	}
}

func adminResetUserSubscriptionsByPlanTx(tx *gorm.DB, userId int, plan *SubscriptionPlan, now int64, advanceResetTime bool) (*SubscriptionResetResult, error) {
	if tx == nil || plan == nil {
		return nil, errors.New("invalid reset args")
	}
	var subs []UserSubscription
	if err := lockForUpdate(tx).
		Where("user_id = ? AND plan_id = ? AND status = ? AND end_time > ?", userId, plan.Id, "active", now).
		Order("end_time asc, id asc").
		Find(&subs).Error; err != nil {
		return nil, err
	}
	if len(subs) == 0 {
		return nil, common.NewMessage("This user has no active subscription to this plan")
	}
	for i := range subs {
		if err := resetUserSubscriptionTx(tx, &subs[i], plan, now, advanceResetTime); err != nil {
			return nil, err
		}
	}
	return buildSubscriptionResetResult(plan, subs, advanceResetTime), nil
}

func adminResetPlanSubscriptionsTx(tx *gorm.DB, plan *SubscriptionPlan, now int64, advanceResetTime bool) (*SubscriptionResetResult, error) {
	if tx == nil || plan == nil {
		return nil, errors.New("invalid reset args")
	}
	var subs []UserSubscription
	if err := lockForUpdate(tx).
		Where("plan_id = ? AND status = ? AND end_time > ?", plan.Id, "active", now).
		Order("user_id asc, end_time asc, id asc").
		Find(&subs).Error; err != nil {
		return nil, err
	}
	for i := range subs {
		if err := resetUserSubscriptionTx(tx, &subs[i], plan, now, advanceResetTime); err != nil {
			return nil, err
		}
	}
	return buildSubscriptionResetResult(plan, subs, advanceResetTime), nil
}

func AdminResetUserSubscriptionsByPlan(userId int, planId int, advanceResetTime bool) (*SubscriptionResetResult, error) {
	if userId <= 0 || planId <= 0 {
		return nil, errors.New("invalid userId or planId")
	}
	var result *SubscriptionResetResult
	now := GetDBTimestamp()
	err := DB.Transaction(func(tx *gorm.DB) error {
		plan, err := getSubscriptionPlanByIdTx(tx, planId)
		if err != nil {
			return err
		}
		result, err = adminResetUserSubscriptionsByPlanTx(tx, userId, plan, now, advanceResetTime)
		return err
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func AdminResetPlanSubscriptions(planId int, advanceResetTime bool) (*SubscriptionResetResult, error) {
	if planId <= 0 {
		return nil, errors.New("invalid planId")
	}
	var result *SubscriptionResetResult
	now := GetDBTimestamp()
	err := DB.Transaction(func(tx *gorm.DB) error {
		plan, err := getSubscriptionPlanByIdTx(tx, planId)
		if err != nil {
			return err
		}
		result, err = adminResetPlanSubscriptionsTx(tx, plan, now, advanceResetTime)
		return err
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

type SubscriptionPreConsumeResult struct {
	LastResetTime      int64
	UserSubscriptionId int
	PreConsumed        int64
	AmountTotal        int64
	AmountUsedBefore   int64
	AmountUsedAfter    int64
}

type SubscriptionWindowLimitError struct {
	WindowSeconds int64
	QuotaLimit    int64
	Used          int64
	RetryAfter    int64
}

func (e *SubscriptionWindowLimitError) Error() string {
	return fmt.Sprintf("subscription %d-second quota window is exhausted", e.WindowSeconds)
}

// expireDueSubscriptionsForUserTx serializes expiration with purchases and
// cancellation on the user's row. Callers refresh the group cache after commit.
func expireDueSubscriptionsForUserTx(tx *gorm.DB, userId int, now int64) (int, string, error) {
	var lockedUser User
	userQuery := lockForUpdate(tx).Unscoped().Select("id").Where("id = ?", userId).Limit(1).Find(&lockedUser)
	if userQuery.Error != nil {
		return 0, "", userQuery.Error
	}
	var due []UserSubscription
	if err := tx.Where("user_id = ? AND status = ? AND end_time > 0 AND end_time <= ?", userId, "active", now).
		Order("end_time desc, id desc").Find(&due).Error; err != nil {
		return 0, "", err
	}
	if len(due) == 0 {
		return 0, "", nil
	}
	res := tx.Model(&UserSubscription{}).
		Where("user_id = ? AND status = ? AND end_time > 0 AND end_time <= ?", userId, "active", now).
		Updates(map[string]any{"status": "expired", "updated_at": common.GetTimestamp()})
	if res.Error != nil {
		return 0, "", res.Error
	}
	if userQuery.RowsAffected == 0 {
		return int(res.RowsAffected), "", nil
	}
	for _, subscription := range due {
		if strings.TrimSpace(subscription.UpgradeGroup) == "" && strings.TrimSpace(subscription.DowngradeGroup) == "" {
			continue
		}
		target, err := downgradeUserGroupForSubscriptionTx(tx, &subscription, now)
		return int(res.RowsAffected), target, err
	}
	return int(res.RowsAffected), "", nil
}

// ExpireDueSubscriptions marks expired subscriptions and handles group downgrade.
func ExpireDueSubscriptions(limit int) (int, error) {
	if limit <= 0 {
		limit = 200
	}
	now := GetDBTimestamp()
	var subs []UserSubscription
	if err := DB.Where("status = ? AND end_time > 0 AND end_time <= ?", "active", now).
		Order("end_time asc, id asc").Limit(limit).Find(&subs).Error; err != nil {
		return 0, err
	}
	expiredCount := 0
	userIds := make(map[int]struct{}, len(subs))
	for _, subscription := range subs {
		if subscription.UserId > 0 {
			userIds[subscription.UserId] = struct{}{}
		}
	}
	for userId := range userIds {
		var count int
		var cacheGroup string
		err := DB.Transaction(func(tx *gorm.DB) error {
			var err error
			count, cacheGroup, err = expireDueSubscriptionsForUserTx(tx, userId, now)
			return err
		})
		if err != nil {
			return expiredCount, err
		}
		expiredCount += count
		if cacheGroup != "" {
			refreshSubscriptionUserGroupCache(userId, common.LogText("subscription expiration"))
		}
	}
	return expiredCount, nil
}

// ExpireDueSubscriptionsForUser makes group downgrade authoritative on the
// next authenticated request instead of waiting for the maintenance tick.
func ExpireDueSubscriptionsForUser(userId int) (int, error) {
	if userId <= 0 {
		return 0, errors.New("invalid user id")
	}
	now := GetDBTimestamp()
	var due int64
	if err := DB.Model(&UserSubscription{}).
		Where("user_id = ? AND status = ? AND end_time > 0 AND end_time <= ?", userId, "active", now).
		Count(&due).Error; err != nil {
		return 0, err
	}
	if due == 0 {
		return 0, nil
	}
	var expiredCount int
	var cacheGroup string
	err := DB.Transaction(func(tx *gorm.DB) error {
		var err error
		expiredCount, cacheGroup, err = expireDueSubscriptionsForUserTx(tx, userId, now)
		return err
	})
	if err != nil {
		return 0, err
	}
	if cacheGroup != "" {
		refreshSubscriptionUserGroupCache(userId, common.LogText("request-time subscription expiration"))
	}
	return expiredCount, nil
}

// SubscriptionPreConsumeRecord stores idempotent pre-consume operations per request.
type SubscriptionPreConsumeRecord struct {
	Id                 int    `json:"id"`
	RequestId          string `json:"request_id" gorm:"type:varchar(64);uniqueIndex"`
	UserId             int    `json:"user_id" gorm:"index"`
	UserSubscriptionId int    `json:"user_subscription_id" gorm:"index;index:idx_subscription_usage_window,priority:1"`
	PreConsumed        int64  `json:"pre_consumed" gorm:"type:bigint;not null;default:0"`
	UsageQuota         int64  `json:"usage_quota" gorm:"type:bigint;not null;default:0"`
	Status             string `json:"status" gorm:"type:varchar(32);index"` // consumed/refunded
	CreatedAt          int64  `json:"created_at" gorm:"bigint;index:idx_subscription_usage_window,priority:2"`
	UpdatedAt          int64  `json:"updated_at" gorm:"bigint;index"`
	FinalizedAt        int64  `json:"finalized_at" gorm:"type:bigint;not null;default:0;index:idx_subscription_usage_cleanup,priority:1"`
}

const SubscriptionUsageStatusRefunded = "refunded"

func (r *SubscriptionPreConsumeRecord) BeforeCreate(tx *gorm.DB) error {
	now := common.GetTimestamp()
	r.CreatedAt = now
	r.UpdatedAt = now
	return nil
}

func (r *SubscriptionPreConsumeRecord) BeforeUpdate(tx *gorm.DB) error {
	r.UpdatedAt = common.GetTimestamp()
	return nil
}

func maybeResetUserSubscriptionWithPlanTx(tx *gorm.DB, sub *UserSubscription, plan *SubscriptionPlan, now int64) error {
	if tx == nil || sub == nil || plan == nil {
		return errors.New("invalid reset args")
	}
	if sub.NextResetTime > 0 && sub.NextResetTime > now {
		return nil
	}
	if NormalizeResetPeriod(plan.QuotaResetPeriod) == SubscriptionResetNever {
		return nil
	}
	baseUnix := sub.LastResetTime
	if baseUnix <= 0 {
		baseUnix = sub.StartTime
	}
	base := time.Unix(baseUnix, 0)
	next := calcNextResetTime(base, plan, sub.EndTime)
	advanced := false
	for next > 0 && next <= now {
		advanced = true
		base = time.Unix(next, 0)
		next = calcNextResetTime(base, plan, sub.EndTime)
	}
	if !advanced {
		if sub.NextResetTime == 0 && next > 0 {
			sub.NextResetTime = next
			sub.LastResetTime = base.Unix()
			return tx.Save(sub).Error
		}
		return nil
	}
	sub.AmountUsed = 0
	sub.LastResetTime = base.Unix()
	sub.NextResetTime = next
	return tx.Save(sub).Error
}

// PreConsumeUserSubscription pre-consumes from an active subscription that
// applies to the current routing group.
func PreConsumeUserSubscription(requestId string, userId int, modelName string, quotaType int, usingGroup string, amount int64) (*SubscriptionPreConsumeResult, error) {
	if userId <= 0 {
		return nil, errors.New("invalid userId")
	}
	if strings.TrimSpace(requestId) == "" {
		return nil, errors.New("requestId is empty")
	}
	if amount <= 0 {
		return nil, errors.New("amount must be > 0")
	}
	now := GetDBTimestamp()

	returnValue := &SubscriptionPreConsumeResult{}

	err := DB.Transaction(func(tx *gorm.DB) error {
		var user User
		if err := lockForUpdate(tx).Select("id").Where("id = ?", userId).First(&user).Error; err != nil {
			return err
		}
		var existing SubscriptionPreConsumeRecord
		query := tx.Where("request_id = ?", requestId).Limit(1).Find(&existing)
		if query.Error != nil {
			return query.Error
		}
		if query.RowsAffected > 0 {
			if existing.Status == SubscriptionUsageStatusRefunded {
				return errors.New("subscription pre-consume already refunded")
			}
			var sub UserSubscription
			if err := tx.Where("id = ?", existing.UserSubscriptionId).First(&sub).Error; err != nil {
				return err
			}
			returnValue.UserSubscriptionId = sub.Id
			returnValue.PreConsumed = existing.PreConsumed
			returnValue.LastResetTime = sub.LastResetTime
			returnValue.AmountTotal = sub.AmountTotal
			returnValue.AmountUsedBefore = sub.AmountUsed
			returnValue.AmountUsedAfter = sub.AmountUsed
			return nil
		}

		var subs []UserSubscription
		if err := lockForUpdate(tx).
			Where("user_id = ? AND status = ? AND end_time > ?", userId, "active", now).
			Order("end_time asc, id asc").
			Find(&subs).Error; err != nil {
			return errors.New("no active subscription")
		}
		if len(subs) == 0 {
			return errors.New("no active subscription")
		}
		for _, candidate := range subs {
			sub := candidate
			hasRouteGroup, err := UserSubscriptionHasRouteGroupTx(tx, sub.Id, usingGroup)
			if err != nil {
				return err
			}
			if !hasRouteGroup {
				continue
			}
			plan, err := getSubscriptionPlanByIdTx(tx, sub.PlanId)
			if err != nil {
				return err
			}
			usedBefore := sub.AmountUsed
			windows, err := LoadUserSubscriptionQuotaWindowsTx(tx, sub.Id)
			if err != nil {
				return err
			}
			if len(windows) > 0 {
				if err := checkSubscriptionQuotaWindowsTx(tx, sub.Id, windows, amount, now); err != nil {
					return err
				}
			} else {
				if err := maybeResetUserSubscriptionWithPlanTx(tx, &sub, plan, now); err != nil {
					return err
				}
				usedBefore = sub.AmountUsed
				if sub.AmountTotal > 0 {
					remain := sub.AmountTotal - usedBefore
					if remain < amount {
						continue
					}
				}
			}
			record := &SubscriptionPreConsumeRecord{
				RequestId:          requestId,
				UserId:             userId,
				UserSubscriptionId: sub.Id,
				PreConsumed:        amount,
				UsageQuota:         amount,
				Status:             "consumed",
			}
			if err := tx.Create(record).Error; err != nil {
				var dup SubscriptionPreConsumeRecord
				if err2 := tx.Where("request_id = ?", requestId).First(&dup).Error; err2 == nil {
					if dup.Status == SubscriptionUsageStatusRefunded {
						return errors.New("subscription pre-consume already refunded")
					}
					returnValue.UserSubscriptionId = sub.Id
					returnValue.PreConsumed = dup.PreConsumed
					returnValue.LastResetTime = sub.LastResetTime
					returnValue.AmountTotal = sub.AmountTotal
					returnValue.AmountUsedBefore = sub.AmountUsed
					returnValue.AmountUsedAfter = sub.AmountUsed
					return nil
				}
				return err
			}
			sub.AmountUsed += amount
			if err := tx.Save(&sub).Error; err != nil {
				return err
			}
			returnValue.UserSubscriptionId = sub.Id
			returnValue.PreConsumed = amount
			returnValue.LastResetTime = sub.LastResetTime
			returnValue.AmountTotal = sub.AmountTotal
			returnValue.AmountUsedBefore = usedBefore
			returnValue.AmountUsedAfter = sub.AmountUsed
			return nil
		}
		return fmt.Errorf("subscription quota insufficient, need=%d", amount)
	})
	if err != nil {
		return nil, err
	}
	return returnValue, nil
}

// RefundSubscriptionPreConsume is idempotent and refunds pre-consumed subscription quota by requestId.
func RefundSubscriptionPreConsume(requestId string) error {
	if strings.TrimSpace(requestId) == "" {
		return errors.New("requestId is empty")
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		var record SubscriptionPreConsumeRecord
		if err := lockForUpdate(tx).
			Where("request_id = ?", requestId).First(&record).Error; err != nil {
			return err
		}
		if record.Status == SubscriptionUsageStatusRefunded {
			return nil
		}
		if record.PreConsumed <= 0 {
			record.Status = SubscriptionUsageStatusRefunded
			record.FinalizedAt = common.GetTimestamp()
			return tx.Save(&record).Error
		}
		refund := record.UsageQuota
		if refund <= 0 {
			refund = record.PreConsumed
		}
		if err := postConsumeUserSubscriptionDeltaTx(tx, record.UserSubscriptionId, -refund); err != nil {
			return err
		}
		record.Status = SubscriptionUsageStatusRefunded
		record.FinalizedAt = common.GetTimestamp()
		return tx.Save(&record).Error
	})
}

// ResetDueSubscriptions resets subscriptions whose next_reset_time has passed.
func ResetDueSubscriptions(limit int) (int, error) {
	if limit <= 0 {
		limit = 200
	}
	now := GetDBTimestamp()
	var subs []UserSubscription
	if err := DB.Where("next_reset_time > 0 AND next_reset_time <= ? AND status = ?", now, "active").
		Order("next_reset_time asc").
		Limit(limit).
		Find(&subs).Error; err != nil {
		return 0, err
	}
	if len(subs) == 0 {
		return 0, nil
	}
	resetCount := 0
	for _, sub := range subs {
		subCopy := sub
		plan, err := getSubscriptionPlanByIdTx(nil, sub.PlanId)
		if err != nil || plan == nil {
			continue
		}
		err = DB.Transaction(func(tx *gorm.DB) error {
			var locked UserSubscription
			if err := lockForUpdate(tx).
				Where("id = ? AND next_reset_time > 0 AND next_reset_time <= ?", subCopy.Id, now).
				First(&locked).Error; err != nil {
				return nil
			}
			if err := maybeResetUserSubscriptionWithPlanTx(tx, &locked, plan, now); err != nil {
				return err
			}
			resetCount++
			return nil
		})
		if err != nil {
			return resetCount, err
		}
	}
	return resetCount, nil
}

// CleanupSubscriptionPreConsumeRecords removes settled records after the
// longest rolling window plus a cleanup grace period. A zero value selects
// that retention automatically.
func CleanupSubscriptionPreConsumeRecords(olderThanSeconds int64) (int64, error) {
	if olderThanSeconds <= 0 {
		retention, err := subscriptionQuotaWindowRetentionSecondsTx(nil)
		if err != nil {
			return 0, err
		}
		olderThanSeconds = retention
	}
	cutoff := GetDBTimestamp() - olderThanSeconds
	res := DB.Where("finalized_at > 0 AND updated_at < ?", cutoff).Delete(&SubscriptionPreConsumeRecord{})
	return res.RowsAffected, res.Error
}

type SubscriptionPlanInfo struct {
	PlanId    int
	PlanTitle string
}

func GetSubscriptionPlanInfoByUserSubscriptionId(userSubscriptionId int) (*SubscriptionPlanInfo, error) {
	if userSubscriptionId <= 0 {
		return nil, errors.New("invalid userSubscriptionId")
	}
	cacheKey := fmt.Sprintf("sub:%d", userSubscriptionId)
	if cached, found, err := getSubscriptionPlanInfoCache().Get(cacheKey); err == nil && found {
		return &cached, nil
	}
	var sub UserSubscription
	if err := DB.Where("id = ?", userSubscriptionId).First(&sub).Error; err != nil {
		return nil, err
	}
	plan, err := getSubscriptionPlanByIdTx(nil, sub.PlanId)
	if err != nil {
		return nil, err
	}
	info := &SubscriptionPlanInfo{
		PlanId:    sub.PlanId,
		PlanTitle: plan.Title,
	}
	_ = getSubscriptionPlanInfoCache().SetWithTTL(cacheKey, *info, subscriptionPlanInfoCacheTTL())
	return info, nil
}

// Update subscription used amount by delta (positive consume more, negative refund).
func postConsumeUserSubscriptionDeltaTx(tx *gorm.DB, userSubscriptionId int, delta int64) error {
	if userSubscriptionId <= 0 {
		return errors.New("invalid userSubscriptionId")
	}
	if delta == 0 {
		return nil
	}
	var sub UserSubscription
	if err := lockForUpdate(tx).
		Where("id = ?", userSubscriptionId).
		First(&sub).Error; err != nil {
		return err
	}
	newUsed := max(sub.AmountUsed+delta, 0)
	if delta > 0 && sub.AmountTotal > 0 && delta > sub.AmountTotal-sub.AmountUsed {
		return errors.New("subscription used exceeds total")
	}
	sub.AmountUsed = newUsed
	return tx.Save(&sub).Error
}

func PostConsumeUserSubscriptionDelta(userSubscriptionId int, delta int64) error {
	if userSubscriptionId <= 0 {
		return errors.New("invalid userSubscriptionId")
	}
	if delta == 0 {
		return nil
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		return postConsumeUserSubscriptionDeltaTx(tx, userSubscriptionId, delta)
	})
}

// AdjustSubscriptionUsage updates one request's settled rolling-window usage
// and its subscription lifetime total in the same transaction.
func AdjustSubscriptionUsage(requestId string, delta int64) error {
	return adjustSubscriptionUsage(requestId, delta, false)
}

// ReserveSubscriptionUsage raises an existing reservation before another
// upstream attempt, checking all snapshotted budgets in the same transaction.
func ReserveSubscriptionUsage(requestId string, delta int64) error {
	return adjustSubscriptionUsage(requestId, delta, true)
}

func adjustSubscriptionUsage(requestId string, delta int64, enforceBudget bool) error {
	if strings.TrimSpace(requestId) == "" {
		return errors.New("requestId is empty")
	}
	if delta == 0 {
		return nil
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		var record SubscriptionPreConsumeRecord
		if err := lockForUpdate(tx).
			Where("request_id = ?", requestId).
			First(&record).Error; err != nil {
			return err
		}
		if record.Status == SubscriptionUsageStatusRefunded {
			return nil
		}
		newUsage := record.UsageQuota + delta
		if newUsage < 0 {
			return errors.New("subscription usage cannot be negative")
		}
		if delta > 0 {
			var subscription UserSubscription
			if err := lockForUpdate(tx).Where("id = ?", record.UserSubscriptionId).First(&subscription).Error; err != nil {
				return err
			}
			if enforceBudget {
				now := getDBTimestampTx(tx)
				if subscription.Status != "active" || subscription.EndTime <= now {
					return errors.New("no active subscription")
				}
				windows, err := LoadUserSubscriptionQuotaWindowsTx(tx, subscription.Id)
				if err != nil {
					return err
				}
				if len(windows) > 0 {
					if err := checkSubscriptionQuotaWindowsTx(tx, subscription.Id, windows, delta, now); err != nil {
						return err
					}
				} else if subscription.AmountTotal > 0 && delta > subscription.AmountTotal-subscription.AmountUsed {
					return fmt.Errorf("subscription quota insufficient, need=%d", delta)
				}
			} else if subscription.AmountTotal > 0 && delta > subscription.AmountTotal-subscription.AmountUsed {
				return errors.New("subscription used exceeds total")
			}
		}
		if err := postConsumeUserSubscriptionDeltaTx(tx, record.UserSubscriptionId, delta); err != nil {
			return err
		}
		record.UsageQuota = newUsage
		return tx.Save(&record).Error
	})
}

// FinalizeSubscriptionUsage marks a rolling usage row safe for retention
// cleanup after billing reaches a terminal state.
func FinalizeSubscriptionUsage(requestId string) error {
	if strings.TrimSpace(requestId) == "" {
		return errors.New("requestId is empty")
	}
	return DB.Model(&SubscriptionPreConsumeRecord{}).
		Where("request_id = ? AND finalized_at = 0", requestId).
		Update("finalized_at", common.GetTimestamp()).Error
}

// settleUserSubscriptionDeltaTx applies a completed-request delta and returns
// the amount that actually changed AmountUsed. Positive deltas are capped at
// the plan total; refunds are floored at zero.
func settleUserSubscriptionDeltaTx(tx *gorm.DB, userSubscriptionId int, delta int64) (int64, error) {
	var sub UserSubscription
	if err := lockForUpdate(tx).
		Where("id = ?", userSubscriptionId).
		First(&sub).Error; err != nil {
		return 0, err
	}
	charge := delta
	if charge > 0 {
		limit := int64(math.MaxInt64)
		if sub.AmountTotal > 0 {
			limit = sub.AmountTotal
		}
		charge = min(charge, max(limit-max(sub.AmountUsed, 0), 0))
	}
	newUsed := max(sub.AmountUsed+charge, 0)
	applied := newUsed - sub.AmountUsed
	sub.AmountUsed = newUsed
	return applied, tx.Save(&sub).Error
}

// SettleUserSubscriptionDelta applies a post-request settlement delta and
// returns the amount actually applied to AmountUsed. Unlike
// PostConsumeUserSubscriptionDelta, which refuses overruns during reservation,
// a positive delta that exceeds the remaining allowance fills the subscription
// to AmountTotal and logs the uncovered part so subsequent requests do not keep
// passing small pre-consumes on an unexhausted plan.
func SettleUserSubscriptionDelta(userSubscriptionId int, delta int64) (applied int64, err error) {
	if userSubscriptionId <= 0 {
		return 0, errors.New("invalid userSubscriptionId")
	}
	if delta == 0 {
		return 0, nil
	}
	err = DB.Transaction(func(tx *gorm.DB) error {
		var settleErr error
		applied, settleErr = settleUserSubscriptionDeltaTx(tx, userSubscriptionId, delta)
		return settleErr
	})
	if err != nil {
		return 0, err
	}
	if delta > 0 && applied < delta {
		common.SysLog(common.LogText("subscription %d exhausted at settlement, %d quota of the final delta uncovered", userSubscriptionId, delta-applied))
	}
	return applied, nil
}

// SettleSubscriptionUsage settles one request's rolling-window usage together
// with its subscription total. Completed work is capped at the plan total, and
// the returned delta is the amount actually applied to both records.
func SettleSubscriptionUsage(requestId string, delta int64) (applied int64, err error) {
	if strings.TrimSpace(requestId) == "" {
		return 0, errors.New("requestId is empty")
	}
	if delta == 0 {
		return 0, nil
	}
	var subscriptionId int
	var refunded bool
	err = DB.Transaction(func(tx *gorm.DB) error {
		var record SubscriptionPreConsumeRecord
		if err := lockForUpdate(tx).
			Where("request_id = ?", requestId).
			First(&record).Error; err != nil {
			return err
		}
		if record.Status == SubscriptionUsageStatusRefunded {
			refunded = true
			return nil
		}
		subscriptionId = record.UserSubscriptionId
		var settleErr error
		applied, settleErr = settleUserSubscriptionDeltaTx(tx, subscriptionId, delta)
		if settleErr != nil {
			return settleErr
		}
		newUsage := record.UsageQuota + applied
		if newUsage < 0 {
			return errors.New("subscription usage cannot be negative")
		}
		record.UsageQuota = newUsage
		return tx.Save(&record).Error
	})
	if err != nil {
		return 0, err
	}
	if !refunded && delta > 0 && applied < delta {
		common.SysLog(common.LogText("subscription %d exhausted at settlement, %d quota of the final delta uncovered", subscriptionId, delta-applied))
	}
	return applied, nil
}
