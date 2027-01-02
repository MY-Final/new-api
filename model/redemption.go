package model

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"

	"gorm.io/gorm"
)

type Redemption struct {
	Id                     int            `json:"id"`
	UserId                 int            `json:"user_id"`
	Key                    string         `json:"key" gorm:"type:char(32);uniqueIndex"`
	Status                 int            `json:"status" gorm:"default:1"`
	Name                   string         `json:"name" gorm:"index"`
	Quota                  int            `json:"quota" gorm:"default:100"`
	PaidQuota              int            `json:"paid_quota" gorm:"type:bigint;default:0;column:paid_quota"`
	BonusQuota             int            `json:"bonus_quota" gorm:"type:bigint;default:0;column:bonus_quota"`
	CreatedTime            int64          `json:"created_time" gorm:"bigint"`
	RedeemedTime           int64          `json:"redeemed_time" gorm:"bigint"`
	Count                  int            `json:"count" gorm:"-:all"` // only for api request
	UsedUserId             int            `json:"used_user_id"`
	DeletedAt              gorm.DeletedAt `gorm:"index"`
	ExpiredTime            int64          `json:"expired_time" gorm:"bigint"` // 过期时间，0 表示不过期
	Type                   string         `json:"type" gorm:"type:varchar(16);index"`
	RefundedAt             int64          `json:"refunded_at" gorm:"bigint"`
	RefundReason           string         `json:"refund_reason" gorm:"type:varchar(255)"`
	RefundedBy             int            `json:"refunded_by" gorm:"index"`
	UsedUsername           string         `json:"used_username,omitempty" gorm:"->;-:migration"`
	UsedUserQuota          int            `json:"used_user_quota,omitempty" gorm:"->;-:migration"`
	RebateQuota            int            `json:"rebate_quota,omitempty" gorm:"->;-:migration"`
	RebateReversedQuota    int            `json:"rebate_reversed_quota,omitempty" gorm:"->;-:migration"`
	RebateTransferredQuota int            `json:"rebate_transferred_quota,omitempty" gorm:"->;-:migration"`
	InviterId              int            `json:"inviter_id,omitempty" gorm:"->;-:migration"`
	InviterUsername        string         `json:"inviter_username,omitempty" gorm:"->;-:migration"`
	InviterQuota           int            `json:"inviter_quota,omitempty" gorm:"->;-:migration"`
	InviterAffQuota        int            `json:"inviter_aff_quota,omitempty" gorm:"->;-:migration"`
}

const (
	RedemptionTypePaid   = "paid"
	RedemptionTypeReward = "reward"
	maxBatchRedemptions  = 100
)

var (
	ErrBatchRedemptionEmpty   = errors.New("at least one redemption code is required")
	ErrBatchRedemptionTooMany = errors.New("too many redemption codes in one batch")
	ErrBatchRedemptionNoop    = errors.New("at least one field must be updated")
)

func (redemption *Redemption) BeforeSave(tx *gorm.DB) error {
	if redemption.Quota == 0 && redemption.PaidQuota == 0 && redemption.BonusQuota == 0 {
		return nil
	}
	return redemption.normalizeQuotaSources()
}

func (redemption *Redemption) normalizeQuotaSources() error {
	if redemption.Type == "" {
		redemption.Type = RedemptionTypeReward
	}
	if redemption.Type != RedemptionTypePaid && redemption.Type != RedemptionTypeReward {
		return errors.New("invalid redemption type")
	}
	if redemption.PaidQuota < 0 || redemption.BonusQuota < 0 {
		return errors.New("redemption quota sources must not be negative")
	}
	if redemption.PaidQuota == 0 && redemption.BonusQuota == 0 && redemption.Quota > 0 {
		if redemption.Type == RedemptionTypePaid {
			redemption.PaidQuota = redemption.Quota
		} else {
			redemption.BonusQuota = redemption.Quota
		}
	}
	if redemption.Type == RedemptionTypeReward {
		redemption.BonusQuota += redemption.PaidQuota
		redemption.PaidQuota = 0
	}
	total := int64(redemption.PaidQuota) + int64(redemption.BonusQuota)
	if total <= 0 || total > int64(common.MaxWalletQuota) {
		return errors.New("redemption quota must be positive and within wallet limit")
	}
	redemption.PaidQuota = int(total - int64(redemption.BonusQuota))
	redemption.Quota = int(total)
	return nil
}

