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
import { describe, expect, test } from 'vitest'

import type { QuotaDataItem } from '@/features/dashboard/types'
import type { TimeGranularity } from '@/lib/time'

import { processChartData, processUserChartData } from '../charts'
import { buildDashboardAnalytics, cacheHitRate } from '../operations'

const cases: Array<{
  granularity: TimeGranularity
  start: string
  interval: number
  labels: string[]
}> = [
  {
    granularity: 'hour',
    start: '2025-12-31T20:00:00',
    interval: 3600,
    labels: [
      '12-31 20:00',
      '12-31 21:00',
      '12-31 22:00',
      '12-31 23:00',
      '01-01 00:00',
      '01-01 01:00',
      '01-01 02:00',
      '01-01 03:00',
    ],
  },
  {
    granularity: 'day',
    start: '2025-12-27T12:00:00',
    interval: 86400,
    labels: [
      '12-27',
      '12-28',
      '12-29',
      '12-30',
      '12-31',
      '01-01',
      '01-02',
      '01-03',
    ],
  },
  {
    granularity: 'week',
    start: '2025-11-29T12:00:00',
    interval: 604800,
    labels: [
      '11-29 - 12-05',
      '12-06 - 12-12',
      '12-13 - 12-19',
      '12-20 - 12-26',
      '12-27 - 01-02',
      '01-03 - 01-09',
      '01-10 - 01-16',
      '01-17 - 01-23',
    ],
  },
]

function unorderedUsage(start: string, interval: number): QuotaDataItem[] {
  const first = new Date(start).getTime() / 1000
  const rows = Array.from({ length: 8 }, (_, i) => ({
    created_at: first + i * interval,
    model_name: 'model-a',
    username: 'alice',
    quota: (i + 1) * 500000,
    count: i + 1,
  }))
  // Same hour, or a second hourly record within the same day/week label.
  const duplicate = {
    ...rows[0],
    created_at: first + (interval === 3600 ? 0 : 3600),
    quota: 5000000,
    count: 10,
  }
  return [
    rows[7],
    rows[2],
    duplicate,
    rows[5],
    rows[0],
    rows[6],
    rows[1],
    rows[4],
    rows[3],
  ]
}

describe.each(cases)('dashboard $granularity chart chronology', (scenario) => {
  test('orders model buckets across New Year while aggregating repeated labels', () => {
    const data = unorderedUsage(scenario.start, scenario.interval)
    const original = structuredClone(data)
    const result = processChartData(data, scenario.granularity)

    for (const key of ['spec_line', 'spec_area', 'spec_model_line'] as const) {
      const values: Array<{ Time: string; rawQuota: number; Count: number }> =
        result[key].data[0].values
      expect(values.map((row) => row.Time)).toEqual(scenario.labels)
      expect(
        values.map((row) =>
          key === 'spec_model_line' ? row.Count : row.rawQuota / 500000
        )
      ).toEqual([11, 2, 3, 4, 5, 6, 7, 8])
    }
    expect(data).toEqual(original)
  })

  test('orders user buckets across New Year while aggregating repeated labels', () => {
    const data = unorderedUsage(scenario.start, scenario.interval)
    const original = structuredClone(data)
    const result = processUserChartData(data, scenario.granularity)
    const values: Array<{ Time: string; rawQuota: number }> =
      result.spec_user_trend.data[0].values

    expect(values.map((row) => row.Time)).toEqual(scenario.labels)
    expect(values.map((row) => row.rawQuota / 500000)).toEqual([
      11, 2, 3, 4, 5, 6, 7, 8,
    ])
    expect(data).toEqual(original)
  })

  test('keeps the existing seven padded model buckets in chronological order', () => {
    const data = [unorderedUsage(scenario.start, scenario.interval)[0]]
    const result = processChartData(data, scenario.granularity)

    for (const key of ['spec_line', 'spec_area', 'spec_model_line'] as const) {
      const values: Array<{ Time: string; rawQuota: number; Count: number }> =
        result[key].data[0].values
      expect(values.map((row) => row.Time)).toEqual(scenario.labels.slice(1))
      expect(
        values.map((row) =>
          key === 'spec_model_line' ? row.Count : row.rawQuota / 500000
        )
      ).toEqual([0, 0, 0, 0, 0, 0, 8])
    }
  })
})

