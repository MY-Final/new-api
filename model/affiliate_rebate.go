package model

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	AffiliateRebateSourceSignup       = "signup"
	AffiliateRebateSourceTopUp        = "topup"
	AffiliateRebateSourceRedemption   = "redemption"
	AffiliateRebateSourceManualCredit = "manual_credit"

	AffiliateRebateStatusFrozen   = "frozen"
	AffiliateRebateStatusSettled  = "settled"
	AffiliateRebateStatusReversed = "reversed"

	MaxAffiliateSignupFreezeHours = 8760
)

// AffiliateRebate is the immutable source record for one affiliate credit.
// Reversal and transfer columns track the current accounting position without
// changing the original rate or amount snapshot.
type AffiliateRebate struct {
	Id                   int    `json:"id"`
	InviterId            int    `json:"inviter_id" gorm:"index"`
	InviteeId            int    `json:"invitee_id" gorm:"index"`
	SourceType           string `json:"source_type" gorm:"type:varchar(32);index"`
	SourceId             string `json:"source_id" gorm:"type:varchar(255)"`
	SourceKey            string `json:"source_key" gorm:"type:varchar(255);uniqueIndex"`
	BaseQuota            int    `json:"base_quota" gorm:"type:bigint"`
	Rate                 int    `json:"rate"`
	RebateQuota          int    `json:"rebate_quota" gorm:"type:bigint"`
	ReversedQuota        int    `json:"reversed_quota" gorm:"type:bigint"`
	TransferredQuota     int    `json:"transferred_quota" gorm:"type:bigint"`
	DebtOffsetQuota      int    `json:"debt_offset_quota" gorm:"type:bigint"`
	MinRechargeQuota     int    `json:"min_recharge_quota" gorm:"type:bigint;default:0"`
	UnlockAt             int64  `json:"unlock_at" gorm:"bigint;default:0;index"`
	Status               string `json:"status" gorm:"type:varchar(32);index"`
	CreatedAt            int64  `json:"created_at" gorm:"bigint;autoCreateTime"`
	SettledAt            int64  `json:"settled_at" gorm:"bigint"`
	ReversedAt           int64  `json:"reversed_at" gorm:"bigint"`
	ReverseReason        string `json:"reverse_reason" gorm:"type:varchar(255)"`
	ReversedBy           int    `json:"reversed_by" gorm:"index"`
	InviterUsername      string `json:"inviter_username,omitempty" gorm:"->;-:migration"`
	InviteeUsername      string `json:"invitee_username,omitempty" gorm:"->;-:migration"`
	InviterQuota         int    `json:"inviter_quota,omitempty" gorm:"->;-:migration"`
	InviterAffQuota      int    `json:"inviter_aff_quota,omitempty" gorm:"->;-:migration"`
	InviteeQuota         int    `json:"invitee_quota,omitempty" gorm:"->;-:migration"`
	InviteeRechargeQuota int    `json:"invitee_recharge_quota,omitempty" gorm:"->;-:migration"`
}

// AffiliateInvitee is the user-facing summary for one direct invitee.
type AffiliateInvitee struct {
	Id               int    `json:"id"`
	Username         string `json:"username"`
	Email            string `json:"email"`
	CreatedAt        int64  `json:"created_at"`
	RebateQuota      int    `json:"rebate_quota"`
	FrozenQuota      int    `json:"frozen_quota"`
	ReversedQuota    int    `json:"reversed_quota"`
	RechargeQuota    int    `json:"recharge_quota,omitempty"`
	MinRechargeQuota int    `json:"min_recharge_quota,omitempty"`
	UnlockAt         int64  `json:"unlock_at,omitempty"`
}

// These reach the web console, so they carry message keys for translation.
var (
	ErrAffiliateRateInvalid              error = common.NewMessage("Affiliate rebate rate must be between 0 and 10000")
	ErrAffiliateSignupMinRechargeInvalid error = common.NewMessage("Minimum recharge quota must be between 0 and maximum wallet quota")
	ErrAffiliateSignupFreezeHoursInvalid error = common.NewMessage("Freeze hours must be between 0 and 8760")
	ErrAffiliateSourceInvalid            error = common.NewMessage("Invalid affiliate rebate source")
	ErrAffiliateRebateNotFound           error = common.NewMessage("Affiliate rebate not found")
	ErrAffiliateAlreadyReversed          error = common.NewMessage("Affiliate rebate already reversed")
	ErrTopUpNotRefundable                error = common.NewMessage("Top-up is not refundable")
)