func (redemption *Redemption) quotaAllocation() (QuotaAllocation, error) {
	normalized := *redemption
	if err := normalized.normalizeQuotaSources(); err != nil {
		return QuotaAllocation{}, err
	}
	return QuotaAllocation{Bonus: normalized.BonusQuota, Paid: normalized.PaidQuota}, nil
}

func GetAllRedemptions(startIdx int, num int) (redemptions []*Redemption, total int64, err error) {
	// 开始事务
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	// 获取总数
	err = tx.Model(&Redemption{}).Count(&total).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// 获取分页数据
	err = tx.Order("id desc").Limit(num).Offset(startIdx).Find(&redemptions).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// 提交事务
	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}

	populateRedemptionUsedUsernames(redemptions)
	return redemptions, total, nil
}

func populateRedemptionUsedUsernames(redemptions []*Redemption) {
	if len(redemptions) == 0 {
		return
	}
	userIDSet := make(map[int]struct{})
	for _, r := range redemptions {
		if r != nil && r.UsedUserId > 0 {
			userIDSet[r.UsedUserId] = struct{}{}
		}
	}
	if len(userIDSet) == 0 {
		return
	}
	userIDs := make([]int, 0, len(userIDSet))
	for id := range userIDSet {
		userIDs = append(userIDs, id)
	}
	var users []struct {
		Id       int    `gorm:"column:id"`
		Username string `gorm:"column:username"`
	}
	if err := DB.Unscoped().Model(&User{}).Select("id, username").Where("id IN ?", userIDs).Find(&users).Error; err != nil {
		return
	}
	nameByID := make(map[int]string, len(users))
	for _, u := range users {
		if u.Username != "" {
			nameByID[u.Id] = u.Username
		}
	}
	for _, r := range redemptions {
		if r != nil && r.UsedUserId > 0 {
			if name, ok := nameByID[r.UsedUserId]; ok {
				r.UsedUsername = name
			}
		}
	}
}

// applyRedemptionFilters 应用兑换码列表的筛选条件，列表与汇总共用，
// 保证「按状态/类型/关键字筛选后看到的数字」与列表口径一致。
func applyRedemptionFilters(query *gorm.DB, keyword string, status string, redemptionType string) *gorm.DB {
	if keyword != "" {
		if id, err := strconv.Atoi(keyword); err == nil {
			query = query.Where("id = ? OR name LIKE ?", id, keyword+"%")
		} else {
			query = query.Where("name LIKE ?", keyword+"%")
		}
	}

	if status != "" {
		now := common.GetTimestamp()
		switch status {
		case "expired":
			query = query.Where(
				"status = ? AND expired_time != 0 AND expired_time < ?",
				common.RedemptionCodeStatusEnabled,
				now,
			)
		case strconv.Itoa(common.RedemptionCodeStatusEnabled):
			query = query.Where(
				"status = ? AND (expired_time = 0 OR expired_time >= ?)",
				common.RedemptionCodeStatusEnabled,
				now,
			)
		case strconv.Itoa(common.RedemptionCodeStatusDisabled):
			query = query.Where("status = ?", common.RedemptionCodeStatusDisabled)
		case strconv.Itoa(common.RedemptionCodeStatusUsed):
			query = query.Where("status = ?", common.RedemptionCodeStatusUsed)
		case strconv.Itoa(common.RedemptionCodeStatusRefunded):
			query = query.Where("status = ?", common.RedemptionCodeStatusRefunded)
		}
	}

	if redemptionType == RedemptionTypePaid || redemptionType == RedemptionTypeReward {
		query = query.Where("type = ?", redemptionType)
	}

	return query
}

