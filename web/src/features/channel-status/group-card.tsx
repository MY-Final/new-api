import dayjs from 'dayjs'
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { GroupMultiplierBadge } from '@/components/group-badge'
import { Button } from '@/components/ui/button'
import { formatLatency } from '@/features/performance-metrics/lib/format'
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
import { LastRequest, Latency, Timeline } from './timeline'
import type { Target } from './types'
import { useHealthLabels } from './use-health-labels'

export function GroupCard(props: {
  policy: Policy
  rows: Target[]
  now: number
  period: string
  combined: boolean
  recent: boolean
  onDetails: (key: string) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const labels = useHealthLabels()
  const [expanded, setExpanded] = useState(false)
  const first = props.rows[0]
  const state = groupHealth(props.rows, props.policy)
  const requests = totals(props.rows.flatMap((row) => row.requests))
  const start = first.requests[0]?.at
  return (
    <article className='bg-card text-card-foreground flex min-w-0 flex-col rounded-xl border p-3 text-sm tabular-nums shadow-xs'>
      <header className='flex h-6 items-center gap-2'>
        <h3
          className='min-w-0 truncate text-base font-semibold'
          title={first.group}
        >
          {first.group}
        </h3>
        <GroupMultiplierBadge ratio={first.ratio} className='text-sm' />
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
      <div className='text-muted-foreground mt-3 grid grid-cols-[minmax(0,1fr)_4rem_4.5rem] items-end gap-x-1 gap-y-2 wrap-anywhere'>
        <span>
          {t('Models')} · {formatNumber(props.rows.length, locale)}
        </span>
        <span className='text-end' title={props.period}>
          {t('Success rate')}
        </span>
        <span className='text-end' title={t('TTFT P50')}>
          {t('First-token latency')}
        </span>
        <div
          role='group'
          aria-label={t('Models')}
          className='col-span-full grid grid-cols-subgrid gap-y-2'
        >
          {(expanded ? props.rows : props.rows.slice(0, 3)).map((row) => {
            const points = totals(row.requests)
            return (
              <div
                key={row.model}
                className='col-span-full grid grid-cols-subgrid items-center gap-y-0.5'
              >
                <Button
                  variant='link'
                  size='sm'
                  className='text-foreground h-auto min-w-0 justify-start gap-1.5 p-0 text-sm'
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
                    model={row.model}
                    label={t('Real requests')}
                    recent={props.recent}
                    probes={props.combined ? row.probes : undefined}
                    series={row.requests}
                    now={props.now}
                  />
                  <LastRequest at={row.last_request_at} now={props.now} />
                  {props.combined && row.group_check && (
                    <div className='text-muted-foreground flex flex-wrap items-center gap-x-1 text-sm'>
                      {t('Last checked')}
                      <time
                        dateTime={dayjs.unix(row.group_check.at).toISOString()}
                      >
                        {dayjs.unix(row.group_check.at).format('MM-DD HH:mm')}
                      </time>
                      <span
                        className={
                          row.group_check.ok ? tones.healthy : tones.unhealthy
                        }
                      >
                        {row.group_check.ok
                          ? t('Probe succeeded')
                          : t('Probe failed')}
                      </span>
                      {row.group_check.ttft_ms &&
                        formatLatency(row.group_check.ttft_ms)}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <div className='text-muted-foreground flex justify-between pt-1'>
        <span>
          {props.recent
            ? t('Oldest')
            : start && dayjs.unix(start).format('MM-DD HH:mm')}
        </span>
        {props.recent ? t('Newest') : t('Now')}
      </div>
      {props.rows.length > 3 && (
        <Button
          variant='ghost'
          size='sm'
          className='mt-1 text-sm'
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t('Show less') : t('Show all models')}
        </Button>
      )}
      <footer className='text-muted-foreground mt-2 flex flex-wrap items-center justify-between gap-x-2 border-t pt-1'>
        <span>
          {t('{{total}} requests · {{failed}} failed', {
            total: formatNumber(requests.total, locale),
            failed: formatNumber(requests.failed, locale),
          })}
        </span>
        <Button
          variant='link'
          size='sm'
          className='px-0 text-sm'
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
