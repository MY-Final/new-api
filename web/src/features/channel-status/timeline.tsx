import dayjs from 'dayjs'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { formatLatency } from '@/features/performance-metrics/lib/format'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { Policy } from './lib/policy'
import { colors, health, rate, requestBlockRules, tones } from './status'
import type { Bucket } from './types'

export function Latency(props: { ms?: number; policy: Policy }) {
  const ms = props.ms ?? 0
  let tone = tones.idle
  if (ms >= props.policy.critical_ms) tone = tones.unhealthy
  else if (ms >= props.policy.slow_ms) tone = tones.fluctuating
  else if (ms > 0) tone = tones.healthy
  return <span className={tone}>{formatLatency(ms)}</span>
}

export function Counts(props: {
  policy: Policy
  point: Pick<Bucket, 'total' | 'failed' | 'ttft_ms'>
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const point = props.point
  if (!point.total) return t('No samples')
  return (
    <span>
      {t('{{success}} succeeded · {{failed}} failed', {
        success: formatNumber(point.total - point.failed, locale),
        failed: formatNumber(point.failed, locale),
      })}{' '}
      · {rate(point, locale)}
      {point.total < props.policy.min_samples &&
        ` · ${t('Insufficient samples')}`}
      {point.ttft_ms != null && (
        <>
          {' '}
          · {t('First token')}{' '}
          <Latency ms={point.ttft_ms} policy={props.policy} />
        </>
      )}
    </span>
  )
}

export const probePattern =
  'opacity-70 bg-[repeating-linear-gradient(135deg,transparent_0_2px,var(--card)_2px_4px)]'

export function LastRequest(props: { at?: number; now: number }) {
  const { t } = useTranslation()
  if (!props.at) return null
  const time = dayjs.unix(props.at)
  return (
    <div className='text-muted-foreground flex flex-wrap items-center gap-x-1 text-sm'>
      {t('Last request')}
      <time
        dateTime={time.toISOString()}
        title={time.format('YYYY-MM-DD HH:mm:ss')}
      >
        {time.format('MM-DD HH:mm')}
      </time>
      {props.at < props.now - 900 && (
        <span className={tones.warning}>{t('Stale')}</span>
      )}
    </div>
  )
}

export function Timeline(props: {
  policy: Policy
  label: string
  series: Bucket[]
  probes?: Bucket[]
  model?: string
  recent?: boolean
  now: number
}) {
  const { t } = useTranslation()
  const [active, setActive] = useState<{ index: number; anchor: Element }>()
  const [open, setOpen] = useState(false)
  const tooltipId = useId()
  const series = props.series
  const policy = props.recent
    ? { ...props.policy, ...requestBlockRules }
    : props.policy
  const probes =
    props.probes &&
    new Map(
      props.probes
        .filter((bucket) => bucket.total)
        .map((bucket) => [bucket.at, bucket])
    )
  const index = Math.min(active?.index ?? Infinity, series.length - 1)
  const request = series[index]
  const probe = request?.total === 0 && probes?.get(request.at)
  const point = probe || request
  if (!point) {
    return (
      <span className='text-muted-foreground'>
        {props.label} · {t('No samples')}
      </span>
    )
  }
  const end = request.end_at || series[index + 1]?.at || props.now
  const timeFormat = props.recent ? 'YYYY-MM-DD HH:mm:ss' : 'MM-DD HH:mm'
  const source = probe ? t('Active probes') : props.label
  const label = props.model ? `${props.model} · ${props.label}` : props.label
  return (
    <Tooltip open={open} onOpenChange={setOpen} disableHoverablePopup>
      <TooltipTrigger
        delay={0}
        closeOnClick={false}
        onPointerLeave={() => setOpen(false)}
        onBlur={() => setOpen(false)}
        aria-describedby={open ? tooltipId : undefined}
        aria-label={`${label} · ${t('Use arrow keys to explore the timeline')}`}
        className='focus-visible:ring-ring flex h-6 min-w-0 cursor-help items-center rounded-sm focus-visible:ring-2'
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          const next = Math.max(
            0,
            Math.min(
              index + (event.key === 'ArrowLeft' ? -1 : 1),
              series.length - 1
            )
          )
          setActive({ index: next, anchor: event.currentTarget.children[next] })
          setOpen(true)
        }}
        onClick={() => setOpen(true)}
      >
        {series.map((bucket, i) => {
          const fallback = !bucket.total && probes?.get(bucket.at)
          return (
            <span
              key={props.recent ? series.length - i : props.now - bucket.at}
              aria-hidden='true'
              className='flex h-full min-w-0 flex-1 items-center px-px'
              onPointerEnter={(event) => {
                setActive({ index: i, anchor: event.currentTarget })
                setOpen(true)
              }}
              onPointerDown={(event) =>
                setActive({ index: i, anchor: event.currentTarget })
              }
            >
              <span
                className={cn(
                  'pointer-events-none h-4 w-full rounded-[3px]',
                  colors[health(fallback || bucket, policy)],
                  fallback && probePattern,
                  open &&
                    index === i &&
                    'ring-foreground/50 ring-2 ring-offset-1 ring-offset-card'
                )}
              />
            </span>
          )
        })}
      </TooltipTrigger>
      <TooltipContent
        role='tooltip'
        id={tooltipId}
        aria-live='polite'
        anchor={active?.anchor}
        className='pointer-events-none grid gap-1 py-2 text-sm wrap-anywhere tabular-nums'
      >
        <span>
          {props.model && `${props.model} · `}
          {source}
        </span>
        {point.at > 0 && (
          <span>
            {dayjs.unix(point.at).format(timeFormat)} –{' '}
            {dayjs.unix(end).format(timeFormat)}
          </span>
        )}
        <Counts point={point} policy={policy} />
      </TooltipContent>
    </Tooltip>
  )
}
