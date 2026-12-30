package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestManualFinanceCreditSeparatesPaidAndBonusAndRejectsConflictingRetries(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}))
	operator := model.User{Username: "credit-operator", AffCode: "credit-operator", Role: common.RoleRootUser}
	target := model.User{Username: "credit-target", AffCode: "credit-target", Role: common.RoleCommonUser, Quota: 100, PaidQuota: 60, BonusQuota: 40}
	require.NoError(t, db.Create(&operator).Error)
	require.NoError(t, db.Create(&target).Error)

	operation, already, err := model.CreditUserByAdmin(target.Id, 50, 10, "offline payment and promotion", "receipt-001", "wechat", "credit-001", operator.Id, operator.Role)
	require.NoError(t, err)
	assert.False(t, already)
	assert.Equal(t, 100, operation.TargetMainBefore)
	assert.Equal(t, 160, operation.TargetMainAfter)
	assert.Equal(t, 50, operation.TargetPaidDelta)
	assert.Equal(t, 10, operation.TargetBonusDelta)
	assert.Equal(t, "wechat", operation.PaymentChannel)
	retry, already, err := model.CreditUserByAdmin(target.Id, 50, 10, "offline payment and promotion", "receipt-001", "wechat", "credit-001", operator.Id, operator.Role)
	require.NoError(t, err)
	assert.True(t, already)
	assert.Equal(t, operation.Id, retry.Id)
	_, _, err = model.CreditUserByAdmin(target.Id, 51, 10, "offline payment and promotion", "receipt-001", "wechat", "credit-001", operator.Id, operator.Role)
	assert.ErrorIs(t, err, model.ErrFinancialOperationConflict)
	_, _, err = model.CreditUserByAdmin(target.Id, 50, 10, "offline payment and promotion", "receipt-001", "alipay", "credit-001", operator.Id, operator.Role)
	assert.ErrorIs(t, err, model.ErrFinancialOperationConflict)
	for _, channel := range []string{"", "unknown"} {
		_, _, err = model.CreditUserByAdmin(target.Id, 50, 10, "offline payment", "receipt-002", channel, "invalid-channel", operator.Id, operator.Role)
		require.ErrorContains(t, err, "Select a valid payment channel")
	}
	var got model.User
	require.NoError(t, db.First(&got, target.Id).Error)
	assert.Equal(t, 160, got.Quota)
	assert.Equal(t, 110, got.PaidQuota)
	assert.Equal(t, 50, got.BonusQuota)
	var count int64
	require.NoError(t, db.Model(&model.FinancialOperation{}).Count(&count).Error)
	assert.EqualValues(t, 1, count)
}