func SearchRedemptions(keyword string, status string, redemptionType string, startIdx int, num int) (redemptions []*Redemption, total int64, err error) {
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	query := applyRedemptionFilters(tx.Model(&Redemption{}), keyword, status, redemptionType)

	// Get total count
	err = query.Count(&total).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// Get paginated data
	err = query.Order("id desc").Limit(num).Offset(startIdx).Find(&redemptions).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}

	populateRedemptionUsedUsernames(redemptions)
	return redemptions, total, nil
}

// RedemptionSummary 汇总管理员关心的兑换码发放与兑付情况。数量与额度都按
// 当前筛选条件统计，「可用」指仍处于可用状态且未过期的码。
type RedemptionSummary struct {
	Total     int64 `json:"total"`
	Used      int64 `json:"used"`
	Available int64 `json:"available"`
	Expired   int64 `json:"expired"`
	Disabled  int64 `json:"disabled"`
	Refunded  int64 `json:"refunded"`
	Paid      int64 `json:"paid"`
	Reward    int64 `json:"reward"`

	IssuedQuota         int64 `json:"issued_quota"`
	RedeemedQuota       int64 `json:"redeemed_quota"`
	RedeemedPaidQuota   int64 `json:"redeemed_paid_quota"`
	RedeemedBonusQuota  int64 `json:"redeemed_bonus_quota"`
	AvailableQuota      int64 `json:"available_quota"`
	AvailablePaidQuota  int64 `json:"available_paid_quota"`
	AvailableBonusQuota int64 `json:"available_bonus_quota"`
	ExpiredQuota        int64 `json:"expired_quota"`
	DisabledQuota       int64 `json:"disabled_quota"`
	RefundedQuota       int64 `json:"refunded_quota"`
}

type redemptionStatusTotals struct {
	Status     int    `gorm:"column:status"`
	Type       string `gorm:"column:type"`
	Count      int64  `gorm:"column:count"`
	Quota      int64  `gorm:"column:quota"`
	PaidQuota  int64  `gorm:"column:paid_quota"`
	BonusQuota int64  `gorm:"column:bonus_quota"`
}

type redemptionExpiryTotals struct {
	Expired    int   `gorm:"column:expired"`
	Count      int64 `gorm:"column:count"`
	Quota      int64 `gorm:"column:quota"`
	PaidQuota  int64 `gorm:"column:paid_quota"`
	BonusQuota int64 `gorm:"column:bonus_quota"`
}

// GetRedemptionSummary 用两条聚合查询算出汇总：一条按状态分组得到各状态数量
// 与额度，一条只统计可用状态、按是否过期分组，避免逐状态多次扫描全表。
func GetRedemptionSummary(keyword string, status string, redemptionType string) (*RedemptionSummary, error) {
	const quotaColumns = "COUNT(*) AS count, COALESCE(SUM(quota), 0) AS quota, " +
		"COALESCE(SUM(paid_quota), 0) AS paid_quota, COALESCE(SUM(bonus_quota), 0) AS bonus_quota"

	summary := &RedemptionSummary{}

	var statusTotals []redemptionStatusTotals
	if err := applyRedemptionFilters(DB.Model(&Redemption{}), keyword, status, redemptionType).
		Select("status, type, " + quotaColumns).
		Group("status, type").
		Scan(&statusTotals).Error; err != nil {
		return nil, err
	}
	for _, row := range statusTotals {
		summary.Total += row.Count
		summary.IssuedQuota += row.Quota
		if row.Type == RedemptionTypePaid {
			summary.Paid += row.Count
		} else {
			summary.Reward += row.Count
		}
		switch row.Status {
		case common.RedemptionCodeStatusUsed:
			summary.Used += row.Count
			summary.RedeemedQuota += row.Quota
			summary.RedeemedPaidQuota += row.PaidQuota
			summary.RedeemedBonusQuota += row.BonusQuota
		case common.RedemptionCodeStatusDisabled:
			summary.Disabled += row.Count
			summary.DisabledQuota += row.Quota
		case common.RedemptionCodeStatusRefunded:
			summary.Refunded += row.Count
			summary.RefundedQuota += row.Quota
		}
	}

	now := common.GetTimestamp()
	var expiryTotals []redemptionExpiryTotals
	if err := applyRedemptionFilters(DB.Model(&Redemption{}), keyword, status, redemptionType).
		Select("CASE WHEN expired_time != 0 AND expired_time < ? THEN 1 ELSE 0 END AS expired, "+quotaColumns, now).
		Where("status = ?", common.RedemptionCodeStatusEnabled).
		Group("expired").
		Scan(&expiryTotals).Error; err != nil {
		return nil, err
	}
	for _, row := range expiryTotals {
		if row.Expired == 1 {
			summary.Expired = row.Count
			summary.ExpiredQuota = row.Quota
			continue
		}
		summary.Available = row.Count
		summary.AvailableQuota = row.Quota
		summary.AvailablePaidQuota = row.PaidQuota
		summary.AvailableBonusQuota = row.BonusQuota
	}

	return summary, nil
}

