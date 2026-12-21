/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.
*/
package service

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	hosttypes "github.com/QuantumNous/new-api/types"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRecordRequestBillingSnapshotsCostRatioOnlyForSubscriptionFunding(t *testing.T) {
	truncate(t)
	const userID = 951
	seedUser(t, userID, 1000)
	now := time.Now().Unix()
	subscription := model.UserSubscription{
		UserId:    userID,
		PlanId:    951,
		Status:    "active",
		StartTime: now,
		EndTime:   now + 3600,
	}
	require.NoError(t, model.DB.Create(&subscription).Error)

	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	cases := []struct {
		name           string
		funding        FundingSource
		subscriptionId int
		wantPlanId     int
		wantSource     string
		upstreamRate   *relaycommon.Sub2APIBillingRate
		groupRatio     float64
		wantCostRatio  float64
	}{
		{
			name: "subscription keeps the cost ratio snapshot",
			funding: &SubscriptionFunding{
				subscriptionId: subscription.Id,
				ResetAt:        subscription.LastResetTime,
				PlanId:         subscription.PlanId,
			},
			subscriptionId: subscription.Id,
			wantPlanId:     subscription.PlanId,
			wantSource:     BillingSourceSubscription,
			wantCostRatio:  0.25,
		},
		{
			name: "subscription converts Sub2API rate to charged quota",
			funding: &SubscriptionFunding{
				subscriptionId: subscription.Id,
				ResetAt:        subscription.LastResetTime,
				PlanId:         subscription.PlanId,
			},
			subscriptionId: subscription.Id,
			wantPlanId:     subscription.PlanId,
			wantSource:     BillingSourceSubscription,
			upstreamRate:   &relaycommon.Sub2APIBillingRate{Base: 0.08, Effective: 0.1},
			groupRatio:     0.25,
			wantCostRatio:  0.4,
		},
		{
			name:           "wallet does not record a cost ratio",
			funding:        &WalletFunding{reserved: model.QuotaAllocation{Paid: 1000}},
			subscriptionId: 0,
			wantPlanId:     0,
			wantSource:     BillingSourceWallet,
			wantCostRatio:  0,
		},
	}
	for index, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			meta := &relaycommon.ChannelMeta{ChannelId: 1}
			if tc.upstreamRate != nil {
				rates := make(chan *relaycommon.Sub2APIBillingRate, 1)
				rates <- tc.upstreamRate
				meta.ChannelType = constant.ChannelTypeSub2API
				meta.Sub2APIRate = rates
			}
			info := &relaycommon.RelayInfo{
				UserId:                userID,
				RequestId:             fmt.Sprintf("cost-ratio-request-%d", index),
				UsingGroup:            "vip",
				OriginModelName:       "gpt-test",
				SubscriptionId:        tc.subscriptionId,
				SubscriptionPlanId:    tc.wantPlanId,
				SubscriptionCostRatio: 0.25,
				ChannelMeta:           meta,
				PriceData:             hosttypes.PriceData{GroupRatioInfo: hosttypes.GroupRatioInfo{GroupRatio: tc.groupRatio}},
			}
			session := &BillingSession{
				billingID: fmt.Sprintf("billing-cost-ratio-%d", index),
				relayInfo: info,
				funding:   tc.funding,
			}
			require.NoError(t, session.recordRequestBilling(ctx, 1000))

			var record model.RequestBilling
			require.NoError(t, model.DB.Where("id = ?", session.billingID).First(&record).Error)
			assert.Equal(t, tc.wantSource, record.FundingSource)
			assert.Equal(t, tc.wantPlanId, record.PlanId)
			assert.InDelta(t, tc.wantCostRatio, record.CostRatio, 0.000001)
		})
	}
}

func TestNewBillingSessionRejectsNegativeWalletBalance(t *testing.T) {
	truncate(t)
	const userID = 901
	seedUser(t, userID, -1)

	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	relayInfo := &relaycommon.RelayInfo{
		UserId:       userID,
		IsPlayground: true,
		UserSetting: dto.UserSetting{
			BillingPreference: "wallet_only",
		},
	}

	session, apiErr := NewBillingSession(ctx, relayInfo, 1)
	require.Nil(t, session)
	require.NotNil(t, apiErr)
	assert.Equal(t, types.ErrorCodeInsufficientUserQuota, apiErr.GetErrorCode())
	assert.Equal(t, -1, getUserQuota(t, userID))
}

