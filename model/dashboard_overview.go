package model

import (
	"context"
	"errors"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

type DashboardOverview struct {
	Keys          int64               `json:"keys"`
	EnabledKeys   int64               `json:"enabled_keys"`
	TotalRequests int64               `json:"total_requests"`
	RPM           int64               `json:"rpm"`
	TPM           int64               `json:"tpm"`
	AverageMS     *float64            `json:"average_ms,omitempty"`
	Samples       int                 `json:"samples"`
	Truncated     bool                `json:"truncated"`
	Admin         *DashboardSiteStats `json:"admin,omitempty"`
}

type DashboardSiteStats struct {
	Channels        int64 `json:"channels"`
	EnabledChannels int64 `json:"enabled_channels"`
	Users           int64 `json:"users"`
	NewUsers        int64 `json:"new_users"`
}

type DashboardUsage struct {
	QuotaData
	Input    int64    `json:"input_tokens"`
	Output   int64    `json:"output_tokens"`
	Upstream *float64 `json:"upstream_cost_quota,omitempty"`
	Original *float64 `json:"original_quota,omitempty"`
}

func GetDashboardOverview(ctx context.Context, userID int, admin bool, start, end int64, dates []*QuotaData) (*DashboardOverview, []*DashboardUsage, error) {
	if userID <= 0 || start <= 0 || end < start || end-start > 31*86400 {
		return nil, nil, errors.New("invalid dashboard request")
	}
	now := common.GetTimestamp()
	stats := &DashboardOverview{}
	keys := DB.WithContext(ctx).Model(&Token{})
	users := DB.WithContext(ctx).Model(&User{})
	logs := LOG_DB.WithContext(ctx).Model(&Log{}).Where("type = ?", LogTypeConsume)
	if !admin {
		keys = keys.Where("user_id = ?", userID)
		users = users.Where("id = ?", userID)
		logs = logs.Where("user_id = ?", userID)
	}
	var counts struct{ Total, Enabled int64 }
	if err := keys.Select("COUNT(*) AS total, COUNT(CASE WHEN status = ? AND (expired_time = -1 OR expired_time >= ?) THEN 1 END) AS enabled", common.TokenStatusEnabled, now).Scan(&counts).Error; err != nil {
		return nil, nil, err
	}
	stats.Keys, stats.EnabledKeys = counts.Total, counts.Enabled
	var accounts struct{ Total, Added, Requests int64 }
	if err := users.Select("COUNT(*) AS total, COUNT(CASE WHEN created_at BETWEEN ? AND ? THEN 1 END) AS added, COALESCE(SUM(request_count), 0) AS requests", start, end).Scan(&accounts).Error; err != nil {
		return nil, nil, err
	}
	stats.TotalRequests = accounts.Requests
	if admin {
		if err := DB.WithContext(ctx).Model(&Channel{}).Select("COUNT(*) AS total, COUNT(CASE WHEN status = ? THEN 1 END) AS enabled", common.ChannelStatusEnabled).Scan(&counts).Error; err != nil {
			return nil, nil, err
		}
		stats.Admin = &DashboardSiteStats{Channels: counts.Total, EnabledChannels: counts.Enabled, Users: accounts.Total, NewUsers: accounts.Added}
	}
	var minute struct{ Requests, Tokens int64 }
	if err := logs.Session(&gorm.Session{}).Where("created_at BETWEEN ? AND ?", now-59, now).
		Select("COUNT(*) AS requests, COALESCE(SUM(prompt_tokens), 0) + COALESCE(SUM(completion_tokens), 0) AS tokens").Scan(&minute).Error; err != nil {
		return nil, nil, err
	}
	stats.RPM, stats.TPM = minute.Requests, minute.Tokens
	rows, err := logs.Select("created_at, model_name, quota, prompt_tokens, completion_tokens, use_time, other").
		Where("created_at BETWEEN ? AND ?", quotaDataBucketStart(start), end).
		Order("created_at DESC, id DESC").Limit(operationSampleLimit + 1).Rows()
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	type bucket struct {
		hour          int64
		model, source string
	}
	groups := make(map[bucket]*DashboardUsage)
	var duration float64
	var timed int
	for rows.Next() {
		if stats.Samples == operationSampleLimit {
			stats.Truncated = true
			break
		}
		var log Log
		if err := LOG_DB.ScanRows(rows, &log); err != nil {
			return nil, nil, err
		}
		stats.Samples++
		var meta struct {
			usageLogOther
			Admin struct {
				Billing struct {
					Upstream *float64 `json:"upstream_cost_quota"`
					Original *float64 `json:"original_quota"`
				} `json:"billing_detail"`
				Timing operationResponseTiming `json:"timing"`
			} `json:"admin_info"`
		}
		if log.Other != "" && common.UnmarshalJsonStr(log.Other, &meta) != nil {
			meta.Admin.Billing.Upstream, meta.Admin.Billing.Original = nil, nil
		}
		if ms := meta.Admin.Timing.durationMS(log.UseTime); ms > 0 {
			duration += ms
			timed++
		}
		metrics := consumeLogMetrics(&log, meta.usageLogOther)
		key := bucket{quotaDataBucketStart(log.CreatedAt), log.ModelName, metrics.BillingSource}
		item := groups[key]
		if item == nil {
			item = &DashboardUsage{QuotaData: QuotaData{ModelName: key.model, CreatedAt: key.hour, BillingSource: key.source}}
			groups[key] = item
		}
		if admin {
			item.Upstream = addSnapshotQuota(item.Upstream, meta.Admin.Billing.Upstream, item.Count)
			item.Original = addSnapshotQuota(item.Original, meta.Admin.Billing.Original, item.Count)
		}
		item.Count++
		item.Quota += log.Quota
		item.Input += metrics.InputTokens
		item.Output += metrics.OutputTokens
		item.TokenUsed += int(metrics.TotalTokens)
		item.CacheReadTokens += metrics.CacheReadTokens
		item.CacheCreationTokens += metrics.CacheWriteTokens
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	if timed > 0 {
		average := duration / float64(timed)
		stats.AverageMS = &average
	}
	if stats.Truncated {
		return stats, nil, nil
	}
	// Retained hourly totals may outlive their underlying logs.
	for _, date := range dates {
		group := groups[bucket{date.CreatedAt, date.ModelName, date.BillingSource}]
		if group == nil || group.Count < date.Count {
			return stats, nil, nil
		}
	}
	details := make([]*DashboardUsage, 0, len(groups))
	for _, group := range groups {
		details = append(details, group)
	}
	return stats, details, nil
}

func addSnapshotQuota(total, value *float64, count int) *float64 {
	if count == 0 {
		return value
	}
	if total == nil || value == nil {
		return nil
	}
	*total += *value
	return total
}
