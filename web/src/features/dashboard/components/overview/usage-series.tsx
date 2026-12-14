import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
} from 'recharts'

import { ErrorState } from '@/components/error-state'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import dayjs from '@/lib/dayjs'
import {
  formatCompactNumber,
  formatLogQuota,
  formatNumber,
  formatPercent,
} from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import {
  dateToUnixTimestamp,
  formatChartTime,
  type TimeGranularity,
} from '@/lib/time'
import { useAuthStore } from '@/stores/auth-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { getUserQuotaDataByUsers } from '../../api'
import { OVERVIEW_SERIES_COLORS } from '../../constants'
import { cacheHitRate } from '../../lib/operations'
import type { DashboardTimeStats } from '../../types'
import { PanelWrapper } from '../ui/panel-wrapper'

type SeriesPoint = { timestamp: number; [key: string]: number | null }

function UsageSeries(props: {
  data: SeriesPoint[]
  labels: Record<string, string>
  granularity: TimeGranularity
  currency?: boolean
}) {
  const { i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const keys = Object.keys(props.labels)
  const config = Object.fromEntries(
    keys.map((key, index) => [
      key,
      {
        label: props.labels[key],
        color: OVERVIEW_SERIES_COLORS[index],
      },
    ])
  )
  return (
    <ChartContainer config={config} className='h-72 w-full'>
      <ComposedChart data={props.data} margin={{ right: 12, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey='timestamp'
          tickFormatter={(ts: number) => formatChartTime(ts, props.granularity)}
          minTickGap={24}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          width={props.currency ? 86 : 52}
          tickLine={false}
          axisLine={false}
          tickFormatter={(value: number) =>
            props.currency
              ? formatLogQuota(value)
              : formatCompactNumber(value, locale)
          }
        />
        {props.labels.hit && (
          <YAxis
            yAxisId='hit'
            orientation='right'
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            tick={{ fill: 'var(--color-hit)' }}
            tickFormatter={(value: number) => formatPercent(value, locale)}
            width={46}
            tickLine={false}
            axisLine={false}
          />
        )}
        <ChartLegend
          verticalAlign='top'
          content={
            <ChartLegendContent className='flex-wrap gap-x-3 gap-y-1 [&>div]:max-w-44 [&>div]:truncate' />
          }
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) =>
                formatChartTime(
                  payload[0]?.payload?.timestamp,
                  props.granularity
                )
              }
              formatter={(value, name, item) => {
                const key = String(name)
                let display = formatNumber(Number(value), locale)
                if (key === 'hit') {
                  display = formatPercent(Number(value), locale)
                }
                if (props.currency) display = formatLogQuota(Number(value))
                return (
                  <div className='flex w-full items-center gap-2'>
                    <span
                      className='size-2 rounded-full'
                      style={{ backgroundColor: item.color }}
                    />
                    <span className='text-muted-foreground max-w-48 truncate'>
                      {props.labels[key]}
                    </span>
                    <span className='ml-auto font-mono'>{display}</span>
                  </div>
                )
              }}
            />
          }
        />
        {keys.map((key) =>
          key === 'input' ? (
            <Area
              key={key}
              dataKey={key}
              stroke='var(--color-input)'
              fill='var(--color-input)'
              fillOpacity={0.12}
              strokeWidth={2}
              dot={props.data.length === 1}
              isAnimationActive={false}
            />
          ) : (
            <Line
              key={key}
              dataKey={key}
              yAxisId={key === 'hit' ? 'hit' : 0}
              stroke={`var(--color-${key})`}
              strokeWidth={2}
              strokeDasharray={key === 'hit' ? '4 3' : undefined}
              dot={
                props.data.length === 1 || key === 'hit'
                  ? { r: 3, fill: `var(--color-${key})` }
                  : false
              }
              isAnimationActive={false}
            />
          )
        )}
      </ComposedChart>
    </ChartContainer>
  )
}

