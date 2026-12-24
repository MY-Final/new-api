package model

import (
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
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
	SubscriptionRenewalLegacy          = "legacy"
	SubscriptionRenewalQueue           = "queue"
	SubscriptionRenewalImmediate       = "immediate"
	SubscriptionStatusQueued           = "queued"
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
	ErrNoActiveSubscription           = errors.New("no active subscription")
	ErrSubscriptionGroupNotCovered    = errors.New("subscription does not cover group")
	ErrSubscriptionQuotaInsufficient  = errors.New("subscription quota insufficient")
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

	AllowBalancePay   *bool  `json:"allow_balance_pay"`
	RenewalPolicy     string `json:"renewal_policy" gorm:"type:varchar(16);not null;default:'legacy'"`
	MatchBalanceQuota bool   `json:"match_balance_quota" gorm:"not null;default:false"`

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
	if p.RenewalPolicy == "" {
		p.RenewalPolicy = SubscriptionRenewalLegacy
	}
	if p.MaxOutputTokens <= 0 {
		p.MaxOutputTokens = DefaultSubscriptionMaxOutputTokens
	}
	if p.AllowBalancePay == nil {
		p.AllowBalancePay = common.GetPointer(true)
	}
	p.AllowWalletOverflow = common.GetPointer(false)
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

	ProviderPayload    string `json:"provider_payload" gorm:"type:text"`
	RenewalTargetId    int    `json:"-" gorm:"not null;default:0"`
	UserSubscriptionId int    `json:"user_subscription_id" gorm:"not null;default:0"`
	PlanSnapshot       string `json:"-" gorm:"type:text"`
}

func (o *SubscriptionOrder) Insert() error {
	return o.InsertForPlan(nil)
}

func (o *SubscriptionOrder) InsertForPlan(quoted *SubscriptionPlan) error {
	if o.CreateTime == 0 {
		o.CreateTime = common.GetTimestamp()
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		var user User
		if err := lockForUpdate(tx).Select("id").First(&user, o.UserId).Error; err != nil {
			return err
		}
		plan, err := subscriptionPurchasePlanTx(tx, o.PlanId)
		if err != nil {
			return err
		}
		if !plan.Enabled || plan.PriceAmount != o.Money {
			return ErrSubscriptionChanged
		}
		if quoted != nil && (quoted.Id != plan.Id || quoted.Currency != plan.Currency ||
			quoted.StripePriceId != plan.StripePriceId || quoted.CreemProductId != plan.CreemProductId ||
			quoted.WaffoPancakeProductId != plan.WaffoPancakeProductId || quoted.RenewalPolicy != plan.RenewalPolicy ||
			quoted.MatchBalanceQuota != plan.MatchBalanceQuota) {
			return ErrSubscriptionChanged
		}
		if err := checkSubscriptionPurchaseLimitTx(tx, o.UserId, plan); err != nil {
			return err
		}
		if plan.RenewalPolicy != SubscriptionRenewalQueue {
			var current UserSubscription
			now := getDBTimestampTx(tx)
			if err := lockForUpdate(tx).Where("user_id = ? AND plan_id = ? AND status = ? AND end_time > ?", o.UserId, plan.Id, "active", now).
				Order("end_time desc, id desc").Limit(1).Find(&current).Error; err != nil {
				return err
			}
			if plan.RenewalPolicy == SubscriptionRenewalImmediate && current.Id != 0 && current.Id != o.RenewalTargetId {
				exhausted, err := subscriptionTotalExhaustedTx(tx, &current)
				if err != nil {
					return err
				}
				if !exhausted {
					return ErrSubscriptionChanged
				}
			}
			if plan.RenewalPolicy == SubscriptionRenewalLegacy {
				o.RenewalTargetId = current.Id
			} else if current.Id != o.RenewalTargetId {
				o.RenewalTargetId = 0
			}
		}
		snapshot, err := common.Marshal(plan)
		if err != nil {
			return err
		}
		o.PlanSnapshot = string(snapshot)
		return tx.Create(o).Error
	})
}

func GetSubscriptionOrderByTradeNo(tradeNo string) *SubscriptionOrder {
	order, _ := FindSubscriptionOrderByTradeNo(tradeNo)
	return order
}

