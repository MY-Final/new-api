/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUpFromLine,
  Brain,
  CalendarDays,
  Coins,
  Database,
  Hash,
  Sigma,
  TrendingUp,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { IconBadge, type IconBadgeTone } from '@/components/ui/icon-badge'
import { Progress } from '@/components/ui/progress'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import {
  formatCompactNumber,
  formatLogQuota,
  formatNumber,
  formatPercent,
  formatQuota,
} from '@/lib/format'
import { cn } from '@/lib/utils'

import { isRangeCoveringToday, type UsageDateRange } from '../lib/usage-range'
import type { UserUsage, UserUsageAggregate } from '../types'
import {
  PromptCachingStackedChart,
  TokenBreakdownStackedChart,
  UsageDailyBarChart,
} from './usage-breakdown-charts'

interface UsageMetricProps {
  label: string
  value: string
  icon?: LucideIcon
  tone?: IconBadgeTone
}

export function UsageMetric(props: UsageMetricProps) {
  const Icon = props.icon
  return (
    <div className='bg-card hover:border-border/80 min-w-0 rounded-xl border p-3.5 shadow-xs transition-colors sm:p-4'>
      <div className='flex min-w-0 items-center justify-between gap-2'>
        <span className='text-muted-foreground truncate text-xs font-medium'>
          {props.label}
        </span>
        {Icon && (
          <IconBadge tone={props.tone ?? 'neutral'} size='sm'>
            <Icon />
          </IconBadge>
        )}
      </div>
      <div
        className='text-foreground mt-2 truncate font-mono text-lg font-semibold tracking-tight tabular-nums sm:text-xl'
        title={props.value}
      >
        {props.value}
      </div>
    </div>
  )
}

/**
 * Compact one-line summary of the current day, matching the analytics cards
 * on the dashboard without repeating a full card grid.
 */
export function TodayUsageStrip(props: { summary?: UserUsageAggregate }) {
  const { t } = useTranslation()
  const summary = props.summary
  const metrics = [
    [t('Requests'), formatNumber(summary?.request_count ?? 0)],
    [t('Input Tokens'), formatNumber(summary?.input_tokens ?? 0)],
    [t('Output Tokens'), formatNumber(summary?.output_tokens ?? 0)],
    [
      t('Cache Tokens'),
      formatNumber(
        (summary?.cache_read_tokens ?? 0) + (summary?.cache_write_tokens ?? 0)
      ),
    ],
    [t('Total Tokens'), formatNumber(summary?.total_tokens ?? 0)],
    [t('User Cost'), formatQuota(summary?.user_cost ?? 0)],
  ]

  return (
    <section className='bg-card flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border px-4 py-3 shadow-xs'>
      <div className='flex items-center gap-2 text-sm font-semibold'>
        <IconBadge tone='info' size='sm'>
          <CalendarDays aria-hidden='true' />
        </IconBadge>
        {t('Today')}
      </div>
      <div className='bg-border hidden h-4 w-px sm:block' aria-hidden='true' />
      {metrics.map(([label, value]) => (
        <div key={label} className='flex items-baseline gap-1.5'>
          <span className='text-muted-foreground text-xs'>{label}</span>
          <span className='font-mono text-sm font-semibold tabular-nums'>
            {value}
          </span>
        </div>
      ))}
    </section>
  )
}

