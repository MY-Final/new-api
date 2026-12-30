package model

import (
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"

	"gorm.io/gorm"
)

const (
	BillingRecordTypeTopup      = "topup"
	BillingRecordTypeRedemption = "redemption"
)

// BillingRecord is the user-visible union of top-ups, manual credits and redeemed codes.
// The source-specific fields are populated according to RecordType.
type BillingRecord struct {
	Id              int     `json:"id"`
	RecordType      string  `json:"record_type"`
	UserId          int     `json:"user_id"`
	Username        string  `json:"username,omitempty"`
	Reason          string  `json:"reason,omitempty"`
	ReversedAt      int64   `json:"reversed_at,omitempty"`
	ReverseReason   string  `json:"reverse_reason,omitempty"`
	Amount          float64 `json:"amount"`
	CreditQuota     *int    `json:"credit_quota,omitempty"`
	Money           float64 `json:"money"`
	TradeNo         string  `json:"trade_no"`
	PaymentMethod   string  `json:"payment_method"`
	PaymentProvider string  `json:"payment_provider"`
	CreateTime      int64   `json:"create_time"`
	CompleteTime    int64   `json:"complete_time"`
	Status          string  `json:"status"`
	Source          string  `json:"source"`
	CreditedQuota   int     `json:"credited_quota"`
	PaidQuota       int     `json:"paid_quota,omitempty"`
	BonusQuota      int     `json:"bonus_quota,omitempty"`
	RefundedAt      int64   `json:"refunded_at"`
	RefundReason    string  `json:"refund_reason"`

	RedemptionId         int    `json:"redemption_id,omitempty"`
	RedemptionName       string `json:"redemption_name,omitempty"`
	RedemptionKey        string `json:"redemption_key,omitempty"`
	RedemptionType       string `json:"redemption_type,omitempty"`
	RedemptionQuota      int    `json:"redemption_quota,omitempty"`
	RedemptionPaidQuota  int    `json:"redemption_paid_quota,omitempty"`
	RedemptionBonusQuota int    `json:"redemption_bonus_quota,omitempty"`
	RedeemedTime         int64  `json:"redeemed_time,omitempty"`
}

type BillingHistoryFilter struct {
	UserID       int
	Admin        bool
	RecordType   string
	Keyword      string
	StartTime    int64
	EndTime      int64
	recentOrders bool
}

type billingRecordKey struct {
	RecordType string
	Id         int
}

func billingDetails[T any](query *gorm.DB, ids []int) ([]T, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var records []T
	err := query.Where("id IN ?", ids).Find(&records).Error
	return records, err
}

// GetUserBillingHistory merges the user's funding records within the 30-day window.
func GetUserBillingHistory(userId int, keyword string, pageInfo *common.PageInfo) ([]*BillingRecord, int64, error) {
	return ListBillingHistory(BillingHistoryFilter{UserID: userId, Keyword: keyword, recentOrders: true}, pageInfo)
}

