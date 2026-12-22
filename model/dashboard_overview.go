package model

import (
	"context"
	"errors"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/samber/hot"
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
	Input              int64    `json:"input_tokens"`
	Output             int64    `json:"output_tokens"`
	InputCount         int      `json:"input_count"`
	InputCacheRead     *int64   `json:"input_cache_read_tokens,omitempty"`
	Upstream           *float64 `json:"upstream_cost_quota,omitempty"`
	FailedUpstreamCost float64  `json:"failed_upstream_cost_quota,omitempty"`
	Original           *float64 `json:"original_quota,omitempty"`
	UpstreamCount      int      `json:"upstream_cost_count,omitempty"`
	OriginalCount      int      `json:"original_count,omitempty"`
}

type dashboardBucket struct {
	hour          int64
	model, source string
}

type dashboardLogMetadata struct {
	usageLogOther
	Admin struct {
		FailedUsage *struct {
			Input  int `json:"input_tokens"`
			Output int `json:"output_tokens"`
		} `json:"failed_usage"`
		Billing struct {
			Upstream *float64 `json:"upstream_cost_quota"`
			Original *float64 `json:"original_quota"`
		} `json:"billing_detail"`
		Timing operationResponseTiming `json:"timing"`
	} `json:"admin_info"`
}

type dashboardHour struct {
	db           *gorm.DB
	Hour, LastID int64
	Requests     int
}

var dashboardHistory = hot.NewHotCache[dashboardHour, []DashboardUsage](hot.LRU, 1024).WithTTL(15 * time.Minute).Build()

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
	logs = logs.Where("created_at BETWEEN ? AND ?", quotaDataBucketStart(start), end)
	groups, err := dashboardLogUsage(logs, admin, stats)
	if err != nil {
		return nil, nil, err
	}
	if admin {
		err = forEachFailedChatCost(ctx, quotaDataBucketStart(start), end, func(log Log, source string, cost float64) {
			key := dashboardBucket{quotaDataBucketStart(log.CreatedAt), log.ModelName, source}
			if groups[key] == nil {
				groups[key] = &DashboardUsage{QuotaData: QuotaData{ModelName: key.model, CreatedAt: key.hour, BillingSource: key.source}}
			}
			groups[key].FailedUpstreamCost += cost
		})
		if err != nil {
			return nil, nil, err
		}
	}
	return stats, mergeDashboardHistory(groups, dates), nil
}

func forEachFailedChatCost(ctx context.Context, start, end int64, visit func(Log, string, float64)) error {
	rows, err := LOG_DB.WithContext(ctx).Model(&Log{}).
		Where("type = ? AND created_at BETWEEN ? AND ? AND other LIKE ?", LogTypeError, start, end, `%"failed_usage"%`).
		Select("created_at, COALESCE(channel_id, 0), COALESCE(model_name, ''), other").Rows()
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var log Log
		if err := rows.Scan(&log.CreatedAt, &log.ChannelId, &log.ModelName, &log.Other); err != nil {
			return err
		}
		var meta dashboardLogMetadata
		if common.UnmarshalJsonStr(log.Other, &meta) != nil {
			continue
		}
		usage, cost := meta.Admin.FailedUsage, meta.Admin.Billing.Upstream
		if usage == nil || (usage.Input <= 0 && usage.Output <= 0) || cost == nil || *cost < 0 {
			continue
		}
		visit(log, meta.BillingSource, *cost)
	}
	return rows.Err()
}