export function SummaryMetrics(props: { summary: UserUsageAggregate }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const metrics: UsageMetricProps[] = [
    {
      label: t('Requests'),
      value: formatNumber(props.summary.request_count, locale),
      icon: Hash,
      tone: 'info',
    },
    {
      label: t('Input Tokens'),
      value: formatNumber(props.summary.input_tokens, locale),
      icon: ArrowDownToLine,
      tone: 'chart-2',
    },
    {
      label: t('Output Tokens'),
      value: formatNumber(props.summary.output_tokens, locale),
      icon: ArrowUpFromLine,
      tone: 'chart-3',
    },
    {
      label: t('Cache Read'),
      value: formatNumber(props.summary.cache_read_tokens, locale),
      icon: Database,
      tone: 'chart-4',
    },
    {
      label: t('Cache Write'),
      value: formatNumber(props.summary.cache_write_tokens, locale),
      icon: Database,
      tone: 'chart-5',
    },
    {
      label: t('Reasoning'),
      value: formatNumber(props.summary.reasoning_tokens, locale),
      icon: Brain,
      tone: 'chart-4',
    },
    {
      label: t('Total Tokens'),
      value: formatNumber(props.summary.total_tokens, locale),
      icon: Sigma,
      tone: 'chart-5',
    },
    {
      label: t('User Cost'),
      value: formatQuota(props.summary.user_cost),
      icon: Coins,
      tone: 'warning',
    },
  ]

  return (
    <div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
      {metrics.map((metric) => (
        <UsageMetric
          key={metric.label}
          label={metric.label}
          value={metric.value}
          icon={metric.icon}
          tone={metric.tone}
        />
      ))}
    </div>
  )
}

type ModelSortBy = 'user_cost' | 'total_tokens' | 'request_count'

/**
 * A metric column header that shows which metric the ranking is sorted by, so
 * switching the ranking tabs is visible even when the row order does not move.
 */
function RankedMetricHead(props: {
  metric: ModelSortBy
  activeMetric: ModelSortBy
  label: string
}) {
  const isActive = props.metric === props.activeMetric
  return (
    <TableHead
      className={cn(
        'text-right text-xs font-medium',
        isActive ? 'text-foreground' : 'text-muted-foreground'
      )}
      aria-sort={isActive ? 'descending' : undefined}
    >
      {props.label}
      {isActive ? (
        <ArrowDown
          className='ms-1 inline size-3.5 align-middle'
          aria-hidden='true'
        />
      ) : null}
    </TableHead>
  )
}

