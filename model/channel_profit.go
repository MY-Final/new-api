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

type channelProfitConsumption struct {
	channelID    int
	charge       int64
	bonus        int64
	input        int64
	read         int64
	cost         decimal.Decimal
	missingCost  bool
	refunded     bool
	subscription bool
}

func (item *ChannelProfit) addConsumption(entry *channelProfitConsumption) {
	item.Count++
	item.Input += entry.input
	item.Read += entry.read
	charge := entry.charge
	if entry.refunded {
		charge = 0
	}
	item.Quota += charge
	if entry.missingCost || charge < 0 {
		return
	}
	item.Covered++
	item.cost = item.cost.Add(entry.cost)
	item.CoveredQuota += charge
	item.Bonus += max(0, min(entry.bonus, charge))
	if entry.subscription {
		item.Subscription += charge
	}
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
	type taskKey struct {
		userID    int
		channelID int
		taskID    string
	}
	taskRefunds := make(map[taskKey]*taskRefund)
	tasks := make(map[taskKey]*channelProfitConsumption)
	for _, kind := range []int{LogTypeRefund, LogTypeConsume} {
		query := LOG_DB.WithContext(ctx).Model(&Log{}).Where("type = ? AND created_at >= ?", kind, start)
		if kind == LogTypeConsume {
			query = query.Where("created_at <= ?", end)
		}
		rows, err := query.
			Select("COALESCE(user_id,0), COALESCE(channel_id,0), COALESCE(quota,0), COALESCE(prompt_tokens,0), COALESCE(completion_tokens,0), COALESCE(other,'')").Rows()
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var log Log
			if err := rows.Scan(&log.UserId, &log.ChannelId, &log.Quota, &log.PromptTokens, &log.CompletionTokens, &log.Other); err != nil {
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
			key := taskKey{userID: log.UserId, channelID: log.ChannelId, taskID: meta.TaskID}
			if kind == LogTypeRefund {
				if meta.RefundKind == "request" && meta.BillingID != "" {
					refunded[meta.BillingID] = true
				} else if meta.TaskID != "" {
					refund := taskRefunds[key]
					if refund == nil {
						refund = &taskRefund{}
						taskRefunds[key] = refund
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
			entry := tasks[key]
			if meta.TaskID == "" || entry == nil {
				entry = &channelProfitConsumption{channelID: log.ChannelId, subscription: meta.BillingSource == "subscription"}
				if meta.TaskID != "" {
					tasks[key] = entry
				}
			}
			entry.charge += int64(log.Quota)
			entry.bonus += meta.WalletBonus
			entry.refunded = entry.refunded || refunded[meta.BillingID]
			metrics := consumeLogMetrics(&log, meta.usageLogOther)
			entry.input += metrics.InputTokens
			entry.read += metrics.CacheReadTokens
			if cost == nil || *cost < 0 {
				entry.missingCost = true
			} else {
				entry.cost = entry.cost.Add(decimal.NewFromFloat(*cost))
			}
			if meta.TaskID == "" {
				item.addConsumption(entry)
			}
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		if err := rows.Close(); err != nil {
			return nil, err
		}
	}
	if len(tasks) > 0 && len(refunded) > 0 {
		billingIDs := make([]string, 0, len(refunded))
		for id := range refunded {
			billingIDs = append(billingIDs, id)
		}
		for offset := 0; offset < len(billingIDs); offset += 500 {
			var billings []RequestBilling
			if err := DB.WithContext(ctx).Select("user_id", "channel_id", "task_id").
				Where("id IN ?", billingIDs[offset:min(offset+500, len(billingIDs))]).Find(&billings).Error; err != nil {
				return nil, err
			}
			for _, billing := range billings {
				key := taskKey{userID: billing.UserId, channelID: billing.ChannelId, taskID: billing.TaskId}
				if entry := tasks[key]; entry != nil {
					entry.refunded = true
				}
			}
		}
	}
	for key, entry := range tasks {
		if refund := taskRefunds[key]; refund != nil {
			entry.charge -= refund.quota
			entry.cost = entry.cost.Sub(refund.cost)
			entry.missingCost = entry.missingCost || refund.missingCost || entry.cost.IsNegative()
		}
		byChannel[entry.channelID].addConsumption(entry)
	}
	err := forEachFailedChatCost(ctx, start, end, func(log Log, billingSource string, cost float64) {
		if source != "" && source != billingSource {
			return
		}
		item := byChannel[log.ChannelId]
		if item == nil {
			item = &ChannelProfit{ID: log.ChannelId}
			byChannel[log.ChannelId] = item
		}
		item.cost = item.cost.Add(decimal.NewFromFloat(cost))
	})
	if err != nil {
		return nil, err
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
		missingA, missingB := a.Covered == 0 && a.Cost == 0, b.Covered == 0 && b.Cost == 0
		if missingA != missingB {
			if missingA {
				return 1
			}
			return -1
		}
		return cmp.Or(cmp.Compare(b.Profit, a.Profit), cmp.Compare(a.ID, b.ID))
	})
	return items, nil
}
