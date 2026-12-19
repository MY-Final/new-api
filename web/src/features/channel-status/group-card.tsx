import dayjs from 'dayjs'
import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { GroupMultiplierBadge } from '@/components/group-badge'
import { Button } from '@/components/ui/button'
import { formatLatency } from '@/features/performance-metrics/lib/format'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { colors, health, rate, targetKey, tones, totals } from './status'
import { CategoryMark } from './target-card'
import { Timeline } from './timeline'
import type { Target } from './types'
import { useHealthLabels } from './use-health-labels'

export function GroupCard(props: {
  rows: Target[]
  now: number
  period: string
  onDetails: (key: string) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const labels = useHealthLabels()
  const first = props.rows[0]
  const state = health(totals(props.rows.map((row) => row.recent)))
  const requests = totals(props.rows.flatMap((row) => row.requests))
  const start = first.requests[0]?.at
  return (
    <article className='bg-card text-card-foreground min-w-0 rounded-xl border p-4 text-xs tabular-nums shadow-xs'>
      <header className='flex flex-wrap items-center gap-2'>
        <h3
          className='min-w-0 truncate text-base font-semibold'
          title={first.group}
        >
          {first.group}
        </h3>
        <GroupMultiplierBadge ratio={first.ratio} className='text-xs' />
        <span
          title={t('Last 15 minutes')}
          className={cn(
            'ms-auto flex items-center gap-1.5 font-medium',
            tones[state]
          )}
        >
          <span className={cn('size-2 rounded-full', colors[state])} />
          {state === 'idle'
            ? `${t('Last 15 minutes')} · ${labels[state]}`
            : labels[state]}
        </span>
      </header>
      <div className='text-muted-foreground mt-3 grid grid-cols-[minmax(0,1fr)_auto_auto] items-end gap-x-3 gap-y-2'>
        <span>{t('Real requests')}</span>
        <span className='text-end' title={props.period}>
          {t('Success rate')}
        </span>
        <span className='text-end'>{t('Avg. first token')}</span>
        {props.rows.map((row) => {
          const points = totals(row.requests)
          return (
            <div
              key={row.model}
              className='col-span-full grid grid-cols-subgrid gap-y-0.5'
            >
              <Button
                variant='link'
                size='sm'
                className='text-foreground h-auto min-w-0 justify-start gap-1.5 p-0 text-xs'
                aria-haspopup='dialog'
                aria-label={row.model}
                onClick={() => props.onDetails(targetKey(row))}
              >
                {row.categories[0] && (
                  <CategoryMark category={row.categories[0]} />
                )}
                <span className='truncate' title={row.model}>
                  {row.model}
                </span>
              </Button>
              <span
                className={cn('text-end font-semibold', tones[health(points)])}
              >
                {rate(points, locale)}
              </span>
              <span className='text-foreground text-end font-medium'>
                {formatLatency(row.window_ttft_ms ?? 0)}
              </span>
              <div className='col-span-full grid min-w-0'>
                <Timeline
                  label={`${row.model} · ${t('Real requests')}`}
                  series={row.requests}
                  now={props.now}
                />
              </div>
            </div>
          )
        })}
      </div>
      {props.rows
        .filter((row) => row.probe_enabled)
        .map((row) => (
          <div
            key={row.model}
            className='text-muted-foreground mt-2 grid gap-1 border-t pt-3'
          >
            <div className='flex items-center gap-2'>
              <span className='truncate'>
                {t('Active probes')} · {row.model}
              </span>
              <span className='ms-auto'>
                {rate(totals(row.probes), locale)}
              </span>
            </div>
            <Timeline
              label={`${row.model} · ${t('Active probes')}`}
              series={row.probes}
              now={props.now}
            />
          </div>
        ))}
      <div className='text-muted-foreground flex justify-between text-[11px]'>
        <span>{start != null && dayjs.unix(start).format('MM-DD HH:mm')}</span>
        {t('Now')}
      </div>
      <footer className='text-muted-foreground mt-3 flex flex-wrap items-center justify-between gap-x-2 border-t pt-2'>
        <span>
          {t('{{total}} requests · {{failed}} failed', {
            total: formatNumber(requests.total, locale),
            failed: formatNumber(requests.failed, locale),
          })}
        </span>
        <Button
          variant='link'
          size='sm'
          className='px-0'
          aria-haspopup='dialog'
          onClick={() => props.onDetails(targetKey(first))}
        >
          {t('View details')}
          <ChevronRight aria-hidden />
        </Button>
      </footer>
    </article>
  )
}
