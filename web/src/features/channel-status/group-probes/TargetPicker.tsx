import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTableFacetedFilter } from '@/components/data-table'
import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { rate } from '../status'
import { pairKey, type Dashboard, type Target } from './lib/schema'

export function TargetPicker(props: {
  data: Dashboard
  targets: Target[]
  sync: boolean
  disabled: boolean
  canProbe: boolean
  onChange: (items: Target[]) => void
  onRun: (item: Target) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const reasons = new Map([
    ['unsupported_channel', t('Unsupported channel')],
    ['unsupported_model', t('Unsupported model')],
    ['unsafe_mapping', t('Unsafe model mapping')],
    ['unsafe_override', t('Unsafe parameter override')],
    ['unsafe_headers', t('Unsafe headers')],
    ['unsafe_settings', t('Unsafe settings')],
    ['no_key', t('No available key')],
  ])
  const labels = {
    all: t('All'),
    confirmed: t('Confirmed'),
    pending: t('Pending'),
    unavailable: t('Unavailable'),
  }
  const saved = new Set(props.data.settings.targets.map(pairKey))
  const options = new Map(
    props.data.options.map((option) => [pairKey(option), option])
  )
  // Keep removed pairs visible until the operator explicitly drops or replaces them.
  for (const target of props.data.settings.targets) {
    if (!options.has(pairKey(target))) {
      options.set(pairKey(target), {
        ...target,
        visible: false,
        failures: 0,
        channels: [],
      })
    }
  }
  const needle = search.trim().toLowerCase()
  const rows = []
  for (const [key, option] of options) {
    const { group, model, channels, failures } = option
    if (
      needle &&
      ![group, model, ...channels.map((channel) => channel.name)].some(
        (value) => value.toLowerCase().includes(needle)
      )
    ) {
      continue
    }
    const selected = props.targets.find((item) => item.group === group)
    const checked = selected?.model === model
    const hidden = props.sync && !option.visible
    if (hidden && !checked) continue
    const supported =
      !hidden && channels.some((channel) => channel.reason === '')
    const confirmed = saved.has(key)
    const status = confirmed ? 'confirmed' : 'pending'
    const state = supported ? status : 'unavailable'
    if (filter !== 'all' && filter !== state) continue
    rows.push(
      <div key={key} className='flex flex-wrap items-center gap-3 py-3'>
        <label className='flex min-w-0 flex-1 basis-48 items-center gap-3 wrap-anywhere'>
          <Switch
            checked={checked}
            disabled={
              props.disabled ||
              (!checked &&
                (!supported || (!selected && props.targets.length >= 10)))
            }
            onCheckedChange={(value) => {
              const remaining = props.targets.filter(
                (item) => item.group !== group
              )
              props.onChange(
                value ? [...remaining, { group, model }] : remaining
              )
            }}
          />
          <span className='font-medium'>
            {group} · {model}
          </span>
        </label>
        {option.recent && (
          <div className='min-w-32 tabular-nums'>
            <div className='text-muted-foreground'>
              {t('Last 15 minutes')} · {t('Real requests')}
            </div>
            {rate(option.recent, locale)} ·{' '}
            {formatNumber(option.recent.total, locale)} {t('Requests')}
          </div>
        )}
        <div className='min-w-0 flex-1 basis-64 space-y-1 wrap-anywhere'>
          {!channels.length && t('No available channels')}
          {channels.map((channel) => (
            <p key={channel.id}>
              #{channel.id} {channel.name} → {channel.mapped || model} ·{' '}
              {channel.reason ? (
                <span className='text-destructive'>
                  {reasons.get(channel.reason) ?? t('Unavailable')}
                </span>
              ) : (
                t('Available')
              )}
            </p>
          ))}
        </div>
        <span className='text-muted-foreground'>
          {labels[state]}
          {failures > 0 &&
            ` · ${t('Consecutive failures')}: ${formatNumber(failures, locale)}`}
        </span>
        {props.canProbe && (
          <Button
            type='button'
            variant='outline'
            disabled={
              props.disabled ||
              !checked ||
              !confirmed ||
              (props.data.settings.sync && !option.visible) ||
              !supported ||
              props.data.used >= props.data.settings.daily_limit
            }
            onClick={() => props.onRun({ group, model })}
          >
            {t('Run now')}
          </Button>
        )}
      </div>
    )
  }
  return (
    <section className='space-y-2 border-t pt-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <h3 className='font-semibold'>
          {t('Probe targets')} · {formatNumber(props.targets.length, locale)} /
          10
        </h3>
        <Input
          className='min-w-0 flex-1 basis-56 text-sm'
          type='search'
          placeholder={t('Search channels, models or groups')}
          aria-label={t('Search channels, models or groups')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <DataTableFacetedFilter
          title={t('Status')}
          translateOptionLabels={false}
          options={Object.entries(labels).map(([value, label]) => ({
            value,
            label,
          }))}
          requiredChoice={{ value: filter, onChange: setFilter }}
        />
      </div>
      <div className='max-h-96 divide-y overflow-y-auto px-1'>
        {rows.length ? (
          rows
        ) : (
          <EmptyState
            title={
              options.size
                ? t('No matching targets')
                : t('No monitored targets')
            }
          />
        )}
      </div>
    </section>
  )
}
