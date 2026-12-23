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
import { CircleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import {
  dotColorMap,
  textColorMap,
  type StatusVariant,
} from '@/components/status-badge'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { toIntlLocale } from '@/i18n/languages'
import { formatUseTime } from '@/lib/format'
import { cn } from '@/lib/utils'

import {
  formatStageTime,
  formatTimingBreakdown,
  getFirstResponseTimeColor,
  getLogTiming,
  getResponseTimeColor,
} from '../lib/format'
import type { LogOtherData } from '../types'

/**
 * Softened fills for the full-height timing bar. The bar sits directly beside
 * dense numeric text, so the saturated `dotColorMap` tones (tuned for small
 * dots and badges) read as too high-contrast at that size; a translucent fill
 * keeps the status legible while matching the page's muted palette.
 */
const barColorMap: Record<StatusVariant, string> = {
  ...dotColorMap,
  success: 'bg-success/90',
  warning: 'bg-warning/80',
  danger: 'bg-destructive/80',
  neutral: 'bg-neutral/80',
}

interface TimingMetricsCellProps {
  isAdmin: boolean
  useTimeSec: number
  completionTokens: number
  other: LogOtherData | null
  isStream: boolean
  className?: string
  /**
   * `bar` (default) draws a full-height color segment beside the labels,
   * matching the dense desktop table. `dot` swaps that segment for small
   * status dots inline with each label, matching the lighter-weight status
   * indicator used elsewhere on the mobile card.
   */
  indicator?: 'bar' | 'dot'
  compact?: boolean
}

function TimingRow(props: {
  label: string
  value: string
  variant?: StatusVariant
  dot?: boolean
}) {
  return (
    <div className='flex items-baseline justify-between gap-1.5'>
      <dt className='text-muted-foreground flex items-center gap-1.5'>
        {props.dot && (
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              props.variant && dotColorMap[props.variant]
            )}
          />
        )}
        {props.label}
      </dt>
      <dd
        className={cn(
          'whitespace-nowrap',
          props.variant && textColorMap[props.variant]
        )}
      >
        {props.value}
      </dd>
    </div>
  )
}

export function TimingMetricsCell(props: TimingMetricsCellProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const indicator = props.indicator ?? 'bar'
  const showFirstToken = props.isStream
  const timing = getLogTiming(props.other)
  const breakdown = formatTimingBreakdown(
    props.isAdmin ? timing.stages : undefined,
    locale,
    t
  )
  const hasBreakdown = breakdown.length > 0
  const legacyFrt = props.other?.frt
  const firstMs =
    timing.firstOutput ??
    timing.firstResponse ??
    (legacyFrt != null && legacyFrt > 0 ? legacyFrt : undefined)
  const firstTokenSeconds = firstMs == null ? null : firstMs / 1000
  let firstLabel = t('First token')
  if (timing.firstOutput == null && timing.total != null) {
    firstLabel =
      timing.firstResponse == null ? t('Relay FRT') : t('First response')
  }
  const totalSeconds =
    timing.total == null ? props.useTimeSec : timing.total / 1000
  const firstTokenVariant: StatusVariant =
    firstTokenSeconds == null
      ? 'neutral'
      : getFirstResponseTimeColor(firstTokenSeconds)
  const totalTimeVariant = getResponseTimeColor(
    totalSeconds,
    props.completionTokens
  )
  const duration = (ms: number) =>
    hasBreakdown ? formatStageTime(ms, locale) : formatUseTime(ms / 1000)
  const firstTokenLabel = firstMs == null ? t('N/A') : duration(firstMs)
  const totalTimeLabel = duration(timing.total ?? props.useTimeSec * 1000)

  return (
    <div
      data-detailed={hasBreakdown || undefined}
      className={cn(
        'flex items-stretch gap-2 text-xs leading-tight tabular-nums',
        hasBreakdown && !props.compact && 'w-max',
        props.compact && hasBreakdown && 'grid grid-cols-2 gap-3',
        props.className
      )}
    >
      {indicator === 'bar' && (
        <span
          aria-hidden
          className={cn(
            'flex w-1 shrink-0 flex-col overflow-hidden rounded-full',
            !showFirstToken && barColorMap[totalTimeVariant]
          )}
        >
          {showFirstToken && (
            <>
              <span className={cn('flex-1', barColorMap[firstTokenVariant])} />
              <span className={cn('flex-1', barColorMap[totalTimeVariant])} />
            </>
          )}
        </span>
      )}
      <dl
        className={cn(
          'text-muted-foreground flex min-h-8 flex-col justify-center gap-0.5',
          hasBreakdown && !props.compact && 'min-w-[7.5em]',
          props.compact &&
            !hasBreakdown &&
            'min-h-0 flex-row flex-wrap items-center justify-end gap-x-2.5 gap-y-1'
        )}
      >
        {showFirstToken && (
          <TimingRow
            label={firstLabel}
            value={firstTokenLabel}
            variant={firstTokenVariant}
            dot={indicator === 'dot'}
          />
        )}
        <TimingRow
          label={timing.total == null ? t('Duration') : t('Total time')}
          value={totalTimeLabel}
          variant={totalTimeVariant}
          dot={indicator === 'dot'}
        />
        {timing.beforeRelay != null && (
          <TimingRow
            label={t('Pre-relay')}
            value={duration(timing.beforeRelay)}
            dot={indicator === 'dot' && hasBreakdown}
          />
        )}
      </dl>
      {hasBreakdown && (
        <dl
          className={cn(
            'border-border/70 flex flex-col justify-center gap-0.5 border-s ps-3',
            !props.compact && 'ms-1 min-w-[7em]'
          )}
        >
          {breakdown.map(({ label, value }) => (
            <TimingRow key={label} label={label} value={value} />
          ))}
        </dl>
      )}
    </div>
  )
}