func GetRedemptionById(id int) (*Redemption, error) {
	if id == 0 {
		return nil, common.NewMessage("ID is empty")
	}
	redemption := Redemption{Id: id}
	var err error = nil
	err = DB.First(&redemption, "id = ?", id).Error
	return &redemption, err
}

func Redeem(key string, userId int, callerIps ...string) (quota int, err error) {
	if key == "" {
		return 0, errors.New("redemption code not provided")
	}
	if userId == 0 {
		return 0, errors.New("invalid user id")
	}
	redemption := &Redemption{}

	keyCol := "`key`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		keyCol = `"key"`
	}
	common.RandomSleep()
	var allocation QuotaAllocation
	err = DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).Where(keyCol+" = ?", key).First(redemption).Error; err != nil {
			return errors.New("invalid redemption code")
		}
		if redemption.Status != common.RedemptionCodeStatusEnabled {
			return errors.New("redemption code already used")
		}
		if redemption.ExpiredTime != 0 && redemption.ExpiredTime < common.GetTimestamp() {
			return errors.New("redemption code expired")
		}
		// Compare-and-swap on status: only the transaction that flips
		// enabled -> used may credit quota, so a concurrent redeem of the
		// same code loses here even without a row lock (e.g. on SQLite).
		result := tx.Model(&Redemption{}).
			Where("id = ? AND status = ?", redemption.Id, common.RedemptionCodeStatusEnabled).
			Updates(map[string]any{
				"redeemed_time": common.GetTimestamp(),
				"status":        common.RedemptionCodeStatusUsed,
				"used_user_id":  userId,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return errors.New("redemption code already used")
		}
		var err error
		allocation, err = redemption.quotaAllocation()
		if err != nil {
			return err
		}
		if err := creditTopUpQuotaWithAllocation(tx, userId, allocation, nil); err != nil {
			return err
		}
		return recordAffiliateRebateForRedemptionTx(tx, redemption, userId)
	})
	if err != nil {
		common.SysError(common.LogText("redemption failed: %s", err.Error()))
		return 0, ErrRedeemFailed
	}
	if _, err := cacheApplyUserQuotaSourceDelta(userId, allocation); err != nil {
		common.SysLog(fmt.Sprintf("failed to sync redemption quota sources: %s", err.Error()))
	}
	invalidateAffiliateRebateUserCache(AffiliateRebateSourceRedemption, fmt.Sprintf("%d", redemption.Id), "redemption rebate")
	invalidateAffiliateRebateUserCache(AffiliateRebateSourceSignup, fmt.Sprintf("%d", userId), "signup rebate unlock")
	callerIp := ""
	if len(callerIps) > 0 {
		callerIp = callerIps[0]
	}
	RecordTopupLog(userId, common.NewMessage("Topped up {{quota}} with a redemption code, code ID {{id}}", map[string]any{"quota": logger.FormatQuota(redemption.Quota), "id": redemption.Id}), callerIp, PaymentMethodRedemption, "")
	return redemption.Quota, nil
}

