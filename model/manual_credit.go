package model

import (
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

const (
	FinancialOperationManualCredit         = "manual_credit"
	FinancialOperationManualCreditReversal = "manual_credit_reversal"
)

// RestoreManualCreditLogReasons projects reasons omitted by older log writers.
// The ledger remains authoritative; neither logs nor wallet balances are rewritten.
func RestoreManualCreditLogReasons(logs []*Log) {
	type pendingCredit struct {
		log   *Log
		other map[string]common.RawMessage
		op    struct {
			Action string                       `json:"action"`
			Params map[string]common.RawMessage `json:"params"`
		}
		operationID int
	}
	var pending []pendingCredit
	var ids []int
	for _, log := range logs {
		if log == nil || log.Type != LogTypeTopup {
			continue
		}
		item := pendingCredit{log: log}
		if common.UnmarshalJsonStr(log.Other, &item.other) != nil || common.Unmarshal(item.other["op"], &item.op) != nil || item.op.Action != "finance.manual_credit" {
			continue
		}
		if reason := item.op.Params["reason"]; len(reason) > 0 && string(reason) != "null" && string(reason) != `""` {
			continue
		}
		if common.Unmarshal(item.op.Params["financial_operation_id"], &item.operationID) != nil || item.operationID <= 0 {
			continue
		}
		pending = append(pending, item)
		ids = append(ids, item.operationID)
	}
	if len(pending) == 0 {
		return
	}
	var operations []FinancialOperation
	if err := DB.Select("id, target_user_id, reason").Where("id IN ? AND operation_type = ?", ids, FinancialOperationManualCredit).Find(&operations).Error; err != nil {
		common.SysError(common.LogText("financial audit detail unavailable: %v", err))
		return
	}
	byID := make(map[int]FinancialOperation, len(operations))
	for _, operation := range operations {
		byID[operation.Id] = operation
	}
	for _, item := range pending {
		operation, ok := byID[item.operationID]
		if !ok || operation.TargetUserId != item.log.UserId || operation.Reason == "" {
			continue
		}
		reason, err := common.Marshal(operation.Reason)
		if err != nil {
			continue
		}
		item.op.Params["reason"] = reason
		op, err := common.Marshal(item.op)
		if err != nil {
			continue
		}
		item.other["op"] = op
		other, err := common.Marshal(item.other)
		if err != nil {
			continue
		}
		item.log.Other = string(other)
		item.log.Content += "; reason: " + operation.Reason
	}
}

// CreditUserByAdmin records offline paid credit and promotional credit together,
// granting a top-up referral rebate on the paid portion without initiating a payment.
func CreditUserByAdmin(userID, paid, bonus int, reason, reference, paymentChannel, clientID string, operatorID, operatorRole int) (FinancialOperation, bool, error) {
	var operation FinancialOperation
	reason, err := validateFinancialReason(reason)
	if err != nil {
		return operation, false, err
	}
	reference, clientID = strings.TrimSpace(reference), strings.TrimSpace(clientID)
	if userID <= 0 || operatorID <= 0 || operatorRole < common.RoleAdminUser || paid < 0 || bonus < 0 || paid > common.MaxWalletQuota || bonus > common.MaxWalletQuota || int64(paid)+int64(bonus) <= 0 || int64(paid)+int64(bonus) > int64(common.MaxWalletQuota) || len([]rune(reference)) > 128 || clientID == "" || len(clientID) > 64 {
		return operation, false, common.NewMessage("Invalid parameters")
	}
	if paid > 0 && reference == "" {
		return operation, false, common.NewMessage("Payment reference is required for paid credit")
	}
	switch paymentChannel {
	case "wechat", "alipay", "qq", "bank_transfer", "usdt", "other":
	default:
		return operation, false, common.NewMessage("Select a valid payment channel")
	}
	key := fmt.Sprintf("manual_credit:%d:%s", operatorID, clientID)
	already := false
	err = DB.Transaction(func(tx *gorm.DB) error {
		var target User
		if err := lockForUpdate(tx).First(&target, userID).Error; err != nil {
			return err
		}
		if operatorRole != common.RoleRootUser && target.Role >= operatorRole {
			return ErrFinancialRoleForbidden
		}
		if err := tx.Where("operation_key = ?", key).First(&operation).Error; err == nil {
			if operation.TargetUserId != userID || operation.TargetPaidDelta != paid || operation.TargetBonusDelta != bonus || operation.Reason != reason || operation.SourceId != reference || operation.PaymentChannel != paymentChannel {
				return ErrFinancialOperationConflict
			}
			already = true
			return nil
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		after, err := walletAfterDelta(target.Quota, paid+bonus)
		if err != nil {
			return err
		}
		if target.BonusQuota == 0 && target.PaidQuota == 0 && target.Quota != 0 {
			target.PaidQuota = target.Quota
		}
		if _, err := walletAfterDelta(target.PaidQuota, paid); err != nil {
			return err
		}
		if _, err := walletAfterDelta(target.BonusQuota, bonus); err != nil {
			return err
		}
		operatorName, err := operatorUsernameTx(tx, operatorID)
		if err != nil {
			return err
		}
		if err := creditTopUpQuotaWithAllocation(tx, userID, QuotaAllocation{Paid: paid, Bonus: bonus}, nil); err != nil {
			return err
		}
		operation = FinancialOperation{
			OperationType: FinancialOperationManualCredit, OperationKey: key,
			OperatorId: operatorID, OperatorUsername: operatorName,
			TargetUserId: userID, TargetUsername: target.Username,
			SourceType: FinancialOperationManualCredit, SourceId: reference,
			PrincipalQuota: paid + bonus, TargetMainDelta: paid + bonus,
			TargetMainBefore: target.Quota, TargetMainAfter: after,
			TargetPaidDelta: paid, TargetBonusDelta: bonus, Reason: reason, PaymentChannel: paymentChannel,
		}
		if err := tx.Create(&operation).Error; err != nil {
			return err
		}
		if paid > 0 && target.InviterId > 0 {
			if _, _, err := createAffiliateRebateTx(tx, target.InviterId, userID,
				AffiliateRebateSourceManualCredit, strconv.Itoa(operation.Id), paid, common.AffiliateTopupRebateRate); err != nil {
				return err
			}
			_, _, _, _, err := trySettleFrozenSignupRebateForInviteeTx(tx, userID)
			return err
		}
		return nil
	})
	if err == nil && !already {
		if _, cacheErr := cacheApplyUserQuotaSourceDelta(userID, QuotaAllocation{Paid: paid, Bonus: bonus}); cacheErr != nil {
			common.SysError(common.LogText("failed to sync manual quota adjustment for user %d: %s", userID, cacheErr))
		}
		invalidateAffiliateRebateUserCache(AffiliateRebateSourceManualCredit, strconv.Itoa(operation.Id), "manual credit rebate")
		invalidateAffiliateRebateUserCache(AffiliateRebateSourceSignup, strconv.Itoa(userID), "signup rebate unlock")
	}
	return operation, already, err
}

type ManualCreditReversalPreview struct {
	Balance     int `json:"balance"`
	RebateQuota int `json:"rebate_quota"`
	PaidDebit   int `json:"paid_debit"`
	BonusDebit  int `json:"bonus_debit"`
}

func manualCreditForReversal(db *gorm.DB, creditID, operatorRole int, forUpdate bool) (FinancialOperation, User, error) {
	var credit FinancialOperation
	var user User
	if creditID <= 0 || operatorRole < common.RoleAdminUser {
		return credit, user, common.NewMessage("Invalid parameters")
	}
	credits, users := db, db
	if forUpdate {
		credits, users = lockForUpdate(db), lockForUpdate(db)
	}
	err := credits.Where("id = ? AND operation_type = ?", creditID, FinancialOperationManualCredit).First(&credit).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return credit, user, common.NewMessage("Manual credit not found")
	}
	if err != nil {
		return credit, user, err
	}
	paid, bonus := credit.TargetPaidDelta, credit.TargetBonusDelta
	if credit.TargetUserId <= 0 || paid < 0 || bonus < 0 || paid > common.MaxWalletQuota || bonus > common.MaxWalletQuota-paid ||
		credit.TargetMainDelta <= 0 || paid+bonus != credit.TargetMainDelta {
		return credit, user, ErrInvalidTopUpQuota
	}
	if err := users.Unscoped().First(&user, credit.TargetUserId).Error; err != nil {
		return credit, user, err
	}
	if operatorRole != common.RoleRootUser && user.Role >= operatorRole {
		return credit, user, ErrFinancialRoleForbidden
	}
	if user.PaidQuota == 0 && user.BonusQuota == 0 {
		user.PaidQuota = user.Quota
	}
	return credit, user, nil
}

func manualCreditDeductions(credit FinancialOperation, user User) ManualCreditReversalPreview {
	balance, bonus := user.Quota, user.BonusQuota
	// Pending usage can already be reserved in Redis before the database is updated.
	if cached, err := cacheGetUserBase(user.Id); err == nil {
		balance = min(balance, cached.Quota)
		bonus = min(bonus, cached.BonusQuota)
	}
	// Match redemption refunds: a spent bonus becomes paid debt, never negative promotional credit.
	bonusDebit := min(credit.TargetBonusDelta, max(0, bonus))
	return ManualCreditReversalPreview{Balance: balance, BonusDebit: bonusDebit, PaidDebit: credit.TargetMainDelta - bonusDebit}
}

func PreviewManualCreditReversal(creditID, operatorRole int) (ManualCreditReversalPreview, error) {
	credit, user, err := manualCreditForReversal(DB, creditID, operatorRole, false)
	if err != nil {
		return ManualCreditReversalPreview{}, err
	}
	if err := fillOperationReversals([]*FinancialOperation{&credit}); err != nil {
		return ManualCreditReversalPreview{}, err
	}
	if credit.ReversedById != 0 {
		return ManualCreditReversalPreview{}, common.NewMessage("Manual credit already reversed")
	}
	preview := manualCreditDeductions(credit, user)
	var rebate AffiliateRebate
	err = DB.Where("source_key = ?", AffiliateRebateSourceManualCredit+":"+strconv.Itoa(creditID)).Find(&rebate).Error
	if err != nil {
		return ManualCreditReversalPreview{}, err
	}
	if rebate.Status != AffiliateRebateStatusReversed {
		preview.RebateQuota = max(0, rebate.RebateQuota-rebate.ReversedQuota)
	}
	return preview, nil
}

func ReverseManualCreditByAdmin(creditID int, reason string, confirmedNegativeBalance *int, operatorID, operatorRole int) (FinancialOperation, bool, error) {
	var reversal FinancialOperation
	if operatorID <= 0 {
		return reversal, false, common.NewMessage("Invalid parameters")
	}
	reason, err := validateFinancialReason(reason)
	if err != nil {
		return reversal, false, err
	}
	var inviterDelta QuotaAllocation
	already := false
	err = DB.Transaction(func(tx *gorm.DB) error {
		credit, user, err := manualCreditForReversal(tx, creditID, operatorRole, true)
		if err != nil {
			return err
		}
		sourceID := strconv.Itoa(credit.Id)
		key := FinancialOperationManualCreditReversal + ":" + sourceID
		if err := tx.Where("operation_key = ?", key).First(&reversal).Error; err == nil {
			already = true
			return nil
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		debit := manualCreditDeductions(credit, user)
		availableAfter, err := walletAfterDelta(debit.Balance, -credit.TargetMainDelta)
		if err != nil {
			return err
		}
		if availableAfter < 0 && (confirmedNegativeBalance == nil || *confirmedNegativeBalance != availableAfter) {
			return common.NewMessage("Review and confirm the negative balance before reversing this credit")
		}
		after, err := walletAfterDelta(user.Quota, -credit.TargetMainDelta)
		if err != nil {
			return err
		}
		paidAfter, err := walletAfterDelta(user.PaidQuota, -debit.PaidDebit)
		if err != nil {
			return err
		}
		operatorName, err := operatorUsernameTx(tx, operatorID)
		if err != nil {
			return err
		}
		if err := tx.Unscoped().Model(&User{}).Where("id = ?", user.Id).Updates(map[string]any{
			"quota": after, "paid_quota": paidAfter, "bonus_quota": user.BonusQuota - debit.BonusDebit,
		}).Error; err != nil {
			return err
		}
		reversal = FinancialOperation{
			OperationType: FinancialOperationManualCreditReversal, OperationKey: key, ReversalOfId: credit.Id,
			OperatorId: operatorID, OperatorUsername: operatorName,
			TargetUserId: user.Id, TargetUsername: user.Username,
			SourceType: AffiliateRebateSourceManualCredit, SourceId: sourceID, PaymentChannel: credit.PaymentChannel,
			PrincipalQuota: credit.TargetMainDelta, TargetMainDelta: -credit.TargetMainDelta,
			TargetMainBefore: user.Quota, TargetMainAfter: after,
			TargetPaidDelta: -debit.PaidDebit, TargetBonusDelta: -debit.BonusDebit, Reason: reason,
		}
		inviterDelta, err = reversal.reverseSourceRebate(tx)
		if err != nil {
			return err
		}
		return tx.Create(&reversal).Error
	})
	if err != nil || already {
		return reversal, already, err
	}
	delta := QuotaAllocation{Paid: reversal.TargetPaidDelta, Bonus: reversal.TargetBonusDelta}
	if _, err := cacheApplyUserQuotaSourceDelta(reversal.TargetUserId, delta); err != nil {
		common.SysError(common.LogText("failed to sync manual quota adjustment for user %d: %s", reversal.TargetUserId, err))
	}
	if inviterDelta.Total() < 0 {
		if _, err := cacheApplyUserQuotaSourceDelta(reversal.RelatedUserId, inviterDelta); err != nil {
			common.SysError(common.LogText("failed to sync manual quota adjustment for user %d: %s", reversal.RelatedUserId, err))
		}
	}
	return reversal, false, nil
}