func TestManualFinanceCreditReferralRebate(t *testing.T) {
	for _, tc := range []struct {
		name                                 string
		paid, bonus, rate, inviterQuota      int
		noInviter, deletedInviter, wantError bool
		wantRebate, wantOffset               int
	}{
		{name: "paid only", paid: 1000, rate: 1250, wantRebate: 125},
		{name: "bonus excluded", paid: 1000, bonus: 300, rate: 1250, wantRebate: 125},
		{name: "bonus only", bonus: 300, rate: 1250},
		{name: "rebates disabled", paid: 1000},
		{name: "no inviter", paid: 1000, rate: 1250, noInviter: true},
		{name: "soft deleted inviter", paid: 1000, rate: 1250, deletedInviter: true, wantRebate: 125},
		{name: "debt offset", paid: 1000, rate: 1250, inviterQuota: -50, wantRebate: 125, wantOffset: 50},
		{name: "invalid rate rolls back credit", paid: 1000, bonus: 300, rate: 10001, wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := setupManageUserTestDB(t)
			require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}, &model.AffiliateRebate{}))
			previousRate := common.AffiliateTopupRebateRate
			common.AffiliateTopupRebateRate = tc.rate
			t.Cleanup(func() { common.AffiliateTopupRebateRate = previousRate })
			operator := model.User{Username: "rebate-operator", AffCode: "rebate-operator", Role: common.RoleRootUser}
			inviter := model.User{Username: "rebate-inviter", AffCode: "rebate-inviter", Quota: tc.inviterQuota, PaidQuota: tc.inviterQuota}
			require.NoError(t, db.Create(&operator).Error)
			require.NoError(t, db.Create(&inviter).Error)
			target := model.User{Username: "rebate-target", AffCode: "rebate-target", InviterId: inviter.Id}
			if tc.noInviter {
				target.InviterId = 0
			}
			require.NoError(t, db.Create(&target).Error)
			if tc.deletedInviter {
				require.NoError(t, db.Delete(&inviter).Error)
			}

			operation, already, err := model.CreditUserByAdmin(target.Id, tc.paid, tc.bonus, "offline payment", "shared-receipt", "alipay", "referral-credit", operator.Id, operator.Role)
			if tc.wantError {
				require.Error(t, err)
				require.NoError(t, db.First(&target, target.Id).Error)
				assert.Zero(t, target.Quota)
				assert.Zero(t, target.PaidQuota)
				assert.Zero(t, target.BonusQuota)
				var count int64
				require.NoError(t, db.Model(&model.FinancialOperation{}).Count(&count).Error)
				assert.Zero(t, count)
				require.NoError(t, db.Model(&model.AffiliateRebate{}).Count(&count).Error)
				assert.Zero(t, count)
				return
			}
			require.NoError(t, err)
			assert.False(t, already)
			// A retry must keep the original rate snapshot and credit each wallet once.
			common.AffiliateTopupRebateRate = 5000
			retry, already, err := model.CreditUserByAdmin(target.Id, tc.paid, tc.bonus, "offline payment", "shared-receipt", "alipay", "referral-credit", operator.Id, operator.Role)
			require.NoError(t, err)
			assert.True(t, already)
			assert.Equal(t, operation.Id, retry.Id)
			require.NoError(t, db.First(&target, target.Id).Error)
			assert.Equal(t, tc.paid+tc.bonus, target.Quota)
			assert.Equal(t, tc.paid, target.PaidQuota)
			assert.Equal(t, tc.bonus, target.BonusQuota)
			require.NoError(t, db.Unscoped().First(&inviter, inviter.Id).Error)
			assert.Equal(t, tc.wantRebate-tc.wantOffset, inviter.AffQuota)
			assert.Equal(t, tc.wantRebate, inviter.AffHistoryQuota)
			assert.Equal(t, tc.inviterQuota+tc.wantOffset, inviter.Quota)
			var rebates []model.AffiliateRebate
			require.NoError(t, db.Find(&rebates).Error)
			if tc.paid == 0 || tc.noInviter {
				assert.Empty(t, rebates)
				return
			}
			require.Len(t, rebates, 1)
			rebate := rebates[0]
			assert.Equal(t, "manual_credit", rebate.SourceType)
			assert.Equal(t, strconv.Itoa(operation.Id), rebate.SourceId)
			assert.Equal(t, tc.paid, rebate.BaseQuota)
			assert.Equal(t, tc.rate, rebate.Rate)
			assert.Equal(t, tc.wantRebate, rebate.RebateQuota)
			assert.Equal(t, tc.wantOffset, rebate.DebtOffsetQuota)
			if tc.wantRebate == 0 {
				return
			}
			for _, retry := range []bool{false, true} {
				already, err := model.ReverseAffiliateRebateByAdmin(rebate.Id, "offline payment corrected", operator.Id)
				require.NoError(t, err)
				assert.Equal(t, retry, already)
			}
			require.NoError(t, db.Unscoped().First(&inviter, inviter.Id).Error)
			assert.Zero(t, inviter.AffQuota)
			assert.Equal(t, tc.inviterQuota, inviter.Quota)
		})
	}
}