func (redemption *Redemption) Insert() error {
	if err := redemption.normalizeQuotaSources(); err != nil {
		return err
	}
	var err error
	err = DB.Create(redemption).Error
	return err
}

func (redemption *Redemption) SelectUpdate() error {
	// This can update zero values
	return DB.Model(redemption).Select("redeemed_time", "status").Updates(redemption).Error
}

// Update Make sure your token's fields is completed, because this will update non-zero values
func (redemption *Redemption) UpdateName() error {
	result := DB.Model(&Redemption{}).Where("id = ?", redemption.Id).Update("name", redemption.Name)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return errors.New("redemption code not found")
	}
	return nil
}

func (redemption *Redemption) Update() error {
	if err := redemption.normalizeQuotaSources(); err != nil {
		return err
	}
	var existing Redemption
	if err := DB.Select("status").Where("id = ?", redemption.Id).First(&existing).Error; err != nil {
		return err
	}
	if existing.Status == common.RedemptionCodeStatusUsed || existing.Status == common.RedemptionCodeStatusRefunded {
		return errors.New("used or refunded redemption codes cannot be modified")
	}
	result := DB.Model(redemption).
		Where("id = ? AND status IN ?", redemption.Id, []int{common.RedemptionCodeStatusEnabled, common.RedemptionCodeStatusDisabled}).
		Select("name", "status", "quota", "paid_quota", "bonus_quota", "redeemed_time", "expired_time", "type").Updates(redemption)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return errors.New("used or refunded redemption codes cannot be modified")
	}
	return nil
}

