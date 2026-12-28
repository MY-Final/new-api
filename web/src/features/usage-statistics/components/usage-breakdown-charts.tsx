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
import { lazy, Suspense, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Skeleton } from '@/components/ui/skeleton'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatCompactNumber, formatNumber, formatQuota } from '@/lib/format'
import { useChartTheme } from '@/lib/use-chart-theme'
import { cn } from '@/lib/utils'
import { VCHART_OPTION } from '@/lib/vchart'

import { buildDailyTimeline, type UsageDateRange } from '../lib/usage-range'
import type { UserUsageDaily } from '../types'

const LazyVChart = lazy(() =>
  import('@visactor/react-vchart').then((module) => ({
    default: module.VChart,
  }))
)

export type DailyBarMetric = 'cost' | 'tokens' | 'requests'

function formatShortDay(day: string): string {
  const parts = day.split('-')
  if (parts.length === 3) {
    return `${parts[1]}/${parts[2]}`
  }
  return day
}

function getDailyMetricValue(
  item: Pick<UserUsageDaily, 'user_cost' | 'total_tokens' | 'request_count'>,
  metric: DailyBarMetric
): number {
  if (metric === 'cost') return item.user_cost
  if (metric === 'tokens') return item.total_tokens
  return item.request_count
}

function formatMetricAmount(
  value: number,
  metric: DailyBarMetric,
  locale: string | undefined,
  compact = false
): string {
  if (metric === 'cost') return formatQuota(value)
  if (compact) return formatCompactNumber(value, locale)
  return formatNumber(value, locale)
}

interface UsageDailyBarChartProps {
  data: Pick<
    UserUsageDaily,
    'day' | 'user_cost' | 'total_tokens' | 'request_count'
  >[]
  metric: DailyBarMetric
  title?: string
  color?: string
  range?: UsageDateRange
  heightClassName?: string
  /** Render bare chart without outer card header chrome (used inside Profile summary). */
  embedded?: boolean
}

export function UsageDailyBarChart(props: UsageDailyBarChartProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { resolvedTheme, themeReady } = useChartTheme()
  const barColor = props.color ?? '#2563eb'

  const chartData = useMemo(() => {
    const valueByDay = new Map<string, number>()
    for (const item of props.data) {
      valueByDay.set(item.day, getDailyMetricValue(item, props.metric))
    }
    const timeline = props.range
      ? buildDailyTimeline(props.range)
      : props.data.map((item) => item.day)
    return timeline.map((day) => ({
      day,
      label: formatShortDay(day),
      value: valueByDay.get(day) ?? 0,
    }))
  }, [props.data, props.metric, props.range])

  const periodTotal = useMemo(
    () => chartData.reduce((sum, item) => sum + item.value, 0),
    [chartData]
  )

  const tooltipLabel = useMemo(() => {
    if (props.title) return props.title
    if (props.metric === 'cost') return t('Spend')
    if (props.metric === 'tokens') return t('Tokens')
    return t('Requests')
  }, [props.metric, props.title, t])

  const spec = useMemo(() => {
    if (chartData.length === 0) return null
    return {
      type: 'bar' as const,
      data: [{ id: `daily-${props.metric}`, values: chartData }],
      xField: 'label',
      yField: 'value',
      color: [barColor],
      bar: {
        style: {
          cornerRadius: [4, 4, 0, 0],
        },
      },
      barMaxWidth: 28,
      legends: { visible: false },
      tooltip: {
        trigger: 'hover',
        activeType: 'mark',
        dimension: { visible: false },
        mark: {
          title: { value: (datum: { day: string }) => datum.day },
          content: [
            {
              key: tooltipLabel,
              value: (datum: { value: number }) =>
                formatMetricAmount(datum.value, props.metric, locale, false),
            },
          ],
        },
      },
      axes: [
        {
          orient: 'bottom' as const,
          label: { style: { fontSize: 10 } },
          tick: { visible: false },
        },
        {
          orient: 'left' as const,
          label: {
            style: { fontSize: 10 },
            formatMethod: (value: number | string) => {
              const num = Number(value)
              if (props.metric === 'cost') {
                return formatQuotaWithCurrency(num, {
                  digitsSmall: 6,
                  minimumNonZero: 1e-6,
                  locale,
                })
              }
              if (props.metric === 'requests' && !Number.isInteger(num)) {
                return ''
              }
              return formatCompactNumber(num, locale)
            },
          },
          grid: { visible: true },
        },
      ],
      padding: { top: 8, right: 8, bottom: 4, left: 4 },
      theme: resolvedTheme === 'dark' ? 'dark' : 'light',
      background: 'transparent',
    }
  }, [barColor, chartData, locale, props.metric, resolvedTheme, tooltipLabel])

  let body: ReactNode
  if (chartData.length === 0) {
    body = (
      <div className='text-muted-foreground flex h-full items-center justify-center text-xs'>
        {t('No historical data')}
      </div>
    )
  } else if (!themeReady || !spec) {
    body = <Skeleton className='h-full w-full' />
  } else {
    body = (
      <Suspense fallback={<Skeleton className='h-full w-full' />}>
        <LazyVChart spec={spec} option={VCHART_OPTION} />
      </Suspense>
    )
  }

  if (props.embedded) {
    return (
      <div className={cn('h-44 w-full', props.heightClassName)}>{body}</div>
    )
  }

  return (
    <section className='bg-card overflow-hidden rounded-xl border shadow-xs'>
      <div className='flex items-center justify-between gap-2 border-b px-4 py-2.5'>
        <div className='flex min-w-0 items-center gap-2 text-sm font-medium'>
          <span
            className='size-2 shrink-0 rounded-full'
            style={{ backgroundColor: barColor }}
            aria-hidden='true'
          />
          <span className='truncate'>{tooltipLabel}</span>
        </div>
        {chartData.length > 0 && (
          <span className='text-muted-foreground shrink-0 font-mono text-xs font-semibold tabular-nums'>
            {formatMetricAmount(periodTotal, props.metric, locale, false)}
          </span>
        )}
      </div>
      <div className={cn('h-52 p-2 sm:h-60 sm:p-2.5', props.heightClassName)}>
        {body}
      </div>
    </section>
  )
}

