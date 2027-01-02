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
import { describe, expect, onTestFinished, test, vi } from 'vitest'

import type { QuotaDataItem } from '@/features/dashboard/types'
import { toIntlLocale } from '@/i18n/languages'
import type { TimeGranularity } from '@/lib/time'

import {
  aggregateUsage,
  cacheRateTrend,
  processChartData,
  processUserChartData,
} from '../charts'
import { buildDashboardAnalytics, cacheHitRate } from '../operations'
import { cacheRate, formatCacheRate } from '../stats'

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

describe('dashboard usage totals', () => {
  const start = new Date('2026-01-01T12:00:00').getTime() / 1000
  const day = 86400
  const rows = [
    {
      created_at: start,
      username: 'a',
      model_name: 'a',
      quota: 100,
      count: 2,
      token_used: 30,
      cache_read_tokens: 10,
    },
    {
      created_at: start + day,
      username: 'b',
      model_name: 'b',
      quota: 200,
      count: 1,
      token_used: 50,
      cache_creation_tokens: 80,
    },
    {
      created_at: start + 9 * day,
      username: 'a',
      model_name: 'a',
      quota: 30,
      count: 3,
      token_used: 40,
      cache_read_tokens: 5,
    },
  ]

  test('keeps distant active days and fills gaps without discarding the first day', () => {
    const charts = processChartData(rows, 'day')
    const values: { Time: string; rawQuota: number }[] =
      charts.spec_line.data[0].values
    expect(values.reduce((sum, item) => sum + item.rawQuota, 0)).toBe(330)
    expect(new Set(values.map((item) => item.Time)).size).toBe(10)
    expect(
      values
        .filter((item) => item.Time === '01-05')
        .every((item) => item.rawQuota === 0)
    ).toBe(true)
  })

  test('groups adjacent days into non-overlapping weeks in both views', () => {
    const models = processChartData(rows, 'week')
    const users = processUserChartData(rows, 'week')
    for (const spec of [models.spec_line, users.spec_user_trend]) {
      const values: { Time: string; rawQuota: number }[] = spec.data[0].values
      const active = values.filter((item) => item.rawQuota > 0)
      expect([...new Set(active.map((item) => item.Time))]).toEqual([
        '01-01 - 01-07',
        '01-08 - 01-14',
      ])
    }
  })

  test('uses the requested range for leading and trailing empty hours', () => {
    const range = { start_timestamp: start - 3600, end_timestamp: start + 4000 }
    const charts = processChartData([rows[0]], 'hour', undefined, undefined, {
      range,
    })
    expect(
      charts.spec_model_line.data[0].values.map(
        (v: { Count: number }) => v.Count
      )
    ).toEqual([0, 2, 0])
  })

  test('ranks users by the selected metric and separates the all-user total from the top subset', () => {
    const charts = processUserChartData(rows, 'day', undefined, 1, {
      metric: 'tokens',
    })
    expect(charts.total).toBe(120)
    expect(charts.subtotal).toBe(70)
    expect(charts.spec_user_rank.data[0].values).toMatchObject([
      { User: 'a', value: 70 },
    ])
  })

  test('rankings shorten large usage counts but tooltips retain the exact values', () => {
    const options = { metric: 'tokens', locale: toIntlLocale('zhCN') } as const
    const models = processChartData(rows, 'day', undefined, undefined, options)
    const users = processUserChartData(rows, 'day', undefined, 2, options)
    for (const spec of [models.spec_rank_bar, users.spec_user_rank]) {
      expect(spec.label.formatMethod('9999')).toBe('9,999')
      expect(spec.label.formatMethod('10000')).toBe('1万')
      expect(spec.label.formatMethod('5109108')).toBe('510.9万')
      expect(spec.label.formatMethod('100000000')).toBe('1亿')
      expect(
        spec.tooltip.mark.content[0].value({ [spec.xField]: 5109108 })
      ).toBe('5,109,108')
    }
  })

  test('switches model trend, share and ranking together without adding cache tokens into total tokens', () => {
    const charts = processChartData(rows, 'day', undefined, undefined, {
      metric: 'cacheRead',
    })
    expect(charts.spec_pie.data[0].values).toEqual([{ type: 'a', value: 15 }])
    expect(charts.spec_rank_bar.data[0].values).toMatchObject([
      { Model: 'a', Count: 15 },
    ])
    expect(
      charts.spec_model_line.data[0].values.reduce(
        (sum: number, item: { Count: number }) => sum + item.Count,
        0
      )
    ).toBe(15)
    expect(charts.totals).toEqual({
      quota: 330,
      requests: 6,
      tokens: 120,
      cacheRead: 15,
      cacheWrite: 80,
      inputTokens: 0,
      rateReadTokens: 0,
    })
  })
})

test('daily and weekly buckets use local calendar days across a skipped midnight', () => {
  vi.stubEnv('TZ', 'America/Santiago')
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  expect(new Date(2026, 8, 6).getHours()).toBe(1)
  const day = (date: number) => new Date(2026, 8, date).getTime() / 1000
  const rows = [7, 12, 13].map((date) => ({
    created_at: day(date),
    model_name: 'a',
    count: 1,
  }))
  const daily = aggregateUsage(
    rows.slice(0, 1),
    'model_name',
    'day',
    'requests',
    (key) => key,
    {
      start_timestamp: day(5),
      end_timestamp: day(8),
    }
  )
  expect(daily.timeline.map((point) => point.label)).toEqual([
    '09-05',
    '09-06',
    '09-07',
    '09-08',
  ])
  const weekly = aggregateUsage(
    rows,
    'model_name',
    'week',
    'requests',
    (key) => key,
    {
      start_timestamp: day(6),
      end_timestamp: day(20),
    }
  )
  expect(
    weekly.timeline.map(({ bucket }) => bucket.get('a')?.requests ?? 0)
  ).toEqual([2, 1, 0])
})