func affiliateSourceAllowed(sourceType string) bool {
	switch sourceType {
	case AffiliateRebateSourceSignup, AffiliateRebateSourceTopUp, AffiliateRebateSourceRedemption, AffiliateRebateSourceManualCredit:
		return true
	default:
		return false
	}
}

func affiliateRebateAmount(baseQuota int, rate int) (int, error) {
	if rate < 0 || rate > 10000 {
		return 0, ErrAffiliateRateInvalid
	}
	if baseQuota < 0 || baseQuota > common.MaxWalletQuota {
		return 0, ErrInvalidTopUpQuota
	}
	amount := decimal.NewFromInt(int64(baseQuota)).
		Mul(decimal.NewFromInt(int64(rate))).
		Div(decimal.NewFromInt(10000))
	return common.WalletQuotaFromDecimalStrict(amount)
}

// creditInviterAffiliateRebateTx applies a newly settled rebate to the
// inviter's wallet and affiliate balances, offsetting any negative balance
// first. Returns ok=false if the inviter was hard-deleted.
func creditInviterAffiliateRebateTx(tx *gorm.DB, inviterId int, rebateQuota int) (debtOffsetQuota int, ok bool, err error) {
	inviter := &User{}
	if err := lockForUpdate(tx).Unscoped().Select("id, quota").Where("id = ?", inviterId).First(inviter).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return 0, false, nil
		}
		return 0, false, err
	}
	if inviter.Quota < 0 && rebateQuota > 0 {
		debt := -int64(inviter.Quota)
		if debt > int64(rebateQuota) {
			debt = int64(rebateQuota)
		}
		debtOffsetQuota = int(debt)
	}
	if rebateQuota <= 0 {
		return 0, true, nil
	}
	if err := tx.Model(&User{}).
		Where("id = ? AND bonus_quota = 0 AND paid_quota = 0 AND quota <> 0", inviterId).
		Update("paid_quota", gorm.Expr("quota")).Error; err != nil {
		return 0, false, err
	}
	updates := map[string]any{
		"aff_history": gorm.Expr("aff_history + ?", rebateQuota),
	}
	if debtOffsetQuota > 0 {
		updates["quota"] = gorm.Expr("quota + ?", debtOffsetQuota)
		updates["paid_quota"] = gorm.Expr("paid_quota + ?", debtOffsetQuota)
	}
	if availableQuota := rebateQuota - debtOffsetQuota; availableQuota > 0 {
		updates["aff_quota"] = gorm.Expr("aff_quota + ?", availableQuota)
	}
	if err := tx.Unscoped().Model(&User{}).Where("id = ?", inviterId).Updates(updates).Error; err != nil {
		return 0, false, err
	}
	return debtOffsetQuota, true, nil
}

// createAffiliateRebateTx records and settles a rebate exactly once. The
// unique source key protects against duplicate callbacks and repeated hooks.
func createAffiliateRebateTx(tx *gorm.DB, inviterId int, inviteeId int, sourceType string, sourceId string, baseQuota int, rate int) (*AffiliateRebate, bool, error) {
	if tx == nil || inviterId <= 0 || inviteeId <= 0 || strings.TrimSpace(sourceId) == "" {
		return nil, false, ErrAffiliateSourceInvalid
	}
	if !affiliateSourceAllowed(sourceType) {
		return nil, false, ErrAffiliateSourceInvalid
	}
	rebateQuota, err := affiliateRebateAmount(baseQuota, rate)
	if err != nil {
		return nil, false, err
	}
	inviter := &User{}
	if err := lockForUpdate(tx).Unscoped().Select("id, quota").Where("id = ?", inviterId).First(inviter).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			// A hard-deleted inviter has no account to credit, but a soft-deleted
			// inviter remains part of the permanent referral relationship.
			return nil, false, nil
		}
		return nil, false, err
	}
	debtOffsetQuota := 0
	if inviter.Quota < 0 && rebateQuota > 0 {
		debt := -int64(inviter.Quota)
		if debt > int64(rebateQuota) {
			debt = int64(rebateQuota)
		}
		debtOffsetQuota = int(debt)
	}
	sourceKey := fmt.Sprintf("%s:%s", sourceType, sourceId)
	rebate := &AffiliateRebate{
		InviterId:       inviterId,
		InviteeId:       inviteeId,
		SourceType:      sourceType,
		SourceId:        sourceId,
		SourceKey:       sourceKey,
		BaseQuota:       baseQuota,
		Rate:            rate,
		RebateQuota:     rebateQuota,
		DebtOffsetQuota: debtOffsetQuota,
		Status:          AffiliateRebateStatusSettled,
		SettledAt:       common.GetTimestamp(),
	}
	result := tx.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "source_key"}},
		DoNothing: true,
	}).Create(rebate)
	if result.Error != nil {
		return nil, false, result.Error
	}
	if result.RowsAffected == 0 {
		existing := &AffiliateRebate{}
		if err := tx.Where("source_key = ?", sourceKey).First(existing).Error; err != nil {
			return nil, false, err
		}
		return existing, false, nil
	}

	if rebateQuota > 0 {
		if err := tx.Model(&User{}).
			Where("id = ? AND bonus_quota = 0 AND paid_quota = 0 AND quota <> 0", inviterId).
			Update("paid_quota", gorm.Expr("quota")).Error; err != nil {
			return nil, false, err
		}
		updates := map[string]any{
			"aff_history": gorm.Expr("aff_history + ?", rebateQuota),
		}
		if debtOffsetQuota > 0 {
			updates["quota"] = gorm.Expr("quota + ?", debtOffsetQuota)
			updates["paid_quota"] = gorm.Expr("paid_quota + ?", debtOffsetQuota)
		}
		if availableQuota := rebateQuota - debtOffsetQuota; availableQuota > 0 {
			updates["aff_quota"] = gorm.Expr("aff_quota + ?", availableQuota)
		}
		if err := tx.Unscoped().Model(&User{}).Where("id = ?", inviterId).Updates(updates).Error; err != nil {
			return nil, false, err
		}
	}
	return rebate, true, nil
}