func TestManualFinanceCreditReversal(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			if dialect != "sqlite" && os.Getenv("TEST_"+strings.ToUpper(dialect)+"_DSN") == "" {
				t.Skip("test database DSN is not configured")
			}
			t.Setenv("TEST_MANAGE_USER_DIALECT", dialect)
			t.Setenv("TEST_MANAGE_USER_SEPARATE_LOG_DB", "1")
			db := setupManageUserTestDB(t)
			require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}, &model.AffiliateRebate{}, &model.TopUp{}, &model.Redemption{}))
			previousRate := common.AffiliateTopupRebateRate
			common.AffiliateTopupRebateRate = 1000
			t.Cleanup(func() { common.AffiliateTopupRebateRate = previousRate })
			operator := model.User{Username: "admin", AffCode: "admin", Role: common.RoleRootUser, Status: common.UserStatusEnabled, AuthVersion: 1}
			inviter := model.User{Username: "inviter", AffCode: "inviter", Quota: -3, PaidQuota: -3}
			require.NoError(t, db.Create(&operator).Error)
			require.NoError(t, db.Create(&inviter).Error)
			target := model.User{Username: "recipient", AffCode: "recipient", Role: common.RoleCommonUser, InviterId: inviter.Id, Status: common.UserStatusEnabled, AuthVersion: 1}
			require.NoError(t, db.Create(&target).Error)
			credit, _, err := model.CreditUserByAdmin(target.Id, 100, 20, "offline credit", "receipt", "wechat", "first", operator.Id, operator.Role)
			require.NoError(t, err)
			preview, err := model.PreviewManualCreditReversal(credit.Id, operator.Role)
			require.NoError(t, err)
			assert.Equal(t, model.ManualCreditReversalPreview{Balance: 120, RebateQuota: 10, PaidDebit: 100, BonusDebit: 20}, preview)
			// A failed rebate debit must roll back the recipient debit and leave the credit reversible.
			require.NoError(t, db.Model(&inviter).Updates(map[string]any{"quota": -common.MaxWalletQuota, "paid_quota": -common.MaxWalletQuota}).Error)
			_, _, err = model.ReverseManualCreditByAdmin(credit.Id, "correction", nil, operator.Id, operator.Role)
			require.ErrorIs(t, err, model.ErrWalletQuotaLimitExceeded)
			require.NoError(t, db.Model(&inviter).Updates(map[string]any{"quota": 0, "paid_quota": 0}).Error)
			require.NoError(t, db.First(&target, target.Id).Error)
			assert.Equal(t, 120, target.Quota)
			_, err = model.AdjustUserQuota(target.Id, operator.Role, "subtract", 25)
			require.NoError(t, err)
			preview, err = model.PreviewManualCreditReversal(credit.Id, operator.Role)
			require.NoError(t, err)
			assert.Equal(t, model.ManualCreditReversalPreview{Balance: 95, RebateQuota: 10, PaidDebit: 120}, preview)

			router := gin.New()
			router.Use(middleware.AdminAuth())
			router.POST("/api/finance/credits/reverse", ReverseFinanceCredit)
			for _, user := range []model.User{target, operator} {
				require.NoError(t, model.PublishUserAuthCache(user.Id))
			}
			admin, err := service.CreateLoginSession(operator.Id, "password", "127.0.0.1", "credit-reversal-test")
			require.NoError(t, err)
			user, err := service.CreateLoginSession(target.Id, "password", "127.0.0.1", "credit-reversal-test")
			require.NoError(t, err)
			for _, attempt := range []struct {
				token, reason  string
				confirmed      *int
				success, retry bool
			}{
				{user.AccessToken, "wrong recipient", common.GetPointer(-25), false, false},
				{admin.AccessToken, " ", common.GetPointer(-25), false, false},
				{admin.AccessToken, "wrong recipient", nil, false, false},
				{admin.AccessToken, "wrong recipient", common.GetPointer(-10), false, false},
				{admin.AccessToken, "wrong recipient", common.GetPointer(-25), true, false},
				{admin.AccessToken, "repeat", common.GetPointer(-25), true, true},
			} {
				body, err := common.Marshal(model.AuditFields{"credit_id": credit.Id, "reason": attempt.reason, "confirmed_negative_balance": attempt.confirmed})
				require.NoError(t, err)
				rec := httptest.NewRecorder()
				req := httptest.NewRequest(http.MethodPost, "/api/finance/credits/reverse", strings.NewReader(string(body)))
				req.Header.Set("Authorization", "Bearer "+attempt.token)
				req.Header.Set("Content-Type", "application/json")
				router.ServeHTTP(rec, req)
				if attempt.token == user.AccessToken {
					require.Equal(t, http.StatusForbidden, rec.Code)
					continue
				}
				var response struct {
					Success bool `json:"success"`
					Data    struct {
						Already   bool                     `json:"already_reversed"`
						Operation model.FinancialOperation `json:"operation"`
					} `json:"data"`
				}
				require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
				require.Equal(t, attempt.success, response.Success, rec.Body.String())
				if !attempt.success {
					continue
				}
				assert.Equal(t, attempt.retry, response.Data.Already)
				op := response.Data.Operation
				assert.Equal(t, credit.Id, op.ReversalOfId)
				assert.Equal(t, "wrong recipient", op.Reason)
				assert.Equal(t, -25, op.TargetMainAfter)
				assert.Equal(t, -3, op.RelatedMainDelta)
				assert.Equal(t, -7, op.RelatedAffiliateDelta)
			}
			require.NoError(t, db.First(&target, target.Id).Error)
			assert.Equal(t, -25, target.Quota)
			assert.Equal(t, -25, target.PaidQuota)
			assert.Zero(t, target.BonusQuota)
			require.NoError(t, db.First(&inviter, inviter.Id).Error)
			assert.Equal(t, -3, inviter.Quota)
			assert.Zero(t, inviter.AffQuota)
			assert.Equal(t, 10, inviter.AffReversedQuota)
			logs, total, err := model.GetUserLogs(target.Id, model.LogFilter{Type: model.LogTypeRefund}, 0, 10)
			require.NoError(t, err)
			require.EqualValues(t, 1, total)
			require.Len(t, logs, 1)
			assert.Contains(t, logs[0].Content, "wrong recipient")
			page := &common.PageInfo{Page: 1, PageSize: 10}
			rebates, _, err := model.GetUserAffiliateRebatesFiltered(inviter.Id, model.FinanceQuery{}, page)
			require.NoError(t, err)
			require.Len(t, rebates, 1)
			assert.Equal(t, model.AffiliateRebateStatusReversed, rebates[0].Status)
			assert.Empty(t, rebates[0].ReverseReason)
			ops, total, err := model.ListFinancialOperations(model.FinanceQuery{OperationType: model.FinancialOperationManualCredit}, page)
			require.NoError(t, err)
			require.EqualValues(t, 1, total)
			require.Len(t, ops, 1)
			assert.Positive(t, ops[0].ReversedById)
			_, _, err = model.ReverseManualCreditByAdmin(ops[0].ReversedById, "invalid", nil, operator.Id, operator.Role)
			require.Error(t, err)
			for _, filter := range []model.BillingHistoryFilter{{UserID: target.Id}, {Admin: true}} {
				items, total, err := model.ListBillingHistory(filter, page)
				require.NoError(t, err)
				require.EqualValues(t, 1, total)
				require.Len(t, items, 1)
				assert.Equal(t, "reversed", items[0].Status)
				assert.Equal(t, "offline credit", items[0].Reason)
				assert.Equal(t, "wrong recipient", items[0].ReverseReason)
				assert.Positive(t, items[0].ReversedAt)
			}
		})
	}
}