test('hourly cache rates sum matched input and reads, leaving gaps for legacy or invalid samples', () => {
  const rows = [
    {
      created_at: 3600,
      model_name: 'a',
      input_tokens: 100,
      cache_rate_read_tokens: 90,
      cache_read_tokens: 180,
    },
    {
      created_at: 3600,
      model_name: 'b',
      input_tokens: 900,
      cache_rate_read_tokens: 10,
    },
    {
      created_at: 7200,
      model_name: 'b',
      cache_read_tokens: 120,
      token_used: 300,
    },
    {
      created_at: 10800,
      model_name: 'a',
      input_tokens: 1000,
      cache_rate_read_tokens: 0,
    },
    {
      created_at: 14400,
      model_name: 'b',
      input_tokens: 1,
      cache_rate_read_tokens: 7,
    },
  ]
  const result = aggregateUsage(
    rows,
    'model_name',
    'hour',
    'cacheRate',
    (k) => k,
    { start_timestamp: 3600, end_timestamp: 14400 }
  )
  expect(cacheRate(result.totals)).toBe(5)
  expect(
    cacheRateTrend(result.timeline, '').map((point) => point.rate)
  ).toEqual([10, null, 0, null])
  expect(
    cacheRateTrend(result.timeline, 'a').map((point) => point.rate)
  ).toEqual([90, null, 0, null])
})

test.each(['zhCN', 'zhTW', 'en', 'fr', 'ru', 'ja', 'vi', 'invalid!'])(
  'cache rate formatting distinguishes small values, zero and missing input for %s',
  (code) => {
    const locale = toIntlLocale(code)
    const decimal = new Intl.NumberFormat(locale)
    expect(formatCacheRate(null, locale)).toBe('—')
    expect(formatCacheRate(0, locale)).toBe('0%')
    expect(formatCacheRate(0.001, locale)).toBe(`<${decimal.format(0.01)}%`)
    expect(formatCacheRate(99.999, locale)).toBe(`>${decimal.format(99.99)}%`)
    expect(formatCacheRate(33.33333, locale)).toBe(`${decimal.format(33.33)}%`)
  }
)

test('last weekly label ends on the selected day even when a week is incomplete', () => {
  const start = new Date('2026-01-01T12:00:00').getTime() / 1000
  const range = { start_timestamp: start, end_timestamp: start + 9 * 86400 }
  const charts = processUserChartData(
    [{ created_at: start, username: 'a', quota: 10 }],
    'week',
    undefined,
    5,
    { range }
  )
  expect(
    charts.spec_user_trend.data[0].values.map(
      (point: { Time: string }) => point.Time
    )
  ).toEqual(['01-01 - 01-07', '01-08 - 01-10'])
})

test('the Other series preserves the tail without absorbing real models named Other', () => {
  const rows = [
    'Other',
    'Other models',
    'c',
    'd',
    'e',
    'f',
    'g',
    'h',
    'i',
    'j',
    'k',
    'l',
  ].map((model_name, i) => ({
    created_at: 3600,
    model_name,
    count: 12 - i,
    quota: 12 - i,
  }))
  const charts = processChartData(rows, 'hour', undefined, undefined, {
    range: { start_timestamp: 3600, end_timestamp: 3700 },
  })
  const pie: { type: string; value: number }[] = charts.spec_pie.data[0].values
  expect(charts.rows).toHaveLength(12)
  expect(new Set(pie.map((item) => item.type)).size).toBe(pie.length)
  expect(pie.reduce((sum, row) => sum + row.value, 0)).toBe(78)
  expect(
    charts.spec_model_line.data[0].values.reduce(
      (sum: number, row: { Count: number }) => sum + row.Count,
      0
    )
  ).toBe(78)
})

test('cache reads with negative or missing historical counters never reduce newer totals', () => {
  const charts = processChartData(
    [
      { model_name: 'a', created_at: 3600, cache_read_tokens: -20 },
      { model_name: 'a', created_at: 7200, cache_read_tokens: 10 },
      { model_name: 'a', created_at: 10800 },
    ],
    'hour',
    undefined,
    undefined,
    { metric: 'cacheRead' }
  )
  expect(charts.totals.cacheRead).toBe(10)
  expect(charts.totals.cacheWrite).toBe(0)
})

test('the share tooltip identifies the model, exact value and percentage without relying on a slice label', () => {
  const result = processChartData(
    [
      { created_at: 3600, model_name: 'smaller', count: 1 },
      { created_at: 3600, model_name: 'larger', count: 7 },
    ],
    'hour',
    undefined,
    undefined,
    { locale: 'en' }
  )
  const pie = result.spec_pie
  const slice = pie.data[0].values[1]
  expect(pie.tooltip.mark.content[0].key(slice)).toBe('smaller')
  expect(pie.tooltip.mark.content[0].value(slice)).toBe('1 · 12.5%')
})
