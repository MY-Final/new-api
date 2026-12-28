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
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, Info } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { getMyUsage } from '@/features/usage-statistics/api'
import {
  UsageDailyBarChart,
  type DailyBarMetric,
} from '@/features/usage-statistics/components/usage-breakdown-charts'
import type { UserUsageModel } from '@/features/usage-statistics/types'
import { useIsSidebarModuleVisible } from '@/hooks/use-sidebar-config'
import { toIntlLocale } from '@/i18n/languages'
import { formatCompactNumber, formatNumber, formatQuota } from '@/lib/format'
import { createServerError } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

const DAY_MS = 86400 * 1000
const ACTIVITY_DAYS = 365
const SUMMARY_WINDOWS = [7, 14, 30] as const
type SummaryWindow = (typeof SUMMARY_WINDOWS)[number]

const HEATMAP_COLORS = [
  'bg-muted',
  'bg-sky-200 dark:bg-sky-950',
  'bg-sky-400 dark:bg-sky-800',
  'bg-blue-500 dark:bg-blue-600',
  'bg-blue-600 dark:bg-blue-400',
]

interface DailyActivityTotals {
  total_tokens: number
  user_cost: number
  request_count: number
}

interface ActivityDataset {
  days: Map<string, DailyActivityTotals>
  modelsByWindow: Map<string, UserUsageModel[]>
}

function getMetricValue(
  totals: DailyActivityTotals | undefined,
  metric: DailyBarMetric
): number {
  if (!totals) return 0
  if (metric === 'cost') return totals.user_cost
  if (metric === 'tokens') return totals.total_tokens
  return totals.request_count
}

function getModelMetricValue(
  model: UserUsageModel,
  metric: DailyBarMetric
): number {
  if (metric === 'cost') return model.user_cost
  if (metric === 'tokens') return model.total_tokens
  return model.request_count
}

function formatActivityValue(
  value: number,
  metric: DailyBarMetric,
  locale: string | undefined,
  compact = true
): string {
  if (metric === 'cost') return formatQuota(value)
  if (compact) return formatCompactNumber(value, locale)
  return formatNumber(value, locale)
}

function computeLongestStreak(values: number[]): number {
  let longest = 0
  let current = 0
  for (const value of values) {
    if (value > 0) {
      current++
      if (current > longest) longest = current
    } else {
      current = 0
    }
  }
  return longest
}

async function loadTokenActivity(
  today: number,
  signal: AbortSignal
): Promise<ActivityDataset> {
  const firstDay = today - (ACTIVITY_DAYS - 1) * DAY_MS
  const ranges = []
  for (let start = firstDay; start <= today; start += 31 * DAY_MS) {
    ranges.push({
      start_timestamp: start / 1000,
      end_timestamp: Math.min(start + 31 * DAY_MS, today + DAY_MS) / 1000 - 1,
    })
  }

  const days = new Map<string, DailyActivityTotals>()
  const modelsByWindow = new Map<string, UserUsageModel[]>()
  for (let index = 0; index < ranges.length; index += 3) {
    if (signal.aborted) throw signal.reason ?? new Error('Cancelled')
    const results = await Promise.allSettled(
      ranges.slice(index, index + 3).map(async (range) => {
        const result = await getMyUsage(range)
        if (!result.success) throw createServerError(result)
        if (!Array.isArray(result.data?.daily)) {
          throw new Error('Invalid usage data')
        }
        return {
          range,
          daily: result.data.daily,
          models: result.data.models ?? [],
        }
      })
    )
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
      for (const day of result.value.daily) {
        days.set(day.day, {
          total_tokens: day.total_tokens ?? 0,
          user_cost: day.user_cost ?? 0,
          request_count: day.request_count ?? 0,
        })
      }
      if (result.value.range.end_timestamp === (today + DAY_MS) / 1000 - 1) {
        modelsByWindow.set('30', result.value.models)
      }
    }
  }
  return { days, modelsByWindow }
}

async function loadWindowSummary(
  today: number,
  windowDays: SummaryWindow
): Promise<{
  models: UserUsageModel[]
  daily: {
    day: string
    user_cost: number
    total_tokens: number
    request_count: number
  }[]
}> {
  const start = today - (windowDays - 1) * DAY_MS
  const result = await getMyUsage({
    start_timestamp: start / 1000,
    end_timestamp: (today + DAY_MS) / 1000 - 1,
  })
  if (!result.success) throw createServerError(result)
  return {
    models: result.data?.models ?? [],
    daily: (result.data?.daily ?? []).map((day) => ({
      day: day.day,
      user_cost: day.user_cost ?? 0,
      total_tokens: day.total_tokens ?? 0,
      request_count: day.request_count ?? 0,
    })),
  }
}

