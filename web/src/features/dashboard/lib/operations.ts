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

For commercial licensing, please contact support@quantumnous.com
*/
import dayjs from '@/lib/dayjs'
import type { TimeGranularity } from '@/lib/time'

import type {
  DashboardAnalytics,
  DashboardMetricStats,
  DashboardModelStats,
  DashboardTimeStats,
  QuotaDataItem,
} from '../types'

export function cacheHitRate(stats: DashboardMetricStats) {
  const { input, inputCount, count } = stats
  const read =
    inputCount != null && inputCount < count ? stats.inputRead : stats.read
  if (!input || read == null || read < 0 || read > input) return null
  return (100 * read) / input
}

export function buildDashboardAnalytics(
  data: QuotaDataItem[],
  granularity: TimeGranularity,
  range: { start: Date; end: Date }
): DashboardAnalytics {
  const summary: DashboardMetricStats = {
    quota: 0,
    walletQuota: 0,
    subscriptionQuota: 0,
    count: 0,
    tokens: 0,
  }
  const models = new Map<string, DashboardModelStats>()
  const timeline = new Map<number, DashboardTimeStats>()
  let unknownQuota = 0
  const start = dayjs(range.start).startOf(granularity)
  const end = dayjs(range.end).startOf(granularity)
  // Very long custom ranges keep their existing buckets rather than expanding
  // an arbitrarily large hourly timeline in the browser.
  if (end.diff(start, granularity) <= 1000) {
    for (
      let bucket = start;
      bucket.valueOf() <= end.valueOf();
      bucket = bucket.add(1, granularity)
    ) {
      const timestamp = bucket.unix()
      timeline.set(timestamp, {
        timestamp,
        quota: 0,
        walletQuota: 0,
        subscriptionQuota: 0,
        count: 0,
        tokens: 0,
      })
    }
  }
  for (const item of data) {
    const model = item.model_name ?? ''
    const isSubscription = item.billing_source === 'subscription'
    const metrics = {
      quota: Number(item.quota) || 0,
      count: Number(item.count) || 0,
      tokens: Number(item.token_used) || 0,
    }
    const modelStats = models.get(model) ?? {
      model,
      quota: 0,
      walletQuota: 0,
      subscriptionQuota: 0,
      count: 0,
      tokens: 0,
    }
    const timestamp = dayjs(item.created_at * 1000)
      .startOf(granularity)
      .unix()
    const bucket = timeline.get(timestamp) ?? {
      timestamp,
      quota: 0,
      walletQuota: 0,
      subscriptionQuota: 0,
      count: 0,
      tokens: 0,
    }
    for (const target of [summary, modelStats, bucket]) {
      if (
        item.input_count !== 0 &&
        item.input_tokens != null &&
        item.output_tokens != null
      ) {
        target.input = (target.input ?? 0) + item.input_tokens
        target.output = (target.output ?? 0) + item.output_tokens
        target.inputCount =
          (target.inputCount ?? 0) + (item.input_count ?? metrics.count)
        target.inputRead =
          (target.inputRead ?? 0) +
          (item.input_cache_read_tokens ?? item.cache_read_tokens ?? 0)
      }
      if (
        item.cache_read_tokens != null ||
        item.cache_creation_tokens != null
      ) {
        target.read = (target.read ?? 0) + (item.cache_read_tokens ?? 0)
        target.write = (target.write ?? 0) + (item.cache_creation_tokens ?? 0)
      }
      if (item.upstream_cost_quota != null) {
        target.upstream = (target.upstream ?? 0) + item.upstream_cost_quota
        target.upstreamCount =
          (target.upstreamCount ?? 0) +
          (item.upstream_cost_count ?? metrics.count)
      }
      if (item.failed_upstream_cost_quota != null) {
        target.upstream =
          (target.upstream ?? 0) + item.failed_upstream_cost_quota
      }
      if (item.original_quota != null) {
        target.original = (target.original ?? 0) + item.original_quota
        target.originalCount =
          (target.originalCount ?? 0) + (item.original_count ?? metrics.count)
      }
      target.quota += metrics.quota
      target.count += metrics.count
      target.tokens += metrics.tokens
    }
    if (isSubscription) {
      summary.subscriptionQuota += metrics.quota
      modelStats.subscriptionQuota += metrics.quota
      bucket.subscriptionQuota += metrics.quota
    } else if (item.billing_source === 'wallet') {
      summary.walletQuota += metrics.quota
      modelStats.walletQuota += metrics.quota
      bucket.walletQuota += metrics.quota
    } else {
      unknownQuota += metrics.quota
    }
    models.set(model, modelStats)
    timeline.set(timestamp, bucket)
  }
  return {
    summary,
    unknownQuota,
    models: [...models.values()],
    timeline: [...timeline.values()].sort((a, b) => a.timestamp - b.timestamp),
  }
}