func recordSignupAffiliateRebate(inviterId int, inviteeId int) error {
	if common.QuotaForInviter <= 0 {
		return nil
	}
	minRecharge := max(0, common.AffiliateSignupMinRechargeQuota)
	freezeHours := max(0, common.AffiliateSignupFreezeHours)
	shouldFreeze := minRecharge > 0 || freezeHours > 0
	var createdRebate *AffiliateRebate
	var created bool
	err := DB.Transaction(func(tx *gorm.DB) error {
		if !shouldFreeze {
			rebate, isNew, err := createAffiliateRebateTx(
				tx,
				inviterId,
				inviteeId,
				AffiliateRebateSourceSignup,
				strconv.Itoa(inviteeId),
				common.QuotaForInviter,
				10000,
			)
			if err != nil {
				return err
			}
			createdRebate, created = rebate, isNew
			if isNew && rebate != nil && rebate.RebateQuota > 0 {
				return tx.Model(&User{}).Where("id = ?", inviterId).Update("aff_count", gorm.Expr("aff_count + ?", 1)).Error
			}
			return nil
		}

		// Verify inviter exists (including soft-deleted inviters).
		var inviter User
		if err := lockForUpdate(tx).Unscoped().Select("id").Where("id = ?", inviterId).First(&inviter).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil
			}
			return err
		}
		now := common.GetTimestamp()
		var unlockAt int64
		if freezeHours > 0 {
			unlockAt = now + int64(freezeHours)*3600
		}
		sourceId := strconv.Itoa(inviteeId)
		sourceKey := fmt.Sprintf("%s:%s", AffiliateRebateSourceSignup, sourceId)
		rebate := &AffiliateRebate{
			InviterId:        inviterId,
			InviteeId:        inviteeId,
			SourceType:       AffiliateRebateSourceSignup,
			SourceId:         sourceId,
			SourceKey:        sourceKey,
			BaseQuota:        common.QuotaForInviter,
			Rate:             10000,
			RebateQuota:      common.QuotaForInviter,
			MinRechargeQuota: minRecharge,
			UnlockAt:         unlockAt,
			Status:           AffiliateRebateStatusFrozen,
			CreatedAt:        now,
		}
		result := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "source_key"}},
			DoNothing: true,
		}).Create(rebate)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return nil
		}
		createdRebate, created = rebate, true
		return tx.Model(&User{}).Where("id = ?", inviterId).Update("aff_count", gorm.Expr("aff_count + ?", 1)).Error
	})
	if err != nil {
		return err
	}
	if created && createdRebate != nil && createdRebate.RebateQuota > 0 {
		if createdRebate.Status == AffiliateRebateStatusFrozen {
			RecordLog(inviterId, LogTypeSystem, common.NewMessage("Invitation bonus {{quota}} frozen pending unlock conditions", map[string]any{"quota": logger.FormatQuota(createdRebate.RebateQuota)}))
		} else {
			RecordLog(inviterId, LogTypeSystem, common.NewMessage("Bonus for inviting a user {{quota}}", map[string]any{"quota": logger.FormatQuota(createdRebate.RebateQuota)}))
			invalidateAffiliateRebateUserCache(AffiliateRebateSourceSignup, strconv.Itoa(inviteeId), "signup rebate")
		}
	}
	return nil
}