func TestNewBillingSessionDoesNotBypassDebtThroughSubscriptionFallback(t *testing.T) {
	truncate(t)
	const userID = 902
	seedUser(t, userID, -1)

	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	relayInfo := &relaycommon.RelayInfo{
		UserId:       userID,
		IsPlayground: true,
		UserSetting: dto.UserSetting{
			BillingPreference: "wallet_first",
		},
	}

	session, apiErr := NewBillingSession(ctx, relayInfo, 1)
	require.Nil(t, session)
	require.NotNil(t, apiErr)
	assert.Equal(t, types.ErrorCodeInsufficientUserQuota, apiErr.GetErrorCode())
	assert.Contains(t, apiErr.Error(), "欠款")
}

func TestNewBillingSessionUsesResolvedAutoGroupForSubscription(t *testing.T) {
	truncate(t)
	const userID = 903
	seedUser(t, userID, 0)

	plan := model.SubscriptionPlan{
		Id:            903,
		Title:         "Auto group plan",
		Currency:      "CNY",
		DurationUnit:  model.SubscriptionDurationDay,
		DurationValue: 1,
		UpgradeGroup:  "vip",
		Enabled:       true,
	}
	require.NoError(t, model.DB.Create(&plan).Error)
	require.NoError(t, model.DB.Model(&model.User{}).Where("id = ?", userID).Update("group", "vip").Error)
	now := time.Now().Unix()
	subscription := model.UserSubscription{
		UserId:       userID,
		PlanId:       plan.Id,
		Status:       "active",
		StartTime:    now,
		EndTime:      now + 3600,
		UpgradeGroup: "vip",
	}
	require.NoError(t, model.DB.Create(&subscription).Error)
	require.NoError(t, model.SnapshotPlanRouteGroupsTx(model.DB, subscription.Id, []string{"vip"}))

	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
	common.SetContextKey(ctx, constant.ContextKeyAutoGroup, "vip")
	relayInfo := &relaycommon.RelayInfo{
		UserId:       userID,
		RequestId:    "auto-group-subscription-request",
		IsPlayground: true,
		UsingGroup:   "auto",
		UserSetting: dto.UserSetting{
			BillingPreference: "subscription_only",
		},
	}

	session, apiErr := NewBillingSession(ctx, relayInfo, 7)
	require.Nil(t, apiErr)
	require.NotNil(t, session)
	subscriptionFunding, ok := session.funding.(*SubscriptionFunding)
	require.True(t, ok)
	assert.Equal(t, "vip", subscriptionFunding.usingGroup)

	var record model.SubscriptionPreConsumeRecord
	require.NoError(t, model.DB.Where("request_id = ?", relayInfo.RequestId).First(&record).Error)
	assert.EqualValues(t, 7, record.UsageQuota)
}

func TestNewBillingSessionHonorsPackageWalletPreference(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for index, preference := range []string{"wallet_only", "wallet_first", "subscription_first"} {
		t.Run(preference, func(t *testing.T) {
			truncate(t)
			userID := 910 + index
			seedUser(t, userID, 1000)
			now := time.Now().Unix()
			plan := model.SubscriptionPlan{
				Id:            905 + index,
				Title:         "DeepSeek one-day card",
				Currency:      "CNY",
				DurationUnit:  model.SubscriptionDurationDay,
				DurationValue: 1,
				UpgradeGroup:  "deepseek-day",
				Enabled:       true,
			}
			require.NoError(t, model.DB.Create(&plan).Error)
			subscription := model.UserSubscription{
				UserId:              userID,
				PlanId:              plan.Id,
				Status:              "active",
				StartTime:           now,
				EndTime:             now + 3600,
				UpgradeGroup:        "deepseek-day",
				AllowWalletOverflow: true,
			}
			require.NoError(t, model.DB.Create(&subscription).Error)
			require.NoError(t, model.SnapshotPlanRouteGroupsTx(model.DB, subscription.Id, []string{"deepseek-a"}))

			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
			relayInfo := &relaycommon.RelayInfo{
				UserId:       userID,
				RequestId:    "package-group-" + preference,
				IsPlayground: true,
				UsingGroup:   "deepseek-a",
				UserSetting: dto.UserSetting{
					BillingPreference: preference,
				},
			}

			session, apiErr := NewBillingSession(ctx, relayInfo, 50)
			require.Nil(t, apiErr)
			require.NotNil(t, session)
			require.NoError(t, session.Settle(70))
			if preference == "subscription_first" {
				assert.Equal(t, BillingSourceSubscription, session.funding.Source())
				assert.Equal(t, 1000, getUserQuota(t, userID))
				var record model.SubscriptionPreConsumeRecord
				require.NoError(t, model.DB.Where("request_id = ?", relayInfo.RequestId).First(&record).Error)
				assert.EqualValues(t, 70, record.UsageQuota)
				return
			}
			assert.Equal(t, BillingSourceWallet, session.funding.Source())
			assert.Equal(t, 930, getUserQuota(t, userID))
		})
	}
}

