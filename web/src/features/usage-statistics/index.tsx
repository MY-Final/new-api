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
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { KeyRound } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { CompactDateTimeRangePicker } from '@/features/usage-logs/components/compact-date-time-range-picker'
import { useSidebarModuleVisibility } from '@/hooks/use-sidebar-config'
import { ROLE } from '@/lib/roles'
import { dateToUnixTimestamp, getRollingDateRange } from '@/lib/time'
import { useAuthStore } from '@/stores/auth-store'

import { getMyUsage, type PersonalUsageRange } from './api'
import { TodayUsageStrip, UsageOverview } from './components/usage-overview'
import { UsageReceipt } from './components/usage-receipt'
import { UsageRequestsTable } from './components/usage-requests-table'
import {
  getDefaultUsageRange,
  getUsageMonthRange,
  isRangeCoveringToday,
} from './lib/usage-range'

const MAX_USAGE_RANGE_DAYS = 31

export function UsageStatistics({
  period,
}: {
  period?: 'month' | 'previous' | 'all'
}) {
  const navigate = useNavigate({ from: '/usage/' })
  const { t } = useTranslation()
  const user = useAuthStore((state) => state.auth.user)
  const userId = user?.id
  const visible = useSidebarModuleVisibility()
  const [todayRange] = useState(() => getRollingDateRange(0))
  const [customRange, setCustomRange] = useState(() => getDefaultUsageRange())
  const selectedRange = useMemo(() => {
    if (!period) return customRange
    if (period === 'all') return undefined
    return getUsageMonthRange(
      period === 'month' ? 'current' : 'previous',
      todayRange.end
    )
  }, [period, customRange, todayRange])
  const todayParams = {
    start_timestamp: dateToUnixTimestamp(todayRange.start),
    end_timestamp: dateToUnixTimestamp(todayRange.end),
  }
  const selectedParams: PersonalUsageRange = selectedRange
    ? {
        start_timestamp: dateToUnixTimestamp(selectedRange.start),
        end_timestamp: dateToUnixTimestamp(selectedRange.end),
      }
    : { all_time: true, end_timestamp: todayParams.end_timestamp }
  const showTodayStrip = !selectedRange || !isRangeCoveringToday(selectedRange)

  const todayQuery = useQuery({
    queryKey: ['usage-statistics', 'my', userId, 'today', todayParams],
    queryFn: async () => {
      const result = await getMyUsage(todayParams)
      if (!result.success || !result.data) {
        throw new Error(result.message || t('Failed to load usage details'))
      }
      return result.data
    },
    staleTime: 30_000,
    enabled: showTodayStrip,
  })
  const usageQuery = useQuery({
    queryKey: ['usage-statistics', 'my', userId, selectedParams],
    queryFn: async () => {
      const result = await getMyUsage(selectedParams)
      if (!result.success || !result.data) {
        throw new Error(result.message || t('Failed to load usage details'))
      }
      return result.data
    },
    staleTime: 30_000,
    ...(period === 'all' && { refetchOnWindowFocus: false, retry: false }),
  })

  const handleRangeChange = (nextRange: { start?: Date; end?: Date }) => {
    if (!nextRange.start || !nextRange.end) return
    const rangeSeconds =
      dateToUnixTimestamp(nextRange.end) - dateToUnixTimestamp(nextRange.start)
    if (rangeSeconds < 0 || rangeSeconds > MAX_USAGE_RANGE_DAYS * 86400) {
      toast.error(
        t('Date range cannot exceed {{days}} days', {
          days: MAX_USAGE_RANGE_DAYS,
        })
      )
      return
    }
    setCustomRange({ start: nextRange.start, end: nextRange.end })
    if (period) void navigate({ search: {} })
  }

  const today = todayQuery.data?.summary
  const summary = usageQuery.data?.summary
  const hasUsage = Boolean(
    summary?.request_count || summary?.consumed_quota || summary?.refunded_quota
  )
  let usageContent: ReactNode
  if (usageQuery.isError) {
    usageContent = (
      <ErrorState
        title={t('Failed to load usage details')}
        description={
          usageQuery.error instanceof Error
            ? usageQuery.error.message
            : undefined
        }
        onRetry={() => usageQuery.refetch()}
      />
    )
  } else if (usageQuery.data && hasUsage) {
    const firstDay = usageQuery.data.daily[0]?.day
    const timeline =
      selectedRange ??
      (firstDay
        ? { start: new Date(`${firstDay}T00:00:00Z`), end: todayRange.end }
        : undefined)
    usageContent = <UsageOverview data={usageQuery.data} range={timeline} />
  } else if (usageQuery.data) {
    usageContent = (
      <EmptyState
        bordered
        icon={KeyRound}
        title={t('No usage data')}
        description={t(
          'Usage appears here after you make your first API request.'
        )}
        action={
          visible('/keys') && (
            <Button render={<Link to='/keys' search={{ action: 'create' }} />}>
              {t('Create API Key')}
            </Button>
          )
        }
      />
    )
  } else {
    usageContent = (
      <div className='space-y-6' aria-busy='true' aria-label={t('Loading...')}>
        <div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
          {Array.from({ length: 8 }, (_, index) => (
            <div
              key={index}
              className='bg-card space-y-2.5 rounded-xl border p-4 shadow-xs'
            >
              <Skeleton className='h-3.5 w-20' />
              <Skeleton className='h-6 w-28' />
            </div>
          ))}
        </div>
        <div className='grid gap-3 lg:grid-cols-3'>
          {Array.from({ length: 3 }, (_, index) => (
            <div
              key={index}
              className='bg-card rounded-xl border p-4 shadow-xs'
            >
              <Skeleton className='mb-3 h-4 w-24' />
              <Skeleton className='h-48 w-full' />
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Usage Statistics')}</SectionPageLayout.Title>
      <SectionPageLayout.Content>
        <div className='mx-auto w-full max-w-7xl space-y-6'>
          <div
            className='flex flex-wrap items-center gap-2'
            role='group'
            aria-label={t('Date Range')}
          >
            {(
              [
                ['all', t('All time')],
                ['month', t('Current month')],
                ['previous', t('Previous month')],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                size='sm'
                variant={period === value ? 'default' : 'outline'}
                aria-pressed={period === value}
                onClick={() => void navigate({ search: { period: value } })}
              >
                {label}
              </Button>
            ))}
            <CompactDateTimeRangePicker
              start={selectedRange?.start}
              end={selectedRange?.end}
              onChange={handleRangeChange}
              maxRangeDays={MAX_USAGE_RANGE_DAYS}
              className='w-full sm:w-auto sm:max-w-full'
            />
            <UsageReceipt
              data={
                hasUsage && !usageQuery.isError ? usageQuery.data : undefined
              }
              range={selectedRange}
            />
          </div>
          {showTodayStrip && today && <TodayUsageStrip summary={today} />}

          {usageContent}

          {!usageQuery.isError &&
            usageQuery.data &&
            usageQuery.data.summary.request_count > 0 && (
              <section className='space-y-3'>
                <h3 className='text-sm font-semibold'>
                  {t('Request Details')}
                </h3>
                <UsageRequestsTable
                  key={`${userId}-${selectedParams.start_timestamp}-${selectedParams.end_timestamp}`}
                  endpoint='/api/statistics/my/requests'
                  params={selectedParams}
                  queryKey={`my-requests-${userId}`}
                  logs={
                    visible('/usage-logs')
                      ? {
                          ...(selectedRange ?? { end: todayRange.end }),
                          username:
                            user && user.role >= ROLE.ADMIN
                              ? user.username
                              : undefined,
                        }
                      : undefined
                  }
                />
              </section>
            )}
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