export function TokenActivityCard() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const userId = useAuthStore((state) => state.auth.user?.id)
  const canViewFullActivity = useIsSidebarModuleVisible('/usage')
  const [today, setToday] = useState(
    () => Math.floor(Date.now() / DAY_MS) * DAY_MS
  )
  const [windowDays, setWindowDays] = useState<SummaryWindow>(7)
  const [metric, setMetric] = useState<DailyBarMetric>('cost')
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLTableElement>(null)
  const helpId = useId()

  useEffect(() => {
    const updateToday = () => setToday(Math.floor(Date.now() / DAY_MS) * DAY_MS)
    const timeout = window.setTimeout(
      updateToday,
      today + DAY_MS - Date.now() + 50
    )
    document.addEventListener('visibilitychange', updateToday)
    return () => {
      window.clearTimeout(timeout)
      document.removeEventListener('visibilitychange', updateToday)
    }
  }, [today])

  const summaryQuery = useQuery({
    queryKey: ['token-activity-summary', userId, today, windowDays],
    queryFn: () => loadWindowSummary(today, windowDays),
    enabled: userId != null,
    staleTime: 2 * 60 * 1000,
    meta: { errorToast: false },
  })

  const activityQuery = useQuery({
    queryKey: ['token-activity', userId, today],
    queryFn: ({ signal }) => loadTokenActivity(today, signal),
    enabled: userId != null,
    staleTime: 5 * 60 * 1000,
    meta: { errorToast: false },
  })

  useEffect(() => {
    if (activityQuery.data && scrollRef.current) {
      scrollRef.current.scrollLeft = scrollRef.current.scrollWidth
    }
  }, [activityQuery.data])

  const summaryRange = useMemo(
    () => ({
      start: new Date(today - (windowDays - 1) * DAY_MS),
      end: new Date(today),
    }),
    [today, windowDays]
  )

  const summaryDaily = useMemo(() => {
    if (summaryQuery.data?.daily) return summaryQuery.data.daily
    if (!activityQuery.data) return []
    const rows: {
      day: string
      user_cost: number
      total_tokens: number
      request_count: number
    }[] = []
    for (let index = 0; index < windowDays; index++) {
      const date = new Date(today - (windowDays - 1 - index) * DAY_MS)
      const key = date.toISOString().slice(0, 10)
      const entry = activityQuery.data.days.get(key)
      rows.push({
        day: key,
        user_cost: entry?.user_cost ?? 0,
        total_tokens: entry?.total_tokens ?? 0,
        request_count: entry?.request_count ?? 0,
      })
    }
    return rows
  }, [activityQuery.data, summaryQuery.data, today, windowDays])

  const summaryTotal = useMemo(
    () =>
      summaryDaily.reduce((sum, item) => sum + getMetricValue(item, metric), 0),
    [metric, summaryDaily]
  )

  const topModels = useMemo(() => {
    const raw = summaryQuery.data?.models ?? []
    const filtered = raw.filter((item) => getModelMetricValue(item, metric) > 0)
    const sorted = [...filtered].sort(
      (a, b) =>
        getModelMetricValue(b, metric) - getModelMetricValue(a, metric) ||
        a.model_name.localeCompare(b.model_name)
    )
    const total = sorted.reduce(
      (sum, item) => sum + getModelMetricValue(item, metric),
      0
    )
    return sorted.slice(0, 5).map((item) => {
      const value = getModelMetricValue(item, metric)
      return {
        modelName: item.model_name || '-',
        value,
        share: total > 0 ? (value / total) * 100 : 0,
      }
    })
  }, [metric, summaryQuery.data])

  const days = useMemo(() => {
    const dateFormatter = new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    })
    return Array.from({ length: ACTIVITY_DAYS }, (_, index) => {
      const timestamp = today - (ACTIVITY_DAYS - 1 - index) * DAY_MS
      const date = new Date(timestamp)
      const key = date.toISOString().slice(0, 10)
      const entry = activityQuery.data?.days.get(key)
      const value = getMetricValue(entry, metric)
      const formattedValue =
        metric === 'tokens'
          ? formatCompactNumber(value, locale)
          : formatActivityValue(value, metric, locale, false)
      const label =
        metric === 'tokens'
          ? t('{{date}}: {{value}} tokens', {
              date: dateFormatter.format(date),
              value: formattedValue,
            })
          : t('{{date}}: {{value}}', {
              date: dateFormatter.format(date),
              value: formattedValue,
            })
      return {
        timestamp,
        date,
        value,
        label,
      }
    })
  }, [activityQuery.data, locale, metric, t, today])

  const firstWeekday = days[0].date.getUTCDay()
  const weekCount = Math.ceil((firstWeekday + days.length) / 7)
  const maximum = Math.max(...days.map((day) => day.value))
  const yearTotal = days.reduce((sum, day) => sum + day.value, 0)
  const dailyAverage = yearTotal / ACTIVITY_DAYS
  const weeklyAverage = yearTotal / (ACTIVITY_DAYS / 7)
  const longestStreak = useMemo(
    () => computeLongestStreak(days.map((day) => day.value)),
    [days]
  )
  const selected =
    days.find((day) => day.timestamp === selectedDay) ?? days[ACTIVITY_DAYS - 1]

  const months = useMemo(() => {
    const monthFormatter = new Intl.DateTimeFormat(locale, {
      month: 'short',
      timeZone: 'UTC',
    })
    const labels = new Map<number, string>()
    days.forEach((day, index) => {
      if (index === 0 || day.date.getUTCDate() === 1) {
        labels.set(
          Math.floor((firstWeekday + index) / 7),
          monthFormatter.format(day.date)
        )
      }
    })
    return labels
  }, [days, firstWeekday, locale])

  const weekdayLabels = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      timeZone: 'UTC',
    })
    const baseSunday = Date.UTC(2024, 0, 7)
    return Array.from({ length: 7 }, (_, idx) =>
      formatter.format(new Date(baseSunday + idx * DAY_MS))
    )
  }, [locale])

  const metricLabel = useMemo(() => {
    if (metric === 'cost') return t('Spend')
    if (metric === 'tokens') return t('Tokens')
    return t('Requests')
  }, [metric, t])

  const sortCaption = useMemo(() => {
    if (metric === 'cost') return t('Sorted by spend')
    if (metric === 'tokens') return t('Sorted by tokens')
    return t('Sorted by requests')
  }, [metric, t])

  const windowLabels: Record<SummaryWindow, string> = {
    7: t('Last 7 days'),
    14: t('Last 14 days'),
    30: t('Last 30 days'),
  }

  let topModelsContent: React.ReactNode
  if (summaryQuery.isPending && !summaryQuery.data) {
    topModelsContent = <LoadingState className='min-h-36' />
  } else if (topModels.length === 0) {
    topModelsContent = (
      <p className='text-muted-foreground py-8 text-xs'>
        {t('No usage during this period')}
      </p>
    )
  } else {
    topModelsContent = (
      <ul className='space-y-3'>
        {topModels.map((item) => (
          <li key={item.modelName} className='space-y-1'>
            <div className='flex items-baseline justify-between gap-2 text-xs'>
              <span
                className='truncate font-mono font-medium'
                title={item.modelName}
              >
                {item.modelName}
              </span>
              <span
                className='text-foreground shrink-0 font-mono font-semibold tabular-nums'
                title={formatActivityValue(item.value, metric, locale, false)}
              >
                {formatActivityValue(
                  item.value,
                  metric,
                  locale,
                  metric === 'tokens'
                )}
              </span>
            </div>
            <Progress
              value={item.share}
              className='h-1.5 gap-0'
              aria-hidden='true'
            />
          </li>
        ))}
      </ul>
    )
  }

  return (
    <section className='bg-card overflow-hidden rounded-xl border shadow-xs'>
      {/* Top half: Usage Summary (period + metric switch + daily bar chart + top models) */}
      <div className='space-y-4 p-4 sm:p-5'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <div className='flex flex-wrap items-center gap-2.5'>
            <h2 className='text-sm font-semibold'>{t('Usage Summary')}</h2>
            <Select
              value={String(windowDays)}
              onValueChange={(value) => {
                const parsed = Number(value)
                if (parsed === 7 || parsed === 14 || parsed === 30) {
                  setWindowDays(parsed)
                }
              }}
            >
              <SelectTrigger
                aria-label={t('Date Range')}
                className='min-w-28 text-xs'
              >
                <SelectValue>{windowLabels[windowDays]}</SelectValue>
              </SelectTrigger>
              <SelectContent align='start' alignItemWithTrigger={false}>
                {SUMMARY_WINDOWS.map((count) => (
                  <SelectItem key={count} value={String(count)}>
                    {windowLabels[count]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Tabs
              value={metric}
              onValueChange={(value) => setMetric(value as DailyBarMetric)}
            >
              <TabsList className='h-8'>
                <TabsTrigger value='tokens' className='px-2.5 text-xs'>
                  {t('Tokens')}
                </TabsTrigger>
                <TabsTrigger value='cost' className='px-2.5 text-xs'>
                  {t('Spend')}
                </TabsTrigger>
                <TabsTrigger value='requests' className='px-2.5 text-xs'>
                  {t('Requests')}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          {canViewFullActivity && (
            <Link
              to='/usage'
              className='text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs font-medium transition-colors'
            >
              {t('View full activity')}
              <ArrowUpRight className='size-3.5' aria-hidden='true' />
            </Link>
          )}
        </div>

        <div className='grid gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(240px,0.85fr)]'>
          <div className='min-w-0 space-y-2'>
            <div className='flex flex-wrap items-baseline justify-between gap-2'>
              <div>
                <div
                  className='text-foreground font-mono text-2xl font-bold tracking-tight tabular-nums sm:text-3xl'
                  title={formatActivityValue(
                    summaryTotal,
                    metric,
                    locale,
                    false
                  )}
                >
                  {formatActivityValue(
                    summaryTotal,
                    metric,
                    locale,
                    metric === 'tokens'
                  )}
                </div>
                <p className='text-muted-foreground mt-0.5 text-xs'>
                  {summaryTotal > 0
                    ? windowLabels[windowDays]
                    : t('No historical data')}
                </p>
              </div>
              <span className='text-muted-foreground text-xs'>
                {t('Daily breakdown')}
              </span>
            </div>

            {summaryQuery.isError && !activityQuery.data ? (
              <ErrorState
                title={t('Failed to load usage details')}
                onRetry={() => summaryQuery.refetch()}
                className='min-h-40'
              />
            ) : (
              <UsageDailyBarChart
                data={summaryDaily}
                metric={metric}
                range={summaryRange}
                color='#2563eb'
                embedded
              />
            )}
          </div>

          <div className='min-w-0 space-y-3 lg:border-s lg:ps-6'>
            <div className='flex items-baseline justify-between gap-2'>
              <h3 className='text-sm font-semibold'>{t('Top Models')}</h3>
              <span className='text-muted-foreground text-xs'>
                {sortCaption}
              </span>
            </div>

            {topModelsContent}
          </div>
        </div>
      </div>

      {/* Bottom half: 365-day Activity Heatmap + Streak/Avg/Total KPIs */}
      <div className='space-y-4 border-t p-4 sm:p-5'>
        <div className='flex items-center justify-between gap-2'>
          <div className='flex items-center gap-1.5'>
            <h3 className='text-sm font-semibold'>{t('Token Activity')}</h3>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant='ghost'
                    size='icon-xs'
                    aria-label={t('Token Activity')}
                    className='text-muted-foreground size-5'
                  />
                }
              >
                <Info className='size-3.5' aria-hidden='true' />
              </TooltipTrigger>
              <TooltipContent className='max-w-xs leading-relaxed'>
                {t(
                  'Based on available usage logs; history may be incomplete. Dates use UTC.'
                )}
              </TooltipContent>
            </Tooltip>
          </div>
          <span className='text-muted-foreground text-xs'>{metricLabel}</span>
        </div>

        {activityQuery.isError && (
          <ErrorState
            title={t('Failed to load usage details')}
            onRetry={() => activityQuery.refetch()}
            className='min-h-40'
          />
        )}
        {!activityQuery.isError && !activityQuery.data && (
          <LoadingState className='min-h-40' />
        )}
        {!activityQuery.isError && activityQuery.data && (
          <>
            <dl className='grid grid-cols-2 gap-4 sm:grid-cols-4'>
              <div>
                <dt className='text-muted-foreground text-xs'>
                  {t('Longest streak')}
                </dt>
                <dd className='mt-0.5 text-base font-semibold tabular-nums'>
                  {t('{{count}} days', { count: longestStreak })}
                </dd>
              </div>
              <div>
                <dt className='text-muted-foreground text-xs'>
                  {t('Daily average')}
                </dt>
                <dd
                  className='mt-0.5 font-mono text-base font-semibold tabular-nums'
                  title={formatActivityValue(
                    dailyAverage,
                    metric,
                    locale,
                    false
                  )}
                >
                  {formatActivityValue(
                    dailyAverage,
                    metric,
                    locale,
                    metric !== 'cost'
                  )}
                </dd>
              </div>
              <div>
                <dt className='text-muted-foreground text-xs'>
                  {t('Weekly average')}
                </dt>
                <dd
                  className='mt-0.5 font-mono text-base font-semibold tabular-nums'
                  title={formatActivityValue(
                    weeklyAverage,
                    metric,
                    locale,
                    false
                  )}
                >
                  {formatActivityValue(
                    weeklyAverage,
                    metric,
                    locale,
                    metric !== 'cost'
                  )}
                </dd>
              </div>
              <div>
                <dt className='text-muted-foreground text-xs'>{t('Total')}</dt>
                <dd
                  className='mt-0.5 font-mono text-base font-semibold tabular-nums'
                  title={formatActivityValue(yearTotal, metric, locale, false)}
                >
                  {formatActivityValue(
                    yearTotal,
                    metric,
                    locale,
                    metric !== 'cost'
                  )}
                </dd>
              </div>
            </dl>

            <div className='space-y-3'>
              <p id={helpId} className='sr-only'>
                {t('Use arrow keys to navigate the calendar.')}
              </p>
              <div
                ref={scrollRef}
                role='region'
                aria-label={t('Token activity calendar')}
                className='overflow-x-auto overflow-y-hidden'
              >
                <table
                  ref={gridRef}
                  role='grid'
                  aria-label={t('Token activity calendar')}
                  aria-describedby={helpId}
                  className='w-full table-fixed border-separate border-spacing-[3px]'
                  style={{ minWidth: weekCount * 14 + 32 }}
                >
                  <thead>
                    <tr>
                      <th className='w-8 p-0' aria-hidden='true' />
                      {Array.from({ length: weekCount }, (_, week) => (
                        <th
                          key={week}
                          scope='col'
                          className='text-muted-foreground h-5 overflow-visible p-0 text-left text-[11px] font-normal whitespace-nowrap'
                        >
                          {months.get(week)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: 7 }, (_, weekday) => (
                      <tr key={weekday}>
                        <td className='text-muted-foreground pr-1 text-right text-[10px] leading-none font-normal whitespace-nowrap select-none'>
                          {weekday === 1 || weekday === 3 || weekday === 5
                            ? weekdayLabels[weekday]
                            : ''}
                        </td>
                        {Array.from({ length: weekCount }, (_, week) => {
                          const index = week * 7 + weekday - firstWeekday
                          const day = days[index]
                          if (!day) return <td key={week} className='p-0' />
                          const level =
                            day.value > 0 && maximum > 0
                              ? Math.ceil((day.value / maximum) * 4)
                              : 0
                          const isSelected =
                            day.timestamp === selected.timestamp
                          return (
                            <td
                              key={week}
                              aria-selected={isSelected}
                              className='p-0'
                            >
                              <Button
                                variant='default'
                                size='icon-xs'
                                aria-label={day.label}
                                aria-pressed={isSelected}
                                data-day={day.timestamp}
                                data-level={level}
                                title={day.label}
                                tabIndex={isSelected ? 0 : -1}
                                className={cn(
                                  'block aspect-square h-auto w-full min-w-0 rounded-[3px] border-0 p-0 hover:opacity-80 focus-visible:z-10 focus-visible:ring-2',
                                  isSelected &&
                                    'ring-primary/60 ring-offset-background ring-1 ring-offset-1',
                                  HEATMAP_COLORS[level]
                                )}
                                onClick={() => setSelectedDay(day.timestamp)}
                                onFocus={() => setSelectedDay(day.timestamp)}
                                onKeyDown={(event) => {
                                  const steps: Record<string, number> = {
                                    ArrowLeft: -7,
                                    ArrowRight: 7,
                                    ArrowUp: -1,
                                    ArrowDown: 1,
                                  }
                                  const step = steps[event.key]
                                  if (step == null) return
                                  event.preventDefault()
                                  const next =
                                    days[
                                      Math.max(
                                        0,
                                        Math.min(index + step, days.length - 1)
                                      )
                                    ]
                                  gridRef.current
                                    ?.querySelector<HTMLButtonElement>(
                                      `[data-day="${next.timestamp}"]`
                                    )
                                    ?.focus()
                                }}
                              />
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className='text-muted-foreground flex flex-wrap items-center justify-between gap-3 text-xs'>
                <p aria-live='polite'>{selected.label}</p>
                <div className='flex items-center gap-1' aria-hidden='true'>
                  <span>{t('Less')}</span>
                  {HEATMAP_COLORS.map((color) => (
                    <span
                      key={color}
                      className={cn('size-3 rounded-[3px]', color)}
                    />
                  ))}
                  <span>{t('More')}</span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