func TestNewBillingSessionUsesWalletOutsidePackageRoutes(t *testing.T) {
	truncate(t)
	const userID = 915
	seedUser(t, userID, 1000)

	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
	relayInfo := &relaycommon.RelayInfo{
		UserId: userID, RequestId: "outside-package-route", IsPlayground: true,
		UsingGroup:  "paid-gpt",
		UserSetting: dto.UserSetting{BillingPreference: "subscription_first"},
	}

	session, apiErr := NewBillingSession(ctx, relayInfo, 50)
	require.Nil(t, apiErr)
	require.NotNil(t, session)
	assert.Equal(t, BillingSourceWallet, session.funding.Source())
	require.NoError(t, session.Settle(70))
	assert.Equal(t, 930, getUserQuota(t, userID))
}

func TestNewBillingSessionAfterSubscriptionExpiry(t *testing.T) {
	const userID = 916
	now := time.Now().Unix()
	expired := model.UserSubscription{UserId: userID, PlanId: 1, Status: "expired", EndTime: now - 60}
	for _, test := range []struct {
		name        string
		preference  string
		target      string
		otherStatus string
		otherEnd    int64
		wantWallet  bool
	}{
		{name: "default preference", wantWallet: true},
		{name: "subscription first with wallet route", preference: "subscription_first", target: BillingSourceWallet, wantWallet: true},
		{name: "subscription only", preference: "subscription_only"},
		{name: "subscription only without a matching route", preference: "subscription_only", target: BillingSourceSubscription},
		{name: "subscription only rejects forced wallet", preference: "subscription_only", target: BillingSourceWallet},
		{name: "explicit wallet", preference: "wallet_only", wantWallet: true},
		{name: "another active plan without route", target: BillingSourceWallet, otherStatus: "active", otherEnd: now + 3600},
		{name: "awaiting activation", target: BillingSourceWallet, otherStatus: model.SubscriptionStatusQueued, otherEnd: now + 3600},
		{name: "cancelled most recently", target: BillingSourceWallet, otherStatus: "cancelled", otherEnd: now - 10},
		{name: "cancellation and expiry at the same second", target: BillingSourceWallet, otherStatus: "cancelled", otherEnd: now - 60},
		{name: "cancelled before a later expiry", target: BillingSourceWallet, otherStatus: "cancelled", otherEnd: now - 120, wantWallet: true},
		{name: "expiry cleanup pending", target: BillingSourceWallet, otherStatus: "active", otherEnd: now - 5, wantWallet: true},
		{name: "unknown state", target: BillingSourceWallet, otherStatus: "unknown", otherEnd: now - 10},
		{name: "invalid expiry", target: BillingSourceWallet, otherStatus: "expired", otherEnd: 0},
	} {
		t.Run(test.name, func(t *testing.T) {
			truncate(t)
			seedUser(t, userID, 1000)
			if test.otherStatus != "" {
				require.NoError(t, model.DB.Create(&model.UserSubscription{UserId: userID, PlanId: 2, Status: test.otherStatus, EndTime: test.otherEnd}).Error)
			}
			subscription := expired
			require.NoError(t, model.DB.Create(&subscription).Error)
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
			ctx.Request.Header.Set("Accept-Language", "en")
			info := &relaycommon.RelayInfo{
				UserId: userID, UsingGroup: "paid-gpt", IsPlayground: true, RequestId: common.NewRequestId(),
				BillingSourceTarget: test.target, UserSetting: dto.UserSetting{BillingPreference: test.preference},
			}
			session, apiErr := NewBillingSession(ctx, info, 50)
			if !test.wantWallet {
				require.Nil(t, session)
				require.NotNil(t, apiErr)
				assert.Equal(t, types.ErrorCodeInsufficientUserQuota, apiErr.GetErrorCode())
				assert.Contains(t, apiErr.Error(), "wallet was not charged")
				if test.preference == "subscription_only" {
					assert.Contains(t, apiErr.Error(), "Subscription Only")
				}
				if test.otherStatus == "active" {
					assert.Contains(t, apiErr.Error(), "selected group")
				}
				assert.Equal(t, 1000, getUserQuota(t, userID))
				return
			}
			require.Nil(t, apiErr)
			require.NotNil(t, session)
			assert.Equal(t, BillingSourceWallet, info.BillingSource)
			assert.Equal(t, 950, getUserQuota(t, userID))
			require.NoError(t, session.Settle(70))
			assert.Equal(t, 930, getUserQuota(t, userID))
			other := model.NewLogOther()
			appendBillingInfo(info, other)
			if test.preference == "wallet_only" {
				assert.NotContains(t, other.Snapshot(), "billing_fallback_reason")
			} else {
				assert.Equal(t, "subscription_expired", other.Snapshot()["billing_fallback_reason"])
			}
		})
	}
}