// FindSubscriptionOrderByTradeNo returns (nil, nil) for a missing order and
// preserves database errors so webhook callers can request redelivery.
func FindSubscriptionOrderByTradeNo(tradeNo string) (*SubscriptionOrder, error) {
	if tradeNo == "" {
		return nil, nil
	}
	var order SubscriptionOrder
	err := DB.Where("trade_no = ?", tradeNo).First(&order).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &order, nil
}

// User subscription instance
type UserSubscription struct {
	Id                      int    `json:"id"`
	UserId                  int    `json:"user_id" gorm:"index;index:idx_user_sub_active,priority:1"`
	PlanId                  int    `json:"plan_id" gorm:"index"`
	PlanTitle               string `json:"plan_title" gorm:"-:all"`
	RenewalPolicy           string `json:"renewal_policy" gorm:"type:varchar(16);not null;default:'legacy'"`
	DurationUnit            string `json:"-" gorm:"type:varchar(16);not null;default:''"`
	DurationValue           int    `json:"-" gorm:"not null;default:0"`
	CustomSeconds           int64  `json:"-" gorm:"not null;default:0"`
	QuotaResetPeriod        string `json:"quota_reset_period" gorm:"type:varchar(16);not null;default:''"`
	QuotaResetCustomSeconds int64  `json:"-" gorm:"not null;default:0"`

	AmountTotal int64 `json:"amount_total" gorm:"type:bigint;not null;default:0"`
	AmountUsed  int64 `json:"amount_used" gorm:"type:bigint;not null;default:0"`
	// API responses replace AmountUsed with settled usage. These response-only
	// fields expose the in-flight reservation and the persisted total.
	AmountReserved         int64 `json:"amount_reserved" gorm:"-:all"`
	AmountUsedWithReserved int64 `json:"amount_used_with_reserved,omitempty" gorm:"-:all"`

	StartTime int64  `json:"start_time" gorm:"bigint"`
	EndTime   int64  `json:"end_time" gorm:"bigint;index;index:idx_user_sub_active,priority:3"`
	Status    string `json:"status" gorm:"type:varchar(32);index;index:idx_user_sub_active,priority:2"` // active/queued/expired/cancelled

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
	var activeSub UserSubscription
	activeQuery := tx.Where("user_id = ? AND status = ? AND end_time > ? AND id <> ? AND upgrade_group <> ''",
		sub.UserId, "active", now, sub.Id).
		Order("start_time desc, id desc").
		Limit(1).
		Find(&activeSub)
	if activeQuery.Error != nil {
		return "", activeQuery.Error
	}
	target := downgradeGroup
	if activeQuery.RowsAffected > 0 {
		if currentGroup != upgradeGroup {
			return "", nil
		}
		target = activeSub.UpgradeGroup
	} else if target == "" {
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
	Queued       bool
	GroupChanged bool
}

func UpsertUserSubscriptionFromPlanTx(tx *gorm.DB, userId int, plan *SubscriptionPlan, source string) (*UserSubscriptionMutation, error) {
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
	stored, err := subscriptionPurchasePlanTx(tx, plan.Id)
	if err != nil {
		return nil, err
	}
	return grantSubscriptionTx(tx, userId, stored, source, 0)
}

func grantSubscriptionTx(tx *gorm.DB, userId int, plan *SubscriptionPlan, source string, renewalTargetId int) (*UserSubscriptionMutation, error) {
	nowUnix := getDBTimestampTx(tx)
	now := time.Unix(nowUnix, 0)
	_, expiredGroup, err := expireDueSubscriptionsForUserTx(tx, userId, nowUnix)
	if err != nil {
		return nil, err
	}

	var current UserSubscription
	if err := lockForUpdate(tx).Where("user_id = ? AND plan_id = ? AND status = ? AND end_time > ?", userId, plan.Id, "active", nowUnix).
		Order("end_time desc, id desc").Limit(1).Find(&current).Error; err != nil {
		return nil, err
	}
	renewed := current.Id != 0
	status := "active"
	start := now
	if renewed {
		exhausted, err := subscriptionTotalExhaustedTx(tx, &current)
		if err != nil {
			return nil, err
		}
		policy := plan.RenewalPolicy
		if !exhausted && policy == SubscriptionRenewalImmediate && source == PaymentMethodBalance && renewalTargetId != current.Id {
			return nil, ErrSubscriptionChanged
		}
		if source == "order" && renewalTargetId != current.Id {
			policy = SubscriptionRenewalQueue
		}
		if policy == SubscriptionRenewalLegacy && current.RenewalPolicy != SubscriptionRenewalLegacy {
			policy = SubscriptionRenewalQueue
		}
		switch {
		case exhausted || policy == SubscriptionRenewalImmediate:
			if err := tx.Model(&current).Updates(map[string]any{"status": "expired", "end_time": nowUnix}).Error; err != nil {
				return nil, err
			}
			group, err := downgradeUserGroupForSubscriptionTx(tx, &current, nowUnix)
			if err != nil {
				return nil, err
			}
			if group != "" {
				expiredGroup = group
			}
		case policy == SubscriptionRenewalQueue:
			var last UserSubscription
			if err := tx.Select("end_time").Where("user_id = ? AND plan_id = ? AND status = ?", userId, plan.Id, SubscriptionStatusQueued).
				Order("id desc").Limit(1).Find(&last).Error; err != nil {
				return nil, err
			}
			start = time.Unix(max(current.EndTime, last.EndTime), 0)
			status = SubscriptionStatusQueued
		default:
			if err := renewLegacySubscriptionTx(tx, &current, plan, nowUnix, source); err != nil {
				return nil, err
			}
			if _, err := scheduleSubscriptionQueueTx(tx, userId, plan.Id, nowUnix); err != nil {
				return nil, err
			}
			return &UserSubscriptionMutation{Subscription: &current, Renewed: true, GroupChanged: expiredGroup != ""}, nil
		}
	}

	if len(plan.RouteGroups) == 0 {
		return nil, common.NewMessage("At least one subscription route group is required")
	}
	outputLimit := plan.MaxOutputTokens
	if outputLimit <= 0 {
		outputLimit = DefaultSubscriptionMaxOutputTokens
	}
	if outputLimit > MaxSubscriptionOutputTokens {
		return nil, common.NewMessage("Subscription output token limit is invalid")
	}

	endUnix, err := calcPlanEndTime(start, plan)
	if err != nil {
		return nil, err
	}
	if endUnix <= start.Unix() {
		return nil, common.NewMessage("Invalid parameters")
	}
	sub := &UserSubscription{
		UserId:                  userId,
		PlanId:                  plan.Id,
		PlanTitle:               plan.Title,
		RenewalPolicy:           plan.RenewalPolicy,
		DurationUnit:            plan.DurationUnit,
		DurationValue:           plan.DurationValue,
		CustomSeconds:           plan.CustomSeconds,
		QuotaResetPeriod:        NormalizeResetPeriod(plan.QuotaResetPeriod),
		QuotaResetCustomSeconds: plan.QuotaResetCustomSeconds,
		AmountTotal:             plan.TotalAmount,
		AmountUsed:              0,
		StartTime:               start.Unix(),
		EndTime:                 endUnix,
		Status:                  status,
		Source:                  source,
		UpgradeGroup:            strings.TrimSpace(plan.UpgradeGroup),
		DowngradeGroup:          strings.TrimSpace(plan.DowngradeGroup),
		MaxConcurrency:          max(plan.MaxConcurrency, 0),
		MaxOutputTokens:         outputLimit,
		CreatedAt:               common.GetTimestamp(),
		UpdatedAt:               common.GetTimestamp(),
	}
	groupChanged := expiredGroup != ""
	if status == "active" {
		group, err := activateSubscriptionTx(tx, sub, nowUnix)
		if err != nil {
			return nil, err
		}
		groupChanged = groupChanged || group != ""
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
	if renewed && status == "active" {
		if _, err := scheduleSubscriptionQueueTx(tx, userId, plan.Id, nowUnix); err != nil {
			return nil, err
		}
	}
	return &UserSubscriptionMutation{Subscription: sub, Renewed: renewed, Queued: status == SubscriptionStatusQueued, GroupChanged: groupChanged}, nil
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
	var mutation *UserSubscriptionMutation
	var groupChanged bool
	err := DB.Transaction(func(tx *gorm.DB) error {
		var order SubscriptionOrder
		if err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(&order).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSubscriptionOrderNotFound
			}
			return err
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
		var userRow User
		if err := lockForUpdate(tx).Select("id").Where("id = ?", order.UserId).First(&userRow).Error; err != nil {
			return err
		}
		var plan SubscriptionPlan
		if order.PlanSnapshot != "" {
			if err := common.UnmarshalJsonStr(order.PlanSnapshot, &plan); err != nil {
				return err
			}
			if plan.Id != order.PlanId {
				return ErrSubscriptionChanged
			}
		} else {
			stored, err := subscriptionPurchasePlanTx(tx, order.PlanId)
			if err != nil {
				return err
			}
			plan = *stored
		}
		var err error
		mutation, err = grantSubscriptionTx(tx, order.UserId, &plan, "order", order.RenewalTargetId)
		if err != nil {
			return err
		}
		groupChanged = mutation.GroupChanged
		order.UserSubscriptionId = mutation.Subscription.Id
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
		recordSubscriptionRenewal(logUserId, logPlanTitle, mutation)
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
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSubscriptionOrderNotFound
			}
			return err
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
	var mutation *UserSubscriptionMutation
	err := DB.Transaction(func(tx *gorm.DB) error {
		var err error
		mutation, err = UpsertUserSubscriptionFromPlanTx(tx, userId, &SubscriptionPlan{Id: planId}, "admin")
		return err
	})
	if err != nil {
		return nil, err
	}
	if mutation != nil && mutation.Subscription != nil {
		sub := mutation.Subscription
		params := map[string]any{
			"plan":            strings.TrimSpace(sub.PlanTitle),
			"subscription_id": sub.Id,
		}
		if mutation.Queued {
			params["start"] = time.Unix(sub.StartTime, 0).Format(time.RFC3339)
			RecordLog(userId, LogTypeTopup, common.NewMessage("Administrator granted subscription {{plan}} (ID: {{subscription_id}}), queued until: {{start}}", params))
		} else {
			params["end"] = time.Unix(sub.EndTime, 0).Format(time.RFC3339)
			RecordLog(userId, LogTypeTopup, common.NewMessage("Administrator granted subscription {{plan}} (ID: {{subscription_id}}), expires: {{end}}", params))
		}
	}
	if mutation.GroupChanged {
		refreshSubscriptionUserGroupCache(userId, common.LogText("admin subscription creation"))
		if !mutation.Queued && mutation.Subscription.UpgradeGroup != "" {
			return common.NewMessage("User group will be upgraded to {{group}}", map[string]any{"group": mutation.Subscription.UpgradeGroup}), nil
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
// deducting the user's recharge (paid) quota. Gift quota is not eligible.
func PurchaseSubscriptionWithBalance(userId, planId, renewalTargetId int) (*UserSubscriptionMutation, error) {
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
		var user User
		if err := lockForUpdate(tx).Where("id = ?", userId).First(&user).Error; err != nil {
			return err
		}
		plan, err := subscriptionPurchasePlanTx(tx, planId)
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

		if err := checkSubscriptionPurchaseLimitTx(tx, userId, plan); err != nil {
			return err
		}
		if plan.MatchBalanceQuota {
			plan.TotalAmount = int64(requiredQuota)
		}
		if user.BonusQuota == 0 && user.PaidQuota == 0 && user.Quota != 0 {
			user.PaidQuota = user.Quota
		}
		if requiredQuota > 0 && user.PaidQuota < requiredQuota {
			return common.NewMessage("Insufficient recharge balance: gift balance cannot be used to purchase a subscription plan")
		}
		if requiredQuota > 0 {
			chargedAllocation = QuotaAllocation{Paid: requiredQuota}
			if err := tx.Model(&User{}).Where("id = ?", userId).
				Updates(map[string]any{
					"quota":      user.Quota - requiredQuota,
					"paid_quota": user.PaidQuota - requiredQuota,
				}).Error; err != nil {
				return err
			}
		}

		purchase, err := grantSubscriptionTx(tx, userId, plan, PaymentMethodBalance, renewalTargetId)
		if err != nil {
			return err
		}
		mutation = purchase

		now := common.GetTimestamp()
		tradeNo := fmt.Sprintf("SUBBALUSR%dNO%s%d", userId, common.GetRandomString(6), time.Now().UnixNano())
		order := &SubscriptionOrder{
			UserId:             userId,
			PlanId:             plan.Id,
			Money:              plan.PriceAmount,
			TradeNo:            tradeNo,
			PaymentMethod:      PaymentMethodBalance,
			PaymentProvider:    PaymentProviderBalance,
			UserSubscriptionId: purchase.Subscription.Id,
			RenewalTargetId:    renewalTargetId,
			Status:             common.TopUpStatusSuccess,
			CreateTime:         now,
			CompleteTime:       now,
			ProviderPayload:    fmt.Sprintf("charged_quota=%d", requiredQuota),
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
	recordSubscriptionRenewal(userId, logPlanTitle, mutation)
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
	return buildSubscriptionSummaries(subs)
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
	return GetActiveSubscriptionConcurrencyWithContext(nil, userId, usingGroup)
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
	return buildSubscriptionSummaries(subs)
}

func buildSubscriptionSummaries(subs []UserSubscription) ([]SubscriptionSummary, error) {
	if len(subs) == 0 {
		return []SubscriptionSummary{}, nil
	}
	plans := make(map[int]SubscriptionPlan)
	for _, sub := range subs {
		plans[sub.PlanId] = SubscriptionPlan{}
	}
	var rows []SubscriptionPlan
	if err := DB.Select("id", "title", "quota_reset_period").Where("id IN ?", slices.Collect(maps.Keys(plans))).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, plan := range rows {
		plans[plan.Id] = plan
	}
	result := make([]SubscriptionSummary, 0, len(subs))
	now := common.GetTimestamp()
	for _, sub := range subs {
		plan := plans[sub.PlanId]
		sub.PlanTitle = plan.Title
		sub.AllowWalletOverflow = false
		if sub.QuotaResetPeriod == "" {
			sub.QuotaResetPeriod = NormalizeResetPeriod(plan.QuotaResetPeriod)
		}
		if err := PopulateUserSubscriptionUsageForResponse(&sub, now); err != nil {
			return nil, err
		}
		if err := HydrateUserSubscriptionRouteGroups(&sub); err != nil {
			return nil, err
		}
		result = append(result, SubscriptionSummary{Subscription: &sub})
	}
	return result, nil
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
	return removeUserSubscription(userSubscriptionId, false)
}

// AdminDeleteUserSubscription hard-deletes a user subscription.
func AdminDeleteUserSubscription(userSubscriptionId int) (*common.Message, error) {
	return removeUserSubscription(userSubscriptionId, true)
}

func removeUserSubscription(userSubscriptionId int, hardDelete bool) (*common.Message, error) {
	if userSubscriptionId <= 0 {
		return nil, errors.New("invalid userSubscriptionId")
	}
	var owner UserSubscription
	if err := DB.Select("user_id").Where("id = ?", userSubscriptionId).First(&owner).Error; err != nil {
		return nil, err
	}
	var group string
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
		now := getDBTimestampTx(tx)
		if hardDelete {
			if err := tx.Delete(&sub).Error; err != nil {
				return err
			}
			if err := tx.Where("user_subscription_id = ?", userSubscriptionId).Delete(&UserSubscriptionRouteGroup{}).Error; err != nil {
				return err
			}
			if err := tx.Where("user_subscription_id = ?", userSubscriptionId).Delete(&UserSubscriptionQuotaWindow{}).Error; err != nil {
				return err
			}
		} else if err := tx.Model(&UserSubscription{}).Where("id = ?", sub.Id).
			Updates(map[string]any{"status": "cancelled", "end_time": now}).Error; err != nil {
			return err
		}
		if sub.Status == "active" {
			target, err := downgradeUserGroupForSubscriptionTx(tx, &sub, now)
			if err != nil {
				return err
			}
			group = target
		}
		if sub.Status == "active" || sub.Status == SubscriptionStatusQueued {
			target, err := scheduleSubscriptionQueueTx(tx, sub.UserId, sub.PlanId, now)
			if err != nil {
				return err
			}
			if target != "" {
				group = target
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if group != "" {
		refreshSubscriptionUserGroupCache(owner.UserId, common.LogText("admin subscription update"))
		return common.NewMessage("User group will be reverted to {{group}}", map[string]any{"group": group}), nil
	}
	return nil, nil
}

func resetUserSubscriptionTx(tx *gorm.DB, sub *UserSubscription, plan *SubscriptionPlan, now int64, advanceResetTime bool) error {
	if tx == nil || sub == nil || plan == nil {
		return errors.New("invalid reset args")
	}
	windows, err := LoadUserSubscriptionQuotaWindowsTx(tx, sub.Id)
	if err != nil {
		return err
	}
	if len(windows) > 0 {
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
		if sub.QuotaResetPeriod != "" {
			plan = sub.cyclePlan()
		}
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
	ReservationId      int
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
	if err := lockForUpdate(dueSubscriptions(tx, now)).Where("user_id = ?", userId).
		Order("start_time desc, id desc").Find(&due).Error; err != nil {
		return 0, "", err
	}
	if len(due) == 0 {
		return 0, "", nil
	}
	expired := 0
	group := ""
	for _, subscription := range due {
		if subscription.EndTime > now {
			exhausted, err := subscriptionTotalExhaustedTx(tx, &subscription)
			if err != nil {
				return 0, "", err
			}
			if !exhausted {
				continue
			}
			subscription.EndTime = now
		}
		if err := tx.Model(&subscription).Updates(map[string]any{"status": "expired", "end_time": subscription.EndTime}).Error; err != nil {
			return 0, "", err
		}
		expired++
		if userQuery.RowsAffected == 0 {
			continue
		}
		target, err := downgradeUserGroupForSubscriptionTx(tx, &subscription, now)
		if err != nil {
			return 0, "", err
		}
		if target != "" {
			group = target
		}
		target, err = scheduleSubscriptionQueueTx(tx, userId, subscription.PlanId, now)
		if err != nil {
			return 0, "", err
		}
		if target != "" {
			group = target
		}
	}
	return expired, group, nil
}

// ExpireDueSubscriptions marks expired subscriptions and handles group downgrade.
func ExpireDueSubscriptions(limit int) (int, error) {
	if limit <= 0 {
		limit = 200
	}
	now := GetDBTimestamp()
	var subs []UserSubscription
	if err := dueSubscriptions(DB, now).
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
	if err := dueSubscriptions(DB, now).Where("user_id = ?", userId).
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
	if sub.QuotaResetPeriod != "" {
		plan = sub.cyclePlan()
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
	return PreConsumeSubscriptionForRoute(requestId, userId, 0, usingGroup, amount)
}

func PreConsumeSubscriptionForRoute(requestId string, userId int, subscriptionId int, usingGroup string, amount int64) (*SubscriptionPreConsumeResult, error) {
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
			if existing.UserId != userId || existing.PreConsumed != amount || subscriptionId > 0 && existing.UserSubscriptionId != subscriptionId {
				return errors.New("subscription reservation does not match the original request")
			}
			if existing.Status == SubscriptionUsageStatusRefunded {
				return errors.New("subscription pre-consume already refunded")
			}
			var sub UserSubscription
			if err := tx.Where("id = ?", existing.UserSubscriptionId).First(&sub).Error; err != nil {
				return err
			}
			returnValue.ReservationId = existing.Id
			returnValue.UserSubscriptionId = sub.Id
			returnValue.PreConsumed = existing.PreConsumed
			returnValue.LastResetTime = sub.LastResetTime
			returnValue.AmountTotal = sub.AmountTotal
			returnValue.AmountUsedBefore = sub.AmountUsed
			returnValue.AmountUsedAfter = sub.AmountUsed
			return nil
		}

		var subs []UserSubscription
		active := lockForUpdate(tx).Where("user_id = ? AND status = ? AND end_time > ?", userId, "active", now)
		if subscriptionId > 0 {
			active = active.Where("id = ?", subscriptionId)
		}
		if err := active.Order("end_time asc, id asc").Find(&subs).Error; err != nil {
			return err
		}
		if len(subs) == 0 {
			return ErrNoActiveSubscription
		}
		covered := false
		var blocked *SubscriptionWindowLimitError
		for _, sub := range subs {
			hasRouteGroup, err := UserSubscriptionHasRouteGroupTx(tx, sub.Id, usingGroup)
			if err != nil {
				return err
			}
			if !hasRouteGroup {
				continue
			}
			covered = true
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
					if errors.As(err, &blocked) {
						continue
					}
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
					if dup.UserId != userId || dup.PreConsumed != amount || dup.UserSubscriptionId != sub.Id {
						return errors.New("subscription reservation does not match the original request")
					}
					if dup.Status == SubscriptionUsageStatusRefunded {
						return errors.New("subscription pre-consume already refunded")
					}
					returnValue.ReservationId = dup.Id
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
			returnValue.ReservationId = record.Id
			returnValue.UserSubscriptionId = sub.Id
			returnValue.PreConsumed = amount
			returnValue.LastResetTime = sub.LastResetTime
			returnValue.AmountTotal = sub.AmountTotal
			returnValue.AmountUsedBefore = usedBefore
			returnValue.AmountUsedAfter = sub.AmountUsed
			return nil
		}
		if blocked != nil {
			return blocked
		}
		if !covered {
			return ErrSubscriptionGroupNotCovered
		}
		return fmt.Errorf("%w, need=%d", ErrSubscriptionQuotaInsufficient, amount)
	})
	if err != nil {
		return nil, err
	}
	return returnValue, nil
}

// RefundSubscriptionPreConsume is idempotent and refunds pre-consumed subscription quota by requestId.
func RefundSubscriptionPreConsume(requestId string) error {
	return refundSubscriptionPreConsume(requestId, 0)
}

func CancelSubscriptionRouteReservation(requestId string, reservationId int) error {
	if reservationId <= 0 {
		return errors.New("invalid subscription reservation id")
	}
	return refundSubscriptionPreConsume(requestId, reservationId)
}

func refundSubscriptionPreConsume(requestId string, reservationId int) error {
	if strings.TrimSpace(requestId) == "" {
		return errors.New("requestId is empty")
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		var record SubscriptionPreConsumeRecord
		query := lockForUpdate(tx)
		if reservationId > 0 {
			query = query.Where("id = ?", reservationId)
		} else {
			query = query.Where("request_id = ?", requestId)
		}
		if err := query.First(&record).Error; err != nil {
			return err
		}
		if record.Status == SubscriptionUsageStatusRefunded {
			return nil
		}
		if reservationId > 0 {
			if record.RequestId != requestId || record.FinalizedAt != 0 {
				return errors.New("subscription reservation cannot be replaced")
			}
			// Only a reroute releases the original request ID for its next reservation.
			record.RequestId = common.NewRequestId()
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
		if record.UserSubscriptionId <= 0 {
			return errors.New("invalid userSubscriptionId")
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
				Where("id = ? AND status = ? AND end_time > ? AND next_reset_time > 0 AND next_reset_time <= ?", subCopy.Id, "active", now, now).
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
	return PostConsumeSubscriptionQuota(userSubscriptionId, delta, nil)
}

// PostConsumeSubscriptionQuota keeps the strict allowance check used for
// reservations and realtime usage, including when a token is charged.
func PostConsumeSubscriptionQuota(userSubscriptionId int, delta int64, token *SettlementToken) error {
	if userSubscriptionId <= 0 {
		return errors.New("invalid userSubscriptionId")
	}
	if delta == 0 {
		return nil
	}
	return settleQuota(delta, token, func(tx *gorm.DB) (bool, error) {
		return true, postConsumeUserSubscriptionDeltaTx(tx, userSubscriptionId, delta)
	})
}

// AdjustSubscriptionUsage updates one request's settled rolling-window usage
// and its subscription lifetime total in the same transaction.
func AdjustSubscriptionUsage(requestId string, delta int64) error {
	return adjustSubscriptionUsage(requestId, delta, false, nil)
}

// AdjustSubscriptionUsageQuota updates rolling-window usage and the token in
// the same transaction.
func AdjustSubscriptionUsageQuota(requestId string, delta int64, token *SettlementToken) error {
	return adjustSubscriptionUsage(requestId, delta, false, token)
}

// ReserveSubscriptionUsage raises an existing reservation before another
// upstream attempt, checking all snapshotted budgets in the same transaction.
func ReserveSubscriptionUsage(requestId string, delta int64) error {
	return adjustSubscriptionUsage(requestId, delta, true, nil)
}

func adjustSubscriptionUsage(requestId string, delta int64, enforceBudget bool, token *SettlementToken) error {
	if strings.TrimSpace(requestId) == "" {
		return errors.New("requestId is empty")
	}
	if delta == 0 {
		return nil
	}
	return settleQuota(delta, token, func(tx *gorm.DB) (bool, error) {
		var record SubscriptionPreConsumeRecord
		if err := lockForUpdate(tx).
			Where("request_id = ?", requestId).
			First(&record).Error; err != nil {
			return false, err
		}
		if record.Status == SubscriptionUsageStatusRefunded {
			return false, nil
		}
		newUsage := record.UsageQuota + delta
		if newUsage < 0 {
			return false, errors.New("subscription usage cannot be negative")
		}
		if delta > 0 {
			var subscription UserSubscription
			if err := lockForUpdate(tx).Where("id = ?", record.UserSubscriptionId).First(&subscription).Error; err != nil {
				return false, err
			}
			if enforceBudget {
				now := getDBTimestampTx(tx)
				if subscription.Status != "active" || subscription.EndTime <= now {
					return false, ErrNoActiveSubscription
				}
				windows, err := LoadUserSubscriptionQuotaWindowsTx(tx, subscription.Id)
				if err != nil {
					return false, err
				}
				if len(windows) > 0 {
					if err := checkSubscriptionQuotaWindowsTx(tx, subscription.Id, windows, delta, now); err != nil {
						return false, err
					}
				} else if subscription.AmountTotal > 0 && delta > subscription.AmountTotal-subscription.AmountUsed {
					return false, fmt.Errorf("%w, need=%d", ErrSubscriptionQuotaInsufficient, delta)
				}
			} else if subscription.AmountTotal > 0 && delta > subscription.AmountTotal-subscription.AmountUsed {
				return false, errors.New("subscription used exceeds total")
			}
		}
		if err := postConsumeUserSubscriptionDeltaTx(tx, record.UserSubscriptionId, delta); err != nil {
			return false, err
		}
		record.UsageQuota = newUsage
		return true, tx.Save(&record).Error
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
	return SettleSubscriptionQuota(userSubscriptionId, delta, nil)
}

// SettleSubscriptionQuota caps the plan charge but accounts for the full
// request on the token, in the same transaction.
func SettleSubscriptionQuota(userSubscriptionId int, delta int64, token *SettlementToken) (applied int64, err error) {
	if userSubscriptionId <= 0 {
		return 0, errors.New("invalid userSubscriptionId")
	}
	if delta == 0 {
		return 0, nil
	}
	err = settleQuota(delta, token, func(tx *gorm.DB) (bool, error) {
		var settleErr error
		applied, settleErr = settleUserSubscriptionDeltaTx(tx, userSubscriptionId, delta)
		return true, settleErr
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
	return SettleSubscriptionUsageQuota(requestId, delta, nil)
}

// SettleSubscriptionUsageQuota settles one request's rolling-window usage
// together with its subscription total and token in one transaction.
func SettleSubscriptionUsageQuota(requestId string, delta int64, token *SettlementToken) (applied int64, err error) {
	if strings.TrimSpace(requestId) == "" {
		return 0, errors.New("requestId is empty")
	}
	if delta == 0 {
		return 0, nil
	}
	var subscriptionId int
	var refunded bool
	err = settleQuota(delta, token, func(tx *gorm.DB) (bool, error) {
		var record SubscriptionPreConsumeRecord
		if err := lockForUpdate(tx).
			Where("request_id = ?", requestId).
			First(&record).Error; err != nil {
			return false, err
		}
		if record.Status == SubscriptionUsageStatusRefunded {
			refunded = true
			return false, nil
		}
		subscriptionId = record.UserSubscriptionId
		var settleErr error
		applied, settleErr = settleUserSubscriptionDeltaTx(tx, subscriptionId, delta)
		if settleErr != nil {
			return false, settleErr
		}
		newUsage := record.UsageQuota + applied
		if newUsage < 0 {
			return false, errors.New("subscription usage cannot be negative")
		}
		record.UsageQuota = newUsage
		return true, tx.Save(&record).Error
	})
	if err != nil {
		return 0, err
	}
	if !refunded && delta > 0 && applied < delta {
		common.SysLog(common.LogText("subscription %d exhausted at settlement, %d quota of the final delta uncovered", subscriptionId, delta-applied))
	}
	return applied, nil
}