// inviteePaidRechargeQuotaTx returns the invitee's all-time cumulative net paid
// recharge quota across successful online top-ups, used paid redemption codes,
// and non-reversed admin paid manual credits.
func inviteePaidRechargeQuotaTx(tx *gorm.DB, inviteeId int) (int64, error) {
	return userPaidRechargeQuotaTx(tx, inviteeId, 0)
}

// UserPaidRechargeQuota returns a user's cumulative net paid recharge quota
// across successful online top-ups, used paid redemption codes, and
// non-reversed admin paid manual credits. When sinceUnix > 0, only events on
// or after sinceUnix are counted.
func UserPaidRechargeQuota(userID int, sinceUnix int64) (int64, error) {
	if DB == nil || userID <= 0 {
		return 0, nil
	}
	return userPaidRechargeQuotaTx(DB, userID, sinceUnix)
}

func userPaidRechargeQuotaTx(tx *gorm.DB, userID int, sinceUnix int64) (int64, error) {
	if tx == nil || userID <= 0 {
		return 0, nil
	}
	var topUpPaid int64
	topUpQuery := tx.Model(&TopUp{}).
		Select("COALESCE(SUM(credited_quota), 0)").
		Where("user_id = ? AND source = ? AND status = ?", userID, TopUpSourceTopup, common.TopUpStatusSuccess)
	if sinceUnix > 0 {
		topUpQuery = topUpQuery.Where("CASE WHEN complete_time > 0 THEN complete_time ELSE create_time END >= ?", sinceUnix)
	}
	if err := topUpQuery.Scan(&topUpPaid).Error; err != nil {
		return 0, err
	}
	var redemptionPaid int64
	redemptionQuery := tx.Model(&Redemption{}).
		Select("COALESCE(SUM(CASE WHEN paid_quota > 0 OR bonus_quota > 0 THEN paid_quota ELSE quota END), 0)").
		Where("used_user_id = ? AND type = ? AND status = ?", userID, RedemptionTypePaid, common.RedemptionCodeStatusUsed)
	if sinceUnix > 0 {
		redemptionQuery = redemptionQuery.Where("CASE WHEN redeemed_time > 0 THEN redeemed_time ELSE created_time END >= ?", sinceUnix)
	}
	if err := redemptionQuery.Scan(&redemptionPaid).Error; err != nil {
		return 0, err
	}
	var manualPaid int64
	manualQuery := tx.Table("financial_operations AS fo").
		Select("COALESCE(SUM(fo.target_paid_delta), 0)").
		Where("fo.target_user_id = ? AND fo.operation_type = ? AND fo.target_paid_delta > 0 AND NOT EXISTS (SELECT 1 FROM financial_operations AS rev WHERE rev.operation_type = ? AND rev.reversal_of_id = fo.id)",
			userID, FinancialOperationManualCredit, FinancialOperationManualCreditReversal)
	if sinceUnix > 0 {
		manualQuery = manualQuery.Where("fo.created_at >= ?", sinceUnix)
	}
	if err := manualQuery.Scan(&manualPaid).Error; err != nil {
		return 0, err
	}
	return topUpPaid + redemptionPaid + manualPaid, nil
}