func TestManualFinanceCreditReversalAfterIndependentRebateReversal(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}, &model.AffiliateRebate{}))
	previousRate := common.AffiliateTopupRebateRate
	common.AffiliateTopupRebateRate = 1000
	t.Cleanup(func() { common.AffiliateTopupRebateRate = previousRate })
	operator := model.User{Username: "operator", AffCode: "operator", Role: common.RoleRootUser}
	inviter := model.User{Username: "inviter", AffCode: "inviter"}
	require.NoError(t, db.Create(&operator).Error)
	require.NoError(t, db.Create(&inviter).Error)
	target := model.User{Username: "recipient", AffCode: "recipient", InviterId: inviter.Id, Role: common.RoleAdminUser, Quota: 35, PaidQuota: 5, BonusQuota: 30}
	require.NoError(t, db.Create(&target).Error)
	credit, _, err := model.CreditUserByAdmin(target.Id, 100, 20, "offline", "receipt", "alipay", "credit", operator.Id, operator.Role)
	require.NoError(t, err)
	_, _, err = model.ReverseManualCreditByAdmin(credit.Id, "wrong amount", nil, inviter.Id, common.RoleAdminUser)
	require.ErrorIs(t, err, model.ErrFinancialRoleForbidden)
	var rebate model.AffiliateRebate
	require.NoError(t, db.First(&rebate).Error)
	_, err = model.ReverseAffiliateRebateByAdmin(rebate.Id, "rebate error", operator.Id)
	require.NoError(t, err)
	preview, err := model.PreviewManualCreditReversal(credit.Id, operator.Role)
	require.NoError(t, err)
	assert.Zero(t, preview.RebateQuota)
	op, already, err := model.ReverseManualCreditByAdmin(credit.Id, "wrong amount", nil, operator.Id, operator.Role)
	require.NoError(t, err)
	assert.False(t, already)
	assert.Zero(t, op.RebateQuota)
	require.NoError(t, db.First(&target, target.Id).Error)
	assert.Equal(t, 35, target.Quota)
	assert.Equal(t, 5, target.PaidQuota)
	assert.Equal(t, 30, target.BonusQuota)
	require.NoError(t, db.First(&inviter, inviter.Id).Error)
	assert.Zero(t, inviter.AffQuota)
	assert.Equal(t, 10, inviter.AffReversedQuota)
}