func normalizeRedemptionIDs(ids []int) ([]int, error) {
	unique := make([]int, 0, len(ids))
	seen := make(map[int]struct{}, len(ids))
	for _, id := range ids {
		if id <= 0 {
			return nil, errors.New("redemption id must be positive")
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return nil, ErrBatchRedemptionEmpty
	}
	if len(unique) > maxBatchRedemptions {
		return nil, ErrBatchRedemptionTooMany
	}
	return unique, nil
}

func BatchUpdateRedemptions(ids []int, name *string, redemptionType *string, quota *int, status *int) (int, error) {
	return BatchUpdateRedemptionsWithSources(ids, name, redemptionType, quota, nil, nil, status)
}

func BatchUpdateRedemptionsWithSources(ids []int, name *string, redemptionType *string, quota *int, paidQuota *int, bonusQuota *int, status *int) (int, error) {
	ids, err := normalizeRedemptionIDs(ids)
	if err != nil {
		return 0, err
	}
	if name == nil && redemptionType == nil && quota == nil && paidQuota == nil && bonusQuota == nil && status == nil {
		return 0, ErrBatchRedemptionNoop
	}

	var normalizedName string
	if name != nil {
		normalizedName = strings.TrimSpace(*name)
		if utf8.RuneCountInString(normalizedName) == 0 || utf8.RuneCountInString(normalizedName) > 20 {
			return 0, errors.New("redemption name must contain 1 to 20 characters")
		}
	}
	if redemptionType != nil && *redemptionType != RedemptionTypePaid && *redemptionType != RedemptionTypeReward {
		return 0, errors.New("invalid redemption type")
	}
	if quota != nil && paidQuota == nil && bonusQuota == nil {
		if *quota <= 0 {
			return 0, errors.New("redemption quota must be positive")
		}
		if err := common.ValidateWalletQuota(*quota); err != nil {
			return 0, err
		}
	}
	if paidQuota != nil && *paidQuota < 0 {
		return 0, errors.New("paid quota must not be negative")
	}
	if bonusQuota != nil && *bonusQuota < 0 {
		return 0, errors.New("bonus quota must not be negative")
	}
	if paidQuota != nil || bonusQuota != nil {
		paid := 0
		bonus := 0
		if paidQuota != nil {
			paid = *paidQuota
		}
		if bonusQuota != nil {
			bonus = *bonusQuota
		}
		if int64(paid)+int64(bonus) <= 0 || int64(paid)+int64(bonus) > int64(common.MaxWalletQuota) {
			return 0, errors.New("redemption quota must be positive and within wallet limit")
		}
	}
	if status != nil && *status != common.RedemptionCodeStatusEnabled && *status != common.RedemptionCodeStatusDisabled {
		return 0, errors.New("invalid redemption status")
	}

	updated := 0
	err = DB.Transaction(func(tx *gorm.DB) error {
		for _, id := range ids {
			var redemption Redemption
			if err := lockForUpdate(tx).Where("id = ?", id).First(&redemption).Error; err != nil {
				return err
			}
			if err := redemption.normalizeQuotaSources(); err != nil {
				return err
			}
			if redemption.Status == common.RedemptionCodeStatusUsed || redemption.Status == common.RedemptionCodeStatusRefunded {
				if name == nil || redemptionType != nil || quota != nil || paidQuota != nil || bonusQuota != nil || status != nil {
					return fmt.Errorf("redemption %d is already used or refunded", id)
				}
			}

			changes := make(map[string]interface{})
			if name != nil {
				changes["name"] = normalizedName
			}
			if redemptionType != nil {
				changes["type"] = *redemptionType
			}
			if paidQuota != nil || bonusQuota != nil || quota != nil || redemptionType != nil {
				if quota != nil && paidQuota == nil && bonusQuota == nil {
					redemption.PaidQuota = 0
					redemption.BonusQuota = 0
					redemption.Quota = *quota
				} else {
					if paidQuota != nil {
						redemption.PaidQuota = *paidQuota
					}
					if bonusQuota != nil {
						redemption.BonusQuota = *bonusQuota
					}
				}
				if redemptionType != nil {
					redemption.Type = *redemptionType
				}
				if err := redemption.normalizeQuotaSources(); err != nil {
					return err
				}
				changes["quota"] = redemption.Quota
				changes["paid_quota"] = redemption.PaidQuota
				changes["bonus_quota"] = redemption.BonusQuota
			}
			if status != nil {
				changes["status"] = *status
			}
			if err := tx.Model(&redemption).Updates(changes).Error; err != nil {
				return err
			}
			updated++
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return updated, nil
}

func BatchDeleteRedemptions(ids []int) (int, error) {
	ids, err := normalizeRedemptionIDs(ids)
	if err != nil {
		return 0, err
	}

	deleted := 0
	err = DB.Transaction(func(tx *gorm.DB) error {
		for _, id := range ids {
			var redemption Redemption
			if err := lockForUpdate(tx).Where("id = ?", id).First(&redemption).Error; err != nil {
				return err
			}
			if redemption.Status == common.RedemptionCodeStatusUsed || redemption.Status == common.RedemptionCodeStatusRefunded {
				return fmt.Errorf("redemption %d is already used or refunded", id)
			}
			if err := tx.Delete(&redemption).Error; err != nil {
				return err
			}
			deleted++
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return deleted, nil
}

func (redemption *Redemption) Delete() error {
	var err error
	err = DB.Delete(redemption).Error
	return err
}

func DeleteRedemptionById(id int) (err error) {
	if id == 0 {
		return common.NewMessage("ID is empty")
	}
	redemption := Redemption{Id: id}
	err = DB.Where(redemption).First(&redemption).Error
	if err != nil {
		return err
	}
	return redemption.Delete()
}

func DeleteInvalidRedemptions() (int64, error) {
	now := common.GetTimestamp()
	result := DB.Where("status IN ? OR (status = ? AND expired_time != 0 AND expired_time < ?)", []int{common.RedemptionCodeStatusUsed, common.RedemptionCodeStatusDisabled}, common.RedemptionCodeStatusEnabled, now).Delete(&Redemption{})
	return result.RowsAffected, result.Error
}