export function TokenSeries(props: {
  timeline: DashboardTimeStats[]
  granularity: TimeGranularity
}) {
  const { t } = useTranslation()
  const hasInput = props.timeline.some((point) => point.input != null)
  const detailed =
    hasInput &&
    props.timeline.every(
      (point) => !point.count || point.inputCount === point.count
    )
  const data = props.timeline.map((point) => ({
    timestamp: point.timestamp,
    tokens: point.tokens,
    input: Math.max(
      0,
      (point.input ?? 0) - (point.read ?? 0) - (point.write ?? 0)
    ),
    output: point.output ?? 0,
    read: point.read ?? 0,
    write: point.write ?? 0,
    hit: cacheHitRate(point),
  }))
  return (
    <UsageSeries
      data={data}
      granularity={props.granularity}
      labels={
        detailed
          ? {
              input: t('Input'),
              output: t('Output'),
              read: t('Cache Read'),
              write: t('Cache Write'),
              hit: t('Cache Hit Rate'),
            }
          : {
              tokens: t('Total Tokens'),
              read: t('Cache Read'),
              write: t('Cache Write'),
              ...(hasInput ? { hit: t('Cache Hit Rate') } : {}),
            }
      }
    />
  )
}

export function UserUsageTrend(props: {
  range: { start: Date; end: Date }
  timeline: DashboardTimeStats[]
  granularity: TimeGranularity
}) {
  const { t } = useTranslation()
  const userId = useAuthStore((state) => state.auth.user?.id)
  useSystemConfigStore((state) => state.config.currency)
  const [metric, setMetric] = useState<'token_used' | 'quota'>('token_used')
  const start = dateToUnixTimestamp(props.range.start)
  const end = dateToUnixTimestamp(props.range.end)
  const query = useQuery({
    queryKey: ['dashboard', 'overview', 'user-trend', userId, start, end],
    queryFn: async () =>
      requireServerSuccess(
        await getUserQuotaDataByUsers({
          start_timestamp: start,
          end_timestamp: end,
        })
      ).data ?? [],
    staleTime: 30000,
    retry: false,
  })
  const { data, labels } = useMemo(() => {
    const totals = new Map<string, number>()
    const rows = query.data ?? []
    for (const row of rows) {
      const name = row.username ?? ''
      totals.set(name, (totals.get(name) ?? 0) + (row[metric] ?? 0))
    }
    const top = [...totals]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
    const keys = new Map(top.map(([name], index) => [name, `user${index}`]))
    const labels = Object.fromEntries(
      [...keys].map(([name, key]) => [key, name || t('Unknown')])
    )
    const zeros = Object.fromEntries([...keys.values()].map((key) => [key, 0]))
    const buckets = new Map<number, SeriesPoint>(
      props.timeline.map(({ timestamp }) => [
        timestamp,
        { timestamp, ...zeros },
      ])
    )
    for (const row of rows) {
      const key = keys.get(row.username ?? '')
      if (!key) continue
      const point = buckets.get(
        dayjs.unix(row.created_at).startOf(props.granularity).unix()
      )
      if (point) point[key] = (point[key] ?? 0) + (row[metric] ?? 0)
    }
    return { data: [...buckets.values()], labels }
  }, [metric, query.data, props.timeline, props.granularity, t])
  return (
    <PanelWrapper
      title={t('User usage trend')}
      description={t('Top {{count}}', { count: 12 })}
      loading={query.isLoading}
      empty={!query.isError && !Object.keys(labels).length}
      className='min-w-0 rounded-xl shadow-none'
      headerActions={
        <Tabs
          value={metric}
          onValueChange={(value) =>
            setMetric(value === 'quota' ? 'quota' : 'token_used')
          }
        >
          <TabsList aria-label={t('Trend metric')}>
            <TabsTrigger value='token_used'>{t('Tokens')}</TabsTrigger>
            <TabsTrigger value='quota'>{t('Cost')}</TabsTrigger>
          </TabsList>
        </Tabs>
      }
    >
      {query.isError ? (
        <ErrorState
          title={t('Failed to load statistics')}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <UsageSeries
          data={data}
          labels={labels}
          granularity={props.granularity}
          currency={metric === 'quota'}
        />
      )}
    </PanelWrapper>
  )
}
