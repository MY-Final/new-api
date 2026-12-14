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
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import {
  dateToUnixTimestamp,
  formatDateTimeObject,
  getRollingDateRange,
} from '@/lib/time'
import { useAuthStore } from '@/stores/auth-store'

import { getUserQuotaDates } from '../../api'
import { detectQuickRangeDays } from '../../lib/filters'
import { buildDashboardAnalytics } from '../../lib/operations'
import { DateRangePresets } from '../date-range-presets'
import { ConsumptionDistributionChart } from '../models/consumption-distribution-chart'
import { RecentUsage } from '../models/recent-usage'
import { ModelDistribution } from './model-distribution'
import { OperationsStrip } from './operations-strip'
import { OverviewMetrics } from './overview-metrics'
import { TopSpendersPanel } from './top-spenders-panel'
import { TokenSeries, UserUsageTrend } from './usage-series'

export function SummaryCards({ detailed = false }: { detailed?: boolean }) {
  const { t } = useTranslation()
  const user = useAuthStore((state) => state.auth.user)
  const isAdmin = Number(user?.role) >= ROLE.ADMIN
  const scope = isAdmin ? t('All users') : t('My usage')
  const [range, setRange] = useState(() => getRollingDateRange(0))
  const [interval, setIntervalChoice] = useState<'day' | 'hour'>()
  const granularity =
    interval ??
    (range.end.getTime() - range.start.getTime() > 2 * 86400000
      ? 'day'
      : 'hour')
  const start = dateToUnixTimestamp(range.start)
  const end = dateToUnixTimestamp(range.end)
  const query = useQuery({
    queryKey: ['dashboard', 'overview', 'usage', isAdmin, user?.id, start, end],
    queryFn: async () =>
      requireServerSuccess(
        await getUserQuotaDates(
          {
            start_timestamp: start,
            end_timestamp: end,
            overview: true,
          },
          isAdmin
        )
      ),
    enabled: Boolean(user),
    staleTime: 30_000,
    retry: false,
  })
  const analytics = useMemo(
    () => buildDashboardAnalytics(query.data?.data ?? [], granularity, range),
    [query.data, granularity, range]
  )

  return (
    <section
      aria-label={t('Usage at a glance')}
      className='flex min-w-0 flex-col gap-4'
    >
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex min-w-0 flex-col gap-1.5'>
          <div className='flex flex-wrap items-center gap-2'>
            <h2 className='text-lg font-semibold'>{t('Usage at a glance')}</h2>
            <Badge variant='outline'>{detailed ? scope : t('Today')}</Badge>
          </div>
          {detailed && (
            <p className='text-muted-foreground text-xs leading-relaxed tabular-nums'>
              {formatDateTimeObject(range.start)} —{' '}
              {formatDateTimeObject(range.end)}
              <span className='mx-2' aria-hidden='true'>
                ·
              </span>
              {t('Usage totals are aggregated by hour')}
            </p>
          )}
        </div>
        <div className='flex max-w-full flex-wrap items-center gap-2'>
          {detailed && (
            <>
              {' '}
              <DateRangePresets
                range={range}
                onChange={setRange}
                variant='segmented'
              />
              <Tabs
                value={granularity}
                onValueChange={(value) =>
                  setIntervalChoice(value === 'day' ? 'day' : 'hour')
                }
              >
                <TabsList aria-label={t('Time Granularity')}>
                  <TabsTrigger value='hour'>{t('Hour')}</TabsTrigger>
                  <TabsTrigger value='day'>{t('Day')}</TabsTrigger>
                </TabsList>
              </Tabs>
            </>
          )}
          <Button
            variant='outline'
            size='icon-sm'
            title={t('Refresh')}
            aria-label={t('Refresh')}
            disabled={query.isFetching}
            onClick={() => {
              const next = getRollingDateRange(
                detectQuickRangeDays(range.start, range.end) ?? 0
              )
              if (dateToUnixTimestamp(next.end) === end) void query.refetch()
              else setRange(next)
            }}
          >
            <RefreshCw
              className={query.isFetching ? 'animate-spin' : undefined}
            />
          </Button>
          {!detailed && (
            <Button
              variant='outline'
              size='sm'
              render={
                <Link to='/dashboard/$section' params={{ section: 'usage' }} />
              }
            >
              {t('Dashboard')}
              <ArrowUpRight data-icon='inline-end' />
            </Button>
          )}
        </div>
      </div>
      <OverviewMetrics
        stats={query.data?.overview}
        summary={analytics.summary}
        loading={query.isLoading}
        error={query.isError}
        admin={isAdmin}
        detailed={detailed}
      />
      {detailed && isAdmin && <OperationsStrip range={range} />}
      {query.isError && (
        <ErrorState
          title={t('Failed to load statistics')}
          onRetry={() => void query.refetch()}
          className='min-h-72 rounded-xl border'
        />
      )}
      {detailed && !query.isError && (
        <>
          <div className='grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2'>
            <ModelDistribution
              models={analytics.models}
              admin={isAdmin}
              loading={query.isLoading}
              range={range}
            />
            <ConsumptionDistributionChart
              data={analytics}
              loading={query.isLoading}
              defaultChartType='area'
              timeGranularity={granularity}
              tokenSeries={
                <TokenSeries
                  timeline={analytics.timeline}
                  granularity={granularity}
                />
              }
            />
          </div>
          {isAdmin ? (
            <div className='grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'>
              <UserUsageTrend
                range={range}
                timeline={analytics.timeline}
                granularity={granularity}
              />
              <TopSpendersPanel range={range} />
            </div>
          ) : (
            <RecentUsage range={range} refetchInterval={false} />
          )}
        </>
      )}
    </section>
  )
}
