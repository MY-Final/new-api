import dayjs from 'dayjs'
import { ChevronRight, ChevronsUpDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { GroupMultiplierBadge } from '@/components/group-badge'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { Policy } from './lib/policy'
import {
  colors,
  groupHealth,
  health,
  rate,
  targetKey,
  tones,
  totals,
} from './status'
import { CategoryMark } from './target-card'
import { Latency, Timeline } from './timeline'
import type { Target } from './types'
import { useHealthLabels } from './use-health-labels'

export function GroupCard(props: {
  policy: Policy
  rows: Target[]
  now: number
  period: string
  onDetails: (key: string) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const labels = useHealthLabels()
  const first = props.rows[0]
  const state = groupHealth(props.rows, props.policy)
  const requests = totals(props.rows.flatMap((row) => row.requests))
  const start = first.requests[0]?.at
  return (
    <article className='bg-card text-card-foreground flex min-w-0 flex-col rounded-xl border p-4 text-xs tabular-nums shadow-xs'>
      <header className='flex h-6 items-center gap-2'>
        <h3
          className='min-w-0 truncate text-base font-semibold'
          title={first.group}
        >
          {first.group}
        </h3>
        <GroupMultiplierBadge ratio={first.ratio} className='text-xs' />
        <span
          title={`${t('Last 15 minutes')} · ${labels[state]}`}
          className={cn(
            'ms-auto flex max-w-[35%] shrink-0 items-center gap-1.5 font-medium',
            tones[state]
          )}
        >
          <span className={cn('size-2 shrink-0 rounded-full', colors[state])} />
          <span className='truncate'>{labels[state]}</span>
        </span>
      </header>
      <div className='text-muted-foreground mt-3 grid grid-cols-[minmax(0,1fr)_4rem_5rem] items-end gap-x-2 gap-y-2'>
        <span className='flex items-center gap-1.5'>
          {t('Real requests')}
          {props.rows.length > 3 && (
            <span className='inline-flex items-center gap-0.5 font-medium'>
              {formatNumber(props.rows.length, locale)}
              <ChevronsUpDown className='size-3' aria-hidden />
            </span>
          )}
        </span>
        <span className='text-end' title={props.period}>
          {t('Success rate')}
        </span>
        <span className='text-end' title={props.period}>
          {t('TTFT P50')}
        </span>
        <div
          role='group'
          aria-label={t('Models')}
          className='col-span-full grid max-h-[9.25rem] snap-y grid-cols-subgrid gap-y-2 overflow-x-hidden overflow-y-auto'
        >
          {props.rows.map((row) => {
            const points = totals(row.requests)
            return (
              <div
                key={row.model}
                className='col-span-full grid snap-start grid-cols-subgrid items-center gap-y-0.5'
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
                  className={cn(
                    'text-end font-semibold',
                    tones[health(points, props.policy)]
                  )}
                >
                  {rate(points, locale)}
                </span>
                <span className='text-foreground text-end font-medium'>
                  <Latency ms={row.p50_ttft_ms} policy={props.policy} />
                </span>
                <div className='col-span-full grid min-w-0'>
                  <Timeline
                    policy={props.policy}
                    label={`${row.model} · ${t('Real requests')}`}
                    series={row.requests}
                    now={props.now}
                  />
                </div>
              </div>
            )
          })}
        </div>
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
              <span
                className={cn(
                  'ms-auto',
                  tones[health(totals(row.probes), props.policy)]
                )}
              >
                {rate(totals(row.probes), locale)}
              </span>
            </div>
            <Timeline
              policy={props.policy}
              label={`${row.model} · ${t('Active probes')}`}
              series={row.probes}
              now={props.now}
            />
          </div>
        ))}
      <div className='text-muted-foreground mt-auto flex justify-between pt-1 text-[11px]'>
        <span>{start != null && dayjs.unix(start).format('MM-DD HH:mm')}</span>
        {t('Now')}
      </div>
      <footer className='text-muted-foreground mt-3 flex items-center justify-between gap-x-2 border-t pt-2'>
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