export function ModelUsageTable(props: {
  data: UserUsage['models']
  header?: ReactNode
}) {
  const { t } = useTranslation()
  const [sortBy, setSortBy] = useState<ModelSortBy>('user_cost')
  const models = useMemo(() => {
    const sorted = [...props.data]
    sorted.sort(
      (a, b) =>
        b[sortBy] - a[sortBy] || a.model_name.localeCompare(b.model_name)
    )
    return sorted
  }, [props.data, sortBy])
  // The share bar follows the ranking metric: ranking by tokens while the bar
  // still showed cost shares made the switch look like it did nothing.
  const metricTotal = useMemo(
    () => props.data.reduce((sum, item) => sum + item[sortBy], 0),
    [props.data, sortBy]
  )

  if (props.data.length === 0) {
    return (
      <div className='space-y-3'>
        {props.header}
        <div className='bg-card text-muted-foreground flex min-h-24 items-center justify-center rounded-xl border text-sm shadow-xs'>
          {t('No usage data')}
        </div>
      </div>
    )
  }

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div>{props.header}</div>
        <Tabs
          value={sortBy}
          onValueChange={(value) => setSortBy(value as ModelSortBy)}
        >
          <TabsList>
            <TabsTrigger value='user_cost'>{t('Cost')}</TabsTrigger>
            <TabsTrigger value='total_tokens'>{t('Tokens')}</TabsTrigger>
            <TabsTrigger value='request_count'>{t('Requests')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className='bg-card overflow-x-auto rounded-xl border shadow-xs'>
        <Table className='min-w-[520px] md:min-w-[740px] lg:min-w-[1040px]'>
          <TableHeader className='bg-muted/40'>
            <TableRow className='hover:bg-transparent'>
              <TableHead className='text-muted-foreground text-xs font-medium'>
                {t('Model')}
              </TableHead>
              <RankedMetricHead
                metric='request_count'
                activeMetric={sortBy}
                label={t('Requests')}
              />
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium md:table-cell'>
                {t('Input Tokens')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium md:table-cell'>
                {t('Output Tokens')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium lg:table-cell'>
                {t('Cache Read')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium lg:table-cell'>
                {t('Cache Write')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium lg:table-cell'>
                {t('Reasoning')}
              </TableHead>
              <RankedMetricHead
                metric='total_tokens'
                activeMetric={sortBy}
                label={t('Total Tokens')}
              />
              <RankedMetricHead
                metric='user_cost'
                activeMetric={sortBy}
                label={t('User Cost')}
              />
            </TableRow>
          </TableHeader>
          <TableBody>
            {models.map((item) => {
              const share =
                metricTotal > 0 ? (item[sortBy] / metricTotal) * 100 : 0
              return (
                <TableRow
                  key={item.model_name || '__empty_model__'}
                  className='hover:bg-muted/30 transition-colors'
                >
                  <TableCell className='max-w-60'>
                    <div
                      className='truncate font-mono text-xs font-medium'
                      title={item.model_name}
                    >
                      {item.model_name || '-'}
                    </div>
                    <div className='mt-1.5 flex items-center gap-2'>
                      <Progress
                        value={share}
                        className='h-1.5 w-24 flex-none gap-0'
                        aria-hidden='true'
                      />
                      <span className='text-muted-foreground font-mono text-[11px] tabular-nums'>
                        {formatPercent(share)}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className='text-right font-mono text-xs tabular-nums'>
                    {formatNumber(item.request_count)}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'hidden text-right font-mono text-xs tabular-nums md:table-cell',
                      item.input_tokens === 0 && 'text-muted-foreground/50'
                    )}
                  >
                    {formatNumber(item.input_tokens)}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'hidden text-right font-mono text-xs tabular-nums md:table-cell',
                      item.output_tokens === 0 && 'text-muted-foreground/50'
                    )}
                  >
                    {formatNumber(item.output_tokens)}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'hidden text-right font-mono text-xs tabular-nums lg:table-cell',
                      item.cache_read_tokens === 0 && 'text-muted-foreground/50'
                    )}
                  >
                    {formatNumber(item.cache_read_tokens)}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'hidden text-right font-mono text-xs tabular-nums lg:table-cell',
                      item.cache_write_tokens === 0 &&
                        'text-muted-foreground/50'
                    )}
                  >
                    {formatNumber(item.cache_write_tokens)}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'hidden text-right font-mono text-xs tabular-nums lg:table-cell',
                      item.reasoning_tokens === 0 && 'text-muted-foreground/50'
                    )}
                  >
                    {formatNumber(item.reasoning_tokens)}
                  </TableCell>
                  <TableCell className='text-right font-mono text-xs font-medium tabular-nums'>
                    {formatNumber(item.total_tokens)}
                  </TableCell>
                  <TableCell className='text-foreground text-right font-mono text-xs font-semibold tabular-nums'>
                    {formatQuota(item.user_cost)}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

interface UsageOverviewProps {
  data: UserUsage
  showAccount?: boolean
  /**
   * Selected statistics window, used to keep the trend charts continuous
   * across days without usage.
   */
  range?: UsageDateRange
}

function ActivityKpiStrip(props: { summary: UserUsageAggregate }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { summary } = props
  const cacheHitRate =
    summary.input_tokens > 0
      ? formatPercent((summary.cache_read_tokens / summary.input_tokens) * 100)
      : '—'
  const blendedPrice =
    summary.total_tokens > 0
      ? formatQuota((summary.user_cost * 1_000_000) / summary.total_tokens)
      : '—'

  const items: {
    label: string
    value: string
    title?: string
    subtext?: string
  }[] = [
    {
      label: t('Total Spend'),
      value: formatQuota(summary.user_cost),
    },
    {
      label: t('Requests'),
      value: formatNumber(summary.request_count, locale),
    },
    {
      label: t('Token Usage'),
      value: formatCompactNumber(summary.total_tokens, locale),
      title: formatNumber(summary.total_tokens, locale),
    },
    {
      label: t('Cache Hit Rate'),
      value: cacheHitRate,
      subtext:
        summary.cache_read_tokens > 0
          ? `${formatCompactNumber(summary.cache_read_tokens, locale)} ${t('Cached')}`
          : undefined,
    },
    {
      label: t('Blended Price / 1M'),
      value: blendedPrice,
    },
  ]

  return (
    <div className='grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5'>
      {items.map((item) => (
        <div
          key={item.label}
          className='bg-card hover:border-border/80 min-w-0 rounded-xl border p-3.5 shadow-xs transition-colors sm:p-4'
        >
          <span className='text-muted-foreground block truncate text-xs font-medium'>
            {item.label}
          </span>
          <div
            className='text-foreground mt-2 truncate font-mono text-lg font-semibold tracking-tight tabular-nums sm:text-xl'
            title={item.title ?? item.value}
          >
            {item.value}
          </div>
          {item.subtext && (
            <p className='text-muted-foreground mt-1 truncate text-[11px] tabular-nums'>
              {item.subtext}
            </p>
          )}
        </div>
      ))}
    </div>
  )
}

