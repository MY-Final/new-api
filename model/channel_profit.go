package model

import (
	"cmp"
	"context"
	"errors"
	"slices"

	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
)

type ChannelProfit struct {
	ID           int     `json:"id"`
	Name         string  `json:"name"`
	Count        int     `json:"count"`
	Covered      int     `json:"covered"`
	Quota        int64   `json:"quota"`
	CoveredQuota int64   `json:"covered_quota"`
	Bonus        int64   `json:"bonus"`
	Subscription int64   `json:"subscription"`
	Cost         float64 `json:"cost"`
	Profit       float64 `json:"profit"`
	Input        int64   `json:"input"`
	Read         int64   `json:"read"`
	cost         decimal.Decimal
}

func GetChannelProfit(ctx context.Context, start, end int64, source string) ([]*ChannelProfit, error) {
	if start <= 0 || end < start || end-start > 31*86400 || (source != "" && source != "wallet" && source != "subscription") {
		return nil, errors.New("invalid dashboard request")
	}
	// Attribute refunds to their original consumption, including later refunds of older requests.
	byChannel := make(map[int]*ChannelProfit)
	refunded := make(map[string]bool)
	type taskRefund struct {
		quota       int64
		cost        decimal.Decimal
		missingCost bool
	}
	taskRefunds := make(map[string]*taskRefund)
	for _, kind := range []int{LogTypeRefund, LogTypeConsume} {
		query := LOG_DB.WithContext(ctx).Model(&Log{}).Where("type = ? AND created_at >= ?", kind, start)
		if kind == LogTypeConsume {
			query = query.Where("created_at <= ?", end)
		}
		rows, err := query.
			Select("COALESCE(channel_id,0), COALESCE(quota,0), COALESCE(prompt_tokens,0), COALESCE(completion_tokens,0), COALESCE(other,'')").Rows()
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var log Log
			if err := rows.Scan(&log.ChannelId, &log.Quota, &log.PromptTokens, &log.CompletionTokens, &log.Other); err != nil {
				rows.Close()
				return nil, err
			}
			var meta struct {
				dashboardLogMetadata
				BillingID   string `json:"billing_id"`
				RefundKind  string `json:"refund_kind"`
				TaskID      string `json:"task_id"`
				WalletBonus int64  `json:"wallet_bonus_quota"`
			}
			if log.Other != "" && common.UnmarshalJsonStr(log.Other, &meta) != nil {
				meta.Admin.Billing.Upstream = nil
			}
			cost := meta.Admin.Billing.Upstream
			if kind == LogTypeRefund {
				if meta.RefundKind == "request" && meta.BillingID != "" {
					refunded[meta.BillingID] = true
				} else if meta.TaskID != "" {
					refund := taskRefunds[meta.TaskID]
					if refund == nil {
						refund = &taskRefund{}
						taskRefunds[meta.TaskID] = refund
					}
					refund.quota += int64(log.Quota)
					if cost == nil || *cost < 0 {
						refund.missingCost = true
					} else {
						refund.cost = refund.cost.Add(decimal.NewFromFloat(*cost))
					}
				}
				continue
			}
			if source != "" && source != meta.BillingSource {
				continue
			}
			item := byChannel[log.ChannelId]
			if item == nil {
				item = &ChannelProfit{ID: log.ChannelId}
				byChannel[log.ChannelId] = item
			}
			charge := int64(log.Quota)
			bonus := meta.WalletBonus
			metrics := consumeLogMetrics(&log, meta.usageLogOther)
			item.Count++
			item.Input += metrics.InputTokens
			item.Read += metrics.CacheReadTokens
			refund := taskRefunds[meta.TaskID]
			if refund != nil {
				charge -= refund.quota
				delete(taskRefunds, meta.TaskID)
			}
			if refunded[meta.BillingID] {
				charge = 0
			}
			item.Quota += charge
			if cost == nil || *cost < 0 || (refund != nil && refund.missingCost) {
				continue
			}
			amount := decimal.NewFromFloat(*cost)
			if refund != nil {
				amount = amount.Sub(refund.cost)
				if amount.IsNegative() || charge < 0 {
					continue
				}
			}
			item.Covered++
			item.cost = item.cost.Add(amount)
			item.CoveredQuota += charge
			item.Bonus += max(0, min(bonus, charge))
			if meta.BillingSource == "subscription" {
				item.Subscription += charge
			}
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		if err := rows.Close(); err != nil {
			return nil, err
		}
	}
	items := make([]*ChannelProfit, 0, len(byChannel))
	var channels []Channel
	if err := DB.WithContext(ctx).Select("id", "name").Find(&channels).Error; err != nil {
		return nil, err
	}
	for i := range channels {
		channel := &channels[i]
		if row := byChannel[channel.Id]; row != nil {
			row.Name = channel.Name
		}
	}
	for _, item := range byChannel {
		item.Cost = item.cost.InexactFloat64()
		item.Profit = decimal.NewFromInt(item.CoveredQuota - item.Bonus).Sub(item.cost).InexactFloat64()
		items = append(items, item)
	}
	slices.SortFunc(items, func(a, b *ChannelProfit) int {
		if (a.Covered == 0) != (b.Covered == 0) {
			return cmp.Compare(b.Covered, a.Covered)
		}
		return cmp.Or(cmp.Compare(b.Profit, a.Profit), cmp.Compare(a.ID, b.ID))
	})
	return items, nil
}