// UserPaidRechargeQuotaMap returns each user's cumulative net paid recharge
// quota across successful online top-ups, used paid redemption codes, and
// non-reversed admin paid manual credits. When sinceUnix > 0, only events on
// or after sinceUnix are counted.
func UserPaidRechargeQuotaMap(userIDs []int, sinceUnix int64) (map[int]int64, error) {
	totals := make(map[int]int64, len(userIDs))
	if DB == nil || len(userIDs) == 0 {
		return totals, nil
	}
	type userQuotaSum struct {
		UserID int   `gorm:"column:user_id"`
		Total  int64 `gorm:"column:total"`
	}
	var topUpRows []userQuotaSum
	topUpQuery := DB.Model(&TopUp{}).
		Select("user_id AS user_id, COALESCE(SUM(credited_quota), 0) AS total").
		Where("user_id IN ? AND source = ? AND status = ?", userIDs, TopUpSourceTopup, common.TopUpStatusSuccess)
	if sinceUnix > 0 {
		topUpQuery = topUpQuery.Where("CASE WHEN complete_time > 0 THEN complete_time ELSE create_time END >= ?", sinceUnix)
	}
	if err := topUpQuery.Group("user_id").Scan(&topUpRows).Error; err != nil {
		return nil, err
	}
	for _, row := range topUpRows {
		totals[row.UserID] += row.Total
	}

	var redemptionRows []userQuotaSum
	redemptionQuery := DB.Model(&Redemption{}).
		Select("used_user_id AS user_id, COALESCE(SUM(CASE WHEN paid_quota > 0 OR bonus_quota > 0 THEN paid_quota ELSE quota END), 0) AS total").
		Where("used_user_id IN ? AND type = ? AND status = ?", userIDs, RedemptionTypePaid, common.RedemptionCodeStatusUsed)
	if sinceUnix > 0 {
		redemptionQuery = redemptionQuery.Where("CASE WHEN redeemed_time > 0 THEN redeemed_time ELSE created_time END >= ?", sinceUnix)
	}
	if err := redemptionQuery.Group("used_user_id").Scan(&redemptionRows).Error; err != nil {
		return nil, err
	}
	for _, row := range redemptionRows {
		totals[row.UserID] += row.Total
	}

	var manualRows []userQuotaSum
	manualQuery := DB.Table("financial_operations AS fo").
		Select("fo.target_user_id AS user_id, COALESCE(SUM(fo.target_paid_delta), 0) AS total").
		Where("fo.target_user_id IN ? AND fo.operation_type = ? AND fo.target_paid_delta > 0 AND NOT EXISTS (SELECT 1 FROM financial_operations AS rev WHERE rev.operation_type = ? AND rev.reversal_of_id = fo.id)",
			userIDs, FinancialOperationManualCredit, FinancialOperationManualCreditReversal)
	if sinceUnix > 0 {
		manualQuery = manualQuery.Where("fo.created_at >= ?", sinceUnix)
	}
	if err := manualQuery.Group("fo.target_user_id").Scan(&manualRows).Error; err != nil {
		return nil, err
	}
	for _, row := range manualRows {
		totals[row.UserID] += row.Total
	}
	return totals, nil
}

func settleFrozenSignupRebateTx(tx *gorm.DB, rebateID int, now int64) (inviterID int, debtOffset int, rebateQuota int, settled bool, err error) {
	if tx == nil || rebateID <= 0 {
		return 0, 0, 0, false, nil
	}
	var rebate AffiliateRebate
	if err := lockForUpdate(tx).Where("id = ?", rebateID).First(&rebate).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return 0, 0, 0, false, nil
		}
		return 0, 0, 0, false, err
	}
	if rebate.Status != AffiliateRebateStatusFrozen || rebate.SourceType != AffiliateRebateSourceSignup {
		return 0, 0, 0, false, nil
	}
	if rebate.UnlockAt > 0 && now < rebate.UnlockAt {
		return 0, 0, 0, false, nil
	}
	if rebate.MinRechargeQuota > 0 {
		paid, err := inviteePaidRechargeQuotaTx(tx, rebate.InviteeId)
		if err != nil {
			return 0, 0, 0, false, err
		}
		if paid < int64(rebate.MinRechargeQuota) {
			return 0, 0, 0, false, nil
		}
	}
	debtOffset, ok, err := creditInviterAffiliateRebateTx(tx, rebate.InviterId, rebate.RebateQuota)
	if err != nil {
		return 0, 0, 0, false, err
	}
	if !ok {
		return 0, 0, 0, false, nil
	}
	if err := tx.Model(&AffiliateRebate{}).Where("id = ? AND status = ?", rebate.Id, AffiliateRebateStatusFrozen).Updates(map[string]any{
		"status":            AffiliateRebateStatusSettled,
		"debt_offset_quota": debtOffset,
		"settled_at":        now,
	}).Error; err != nil {
		return 0, 0, 0, false, err
	}
	return rebate.InviterId, debtOffset, rebate.RebateQuota, true, nil
}

func trySettleFrozenSignupRebateForInviteeTx(tx *gorm.DB, inviteeId int) (inviterID int, debtOffset int, rebateQuota int, settled bool, err error) {
	if tx == nil || inviteeId <= 0 {
		return 0, 0, 0, false, nil
	}
	sourceKey := fmt.Sprintf("%s:%d", AffiliateRebateSourceSignup, inviteeId)
	var rebate AffiliateRebate
	if err := tx.Select("id, status").Where("source_key = ?", sourceKey).First(&rebate).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return 0, 0, 0, false, nil
		}
		return 0, 0, 0, false, err
	}
	if rebate.Status != AffiliateRebateStatusFrozen {
		return 0, 0, 0, false, nil
	}
	return settleFrozenSignupRebateTx(tx, rebate.Id, common.GetTimestamp())
}

