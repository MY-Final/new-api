import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { formatLatency } from '@/features/performance-metrics/lib/format'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber, formatTimestampToDate } from '@/lib/format'
import { cn } from '@/lib/utils'

import {
  groupHistoryBlock,
  groupSuccessRate,
  historySlots,
} from '../lib/group-health'
import type { GroupHealth } from '../types'

function segmentClass(samples: GroupHealth['samples']) {
  if (!samples.length) return 'bg-muted-foreground/15'
  if (samples.every((sample) => sample.ok)) {
    return 'bg-emerald-600 dark:bg-emerald-500'
  }
  if (samples.some((sample) => sample.ok)) return 'bg-amber-500'
  return 'bg-red-500'
}

export function GroupHealthBar(props: {
  group: string
  health?: GroupHealth
  compact?: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [active, setActive] = useState<{
    offset: number
    anchor: HTMLSpanElement
  }>()
  const [open, setOpen] = useState(false)
  const samples = props.health?.samples ?? []
  if (!samples.length) {
    return <span className='text-muted-foreground text-xs'>{t('No data')}</span>
  }

  const rate = groupSuccessRate(props.health)
  const percentage = `${formatNumber(rate, locale)}%`
  const firstToken = props.health?.ttft_ms
  const total = samples.length
  const selected = groupHistoryBlock(samples, active?.offset ?? 0)
  const successes = selected.filter((sample) => sample.ok).length
  const counts = t('{{success}} succeeded · {{failed}} failed', {
    success: formatNumber(successes, locale),
    failed: formatNumber(selected.length - successes, locale),
  })
  const sampleLabel = t('Last {{total}} requests', {
    total: formatNumber(total, locale),
  })
  let status = t('Healthy')
  if (rate < 98) status = t('Fluctuating')
  if (rate < 90) status = t('Unhealthy')
  const score = (
    <span
      className={cn(
        'shrink-0 font-semibold',
        rate >= 98 && 'text-emerald-700 dark:text-emerald-400',
        rate >= 90 && rate < 98 && 'text-amber-700 dark:text-amber-400',
        rate < 90 && 'text-red-700 dark:text-red-400'
      )}
    >
      {!props.compact && `${status} `}
      {percentage}
    </span>
  )

  return (
    <span
      className={cn(
        'flex w-full min-w-0 text-xs font-normal tabular-nums',
        props.compact ? 'items-center gap-2 text-[11px]' : 'flex-col gap-1'
      )}
    >
      {!props.compact && (
        <span className='text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1'>
          {score}
          {firstToken != null && firstToken > 0 && (
            <span>
              {t('Upstream response')} {formatLatency(firstToken)}
            </span>
          )}
          <span>{sampleLabel}</span>
        </span>
      )}
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger
          delay={500}
          closeOnClick={false}
          render={
            <span
              role='img'
              aria-label={`${props.group} · ${sampleLabel} · ${percentage}`}
              className='flex min-w-0 flex-1 cursor-help items-center self-stretch'
            />
          }
        >
          {historySlots.map((offset) => (
            <span
              key={offset}
              aria-hidden='true'
              className={cn(
                'flex min-w-0 flex-1 items-center',
                props.compact ? 'h-4 px-px' : 'h-5 px-[1.5px]'
              )}
              onPointerEnter={(event) =>
                setActive({ offset, anchor: event.currentTarget })
              }
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                setActive({ offset, anchor: event.currentTarget })
                setOpen(true)
              }}
            >
              <span
                className={cn(
                  'pointer-events-none w-full',
                  props.compact ? 'h-2 rounded-full' : 'h-2.5 rounded-full',
                  segmentClass(groupHistoryBlock(samples, offset)),
                  open &&
                    active?.offset === offset &&
                    'ring-foreground/40 ring-2 ring-offset-1'
                )}
              />
            </span>
          ))}
        </TooltipTrigger>
        <TooltipContent
          anchor={active?.anchor}
          className='pointer-events-none grid min-w-48 gap-1.5 px-3 py-2 tabular-nums'
        >
          <span className='font-medium [overflow-wrap:anywhere]'>
            {props.group}
          </span>
          {selected.length ? (
            <>
              <span className='text-[11px] opacity-80'>
                {formatTimestampToDate(selected[0].at)} –{' '}
                {formatTimestampToDate(selected.at(-1)?.at)}
              </span>
              <span className='flex gap-1'>
                {[...selected.entries()].map(([position, sample]) => (
                  <span
                    key={`${sample.at}:${position}`}
                    className={cn(
                      'h-1.5 flex-1 rounded-xs',
                      sample.ok ? 'bg-emerald-500' : 'bg-red-500'
                    )}
                  />
                ))}
              </span>
              <span>{counts}</span>
            </>
          ) : (
            <span>{t('No data')}</span>
          )}
          <span className='border-background/20 border-t pt-1.5'>
            {sampleLabel} · {percentage}
          </span>
        </TooltipContent>
      </Tooltip>
      {props.compact && score}
    </span>
  )
}