func ListBillingHistory(filter BillingHistoryFilter, pageInfo *common.PageInfo) ([]*BillingRecord, int64, error) {
	if !filter.Admin && filter.UserID <= 0 {
		return []*BillingRecord{}, 0, nil
	}
	if filter.UserID < 0 || pageInfo.Page < 1 || pageInfo.PageSize < 1 || pageInfo.PageSize > 100 {
		return nil, 0, common.NewMessage("Invalid parameters")
	}
	if filter.StartTime < 0 || filter.EndTime < 0 || filter.EndTime > 0 && filter.EndTime < filter.StartTime {
		return nil, 0, common.NewMessage("Invalid time range")
	}

	manualQuery := DB.Model(&FinancialOperation{}).Where("operation_type = ?", FinancialOperationManualCredit)
	topUpQuery := DB.Model(&TopUp{})
	redemptionQuery := DB.Model(&Redemption{}).Where("used_user_id > 0 AND status IN ?", []int{
		common.RedemptionCodeStatusUsed, common.RedemptionCodeStatusRefunded,
	})
	if filter.UserID > 0 {
		manualQuery = manualQuery.Where("target_user_id = ?", filter.UserID)
		topUpQuery = topUpQuery.Where("user_id = ?", filter.UserID)
		redemptionQuery = redemptionQuery.Where("used_user_id = ?", filter.UserID)
	}
	period := FinanceQuery{StartTime: filter.StartTime, EndTime: filter.EndTime}
	if filter.recentOrders {
		period.StartTime = max(period.StartTime, topUpQueryCutoff())
	} else {
		// Clearing spent codes must not erase the corresponding wallet history.
		redemptionQuery = redemptionQuery.Unscoped()
		topUpQuery = topUpQuery.Where("source IS NULL OR source <> ?", TopUpSourceSubscription)
	}
	manualQuery = applyFinanceTimeRange(manualQuery, "created_at", period)
	topUpQuery = applyFinanceTimeRange(topUpQuery, "create_time", period)
	redemptionQuery = applyFinanceTimeRange(redemptionQuery, "redeemed_time", period)

	if keyword := strings.TrimSpace(filter.Keyword); keyword != "" {
		var pattern string
		if filter.recentOrders {
			var err error
			pattern, err = sanitizeLikePattern(keyword)
			if err != nil {
				return nil, 0, err
			}
		} else {
			pattern = "%" + strings.NewReplacer("!", "!!", "_", "!_", "%", "!%").Replace(keyword) + "%"
		}
		topUpQuery = topUpQuery.Where("trade_no LIKE ? ESCAPE '!'", pattern)
		manualID, _ := strconv.Atoi(strings.TrimPrefix(strings.ToUpper(keyword), "MC-"))
		manualQuery = manualQuery.Where("id = ? OR reason LIKE ? ESCAPE '!'", manualID, pattern)
		redemptionID, _ := strconv.Atoi(keyword)
		redemptionQuery = redemptionQuery.Where(
			commonKeyCol+" LIKE ? ESCAPE '!' OR name LIKE ? ESCAPE '!' OR id = ?", pattern, pattern, redemptionID,
		)
	}

	keys, total, err := billingHistoryPage(filter.RecordType, pageInfo, manualQuery, topUpQuery, redemptionQuery)
	if err != nil {
		return nil, 0, err
	}
	if len(keys) == 0 {
		return []*BillingRecord{}, total, nil
	}
	ids := make(map[string][]int)
	for _, key := range keys {
		ids[key.RecordType] = append(ids[key.RecordType], key.Id)
	}
	topUps, err := billingDetails[TopUp](topUpQuery, ids[BillingRecordTypeTopup])
	if err != nil {
		return nil, 0, err
	}
	redemptions, err := billingDetails[Redemption](redemptionQuery, ids[BillingRecordTypeRedemption])
	if err != nil {
		return nil, 0, err
	}
	credits, err := billingDetails[*FinancialOperation](manualQuery, ids[FinancialOperationManualCredit])
	if err != nil {
		return nil, 0, err
	}
	if err := fillOperationReversals(credits); err != nil {
		return nil, 0, err
	}
	records := orderedBillingRecords(keys, credits, topUps, redemptions)
	if filter.Admin && len(records) > 0 {
		userIDs := make([]int, len(records))
		for i, record := range records {
			userIDs[i] = record.UserId
		}
		var users []User
		if err := DB.Unscoped().Select("id, username").Where("id IN ?", userIDs).Find(&users).Error; err != nil {
			return nil, 0, err
		}
		names := make(map[int]string, len(users))
		for _, user := range users {
			names[user.Id] = user.Username
		}
		for _, record := range records {
			record.Username = names[record.UserId]
		}
	}
	return records, total, nil
}

// Page the combined index first so a deep page only loads one page of details.
func billingHistoryPage(recordType string, pageInfo *common.PageInfo, manualQuery, topUpQuery, redemptionQuery *gorm.DB) ([]billingRecordKey, int64, error) {
	manualIndex := manualQuery.Session(&gorm.Session{}).Select("id, created_at AS event_time, ? AS record_type", FinancialOperationManualCredit)
	topUpIndex := topUpQuery.Session(&gorm.Session{}).Select("id, create_time AS event_time, ? AS record_type", BillingRecordTypeTopup)
	redemptionIndex := redemptionQuery.Session(&gorm.Session{}).Select("id, redeemed_time AS event_time, ? AS record_type", BillingRecordTypeRedemption)
	var history *gorm.DB
	switch recordType {
	case "":
		history = DB.Table("(? UNION ALL ? UNION ALL ?) AS history", manualIndex, topUpIndex, redemptionIndex)
	case FinancialOperationManualCredit:
		history = DB.Table("(?) AS history", manualIndex)
	case BillingRecordTypeTopup:
		history = DB.Table("(?) AS history", topUpIndex)
	case BillingRecordTypeRedemption:
		history = DB.Table("(?) AS history", redemptionIndex)
	default:
		return nil, 0, common.NewMessage("Invalid parameters")
	}
	var total int64
	if err := history.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	if total == 0 || int64(pageInfo.Page-1) > (total-1)/int64(pageInfo.PageSize) {
		return nil, total, nil
	}
	var keys []billingRecordKey
	if err := history.Order("event_time DESC, record_type ASC, id DESC").
		Offset(pageInfo.GetStartIdx()).Limit(pageInfo.GetPageSize()).Find(&keys).Error; err != nil {
		return nil, 0, err
	}
	return keys, total, nil
}