// SettleDueFrozenAffiliateRebates settles eligible frozen signup rebates whose
// freeze period has elapsed and whose invitee meets any recharge threshold.
func SettleDueFrozenAffiliateRebates(limit int) (int, error) {
	return settleDueFrozenAffiliateRebates(0, limit)
}

// SettleDueFrozenAffiliateRebatesForInviter settles eligible frozen signup
// rebates belonging to a single inviter before displaying balances or ledgers.
func SettleDueFrozenAffiliateRebatesForInviter(inviterId int) (int, error) {
	if inviterId <= 0 {
		return 0, nil
	}
	return settleDueFrozenAffiliateRebates(inviterId, 100)
}

func settleDueFrozenAffiliateRebates(inviterId int, limit int) (int, error) {
	if DB == nil {
		return 0, nil
	}
	if limit <= 0 {
		limit = 200
	}
	now := common.GetTimestamp()
	query := DB.Model(&AffiliateRebate{}).
		Select("id").
		Where("status = ? AND source_type = ? AND unlock_at <= ?", AffiliateRebateStatusFrozen, AffiliateRebateSourceSignup, now)
	if inviterId > 0 {
		query = query.Where("inviter_id = ?", inviterId)
	}
	var ids []int
	if err := query.Order("id ASC").Limit(limit).Pluck("id", &ids).Error; err != nil {
		return 0, err
	}
	settledCount := 0
	for _, id := range ids {
		var inviterID, debtOffset, rebateQuota int
		var settled bool
		err := DB.Transaction(func(tx *gorm.DB) error {
			var txErr error
			inviterID, debtOffset, rebateQuota, settled, txErr = settleFrozenSignupRebateTx(tx, id, now)
			return txErr
		})
		if err != nil {
			return settledCount, err
		}
		if !settled {
			continue
		}
		settledCount++
		if rebateQuota > 0 {
			RecordLog(inviterID, LogTypeSystem, common.NewMessage("Invitation bonus {{quota}} unlocked", map[string]any{"quota": logger.FormatQuota(rebateQuota)}))
		}
		if debtOffset > 0 && common.RedisEnabled {
			if err := invalidateUserCache(inviterID); err != nil {
				common.SysLog(fmt.Sprintf("failed to invalidate unlocked signup rebate inviter cache: %s", err.Error()))
			}
		}
	}
	return settledCount, nil
}

// StartAffiliateRebateSettlementUpdater periodically unlocks frozen signup
// rebates whose freeze period has elapsed.
func StartAffiliateRebateSettlementUpdater() func(context.Context) error {
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				if _, err := SettleDueFrozenAffiliateRebates(200); err != nil {
					common.SysError(common.LogText("failed to settle frozen affiliate rebates: %s", err.Error()))
				}
			}
		}
	}()
	return func(deadline context.Context) error {
		close(stop)
		return common.WaitForShutdown(deadline, done)
	}
}

func GetUserFrozenAffiliateQuota(inviterId int) (int, error) {
	if DB == nil || inviterId <= 0 {
		return 0, nil
	}
	var total int64
	if err := DB.Model(&AffiliateRebate{}).
		Select("COALESCE(SUM(rebate_quota), 0)").
		Where("inviter_id = ? AND status = ?", inviterId, AffiliateRebateStatusFrozen).
		Scan(&total).Error; err != nil {
		return 0, err
	}
	if total > int64(common.MaxWalletQuota) {
		return common.MaxWalletQuota, nil
	}
	return int(total), nil
}

func populateFrozenSignupRebates(items []*AffiliateRebate) error {
	if len(items) == 0 {
		return nil
	}
	seen := make(map[int]struct{})
	inviteeIDs := make([]int, 0)
	for _, item := range items {
		if item == nil || item.Status != AffiliateRebateStatusFrozen || item.MinRechargeQuota <= 0 || item.InviteeId <= 0 {
			continue
		}
		if _, ok := seen[item.InviteeId]; !ok {
			seen[item.InviteeId] = struct{}{}
			inviteeIDs = append(inviteeIDs, item.InviteeId)
		}
	}
	if len(inviteeIDs) == 0 {
		return nil
	}
	totals, err := UserPaidRechargeQuotaMap(inviteeIDs, 0)
	if err != nil {
		return err
	}
	for _, item := range items {
		if item != nil && item.Status == AffiliateRebateStatusFrozen && item.MinRechargeQuota > 0 {
			total := totals[item.InviteeId]
			if total > int64(common.MaxWalletQuota) {
				total = int64(common.MaxWalletQuota)
			}
			item.InviteeRechargeQuota = int(total)
		}
	}
	return nil
}