func dashboardLogUsage(logs *gorm.DB, admin bool, stats *DashboardOverview) (map[dashboardBucket]*DashboardUsage, error) {
	groups := make(map[dashboardBucket]*DashboardUsage)
	var pending []dashboardHour
	if admin {
		// Recheck append-only log counts and IDs before reusing older hours. Always read the latency sample live.
		expr := logAnalysisBucketExpr(3600)
		var hours []dashboardHour
		if err := logs.Session(&gorm.Session{}).Select(expr + " AS hour, COUNT(*) AS requests, MAX(id) AS last_id").
			Group(expr).Order(expr + " DESC").Scan(&hours).Error; err != nil {
			return nil, err
		}
		var cached []int64
		var recent int
		for _, key := range hours {
			if recent < operationSampleLimit {
				recent += key.Requests
				continue
			}
			key.db = LOG_DB
			items, ok := dashboardHistory.MustGet(key)
			if !ok {
				pending = append(pending, key)
				continue
			}
			cached = append(cached, key.Hour)
			for _, item := range items {
				groups[dashboardBucket{item.CreatedAt, item.ModelName, item.BillingSource}] = &item
			}
		}
		if len(cached) > 0 {
			logs = logs.Where(expr+" NOT IN ?", cached)
			stats.Truncated = true
		}
	}
	rows, err := logs.Select("created_at, COALESCE(model_name, ''), COALESCE(quota, 0), COALESCE(prompt_tokens, 0), COALESCE(completion_tokens, 0), COALESCE(use_time, 0), COALESCE(other, '')").
		Order("created_at DESC, id DESC").Rows()
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var duration float64
	var timed int
	for rows.Next() {
		var log Log
		if err := rows.Scan(&log.CreatedAt, &log.ModelName, &log.Quota, &log.PromptTokens, &log.CompletionTokens, &log.UseTime, &log.Other); err != nil {
			return nil, err
		}
		var meta dashboardLogMetadata
		if log.Other != "" && common.UnmarshalJsonStr(log.Other, &meta) != nil {
			meta.Admin.Billing.Upstream, meta.Admin.Billing.Original = nil, nil
		}
		if stats.Samples < operationSampleLimit {
			stats.Samples++
			if ms := meta.Admin.Timing.durationMS(log.UseTime); ms > 0 {
				duration += ms
				timed++
			}
		} else {
			stats.Truncated = true
		}
		metrics := consumeLogMetrics(&log, meta.usageLogOther)
		key := dashboardBucket{quotaDataBucketStart(log.CreatedAt), log.ModelName, metrics.BillingSource}
		item := groups[key]
		if item == nil {
			item = &DashboardUsage{QuotaData: QuotaData{ModelName: key.model, CreatedAt: key.hour, BillingSource: key.source}}
			groups[key] = item
		}
		if admin {
			item.Upstream = addSnapshotQuota(item.Upstream, meta.Admin.Billing.Upstream, &item.UpstreamCount)
			item.Original = addSnapshotQuota(item.Original, meta.Admin.Billing.Original, &item.OriginalCount)
		}
		item.Count++
		item.InputCount++
		item.Quota += log.Quota
		item.Input += metrics.InputTokens
		item.Output += metrics.OutputTokens
		item.TokenUsed += int(metrics.TotalTokens)
		item.CacheReadTokens += metrics.CacheReadTokens
		item.CacheCreationTokens += metrics.CacheWriteTokens
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if timed > 0 {
		average := duration / float64(timed)
		stats.AverageMS = &average
	}
	if len(pending) > 0 {
		byHour := make(map[int64][]DashboardUsage)
		for key, item := range groups {
			byHour[key.hour] = append(byHour[key.hour], *item)
		}
		for _, key := range pending {
			items := byHour[key.Hour]
			var count int
			for i := range items {
				count += items[i].Count
			}
			if count == key.Requests {
				dashboardHistory.Set(key, items)
			}
		}
	}
	return groups, nil
}

func mergeDashboardHistory(groups map[dashboardBucket]*DashboardUsage, dates []*QuotaData) []*DashboardUsage {
	retained := make(map[dashboardBucket]QuotaData, len(dates))
	for _, date := range dates {
		key := dashboardBucket{date.CreatedAt, date.ModelName, date.BillingSource}
		retained[key] = *date
	}
	// Older exports combined wallet and subscription requests under an empty source.
	for key, item := range groups {
		if key.source == "" {
			continue
		}
		legacy := dashboardBucket{hour: key.hour, model: key.model}
		date, ok := retained[legacy]
		if !ok || item.Count <= retained[key].Count {
			continue
		}
		matched := retained[key]
		date.Count -= item.Count - matched.Count
		date.Quota = max(0, date.Quota-(item.Quota-matched.Quota))
		date.TokenUsed = max(0, date.TokenUsed-(item.TokenUsed-matched.TokenUsed))
		date.CacheReadTokens = max(0, date.CacheReadTokens-(item.CacheReadTokens-matched.CacheReadTokens))
		date.CacheCreationTokens = max(0, date.CacheCreationTokens-(item.CacheCreationTokens-matched.CacheCreationTokens))
		retained[legacy] = date
	}
	for key, date := range retained {
		if date.Count <= 0 {
			continue
		}
		group := groups[key]
		if group == nil {
			groups[key] = &DashboardUsage{QuotaData: date}
		} else if group.Count < date.Count {
			group.InputCacheRead = common.GetPointer(group.CacheReadTokens)
			group.QuotaData = date
		}
	}
	details := make([]*DashboardUsage, 0, len(groups))
	for _, group := range groups {
		details = append(details, group)
	}
	return details
}

func addSnapshotQuota(total, value *float64, count *int) *float64 {
	if value == nil {
		return total
	}
	*count++
	if total == nil {
		return value
	}
	*total += *value
	return total
}