func orderedBillingRecords(keys []billingRecordKey, credits []*FinancialOperation, topUps []TopUp, redemptions []Redemption) []*BillingRecord {
	byKey := make(map[billingRecordKey]*BillingRecord, len(keys))
	for _, credit := range credits {
		status := common.TopUpStatusSuccess
		if credit.ReversedById > 0 {
			status = "reversed"
		}
		byKey[billingRecordKey{FinancialOperationManualCredit, credit.Id}] = &BillingRecord{
			Id:            credit.Id,
			RecordType:    FinancialOperationManualCredit,
			UserId:        credit.TargetUserId,
			TradeNo:       "MC-" + strconv.Itoa(credit.Id),
			Status:        status,
			Reason:        credit.Reason,
			ReversedAt:    credit.ReversedAt,
			ReverseReason: credit.ReverseReason,
			PaymentMethod: credit.PaymentChannel,
			CreateTime:    credit.CreatedAt,
			CompleteTime:  credit.CreatedAt,
			CreditedQuota: credit.TargetMainDelta,
			PaidQuota:     credit.TargetPaidDelta,
			BonusQuota:    credit.TargetBonusDelta,
		}
	}
	for _, topUp := range topUps {
		amount := float64(topUp.Amount)
		if topUp.PaymentProvider == PaymentProviderStripe && topUp.CheckoutMoney != nil {
			amount = topUp.Money
		} else if topUp.FractionalUnits != nil {
			amount = *topUp.FractionalUnits
		}
		byKey[billingRecordKey{BillingRecordTypeTopup, topUp.Id}] = &BillingRecord{
			Id:              topUp.Id,
			RecordType:      BillingRecordTypeTopup,
			UserId:          topUp.UserId,
			Amount:          amount,
			CreditQuota:     topUp.CreditQuota,
			Money:           topUp.PaymentAmount(),
			TradeNo:         topUp.TradeNo,
			PaymentMethod:   topUp.PaymentMethod,
			PaymentProvider: topUp.PaymentProvider,
			CreateTime:      topUp.CreateTime,
			CompleteTime:    topUp.CompleteTime,
			Status:          topUp.Status,
			Source:          topUp.Source,
			CreditedQuota:   topUp.CreditedQuota,
			RefundedAt:      topUp.RefundedAt,
			RefundReason:    topUp.RefundReason,
		}
	}
	for _, redemption := range redemptions {
		paidQuota, bonusQuota := redemption.PaidQuota, redemption.BonusQuota
		if allocation, allocationErr := redemption.quotaAllocation(); allocationErr == nil {
			paidQuota, bonusQuota = allocation.Paid, allocation.Bonus
		}
		byKey[billingRecordKey{BillingRecordTypeRedemption, redemption.Id}] = &BillingRecord{
			Id:                   redemption.Id,
			RecordType:           BillingRecordTypeRedemption,
			UserId:               redemption.UsedUserId,
			CreateTime:           redemption.RedeemedTime,
			Status:               redemptionStatus(redemption.Status),
			RedemptionId:         redemption.Id,
			RedemptionName:       redemption.Name,
			RedemptionKey:        strings.TrimSpace(redemption.Key),
			RedemptionType:       redemption.Type,
			RedemptionQuota:      redemption.Quota,
			RedemptionPaidQuota:  paidQuota,
			RedemptionBonusQuota: bonusQuota,
			RedeemedTime:         redemption.RedeemedTime,
			RefundedAt:           redemption.RefundedAt,
			RefundReason:         redemption.RefundReason,
		}
	}

	records := make([]*BillingRecord, 0, len(keys))
	for _, key := range keys {
		if record := byKey[key]; record != nil {
			records = append(records, record)
		}
	}
	return records
}

func redemptionStatus(status int) string {
	if status == common.RedemptionCodeStatusRefunded {
		return common.TopUpStatusRefunded
	}
	return "used"
}