// invalidateAffiliateRebateUserCache runs after the source transaction has
// committed, so a cached balance cannot hide a debt offset applied in that
// transaction.
func invalidateAffiliateRebateUserCache(sourceType string, sourceId string, operation string) {
	if !common.RedisEnabled || sourceId == "" {
		return
	}
	var rebate AffiliateRebate
	if err := DB.Select("inviter_id, debt_offset_quota").Where("source_key = ?", fmt.Sprintf("%s:%s", sourceType, sourceId)).First(&rebate).Error; err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			common.SysLog(fmt.Sprintf("failed to load %s affiliate rebate cache state: %s", operation, err.Error()))
		}
		return
	}
	if rebate.DebtOffsetQuota <= 0 {
		return
	}
	if err := invalidateUserCache(rebate.InviterId); err != nil {
		common.SysLog(fmt.Sprintf("failed to invalidate %s inviter cache: %s", operation, err.Error()))
	}
}

func recordAffiliateRebateForTopUpTx(tx *gorm.DB, topUp *TopUp) error {
	if topUp == nil || topUp.Status != common.TopUpStatusSuccess || topUp.Source != TopUpSourceTopup || topUp.CreditedQuota <= 0 {
		return nil
	}
	var invitee User
	if err := tx.Select("id, inviter_id").Where("id = ?", topUp.UserId).First(&invitee).Error; err != nil {
		return err
	}
	if invitee.InviterId <= 0 {
		return nil
	}
	if _, _, err := createAffiliateRebateTx(
		tx,
		invitee.InviterId,
		invitee.Id,
		AffiliateRebateSourceTopUp,
		topUp.TradeNo,
		topUp.CreditedQuota,
		common.AffiliateTopupRebateRate,
	); err != nil {
		return err
	}
	_, _, _, _, err := trySettleFrozenSignupRebateForInviteeTx(tx, invitee.Id)
	return err
}

func recordAffiliateRebateForRedemptionTx(tx *gorm.DB, redemption *Redemption, userId int) error {
	if redemption == nil || redemption.Type != RedemptionTypePaid {
		return nil
	}
	allocation, err := redemption.quotaAllocation()
	if err != nil {
		return err
	}
	if allocation.Paid == 0 {
		return nil
	}
	var invitee User
	if err := tx.Select("id, inviter_id").Where("id = ?", userId).First(&invitee).Error; err != nil {
		return err
	}
	if invitee.InviterId <= 0 {
		return nil
	}
	if _, _, err := createAffiliateRebateTx(
		tx,
		invitee.InviterId,
		invitee.Id,
		AffiliateRebateSourceRedemption,
		strconv.Itoa(redemption.Id),
		allocation.Paid,
		common.AffiliateRedemptionRebateRate,
	); err != nil {
		return err
	}
	_, _, _, _, err = trySettleFrozenSignupRebateForInviteeTx(tx, invitee.Id)
	return err
}