func TestManualFinanceCreditValidationAndAtomicity(t *testing.T) {
	for _, tc := range []struct {
		name                     string
		quota, paid, bonus       int
		reference, reason        string
		operatorRole, targetRole int
	}{
		{"zero amount", 100, 0, 0, "receipt", "credit", common.RoleRootUser, common.RoleCommonUser},
		{"negative bonus", 100, 50, -1, "receipt", "credit", common.RoleRootUser, common.RoleCommonUser},
		{"missing receipt", 100, 50, 0, "", "credit", common.RoleRootUser, common.RoleCommonUser},
		{"missing reason", 100, 50, 0, "receipt", " ", common.RoleRootUser, common.RoleCommonUser},
		{"wallet overflow", common.MaxWalletQuota, 1, 0, "receipt", "credit", common.RoleRootUser, common.RoleCommonUser},
		{"combined overflow", 0, common.MaxWalletQuota, 1, "receipt", "credit", common.RoleRootUser, common.RoleCommonUser},
		{"same role", 100, 50, 0, "receipt", "credit", common.RoleAdminUser, common.RoleAdminUser},
		{"ordinary user", 100, 50, 0, "receipt", "credit", common.RoleCommonUser, common.RoleCommonUser},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := setupManageUserTestDB(t)
			require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}))
			operator := model.User{Username: "validation-operator", AffCode: "validation-operator", Role: tc.operatorRole}
			target := model.User{Username: "validation-target", AffCode: "validation-target", Role: tc.targetRole, Quota: tc.quota, PaidQuota: tc.quota}
			require.NoError(t, db.Create(&operator).Error)
			require.NoError(t, db.Create(&target).Error)
			_, _, err := model.CreditUserByAdmin(target.Id, tc.paid, tc.bonus, tc.reason, tc.reference, "wechat", "validation", operator.Id, operator.Role)
			require.Error(t, err)
			var got model.User
			require.NoError(t, db.First(&got, target.Id).Error)
			assert.Equal(t, tc.quota, got.Quota)
			var count int64
			require.NoError(t, db.Model(&model.FinancialOperation{}).Count(&count).Error)
			assert.Zero(t, count)
		})
	}
}

func TestManualFinanceCreditNormalizesLegacyBalanceAndRollsBackOnLedgerFailure(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}))
	operator := model.User{Username: "legacy-credit-operator", AffCode: "legacy-credit-operator", Role: common.RoleRootUser}
	target := model.User{Username: "legacy-credit-target", AffCode: "legacy-credit-target", Role: common.RoleCommonUser, Quota: 100}
	require.NoError(t, db.Create(&operator).Error)
	require.NoError(t, db.Create(&target).Error)
	_, _, err := model.CreditUserByAdmin(target.Id, 0, 20, "trial", "", "other", "gift-001", operator.Id, operator.Role)
	require.NoError(t, err)
	var got model.User
	require.NoError(t, db.First(&got, target.Id).Error)
	assert.Equal(t, 120, got.Quota)
	assert.Equal(t, 100, got.PaidQuota)
	assert.Equal(t, 20, got.BonusQuota)
	require.NoError(t, db.Callback().Create().Before("gorm:create").Register("test:reject_credit_ledger", func(tx *gorm.DB) {
		if tx.Statement.Table == "financial_operations" {
			tx.AddError(fmt.Errorf("ledger unavailable"))
		}
	}))
	t.Cleanup(func() { _ = db.Callback().Create().Remove("test:reject_credit_ledger") })
	_, _, err = model.CreditUserByAdmin(target.Id, 50, 10, "offline payment", "receipt-rollback", "alipay", "rollback-001", operator.Id, operator.Role)
	require.ErrorContains(t, err, "ledger unavailable")
	require.NoError(t, db.First(&got, target.Id).Error)
	assert.Equal(t, 120, got.Quota)
	assert.Equal(t, 100, got.PaidQuota)
	assert.Equal(t, 20, got.BonusQuota)
}

