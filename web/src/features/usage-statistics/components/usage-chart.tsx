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
import { formatNumber, formatQuota } from '@/lib/format'
import { useChartTheme } from '@/lib/use-chart-theme'
import { VCHART_OPTION } from '@/lib/vchart'

import { buildDailyTimeline, type UsageDateRange } from '../lib/usage-range'
import type { UserUsage } from '../types'

const LazyVChart = lazy(() =>
  import('@visactor/react-vchart').then((module) => ({
    default: module.VChart,
  }))
)

type UsageChartMetric = 'tokens' | 'cost' | 'requests'

interface UsageChartProps {
  data: UserUsage['daily']
  metric: UsageChartMetric
  title: string
  color: string
  /**
   * Selected statistics window. When provided, missing days inside it are
   * filled with zeros so the trend stays continuous instead of collapsing
   * into a few isolated points.
   */
  range?: UsageDateRange
}

export function UsageChart(props: UsageChartProps) {
  const { t } = useTranslation()
  const { resolvedTheme, themeReady } = useChartTheme()
  const chartData = useMemo(() => {
    if (props.data.length === 0) return []

    const valueByDay = new Map<string, number>()
    for (const item of props.data) {
      let value = item.request_count
      if (props.metric === 'tokens') value = item.total_tokens
      if (props.metric === 'cost') value = item.user_cost
      valueByDay.set(item.day, value)
    }

    if (!props.range) {
      return props.data.map((item) => ({
        day: item.day,
        value: valueByDay.get(item.day) ?? 0,
      }))
    }

    return buildDailyTimeline(props.range).map((day) => ({
      day,
      value: valueByDay.get(day) ?? 0,
    }))
  }, [props.data, props.metric, props.range])

  const spec = useMemo(() => {
    if (chartData.length === 0) return null
    return {
      type: 'line' as const,
      data: [{ id: props.metric, values: chartData }],
      xField: 'day',
      yField: 'value',
      color: [props.color],
      point: { visible: true, style: { size: 4 } },
      line: { style: { lineWidth: 2 } },
      legends: { visible: false },
      tooltip: {
        trigger: 'hover',
        /*
         * A single-series line chart has no series field, so VChart falls back
         * to the dimension tooltip and prints the raw measure. For the cost
         * trend that is the raw quota value, which reads like a token count
         * (e.g. 4424958 instead of the money amount). Pin the mark tooltip so
         * the formatted lines below are the ones users see.
         */
        activeType: 'mark',
        dimension: { visible: false },
        mark: {
          title: { value: (datum: { day: string }) => datum.day },
          content: [
            {
              key: props.title,
              value: (datum: { value: number }) => {
                if (props.metric === 'cost') return formatQuota(datum.value)
                return formatNumber(datum.value)
              },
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
            formatMethod: (value: number | string) =>
              props.metric === 'cost'
                ? formatQuota(Number(value))
                : formatNumber(Number(value)),
          },
          grid: { visible: true },
        },
      ],
      theme: resolvedTheme === 'dark' ? 'dark' : 'light',
      background: 'transparent',
    }
  }, [chartData, props.color, props.metric, props.title, resolvedTheme])

  let content: ReactNode
  if (chartData.length === 0) {
    content = (
      <div className='text-muted-foreground flex h-full items-center justify-center text-sm'>
        {t('No usage data')}
      </div>
    )
  } else if (!themeReady || !spec) {
    content = <Skeleton className='h-full w-full' />
  } else {
    content = (
      <Suspense fallback={<Skeleton className='h-full w-full' />}>
        <LazyVChart spec={spec} option={VCHART_OPTION} />
      </Suspense>
    )
  }

  const periodTotal = useMemo(
    () => chartData.reduce((sum, item) => sum + item.value, 0),
    [chartData]
  )

  return (
    <section className='bg-card overflow-hidden rounded-xl border shadow-xs'>
      <div className='flex items-center justify-between gap-2 border-b px-4 py-2.5'>
        <div className='flex min-w-0 items-center gap-2 text-sm font-medium'>
          <span
            className='size-2 shrink-0 rounded-full'
            style={{ backgroundColor: props.color }}
            aria-hidden='true'
          />
          <span className='truncate'>{props.title}</span>
        </div>
        {chartData.length > 0 && (
          <span className='text-muted-foreground shrink-0 font-mono text-xs font-semibold tabular-nums'>
            {props.metric === 'cost'
              ? formatQuota(periodTotal)
              : formatNumber(periodTotal)}
          </span>
        )}
      </div>
      <div className='h-52 p-2 sm:h-60 sm:p-2.5'>{content}</div>
    </section>
  )
}