interface StackedChartProps {
  data: UserUsageDaily[]
  range?: UsageDateRange
  heightClassName?: string
}

interface StackedSeriesDatum {
  day: string
  label: string
  series: string
  value: number
}

function StackedTokenBarCard(props: {
  title: string
  values: StackedSeriesDatum[]
  colors: string[]
  legendItems: { label: string; color: string }[]
  summaryText: string
  heightClassName?: string
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { resolvedTheme, themeReady } = useChartTheme()

  const spec = useMemo(() => {
    if (props.values.length === 0) return null
    return {
      type: 'bar' as const,
      data: [{ id: 'stacked-tokens', values: props.values }],
      xField: 'label',
      yField: 'value',
      seriesField: 'series',
      stack: true,
      color: props.colors,
      barMaxWidth: 26,
      legends: { visible: false },
      tooltip: {
        trigger: 'hover',
        dimension: {
          title: {
            value: (datum: { day?: string; label?: string }) =>
              datum.day ?? datum.label ?? '',
          },
          content: [
            {
              key: (datum: { series: string }) => datum.series,
              value: (datum: { value: number }) =>
                formatNumber(datum.value, locale),
            },
          ],
        },
      },
      axes: [
        {
          orient: 'bottom' as const,
          label: { style: { fontSize: 10 } },
          tick: { visible: false },
        },
        {
          orient: 'left' as const,
          label: {
            style: { fontSize: 10 },
            formatMethod: (value: number | string) =>
              formatCompactNumber(Number(value), locale),
          },
          grid: { visible: true },
        },
      ],
      padding: { top: 8, right: 8, bottom: 4, left: 4 },
      theme: resolvedTheme === 'dark' ? 'dark' : 'light',
      background: 'transparent',
    }
  }, [locale, props.colors, props.values, resolvedTheme])

  let body: ReactNode
  if (props.values.length === 0) {
    body = (
      <div className='text-muted-foreground flex h-full items-center justify-center text-sm'>
        {t('No usage data')}
      </div>
    )
  } else if (!themeReady || !spec) {
    body = <Skeleton className='h-full w-full' />
  } else {
    body = (
      <Suspense fallback={<Skeleton className='h-full w-full' />}>
        <LazyVChart spec={spec} option={VCHART_OPTION} />
      </Suspense>
    )
  }

  return (
    <section className='bg-card overflow-hidden rounded-xl border shadow-xs'>
      <div className='flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5'>
        <span className='truncate text-sm font-medium'>{props.title}</span>
        <span className='text-muted-foreground shrink-0 font-mono text-xs font-semibold tabular-nums'>
          {props.summaryText}
        </span>
      </div>
      <div className={cn('h-52 p-2 sm:h-60 sm:p-2.5', props.heightClassName)}>
        {body}
      </div>
      <div className='flex flex-wrap items-center gap-4 border-t px-4 py-2 text-xs'>
        {props.legendItems.map((item) => (
          <span
            key={item.label}
            className='text-muted-foreground inline-flex items-center gap-1.5'
          >
            <span
              className='size-2 rounded-full'
              style={{ backgroundColor: item.color }}
              aria-hidden='true'
            />
            {item.label}
          </span>
        ))}
      </div>
    </section>
  )
}

/**
 * Stacked daily token composition chart: Prompt (input), Completion (output),
 * and Reasoning tokens.
 */
export function TokenBreakdownStackedChart(props: StackedChartProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const promptLabel = t('Prompt')
  const completionLabel = t('Completion')
  const reasoningLabel = t('Reasoning')

  const { values, totalTokens } = useMemo(() => {
    const byDay = new Map<string, UserUsageDaily>()
    for (const item of props.data) {
      byDay.set(item.day, item)
    }
    const timeline = props.range
      ? buildDailyTimeline(props.range)
      : props.data.map((item) => item.day)
    const rows: StackedSeriesDatum[] = []
    let sum = 0
    for (const day of timeline) {
      const item = byDay.get(day)
      const label = formatShortDay(day)
      const prompt = item?.input_tokens ?? 0
      const reasoning = item?.reasoning_tokens ?? 0
      const completion = Math.max(0, (item?.output_tokens ?? 0) - reasoning)
      sum += item?.total_tokens ?? 0
      rows.push(
        { day, label, series: promptLabel, value: prompt },
        { day, label, series: completionLabel, value: completion },
        { day, label, series: reasoningLabel, value: reasoning }
      )
    }
    return { values: rows, totalTokens: sum }
  }, [completionLabel, promptLabel, props.data, props.range, reasoningLabel])

  const colors = ['#2563eb', '#8b5cf6', '#f43f5e']
  const legendItems = [
    { label: promptLabel, color: colors[0] },
    { label: completionLabel, color: colors[1] },
    { label: reasoningLabel, color: colors[2] },
  ]

  return (
    <StackedTokenBarCard
      title={t('Token Breakdown')}
      values={values}
      colors={colors}
      legendItems={legendItems}
      summaryText={formatCompactNumber(totalTokens, locale)}
      heightClassName={props.heightClassName}
    />
  )
}

/**
 * Stacked daily prompt caching chart: Uncached input vs Cached read tokens.
 */
export function PromptCachingStackedChart(props: StackedChartProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const uncachedLabel = t('Uncached')
  const cachedLabel = t('Cached')

  const { values, totalCached } = useMemo(() => {
    const byDay = new Map<string, UserUsageDaily>()
    for (const item of props.data) {
      byDay.set(item.day, item)
    }
    const timeline = props.range
      ? buildDailyTimeline(props.range)
      : props.data.map((item) => item.day)
    const rows: StackedSeriesDatum[] = []
    let cachedSum = 0
    for (const day of timeline) {
      const item = byDay.get(day)
      const label = formatShortDay(day)
      const cached = item?.cache_read_tokens ?? 0
      const uncached = Math.max(0, (item?.input_tokens ?? 0) - cached)
      cachedSum += cached
      rows.push(
        { day, label, series: uncachedLabel, value: uncached },
        { day, label, series: cachedLabel, value: cached }
      )
    }
    return { values: rows, totalCached: cachedSum }
  }, [cachedLabel, props.data, props.range, uncachedLabel])

  const colors = ['#94a3b8', '#f59e0b']
  const legendItems = [
    { label: uncachedLabel, color: colors[0] },
    { label: cachedLabel, color: colors[1] },
  ]

  return (
    <StackedTokenBarCard
      title={t('Prompt Token Caching')}
      values={values}
      colors={colors}
      legendItems={legendItems}
      summaryText={formatCompactNumber(totalCached, locale)}
      heightClassName={props.heightClassName}
    />
  )
}