func listAffiliateRebates(userId int, sourceType string, pageInfo *common.PageInfo) ([]*AffiliateRebate, int64, error) {
	if userId > 0 {
		if _, err := SettleDueFrozenAffiliateRebatesForInviter(userId); err != nil {
			common.SysError(common.LogText("failed to settle frozen affiliate rebates for user %d: %s", userId, err.Error()))
		}
	} else {
		if _, err := SettleDueFrozenAffiliateRebates(200); err != nil {
			common.SysError(common.LogText("failed to settle frozen affiliate rebates: %s", err.Error()))
		}
	}
	query := DB.Model(&AffiliateRebate{}).
		Select("affiliate_rebates.*, inviter.username AS inviter_username, invitee.username AS invitee_username").
		Joins("LEFT JOIN users AS inviter ON inviter.id = affiliate_rebates.inviter_id").
		Joins("LEFT JOIN users AS invitee ON invitee.id = affiliate_rebates.invitee_id")
	if userId > 0 {
		query = query.Where("affiliate_rebates.inviter_id = ?", userId)
	}
	if sourceType != "" {
		if !affiliateSourceAllowed(sourceType) {
			return nil, 0, ErrAffiliateSourceInvalid
		}
		query = query.Where("affiliate_rebates.source_type = ?", sourceType)
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var rebates []*AffiliateRebate
	if err := query.Order("affiliate_rebates.id DESC").Limit(pageInfo.GetPageSize()).Offset(pageInfo.GetStartIdx()).Find(&rebates).Error; err != nil {
		return nil, 0, err
	}
	if err := populateFrozenSignupRebates(rebates); err != nil {
		return nil, 0, err
	}
	return rebates, total, nil
}

func GetUserAffiliateRebates(userId int, sourceType string, pageInfo *common.PageInfo) ([]*AffiliateRebate, int64, error) {
	return listAffiliateRebates(userId, sourceType, pageInfo)
}

func GetUserAffiliateRebatesFiltered(userId int, filters FinanceQuery, pageInfo *common.PageInfo) ([]*AffiliateRebate, int64, error) {
	if _, err := SettleDueFrozenAffiliateRebatesForInviter(userId); err != nil {
		common.SysError(common.LogText("failed to settle frozen affiliate rebates for user %d: %s", userId, err.Error()))
	}
	filters.InviterId = userId
	return ListFinanceRebates(filters, pageInfo)
}

func GetUserAffiliateInviteeCount(userId int) (int64, error) {
	var total int64
	if err := DB.Model(&User{}).Where("inviter_id = ?", userId).Count(&total).Error; err != nil {
		return 0, err
	}
	return total, nil
}

func GetUserAffiliateInvitees(userId int, pageInfo *common.PageInfo) ([]*AffiliateInvitee, int64, error) {
	if _, err := SettleDueFrozenAffiliateRebatesForInviter(userId); err != nil {
		common.SysError(common.LogText("failed to settle frozen affiliate rebates for user %d: %s", userId, err.Error()))
	}
	query := DB.Model(&User{}).
		Select("id, username, email, created_at").
		Where("inviter_id = ?", userId)
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	var users []User
	if err := query.Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(pageInfo.GetStartIdx()).
		Find(&users).Error; err != nil {
		return nil, 0, err
	}

	invitees := make([]*AffiliateInvitee, 0, len(users))
	inviteeById := make(map[int]*AffiliateInvitee, len(users))
	ids := make([]int, 0, len(users))
	for i := range users {
		invitee := &AffiliateInvitee{
			Id:        users[i].Id,
			Username:  users[i].Username,
			Email:     common.MaskEmail(users[i].Email),
			CreatedAt: users[i].CreatedAt,
		}
		invitees = append(invitees, invitee)
		inviteeById[invitee.Id] = invitee
		ids = append(ids, invitee.Id)
	}
	if len(ids) == 0 {
		return invitees, total, nil
	}

	var rebates []AffiliateRebate
	if err := DB.Select("invitee_id, source_type, status, rebate_quota, reversed_quota, min_recharge_quota, unlock_at").
		Where("inviter_id = ? AND invitee_id IN ?", userId, ids).
		Find(&rebates).Error; err != nil {
		return nil, 0, err
	}
	frozenRechargeIDs := make([]int, 0)
	for _, rebate := range rebates {
		invitee, ok := inviteeById[rebate.InviteeId]
		if !ok {
			continue
		}
		if rebate.Status == AffiliateRebateStatusFrozen {
			invitee.FrozenQuota += rebate.RebateQuota
			if rebate.SourceType == AffiliateRebateSourceSignup {
				invitee.MinRechargeQuota = rebate.MinRechargeQuota
				invitee.UnlockAt = rebate.UnlockAt
				if rebate.MinRechargeQuota > 0 {
					frozenRechargeIDs = append(frozenRechargeIDs, rebate.InviteeId)
				}
			}
			continue
		}
		invitee.RebateQuota += rebate.RebateQuota
		invitee.ReversedQuota += rebate.ReversedQuota
	}
	if len(frozenRechargeIDs) > 0 {
		totals, err := UserPaidRechargeQuotaMap(frozenRechargeIDs, 0)
		if err != nil {
			return nil, 0, err
		}
		for _, id := range frozenRechargeIDs {
			if invitee, ok := inviteeById[id]; ok {
				totalPaid := totals[id]
				if totalPaid > int64(common.MaxWalletQuota) {
					totalPaid = int64(common.MaxWalletQuota)
				}
				invitee.RechargeQuota = int(totalPaid)
			}
		}
	}
	return invitees, total, nil
}

func GetAllAffiliateRebates(sourceType string, pageInfo *common.PageInfo) ([]*AffiliateRebate, int64, error) {
	return listAffiliateRebates(0, sourceType, pageInfo)
}

func ReverseAffiliateRebate(id int, reason string) error {
	_, err := ReverseAffiliateRebateByAdmin(id, reason, 0)
	return err
}

// RefundTopUp performs the local full-refund accounting for a direct top-up.
// It deliberately does not call an external payment provider.
func RefundTopUp(tradeNo string, reason string) (alreadyRefunded bool, err error) {
	return RefundTopUpByAdmin(tradeNo, reason, 0)
}
