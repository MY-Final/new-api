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

import { colors, health, rate } from './status'
import type { Bucket } from './types'

export function Counts(props: {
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
      {point.ttft_ms != null &&
        ` · ${t('First token')} ${formatLatency(point.ttft_ms)}`}
    </span>
  )
}

export function Timeline(props: {
  label: string
  series: Bucket[]
  now: number
}) {
  const { t } = useTranslation()
  const [active, setActive] = useState<{ index: number; anchor: Element }>()
  const [open, setOpen] = useState(false)
  const tooltipId = useId()
  const series = props.series
  const index = active?.index ?? series.length - 1
  const point = series[index]
  if (!point) {
    return (
      <span className='text-muted-foreground'>
        {props.label} · {t('No samples')}
      </span>
    )
  }
  const end = series[index + 1]?.at ?? props.now
  return (
    <Tooltip open={open} onOpenChange={setOpen} disableHoverablePopup>
      <TooltipTrigger
        delay={0}
        closeOnClick={false}
        onPointerLeave={() => setOpen(false)}
        onBlur={() => setOpen(false)}
        aria-describedby={open ? tooltipId : undefined}
        aria-label={`${props.label} · ${t('Use arrow keys to explore the timeline')}`}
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
        {series.map((bucket, i) => (
          <span
            key={props.now - bucket.at}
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
                colors[health(bucket)],
                open &&
                  index === i &&
                  'ring-foreground/50 ring-2 ring-offset-1 ring-offset-card'
              )}
            />
          </span>
        ))}
      </TooltipTrigger>
      <TooltipContent
        role='tooltip'
        id={tooltipId}
        aria-live='polite'
        anchor={active?.anchor}
        className='pointer-events-none grid gap-1 py-2 tabular-nums'
      >
        <span>
          {props.label} · {dayjs.unix(point.at).format('MM-DD HH:mm')} –{' '}
          {dayjs.unix(end).format('MM-DD HH:mm')}
        </span>
        <Counts point={point} />
      </TooltipContent>
    </Tooltip>
  )
}