func TestManualFinanceCreditAPIRequiresReceiptConfirmationAndRecordsAudit(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}))
	operator := model.User{Username: "api-credit-operator", AffCode: "api-credit-operator", Role: common.RoleRootUser, Status: common.UserStatusEnabled, AuthVersion: 1}
	target := model.User{Username: "api-credit-target", AffCode: "api-credit-target", Role: common.RoleCommonUser}
	require.NoError(t, db.Create(&operator).Error)
	require.NoError(t, db.Create(&target).Error)
	require.NoError(t, model.PublishUserAuthCache(operator.Id))
	session, err := service.CreateLoginSession(operator.Id, "password", "127.0.0.1", "credit-test")
	require.NoError(t, err)
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(middleware.AdminAuth())
	router.POST("/api/finance/credits", CreateFinanceCredit)
	for _, confirmed := range []bool{false, true, true} {
		body := fmt.Sprintf(`{"user_id":%d,"paid_quota":50,"bonus_quota":10,"reference":"api-receipt","payment_channel":"usdt","reason":"offline payment","client_id":"api-001","payment_received":%t}`, target.Id, confirmed)
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/finance/credits", strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Authorization", "Bearer "+session.AccessToken)
		router.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusOK, recorder.Code)
		assert.Contains(t, recorder.Body.String(), fmt.Sprintf(`"success":%t`, confirmed))
	}
	var got model.User
	require.NoError(t, db.First(&got, target.Id).Error)
	assert.Equal(t, 60, got.Quota)
	assert.Equal(t, 50, got.PaidQuota)
	assert.Equal(t, 10, got.BonusQuota)
	entries, total, err := model.GetAuditLogs(model.AuditLogFilter{Action: "finance.manual_credit"}, 0, 10, common.RoleRootUser)
	require.NoError(t, err)
	assert.EqualValues(t, 3, total)
	var success, failure int
	for _, entry := range entries {
		if entry.Success {
			encoded, err := common.Marshal(entry.Other.Op.Params)
			require.NoError(t, err)
			assert.Contains(t, string(encoded), `"payment_channel":"usdt"`)
			success++
		} else {
			failure++
		}
	}
	assert.Equal(t, 2, success)
	assert.Equal(t, 1, failure)
	var logs []model.Log
	require.NoError(t, model.LOG_DB.Where("user_id = ? AND type = ?", target.Id, model.LogTypeTopup).Find(&logs).Error)
	require.Len(t, logs, 1)
	assert.Contains(t, logs[0].Other, `"action":"finance.manual_credit"`)
	assert.Contains(t, logs[0].Other, `"paid_delta":50`)
	assert.Contains(t, logs[0].Other, `"bonus_delta":10`)
	assert.Contains(t, logs[0].Other, `"reason":"offline payment"`)
	assert.Contains(t, logs[0].Content, "reason: offline payment")
	userLogs, total, err := model.GetUserLogs(target.Id, model.LogFilter{Type: model.LogTypeTopup}, 0, 10)
	require.NoError(t, err)
	assert.EqualValues(t, 1, total)
	require.Len(t, userLogs, 1)
	assert.Contains(t, userLogs[0].Other, `"reason":"offline payment"`)
	assert.NotContains(t, userLogs[0].Other, `"admin_info"`)
	assert.Contains(t, userLogs[0].Content, "reason: offline payment")
}

func TestManualFinanceCreditPreservesCachedReservationsAndDoesNotCreditRetriesTwice(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}, &model.AffiliateRebate{}))
	previousRate := common.AffiliateTopupRebateRate
	common.AffiliateTopupRebateRate = 1000
	t.Cleanup(func() { common.AffiliateTopupRebateRate = previousRate })
	operator := model.User{Username: "cached-credit-operator", AffCode: "cached-credit-operator", Role: common.RoleRootUser}
	inviter := model.User{Username: "cached-credit-inviter", AffCode: "cached-credit-inviter", Quota: -3, PaidQuota: -3}
	require.NoError(t, db.Create(&operator).Error)
	require.NoError(t, db.Create(&inviter).Error)
	target := model.User{Username: "cached-credit-target", AffCode: "cached-credit-target", Quota: 100, PaidQuota: 60, BonusQuota: 40, Role: common.RoleCommonUser, InviterId: inviter.Id}
	require.NoError(t, db.Create(&target).Error)
	server := miniredis.RunT(t)
	previousRDB := common.RDB
	common.RDB = redis.NewClient(&redis.Options{Addr: server.Addr(), MaxRetries: -1})
	common.RedisEnabled = true
	t.Cleanup(func() { _ = common.RDB.Close(); common.RDB = previousRDB })
	_, err := model.GetUserCache(target.Id)
	require.NoError(t, err)
	_, err = model.GetUserCache(inviter.Id)
	require.NoError(t, err)
	var key string
	for _, candidate := range server.Keys() {
		if server.HGet(candidate, "Id") == strconv.Itoa(target.Id) && server.HGet(candidate, "Quota") != "" {
			key = candidate
			break
		}
	}
	require.NotEmpty(t, key)
	server.HSet(key, "Quota", "80")
	server.HSet(key, "BonusQuota", "20")
	for _, retry := range []bool{false, true} {
		_, already, err := model.CreditUserByAdmin(target.Id, 50, 10, "offline and gift", "cached-receipt", "bank_transfer", "cached-001", operator.Id, operator.Role)
		require.NoError(t, err)
		assert.Equal(t, retry, already)
		assert.Equal(t, "140", server.HGet(key, "Quota"))
		assert.Equal(t, "110", server.HGet(key, "PaidQuota"))
		assert.Equal(t, "30", server.HGet(key, "BonusQuota"))
		inviterCache, err := model.GetUserCache(inviter.Id)
		require.NoError(t, err)
		assert.Zero(t, inviterCache.Quota, "the debt offset must invalidate the inviter's cached balance")
		assert.Zero(t, inviterCache.PaidQuota)
	}
}