func TestNewBillingSessionRejectsActivePlanWithoutUsableQuota(t *testing.T) {
	truncate(t)
	const userID = 917
	seedUser(t, userID, 1000)
	plan := model.SubscriptionPlan{Title: "Limited", DurationUnit: model.SubscriptionDurationDay, DurationValue: 1}
	require.NoError(t, model.DB.Create(&plan).Error)
	subscription := model.UserSubscription{UserId: userID, PlanId: plan.Id, Status: "active", EndTime: time.Now().Unix() + 3600, AmountTotal: 50, AmountUsed: 49}
	require.NoError(t, model.DB.Create(&subscription).Error)
	require.NoError(t, model.SnapshotPlanRouteGroupsTx(model.DB, subscription.Id, []string{"paid-gpt"}))
	for _, test := range []struct {
		group          string
		subscriptionID int
		message        string
	}{
		{"paid-gpt", subscription.Id, "Insufficient subscription quota"},
		{"paid-gpt", 0, "Insufficient subscription quota"},
		{"other", 0, "selected group"},
	} {
		ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
		ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
		ctx.Request.Header.Set("Accept-Language", "en")
		info := &relaycommon.RelayInfo{
			UserId: userID, UsingGroup: test.group, SubscriptionId: test.subscriptionID, IsPlayground: true,
			RequestId: common.NewRequestId(), UserSetting: dto.UserSetting{BillingPreference: "subscription_first"},
		}
		session, apiErr := NewBillingSession(ctx, info, 50)
		require.Nil(t, session)
		require.NotNil(t, apiErr)
		assert.Equal(t, http.StatusForbidden, apiErr.StatusCode)
		assert.Contains(t, apiErr.Error(), test.message)
		assert.Contains(t, apiErr.Error(), "wallet was not charged")
		assert.Equal(t, 1000, getUserQuota(t, userID))
	}
}

func TestNewBillingSessionAfterExpiryRequiresSufficientWalletBalance(t *testing.T) {
	const userID = 916
	for _, test := range []struct {
		balance int
		message string
	}{
		{0, "Insufficient user quota"},
		{49, "Not enough quota to pre-consume"},
	} {
		t.Run(test.message, func(t *testing.T) {
			truncate(t)
			seedUser(t, userID, test.balance)
			require.NoError(t, model.DB.Create(&model.UserSubscription{
				UserId: userID, PlanId: 1, Status: "expired", EndTime: time.Now().Unix() - 60,
			}).Error)
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
			ctx.Request.Header.Set("Accept-Language", "en")
			info := &relaycommon.RelayInfo{
				UserId: userID, UsingGroup: "paid-gpt", BillingSourceTarget: BillingSourceWallet,
				UserSetting: dto.UserSetting{BillingPreference: "subscription_first"},
			}
			session, apiErr := NewBillingSession(ctx, info, 50)
			require.Nil(t, session)
			require.NotNil(t, apiErr)
			assert.Equal(t, types.ErrorCodeInsufficientUserQuota, apiErr.GetErrorCode())
			assert.Contains(t, apiErr.Error(), test.message)
			assert.Contains(t, apiErr.Error(), "Top up your wallet or renew a plan")
			assert.Equal(t, test.balance, getUserQuota(t, userID))
			assert.Empty(t, info.BillingSource)
		})
	}
}