export function UsageOverview(props: UsageOverviewProps) {
  const { t } = useTranslation()
  const summaryTitle =
    props.range && isRangeCoveringToday(props.range)
      ? t('Today')
      : t('Period Summary')

  return (
    <div className='space-y-6'>
      {props.showAccount && (
        <div className='space-y-3'>
          <div className='text-sm'>
            <span className='font-semibold'>{props.data.user.username}</span>
            {props.data.user.display_name &&
              props.data.user.display_name !== props.data.user.username && (
                <span className='text-muted-foreground ms-2'>
                  {props.data.user.display_name}
                </span>
              )}
          </div>
          <div className='grid grid-cols-2 gap-3 sm:grid-cols-3'>
            <UsageMetric
              label={t('Balance')}
              value={formatQuota(props.data.user.quota)}
              icon={Wallet}
              tone='success'
            />
            <UsageMetric
              label={t('Used Quota')}
              value={formatQuota(props.data.user.used_quota)}
              icon={TrendingUp}
              tone='warning'
            />
            <UsageMetric
              label={t('Request Count')}
              value={formatNumber(props.data.user.request_count)}
              icon={Hash}
              tone='info'
            />
          </div>
        </div>
      )}

      <section className='space-y-3'>
        <h3 className='text-sm font-semibold'>{summaryTitle}</h3>
        <ActivityKpiStrip summary={props.data.summary} />
        <dl className='bg-muted/30 grid grid-cols-2 gap-3 rounded-xl border p-4 sm:grid-cols-4'>
          {[
            [
              t('Gross spending'),
              formatLogQuota(props.data.summary.consumed_quota),
            ],
            [t('Refunded'), formatLogQuota(props.data.summary.refunded_quota)],
            [t('Net spending'), formatLogQuota(props.data.summary.net_quota)],
            [
              t('Average charge per request'),
              props.data.summary.request_count > 0
                ? formatLogQuota(
                    props.data.summary.consumed_quota /
                      props.data.summary.request_count
                  )
                : '—',
            ],
          ].map(([label, value]) => (
            <div key={label} className='min-w-0 space-y-1'>
              <dt className='text-muted-foreground text-xs'>{label}</dt>
              <dd className='text-sm font-semibold break-all tabular-nums'>
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section>
        <ModelUsageTable
          data={props.data.models}
          header={
            <h3 className='text-sm font-semibold'>{t('Usage by Model')}</h3>
          }
        />
      </section>

      <section className='space-y-3'>
        <h3 className='text-sm font-semibold'>{t('Usage Trends')}</h3>
        <div className='grid gap-4 lg:grid-cols-2'>
          <UsageDailyBarChart
            data={props.data.daily}
            metric='cost'
            title={t('Daily Spend')}
            color='#16a34a'
            range={props.range}
          />
          <UsageDailyBarChart
            data={props.data.daily}
            metric='requests'
            title={t('Daily Requests')}
            color='#2563eb'
            range={props.range}
          />
          <TokenBreakdownStackedChart
            data={props.data.daily}
            range={props.range}
          />
          <PromptCachingStackedChart
            data={props.data.daily}
            range={props.range}
          />
        </div>
      </section>
    </div>
  )
}
