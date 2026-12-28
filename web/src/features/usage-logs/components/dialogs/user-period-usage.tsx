import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { getAdminUserUsage } from '@/features/usage-statistics/api'
import {
  ModelUsageTable,
  SummaryMetrics,
} from '@/features/usage-statistics/components/usage-overview'
import dayjs from '@/lib/dayjs'
import { dateToUnixTimestamp, getStartOfDay } from '@/lib/time'

import { CompactDateTimeRangePicker } from '../compact-date-time-range-picker'

type Period = 'today' | 'week' | 'month' | 'all' | 'custom'

function preset(period: Exclude<Period, 'custom'>) {
  const end = new Date()
  const start = getStartOfDay(end)
  if (period === 'month') start.setDate(1)
  if (period === 'week') {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
  }
  return { period, start, end }
}

export function UserPeriodUsage({ userId }: { userId: number }) {
  const { t } = useTranslation()
  const [range, setRange] = useState<{
    period: Period
    start: Date
    end: Date
  }>(() => preset('today'))
  const end_timestamp = dateToUnixTimestamp(range.end)
  const params =
    range.period === 'all'
      ? { all_time: true as const, end_timestamp }
      : { start_timestamp: dateToUnixTimestamp(range.start), end_timestamp }
  const query = useQuery({
    queryKey: ['usage-logs', 'user-period', userId, params],
    queryFn: async () => {
      const result = await getAdminUserUsage(userId, params)
      if (!result.success || !result.data) {
        throw new Error(result.message || t('Failed to load usage details'))
      }
      return result.data
    },
    meta: { errorToast: false },
  })
  return (
    <section className='space-y-3'>
      <div
        className='flex flex-wrap items-center gap-2'
        role='group'
        aria-label={t('Date Range')}
      >
        {(
          [
            ['today', t('Today')],
            ['week', t('This week')],
            ['month', t('Current month')],
            ['all', t('All time')],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            size='sm'
            variant={range.period === value ? 'default' : 'outline'}
            aria-pressed={range.period === value}
            onClick={() => setRange(preset(value))}
          >
            {label}
          </Button>
        ))}
        <CompactDateTimeRangePicker
          className='w-auto'
          customOnly
          active={range.period === 'custom'}
          maxRangeDays={31}
          start={range.start}
          end={range.end}
          onChange={({ start, end }) => {
            if (start && end && end >= start) {
              setRange({ period: 'custom', start, end })
            }
          }}
        />
        <span className='text-muted-foreground text-xs tabular-nums sm:ml-auto'>
          {range.period === 'all'
            ? t('All time')
            : dayjs(range.start).format('YYYY-MM-DD HH:mm:ss')}{' '}
          – {dayjs(range.end).format('YYYY-MM-DD HH:mm:ss')}
        </span>
      </div>
      {query.isLoading && <LoadingState size='sm' />}
      {query.isError && (
        <ErrorState
          title={t('Failed to load usage details')}
          onRetry={() => void query.refetch()}
        />
      )}
      {query.data && (
        <div className='space-y-4'>
          <SummaryMetrics summary={query.data.summary} />
          <ModelUsageTable
            data={query.data.models ?? []}
            header={
              <h4 className='text-sm font-semibold'>{t('Usage by Model')}</h4>
            }
          />
        </div>
      )}
    </section>
  )
}