func TestNewBillingSessionExhaustedPackageWindowHonorsPreference(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for index, tc := range []struct {
		name                string
		preference          string
		allowWalletOverflow bool
		unbound             bool
		wantSource          string
		wantWalletQuota     int
		wantError           types.ErrorCode
	}{
		{
			name:            "wallet first",
			preference:      "wallet_first",
			wantSource:      BillingSourceWallet,
			wantWalletQuota: 930,
		},
		{
			name:            "subscription first without fallback",
			preference:      "subscription_first",
			wantWalletQuota: 1000,
			wantError:       types.ErrorCodeRateLimitExceeded,
		},
		{
			name:            "unbound subscription retains its retry time",
			preference:      "subscription_first",
			unbound:         true,
			wantWalletQuota: 1000,
			wantError:       types.ErrorCodeRateLimitExceeded,
		},
		{
			name:                "legacy overflow setting cannot charge the wallet",
			preference:          "subscription_first",
			allowWalletOverflow: true,
			wantError:           types.ErrorCodeRateLimitExceeded,
			wantWalletQuota:     1000,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			truncate(t)
			userID := 920 + index
			seedUser(t, userID, 1000)
			now := time.Now().Unix()
			plan := model.SubscriptionPlan{
				Id:            906 + index,
				Title:         "DeepSeek rolling card",
				Currency:      "CNY",
				DurationUnit:  model.SubscriptionDurationDay,
				DurationValue: 1,
				UpgradeGroup:  "deepseek-day",
				Enabled:       true,
			}
			require.NoError(t, model.DB.Create(&plan).Error)
			subscription := model.UserSubscription{
				UserId:              userID,
				PlanId:              plan.Id,
				Status:              "active",
				StartTime:           now,
				EndTime:             now + 3600,
				UpgradeGroup:        "deepseek-day",
				AllowWalletOverflow: tc.allowWalletOverflow,
			}
			require.NoError(t, model.DB.Create(&subscription).Error)
			require.NoError(t, model.SnapshotPlanQuotaWindowsTx(model.DB, subscription.Id, []model.SubscriptionQuotaWindow{
				{WindowSeconds: 5 * 60 * 60, QuotaLimit: 40},
			}))
			require.NoError(t, model.SnapshotPlanRouteGroupsTx(model.DB, subscription.Id, []string{"deepseek-a"}))

			recorder := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(recorder)
			ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
			relayInfo := &relaycommon.RelayInfo{
				UserId:                  userID,
				RequestId:               "exhausted-package-window-" + tc.preference,
				IsPlayground:            true,
				UsingGroup:              "deepseek-a",
				SubscriptionId:          subscription.Id,
				SubscriptionOutputLimit: 4096,
				UserSetting: dto.UserSetting{
					BillingPreference: tc.preference,
				},
			}
			if tc.unbound {
				relayInfo.SubscriptionId = 0
				relayInfo.SubscriptionOutputLimit = 0
			}

			session, apiErr := NewBillingSession(ctx, relayInfo, 50)
			if tc.wantError != "" {
				require.Nil(t, session)
				require.NotNil(t, apiErr)
				assert.Equal(t, tc.wantError, apiErr.GetErrorCode())
				assert.NotEmpty(t, recorder.Header().Get("Retry-After"))
				assert.Empty(t, relayInfo.SubscriptionUsageRequestId)
			} else {
				require.Nil(t, apiErr)
				require.NotNil(t, session)
				assert.Equal(t, tc.wantSource, session.funding.Source())
				require.NoError(t, session.Settle(70))
				if tc.wantSource == BillingSourceSubscription {
					assert.Empty(t, recorder.Header().Get("Retry-After"))
				} else {
					assert.Empty(t, relayInfo.SubscriptionUsageRequestId)
				}
			}
			assert.Equal(t, tc.wantWalletQuota, getUserQuota(t, userID))
		})
	}
}

