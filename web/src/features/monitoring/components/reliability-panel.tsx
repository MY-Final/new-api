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
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { LogsDrilldownLink } from '@/components/logs-drilldown-link'
import { Skeleton } from '@/components/ui/skeleton'
import { getDefaultDays } from '@/features/dashboard/lib'
import type { DashboardFilters } from '@/features/dashboard/types'
import { useStatus } from '@/hooks/use-status'
import { createServerError } from '@/lib/server-error-message'
import { computeTimeRange } from '@/lib/time'

import { getLogAnalysis, getRuntimeMetrics } from '../api'
import { DEFAULT_REALTIME_WINDOW_MINUTES } from '../constants'
import type { LogAnalysisRealtime } from '../types'
import { ChannelHealthTable } from './channel-health-table'
import { ErrorBreakdown } from './error-breakdown'
import { defaultRules, type Rules } from './operations'
import { OperationsDashboard } from './operations-overview'
import { RealtimeStrip } from './realtime-strip'

interface ReliabilityPanelProps {
  filters?: DashboardFilters
  hours?: number
  group?: string
  channel?: number
  rules?: Rules
  refetchInterval?: number | false
}

const EMPTY_REALTIME: LogAnalysisRealtime = {
  minutes: DEFAULT_REALTIME_WINDOW_MINUTES,
  consume_count: 0,
  error_count: 0,
  quota: 0,
  tokens: 0,
  active_users: 0,
  success_rate: 0,
  rpm: 0,
  tpm: 0,
}

export function ReliabilityPanel(props: ReliabilityPanelProps) {
  const { t } = useTranslation()
  const { status } = useStatus()
  const [windowMinutes, setWindowMinutes] = useState(
    DEFAULT_REALTIME_WINDOW_MINUTES
  )

  const hours = props.hours
  const custom = hours
    ? undefined
    : computeTimeRange(
        getDefaultDays(props.filters?.time_granularity),
        props.filters?.start_timestamp,
        props.filters?.end_timestamp
      )
  const scope = {
    username: props.filters?.username || undefined,
    group: props.group || undefined,
    channel: props.channel,
  }
  const runtime = useQuery({
    queryKey: ['log-analysis', 'runtime'],
    queryFn: () => getRuntimeMetrics(),
    enabled: hours !== undefined,
    refetchInterval: props.refetchInterval,
    retry: false,
  })
  const analysisQuery = useQuery({
    queryKey: ['log-analysis', 'overview', hours, custom, scope, windowMinutes],
    queryFn: async () => {
      const now = Math.floor(Date.now() / 1000)
      const range = custom ?? {
        start_timestamp: now - (hours ?? 1) * 3600 + 1,
        end_timestamp: now,
      }
      const result = await getLogAnalysis({
        ...range,
        ...scope,
        operations: hours !== undefined,
        top_limit: 10,
        realtime_minutes: windowMinutes,
      })
      if (!result.success || !result.data) {
        throw createServerError(result, t('Failed to load log analysis'))
      }
      return { data: result.data, range }
    },
    refetchInterval: props.refetchInterval,
    staleTime: 15_000,
    retry: false,
  })
  const data = analysisQuery.data?.data
  const start = new Date(
    (analysisQuery.data?.range.start_timestamp ?? 0) * 1000
  )
  const end = new Date((analysisQuery.data?.range.end_timestamp ?? 0) * 1000)
  const target = { ...scope, start, end }
  const errorLogsDisabled = status?.error_log_enabled === false

  if (hours !== undefined && analysisQuery.isLoading) {
    return <Skeleton className='h-96 w-full' />
  }

  let analysisContent: ReactNode
  if (analysisQuery.isError) {
    analysisContent = (
      <ErrorState
        className='min-h-40'
        title={t('Failed to load log analysis')}
        description={
          analysisQuery.error instanceof Error
            ? analysisQuery.error.message
            : undefined
        }
        onRetry={() => analysisQuery.refetch()}
      />
    )
  } else if (analysisQuery.isLoading || !data) {
    analysisContent = (
      <div className='space-y-2 p-4 sm:p-5'>
        <Skeleton className='h-20 w-full' />
        <Skeleton className='h-4 w-2/3' />
        <Skeleton className='h-4 w-1/2' />
      </div>
    )
  } else {
    analysisContent = <ErrorBreakdown data={data} target={target} />
  }

  return (
    <div className='space-y-3 sm:space-y-4'>
      {data?.operations ? (
        <OperationsDashboard
          data={data}
          target={target}
          runtime={runtime.data}
          rules={props.rules ?? defaultRules}
          onWindowChange={setWindowMinutes}
          errorLogsDisabled={errorLogsDisabled}
        />
      ) : (
        <RealtimeStrip
          realtime={data?.realtime ?? EMPTY_REALTIME}
          loading={analysisQuery.isLoading}
          windowMinutes={windowMinutes}
          onWindowMinutesChange={setWindowMinutes}
        />
      )}

      <div className='overflow-hidden rounded-lg border'>
        <div className='flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3 sm:px-5'>
          <div>
            <h3 className='text-sm font-semibold'>{t('Error Analysis')}</h3>
            <p className='text-muted-foreground mt-0.5 text-xs'>
              {t('Failure reasons, trends, and the busiest failing callers.')}
            </p>
          </div>
          {data && <LogsDrilldownLink {...target} errorOnly showLabel />}
        </div>

        {errorLogsDisabled ? (
          <p className='border-b px-4 py-2.5 text-xs text-amber-600 sm:px-5 dark:text-amber-400'>
            {t(
              'Error logging is disabled. Set ERROR_LOG_ENABLED=true to record failed requests.'
            )}
          </p>
        ) : null}

        {analysisContent}
      </div>

      {!analysisQuery.isError ? (
        <ChannelHealthTable
          channels={data?.channels ?? []}
          target={target}
          loading={analysisQuery.isLoading}
        />
      ) : null}
    </div>
  )
}
