import dayjs from 'dayjs'
import { ChevronRight } from 'lucide-react'
import { memo } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { GroupMultiplierBadge } from '@/components/group-badge'
import { Button } from '@/components/ui/button'
import { formatLatency } from '@/features/performance-metrics/lib/format'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { getLobeIcon } from '@/lib/lobe-icon'
import { cn } from '@/lib/utils'

import {
  channelLabel,
  colors,
  health,
  rate,
  targetKey,
  targetHealth,
  tones,
  totals,
} from './status'
import { Counts, Timeline } from './timeline'
import type { Category, Target } from './types'
import { useHealthLabels } from './use-health-labels'

export function CategoryMark(props: { category: Category }) {
  const category = props.category
  if (category.icon) return getLobeIcon(category.icon, 16)
  return (
    <span
      aria-hidden
      className='bg-muted-foreground size-2 shrink-0 rounded-full'
      style={{ backgroundColor: category.color }}
    />
  )
}

export const TargetCard = memo(function TargetCard(props: {
  target: Target
  now: number
  period: string
  onDetails: (key: string) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const labels = useHealthLabels()
  const item = props.target
  const state = targetHealth(item)
  const channel = channelLabel(item)
  const groups = item.groups?.join(', ') || item.group
  const requests = totals(item.requests)
  const probes = totals(item.probes)
  const start = item.requests[0]?.at ?? item.probes[0]?.at
  return (
    <article className='bg-card text-card-foreground min-w-0 rounded-xl border p-4 text-xs tabular-nums shadow-xs'>
      <div className='flex flex-wrap items-center gap-2'>
        <h4
          className='truncate text-base font-semibold'
          title={channel || item.group}
        >
          {channel || item.group}
        </h4>
        {!channel && (
          <GroupMultiplierBadge ratio={item.ratio} className='text-xs' />
        )}
        <span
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
      </div>
      <div className='text-muted-foreground mt-1.5 flex items-center gap-1.5'>
        {item.categories.slice(0, 3).map((category) => (
          <CategoryMark key={category.id} category={category} />
        ))}
        <span className='truncate' title={channel ? groups : item.model}>
          {channel ? groups : item.model}
        </span>
        {channel && (
          <span className='shrink-0'>
            · {t('Models')} {formatNumber(item.models?.length ?? 1, locale)}
          </span>
        )}
      </div>
      {channel && (
        <div className='text-muted-foreground mt-2 space-y-1'>
          <p className='truncate' title={item.model}>
            {t('Test Model')} ·{' '}
            {item.probe_supported ? item.model : t('Passive monitoring only')}
          </p>
          <p>
            {t('Last checked')} ·{' '}
            {item.last_probe ? (
              <span
                className={item.last_probe.ok ? tones.healthy : tones.unhealthy}
              >
                {dayjs.unix(item.last_probe.at).format('MM-DD HH:mm')} ·{' '}
                {item.last_probe.ok ? t('Probe succeeded') : t('Probe failed')}
              </span>
            ) : (
              t('Not tested')
            )}
          </p>
        </div>
      )}
      <dl className='text-muted-foreground my-4 grid grid-cols-3 items-end gap-2'>
        <div>
          <dt>{t('Last 15 minutes')}</dt>
          <dd
            className={cn(
              'mt-1 text-lg font-semibold',
              tones[health(item.recent)]
            )}
          >
            {rate(item.recent, locale)}
          </dd>
        </div>
        <div>
          <dt>{props.period}</dt>
          <dd className='text-foreground mt-1 text-lg font-semibold'>
            {rate(requests, locale)}
          </dd>
        </div>
        <div>
          <dt title={props.period}>{t('Avg. first token')}</dt>
          <dd className='text-foreground mt-1 text-lg font-semibold'>
            {formatLatency(item.window_ttft_ms ?? 0)}
          </dd>
        </div>
      </dl>
      <div className='text-muted-foreground grid grid-cols-[fit-content(32%)_minmax(0,1fr)] items-center gap-x-2 gap-y-1'>
        <span>{t('Real requests')}</span>
        <Timeline
          label={t('Real requests')}
          series={item.requests}
          now={props.now}
        />
        {(!channel || item.probe_supported || probes.total > 0) && (
          <>
            <span>
              {t('Active probes')}
              {probes.total > 0 && (
                <span className={cn('ms-1 font-medium', tones[health(probes)])}>
                  {rate(probes, locale)}
                </span>
              )}
            </span>
            <Timeline
              label={t('Active probes')}
              series={item.probes}
              now={props.now}
            />
          </>
        )}
        <div className='col-start-2 flex justify-between text-[11px]'>
          <span>
            {start != null && dayjs.unix(start).format('MM-DD HH:mm')}
          </span>
          {t('Now')}
        </div>
      </div>
      <div className='text-muted-foreground mt-3 flex flex-wrap items-center justify-between gap-x-2 border-t pt-2'>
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
          onClick={() => props.onDetails(targetKey(item))}
        >
          {t('View details')}
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </article>
  )
})

export function TargetDetails(props: {
  target: Target
  targets: Target[]
  period: string
  admin: boolean
  onDetails: (key: string) => void
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const labels = useHealthLabels()
  const item = props.target
  const models = props.admin
    ? []
    : props.targets.filter((other) => other.group === item.group)
  const alternatives = props.admin
    ? []
    : props.targets.filter(
        (other) => other.model === item.model && other !== item
      )
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={props.admin ? channelLabel(item) : item.model}
      titleClassName='break-all'
      descriptionClassName='break-all'
      description={[
        item.categories.map((category) => category.name).join(', '),
        item.groups?.join(', ') || item.group,
        !props.admin && `${item.ratio}×`,
      ]
        .filter(Boolean)
        .join(' · ')}
    >
      <div className='space-y-3 text-sm tabular-nums'>
        {models.length > 1 && (
          <div className='flex flex-wrap gap-1.5'>
            {models.map((row) => (
              <Button
                key={row.model}
                size='sm'
                variant={row === item ? 'default' : 'outline'}
                className='max-w-full'
                aria-pressed={row === item}
                onClick={() => props.onDetails(targetKey(row))}
              >
                <span className='truncate'>{row.model}</span>
              </Button>
            ))}
          </div>
        )}
        <div className='bg-muted/60 rounded-lg p-3'>
          <h4 className='font-medium'>
            {t('Real requests')} · {t('Last 15 minutes')}
            {item.recent.total > 0 && ` · ${labels[health(item.recent)]}`}
          </h4>
          <Counts point={item.recent} />
          <h4 className='mt-3 font-medium'>
            {t('Real requests')} · {props.period}
          </h4>
          <Counts
            point={{ ...totals(item.requests), ttft_ms: item.window_ttft_ms }}
          />
        </div>
        {(props.admin || item.probe_enabled) && (
          <div className='rounded-lg border p-3'>
            <h4 className='font-medium'>
              {t('Active probes')} · {props.period}
            </h4>
            <Counts point={totals(item.probes)} />
          </div>
        )}
        {props.admin && item.last_error && (
          <p className='text-destructive wrap-anywhere'>
            {t('Last error')}:{' '}
            {item.last_error === 'Probe failed'
              ? t('Probe failed')
              : t(item.last_error)}
          </p>
        )}
        {props.admin ? (
          <div className='space-y-2 wrap-anywhere'>
            <p>
              {t('Test Model')} · {item.model || t('Passive monitoring only')}
            </p>
            {item.last_probe && (
              <p>
                {t('Last checked')} ·{' '}
                {dayjs.unix(item.last_probe.at).format('MM-DD HH:mm')} ·{' '}
                {item.last_probe.model} ·{' '}
                {item.last_probe.ok ? t('Probe succeeded') : t('Probe failed')}
              </p>
            )}
            <p>
              {t('Models')} · {item.models?.join(', ')}
            </p>
          </div>
        ) : (
          <h4 className='font-semibold'>{t('Other targets for this model')}</h4>
        )}
        {!props.admin && !alternatives.length && (
          <p className='text-muted-foreground'>{t('No other targets')}</p>
        )}
        {alternatives.map((other) => (
          <div
            key={targetKey(other)}
            className='flex flex-wrap items-center gap-2 border-t pt-3'
          >
            <span className='wrap-anywhere'>
              {other.group} {channelLabel(other)}
            </span>
            <GroupMultiplierBadge ratio={other.ratio} />
            <span className={cn('ms-auto', tones[health(other.recent)])}>
              {labels[health(other.recent)]} · {rate(other.recent, locale)}
            </span>
          </div>
        ))}
      </div>
    </Dialog>
  )
}