interface StreamTpsCellProps {
  isStream: boolean
  compact?: boolean
  /** Task logs are asynchronous jobs; stream vs non-stream does not apply. */
  isTask?: boolean
  /** The task request returned its result inline, so it is a synchronous call. */
  isSyncTask?: boolean
  tokensPerSecond?: number | null
  streamStatus?: LogOtherData['stream_status']
  className?: string
}

export function StreamTpsCell(props: StreamTpsCellProps) {
  const { t } = useTranslation()
  const showStreamError =
    props.isStream && props.streamStatus && props.streamStatus.status !== 'ok'
  const tpsLabel =
    props.tokensPerSecond != null
      ? `${Math.round(props.tokensPerSecond)} t/s`
      : '—'
  let streamLabel = props.isStream ? t('Stream') : t('Non-stream')
  if (props.isTask) {
    streamLabel = props.isSyncTask ? t('Sync') : t('Async')
  }

  return (
    <div
      className={cn(
        'flex shrink-0 flex-col items-start justify-center gap-0.5 text-xs leading-tight',
        props.compact && 'flex-row flex-wrap items-center gap-1.5',
        props.className
      )}
    >
      <span
        className={cn(
          'inline-flex items-center gap-1 font-medium',
          props.isStream ? 'text-info' : 'text-muted-foreground'
        )}
      >
        {streamLabel}
        {showStreamError && (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger
                render={<CircleAlert className='text-destructive size-3' />}
              />
              <TooltipContent>
                <div className='space-y-0.5 text-xs'>
                  <p>
                    {t('Stream Status')}: {t('Error')}
                  </p>
                  <p>{props.streamStatus?.end_reason || 'unknown'}</p>
                  {(props.streamStatus?.error_count ?? 0) > 0 && (
                    <p>
                      {t('Soft Errors')}: {props.streamStatus?.error_count}
                    </p>
                  )}
                </div>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
      </span>
      {(!props.compact ||
        (props.isStream && props.tokensPerSecond != null)) && (
        <span className='text-muted-foreground/60 px-0.5 tabular-nums'>
          {tpsLabel}
        </span>
      )}
    </div>
  )
}