describe('operations analytics', () => {
  test('keeps zero upstream charges and tracks cost coverage across models', () => {
    const start = new Date('2026-12-14T09:00:00')
    const hour = start.getTime() / 1000
    const rows = [
      {
        created_at: hour,
        model_name: 'one',
        count: 1,
        token_used: 100,
        input_tokens: 80,
        output_tokens: 20,
        cache_read_tokens: 40,
        cache_creation_tokens: 10,
        upstream_cost_quota: 0,
        original_quota: 80,
      },
      {
        created_at: hour + 3600,
        model_name: 'two',
        count: 1,
        token_used: 20,
        input_tokens: 15,
        output_tokens: 5,
        cache_read_tokens: 5,
        original_quota: 30,
      },
    ]
    const result = buildDashboardAnalytics(rows, 'day', {
      start,
      end: new Date((hour + 3600) * 1000),
    })
    expect(result.summary.upstream).toBe(0)
    expect(result.summary.upstreamCount).toBe(1)
    expect(result.summary.originalCount).toBe(2)
    expect(result.summary.original).toBe(110)
    expect(result.models.find((row) => row.model === 'one')?.upstream).toBe(0)
    expect(result.timeline).toHaveLength(1)
    expect(cacheHitRate(result.summary)).toBeCloseTo((100 * 45) / 95)
    expect(cacheHitRate(result.timeline[0])).toBeCloseTo((100 * 45) / 95)
    expect(cacheHitRate({ ...result.summary, read: 0 })).toBe(0)
    expect(cacheHitRate({ ...result.summary, input: undefined })).toBeNull()
    expect(cacheHitRate({ ...result.summary, input: 0 })).toBeNull()
    expect(result.timeline[0]).toMatchObject({
      tokens: 120,
      input: 95,
      output: 25,
      read: 45,
    })
  })

  test('includes failed requests in upstream costs only', () => {
    const start = new Date('2026-12-14T09:00:00')
    const result = buildDashboardAnalytics(
      [
        {
          created_at: start.getTime() / 1000,
          count: 1,
          quota: 20,
          upstream_cost_quota: 4,
          failed_upstream_cost_quota: 2.5,
        },
      ],
      'hour',
      { start, end: start }
    )
    expect(result.summary).toMatchObject({
      count: 1,
      quota: 20,
      upstream: 6.5,
      upstreamCount: 1,
    })
    expect(result.timeline[0].upstream).toBe(6.5)
    expect(result.models[0].upstream).toBe(6.5)
  })

  test('counts archived totals once and uses matching input and read samples for cache hits', () => {
    const start = new Date('2026-12-14T09:00:00')
    const hour = start.getTime() / 1000
    const result = buildDashboardAnalytics(
      [
        { created_at: hour, count: 3, token_used: 600, cache_read_tokens: 400 },
        {
          created_at: hour + 3600,
          count: 4,
          input_tokens: 100,
          output_tokens: 20,
          token_used: 120,
          cache_read_tokens: 60,
          upstream_cost_quota: 8,
          upstream_cost_count: 2,
        },
        {
          created_at: hour + 3600,
          count: 1,
          input_tokens: 200,
          output_tokens: 10,
          token_used: 210,
          cache_read_tokens: 60,
          upstream_cost_quota: 5,
        },
      ],
      'hour',
      { start, end: new Date((hour + 3600) * 1000) }
    )
    expect(result.summary).toMatchObject({
      count: 8,
      tokens: 930,
      read: 520,
      inputCount: 5,
      upstream: 13,
      upstreamCount: 3,
    })
    expect(result.models[0].upstream).toBe(13)
    expect(cacheHitRate(result.summary)).toBe(40)
    expect(cacheHitRate(result.timeline[0])).toBeNull()
    expect(cacheHitRate(result.timeline[1])).toBe(40)
  })

  test('aggregates all models while preserving the selected range and idle hours across New Year', () => {
    const range = {
      start: new Date('2025-12-31T23:30:00'),
      end: new Date('2026-01-01T02:30:00'),
    }
    const first = new Date('2025-12-31T23:00:00').getTime() / 1000
    const data: QuotaDataItem[] = [
      {
        created_at: first + 10800,
        model_name: 'b',
        quota: 20,
        count: 1,
        token_used: 40,
        billing_source: 'subscription',
      },
      {
        created_at: first,
        model_name: 'a',
        quota: 10,
        count: 2,
        token_used: 30,
        billing_source: 'wallet',
      },
      {
        created_at: first,
        model_name: 'b',
        quota: 30,
        count: 3,
        token_used: 50,
        billing_source: 'wallet',
      },
    ]
    const analytics = buildDashboardAnalytics(data, 'hour', range)
    expect(analytics.summary).toEqual({
      quota: 60,
      walletQuota: 40,
      subscriptionQuota: 20,
      count: 6,
      tokens: 120,
    })
    expect(analytics.unknownQuota).toBe(0)
    expect(analytics.models.find((model) => model.model === 'b')).toEqual({
      model: 'b',
      quota: 50,
      walletQuota: 30,
      subscriptionQuota: 20,
      count: 4,
      tokens: 90,
    })
    expect(analytics.timeline.map((point) => point.timestamp)).toEqual([
      first,
      first + 3600,
      first + 7200,
      first + 10800,
    ])
    expect(analytics.timeline.map((point) => point.quota)).toEqual([
      40, 0, 0, 20,
    ])
  })

  test('keeps empty usage empty without inventing model statistics', () => {
    const result = buildDashboardAnalytics([], 'day', {
      start: new Date('2026-10-10T00:00:00'),
      end: new Date('2026-10-11T00:00:00'),
    })
    expect(result.models).toEqual([])
    expect(result.unknownQuota).toBe(0)
    expect(result.summary).toEqual({
      quota: 0,
      walletQuota: 0,
      subscriptionQuota: 0,
      count: 0,
      tokens: 0,
    })
    expect(result.timeline.map((point) => point.quota)).toEqual([0, 0])
  })

  test('keeps historical usage without a billing source unclassified', () => {
    const result = buildDashboardAnalytics(
      [{ created_at: 1791590400, quota: 75 }],
      'day',
      {
        start: new Date('2026-10-10T00:00:00'),
        end: new Date('2026-10-11T00:00:00'),
      }
    )
    expect(result.summary.quota).toBe(75)
    expect(result.summary.walletQuota).toBe(0)
    expect(result.summary.subscriptionQuota).toBe(0)
    expect(result.unknownQuota).toBe(75)
  })
})