func TestPostConsumeQuotaSubscriptionFallbackUpdatesRollingUsage(t *testing.T) {
	truncate(t)
	const (
		userID         = 904
		subscriptionID = 904
	)
	seedUser(t, userID, 0)
	now := time.Now().Unix()
	plan := model.SubscriptionPlan{
		Id:            subscriptionID,
		Title:         "Fallback plan",
		Currency:      "CNY",
		DurationUnit:  model.SubscriptionDurationDay,
		DurationValue: 1,
		UpgradeGroup:  "vip",
		Enabled:       true,
	}
	require.NoError(t, model.DB.Create(&plan).Error)
	subscription := model.UserSubscription{
		Id:                  subscriptionID,
		UserId:              userID,
		PlanId:              plan.Id,
		Status:              "active",
		StartTime:           now,
		EndTime:             now + 3600,
		UpgradeGroup:        "vip",
		AllowWalletOverflow: false,
	}
	require.NoError(t, model.DB.Create(&subscription).Error)
	require.NoError(t, model.SnapshotPlanQuotaWindowsTx(model.DB, subscriptionID, []model.SubscriptionQuotaWindow{
		{WindowSeconds: 300, QuotaLimit: 1000},
	}))
	require.NoError(t, model.SnapshotPlanRouteGroupsTx(model.DB, subscriptionID, []string{"vip"}))

	const requestID = "subscription-fallback-request"
	_, err := model.PreConsumeUserSubscription(requestID, userID, "deepseek-chat", 0, "vip", 50)
	require.NoError(t, err)
	require.NoError(t, model.FinalizeSubscriptionUsage(requestID))

	relayInfo := &relaycommon.RelayInfo{
		UserId:                userID,
		RequestId:             requestID,
		BillingSource:         BillingSourceSubscription,
		SubscriptionId:        subscriptionID,
		SubscriptionPostDelta: 0,
	}
	require.NoError(t, PostConsumeQuota(relayInfo, 25, 50, false))

	var record model.SubscriptionPreConsumeRecord
	require.NoError(t, model.DB.Where("request_id = ?", requestID).First(&record).Error)
	assert.EqualValues(t, 75, record.UsageQuota)
	assert.EqualValues(t, 25, relayInfo.SubscriptionPostDelta)

	var updated model.UserSubscription
	require.NoError(t, model.DB.First(&updated, subscriptionID).Error)
	assert.EqualValues(t, 75, updated.AmountUsed)
}

func TestPersonalLimitsBeforeWalletReservation(t *testing.T) {
	truncate(t)
	seedUser(t, 41, 1000)
	info := &relaycommon.RelayInfo{UserId: 41, UsingGroup: "default", TokenId: 42, UserSetting: dto.UserSetting{GroupLimits: map[string]dto.GroupLimit{"default": {RPM: 1, DailyQuota: 200}}, TokenBudgets: map[int]dto.SpendWindows{42: {FiveHours: 150}}}}
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	require.Nil(t, CheckGroupRPM(ctx, info))
	require.Nil(t, CheckGroupRPM(ctx, info))
	other, _ := gin.CreateTestContext(httptest.NewRecorder())
	denied := CheckGroupRPM(other, info)
	require.NotNil(t, denied)
	assert.Equal(t, http.StatusTooManyRequests, denied.StatusCode)
	require.NoError(t, model.DB.Create(&model.RequestBilling{Id: "limit-check", Group: "default", UserId: 41, TokenId: 42, Quota: 100, Settled: true}).Error)
	require.Nil(t, CheckSpendingLimits(info, 50))
	blocked := PreConsumeBilling(ctx, 51, info)
	require.NotNil(t, blocked)
	assert.Equal(t, http.StatusTooManyRequests, blocked.StatusCode)
	info.TokenId = 43
	require.Nil(t, CheckSpendingLimits(info, 100))
	blocked = PreConsumeBilling(ctx, 101, info)
	require.NotNil(t, blocked)
	assert.Equal(t, http.StatusTooManyRequests, blocked.StatusCode)
	assert.Equal(t, 1000, getUserQuota(t, 41))
}