func TestManualFinanceCreditMigrationPreservesExistingLedger(t *testing.T) {
	for _, upgrade := range []bool{false, true} {
		t.Run(fmt.Sprintf("upgrade=%v", upgrade), func(t *testing.T) {
			db := setupManageUserTestDB(t)
			if upgrade {
				// v1.0.0-cicd-test.29 has the same persisted ledger fields except payment_channel.
				current := reflect.TypeFor[model.FinancialOperation]()
				fields := make([]reflect.StructField, 0, current.NumField()-1)
				for i := range current.NumField() {
					field := current.Field(i)
					if field.Name != "PaymentChannel" {
						fields = append(fields, field)
					}
				}
				require.NoError(t, db.Table("financial_operations").AutoMigrate(reflect.New(reflect.StructOf(fields)).Interface()))
				require.False(t, db.Migrator().HasColumn("financial_operations", "payment_channel"))
				require.NoError(t, db.Omit("payment_channel").Create(&model.FinancialOperation{OperationKey: "legacy-credit", OperationType: model.FinancialOperationManualCredit, SourceId: "legacy-receipt", Reason: "Legacy credit", TargetPaidDelta: 50, TargetBonusDelta: 10}).Error)
			}
			for range 2 {
				require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}))
				require.True(t, db.Migrator().HasColumn(&model.FinancialOperation{}, "payment_channel"))
				require.True(t, db.Migrator().HasIndex(&model.FinancialOperation{}, "idx_financial_operations_operation_key"))
			}
			if upgrade {
				var old model.FinancialOperation
				require.NoError(t, db.Where("operation_key = ?", "legacy-credit").First(&old).Error)
				assert.Equal(t, "legacy-receipt", old.SourceId)
				assert.Equal(t, "Legacy credit", old.Reason)
				assert.Equal(t, 50, old.TargetPaidDelta)
				assert.Equal(t, 10, old.TargetBonusDelta)
				assert.Empty(t, old.PaymentChannel)
				require.Error(t, db.Create(&model.FinancialOperation{OperationKey: "legacy-credit"}).Error)
			}
			fresh := model.FinancialOperation{OperationKey: "new-credit", PaymentChannel: "wechat"}
			require.NoError(t, db.Create(&fresh).Error)
			var saved model.FinancialOperation
			require.NoError(t, db.First(&saved, fresh.Id).Error)
			assert.Equal(t, "wechat", saved.PaymentChannel)
		})
	}
}

func TestFinanceWalletOperationUsageLogs(t *testing.T) {
	for _, kind := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(kind, func(t *testing.T) {
			dsn := ""
			if kind == "mysql" {
				dsn = os.Getenv("TEST_MYSQL_DSN")
			} else if kind == "postgres" {
				dsn = os.Getenv("TEST_POSTGRES_DSN")
			}
			if kind != "sqlite" && dsn == "" {
				t.Skip("test database DSN is not configured")
			}
			t.Setenv("TEST_MANAGE_USER_DIALECT", kind)
			t.Setenv("TEST_MANAGE_USER_SEPARATE_LOG_DB", "1")
			db := setupManageUserTestDB(t)
			require.NoError(t, db.AutoMigrate(&model.FinancialOperation{}))
			operator := model.User{Username: "wallet-log-operator", AffCode: "wallet-log-operator", Role: common.RoleRootUser}
			target := model.User{Username: "wallet-log-target", AffCode: "wallet-log-target", Role: common.RoleCommonUser, Quota: 100, PaidQuota: 100}
			require.NoError(t, db.Create(&operator).Error)
			require.NoError(t, db.Create(&target).Error)
			var penaltyID int
			for _, step := range []struct {
				action  string
				handler gin.HandlerFunc
				logType int
				reason  string
			}{
				{"finance.manual_credit", CreateFinanceCredit, model.LogTypeTopup, "QQ 实充及补偿 <credit> {{bonus}}"},
				{"finance.penalty", ApplyFinancePenalty, model.LogTypeSystem, "违规罚款 <reason> {{quota}}"},
				{"finance.penalty_reverse", ReverseFinancePenalty, model.LogTypeRefund, "申诉通过，撤销罚款"},
			} {
				t.Run(step.action, func(t *testing.T) {
					body := model.AuditFields{"reason": step.reason}
					switch step.action {
					case "finance.manual_credit":
						body = model.AuditFields{"user_id": target.Id, "paid_quota": 50, "bonus_quota": 10, "payment_channel": "qq", "payment_received": true, "reference": "qq-receipt", "client_id": "wallet-log-credit", "reason": step.reason}
					case "finance.penalty":
						body["user_id"], body["quota"], body["request_id"] = target.Id, 20, "wallet-log-penalty"
					case "finance.penalty_reverse":
						body["penalty_id"] = penaltyID
					}
					for _, retry := range []bool{false, true} {
						encoded, err := common.Marshal(body)
						require.NoError(t, err)
						recorder := httptest.NewRecorder()
						ctx, _ := gin.CreateTestContext(recorder)
						ctx.Request = httptest.NewRequest(http.MethodPost, "/api/finance/test", strings.NewReader(string(encoded)))
						ctx.Set("id", operator.Id)
						ctx.Set("role", operator.Role)
						step.handler(ctx)
						var response struct {
							Success bool `json:"success"`
							Data    struct {
								Operation       model.FinancialOperation `json:"operation"`
								AlreadyApplied  bool                     `json:"already_applied"`
								AlreadyReversed bool                     `json:"already_reversed"`
							} `json:"data"`
						}
						require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
						require.True(t, response.Success, recorder.Body.String())
						assert.Equal(t, retry, response.Data.AlreadyApplied || response.Data.AlreadyReversed)
						if step.action == "finance.penalty" {
							penaltyID = response.Data.Operation.Id
						}
					}
					logs, total, err := model.GetUserLogs(target.Id, model.LogFilter{Type: step.logType}, 0, 10)
					require.NoError(t, err)
					require.EqualValues(t, 1, total, "retries must not duplicate wallet logs")
					require.Len(t, logs, 1)
					var other struct {
						Op *struct {
							Action string `json:"action"`
							Params struct {
								Reason         string `json:"reason"`
								PaymentChannel string `json:"payment_channel"`
							} `json:"params"`
						} `json:"op"`
					}
					require.NoError(t, common.UnmarshalJsonStr(logs[0].Other, &other))
					require.NotNil(t, other.Op)
					assert.Equal(t, step.action, other.Op.Action)
					assert.Equal(t, step.reason, other.Op.Params.Reason)
					assert.Contains(t, logs[0].Content, step.reason)
					assert.NotContains(t, logs[0].Other, "admin_info")
					if step.action == "finance.manual_credit" {
						assert.Equal(t, "qq", other.Op.Params.PaymentChannel)
						var operation model.FinancialOperation
						require.NoError(t, db.Where("operation_type = ?", model.FinancialOperationManualCredit).First(&operation).Error)
						legacyOther, err := common.Marshal(map[string]any{"op": map[string]any{"action": step.action, "params": map[string]any{"financial_operation_id": operation.Id, "paid_delta": 50, "bonus_delta": 10}}, "admin_info": map[string]any{"admin_id": operator.Id}})
						require.NoError(t, err)
						require.NoError(t, model.LOG_DB.Model(&model.Log{}).Where("user_id = ? AND type = ?", target.Id, step.logType).Updates(map[string]any{"other": string(legacyOther), "content": "Legacy manual credit"}).Error)
						adminLogs, adminTotal, err := model.GetAllLogs(model.LogFilter{Type: step.logType}, 0, 10)
						require.NoError(t, err)
						require.EqualValues(t, 1, adminTotal)
						require.Len(t, adminLogs, 1)
						assert.Contains(t, adminLogs[0].Content, step.reason)
						require.NoError(t, common.UnmarshalJsonStr(adminLogs[0].Other, &other))
						assert.Equal(t, step.reason, other.Op.Params.Reason)
						assert.Contains(t, adminLogs[0].Other, "admin_info")
						var stored model.Log
						require.NoError(t, model.LOG_DB.First(&stored, adminLogs[0].Id).Error)
						assert.Equal(t, string(legacyOther), stored.Other)
						assert.Equal(t, "Legacy manual credit", stored.Content)
						for _, userID := range []int{target.Id, target.Id + 1} {
							if userID != target.Id {
								require.NoError(t, model.LOG_DB.Create(&model.Log{UserId: userID, Type: step.logType, Other: string(legacyOther)}).Error)
							}
							restored, _, err := model.GetUserLogs(userID, model.LogFilter{Type: step.logType}, 0, 10)
							require.NoError(t, err)
							require.Len(t, restored, 1)
							if userID == target.Id {
								assert.Contains(t, restored[0].Content, step.reason)
								require.NoError(t, common.UnmarshalJsonStr(restored[0].Other, &other))
								assert.Equal(t, step.reason, other.Op.Params.Reason)
							} else {
								assert.NotContains(t, restored[0].Other, "reason")
							}
							assert.NotContains(t, restored[0].Other, "admin_info")
						}
					}
				})
			}
			require.NoError(t, db.First(&target, target.Id).Error)
			assert.Equal(t, 160, target.Quota)
		})
	}
}
