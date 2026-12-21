import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Input } from '@/components/ui/input'
import { getShowcaseModels } from '@/features/model-showcase/api'
import { formatNumber } from '@/lib/format'

import { useUpdateOption } from '../hooks/use-update-option'
import type { BillingSettings } from '../types'
import { safeJsonParse } from '../utils/json-parser'
import {
  commonContextModels,
  parseContextPrice,
  savedContextRules,
  clearContextRules,
  type ContextRules,
} from './group-context'

const key = 'billing_setting.group_context_prices'
export function GroupContextPricing({
  settings,
}: {
  settings: BillingSettings
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const update = useUpdateOption()
  const expressions = safeJsonParse<Record<string, string>>(
    settings['billing_setting.billing_expr'],
    { fallback: {} }
  )
  const modes = safeJsonParse<Record<string, string>>(
    settings['billing_setting.billing_mode'],
    { fallback: {} }
  )
  const groups = safeJsonParse<Record<string, number>>(settings.GroupRatio, {
    fallback: {},
  })
  const rules = safeJsonParse<ContextRules>(settings[key], { fallback: {} })
  const models = Object.keys(expressions).filter(
    (name) =>
      modes[name] === 'tiered_expr' && parseContextPrice(expressions[name])
  )
  const [model, setModel] = useState('')
  const saved = savedContextRules(rules)
  const [reset, setReset] = useState<{ name: string; groups: string[] } | null>(
    null
  )
  const [targets, setTargets] = useState<string[]>([])
  const [mode, setMode] = useState('inherit')
  const [draft, setDraft] = useState<Record<string, string>>({})
  const queries = useQueries({
    queries: targets.map((group) => ({
      queryKey: ['showcase-models', group],
      queryFn: () => getShowcaseModels(group),
    })),
  })
  const available = commonContextModels(
    models,
    queries.map((query) => query.data ?? [])
  )
  const loading = queries.some((query) => query.isPending)
  const failed = queries.some((query) => query.isError)
  let placeholder = t('Select model')
  if (!targets.length) placeholder = t('Select groups')
  else if (failed) placeholder = t('Failed to load models')
  else if (loading) placeholder = t('Loading...')
  else if (!available.length) placeholder = t('No matching models')
  const defaults = parseContextPrice(expressions[model] ?? '')
  const minimums: Record<string, number> = { threshold: 1, p: 1e-9, c: 1e-9 }
  const labels: Record<string, string> = {
    threshold: `${t('Input tokens')} >`,
    p: t('Input'),
    c: t('Output'),
    cr: t('Cache Read'),
    cc: `${t('Cache write')} (30m)`,
    cc12h: `${t('Cache write')} (12h)`,
    cc1h: `${t('Cache write')} (1h)`,
  }
  const modesList = [
    { value: 'inherit', label: t('Inherit global default') },
    { value: 'standard', label: t('Standard price') },
    { value: 'custom', label: t('Custom') },
  ]
  const options = [
    ...new Set([...Object.keys(groups), ...saved.map((row) => row.group)]),
  ]
    .filter((group) => group !== 'auto')
    .map((value) => ({ value, label: value }))
  function persist(next: ContextRules, clearing = false) {
    update.mutate(
      { key, value: JSON.stringify(next) },
      {
        onSuccess: async () => {
          if (clearing) {
            setReset(null)
            choose([])
          }
          await queryClient.invalidateQueries({ queryKey: ['pricing'] })
        },
      }
    )
  }
  function choose(next: string[], name = '') {
    setModel(name)
    setTargets(next)

    const rule = next.length === 1 ? rules[name]?.[next[0]] : undefined
    setMode(rule?.mode ?? 'inherit')
    setDraft(
      rule?.mode === 'custom'
        ? Object.fromEntries(
            Object.entries({ threshold: rule.threshold, ...rule.prices }).map(
              ([field, value]) => [field, String(value)]
            )
          )
        : {}
    )
  }
  const fields = defaults
    ? { threshold: defaults.threshold, ...defaults.prices }
    : {}
  return (
    <section className='mb-4 space-y-3 rounded-xl border p-4'>
      <h3 className='text-sm font-semibold'>
        {t('Long-context pricing by group')}
      </h3>
      <p className='text-muted-foreground text-xs'>
        {t(
          'Standard price applies the first tier at any length. Custom prices apply to the entire request above the input threshold.'
        )}
      </p>
      <form
        className='space-y-3'
        onSubmit={(event) => {
          event.preventDefault()
          if (!available.includes(model) || loading || failed) return
          if (mode === 'inherit') {
            setReset({
              name: model,
              groups: targets.filter((group) => rules[model]?.[group]),
            })
            return
          }
          const next = { ...rules }
          const entries = { ...rules[model] }
          const prices = Object.fromEntries(
            Object.entries(defaults?.prices ?? {}).map(([field, value]) => [
              field,
              Number(draft[field] ?? value),
            ])
          )
          for (const group of targets) {
            entries[group] =
              mode === 'standard'
                ? { mode: 'standard' }
                : {
                    mode: 'custom',
                    threshold: Number(draft.threshold ?? defaults?.threshold),
                    prices,
                  }
          }
          next[model] = entries
          persist(next)
        }}
      >
        <div className='grid gap-3 md:grid-cols-3'>
          <MultiSelect
            options={options}
            selected={targets}
            onChange={(values) => choose(values)}
            placeholder={t('Select groups')}
          />
          <Combobox
            aria-label={t('Model')}
            placeholder={placeholder}
            disabled={!available.length || loading || failed}
            options={available.map((value) => ({ value, label: value }))}
            value={model}
            onValueChange={(value) => choose(targets, value ?? '')}
          />
          <Combobox
            aria-label={t('Pricing mode')}
            disabled={!model}
            options={modesList}
            value={mode}
            onValueChange={(value) => {
              if (value) setMode(value)
            }}
          />
        </div>
        {mode === 'custom' && defaults && (
          <>
            <p className='text-muted-foreground text-xs'>
              {t('{{currency}} price per 1M tokens.', { currency: 'USD' })}
            </p>
            <div className='grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6'>
              {Object.entries(fields).map(([field, value]) => (
                <label key={field} className='space-y-1 text-xs'>
                  {labels[field]}
                  <Input
                    required
                    type='number'
                    min={minimums[field] ?? 0}
                    max={1e9}
                    step={field === 'threshold' ? 1 : 'any'}
                    value={draft[field] ?? String(value)}
                    onChange={(event) =>
                      setDraft({ ...draft, [field]: event.target.value })
                    }
                  />
                </label>
              ))}
            </div>
          </>
        )}
        <div className='flex flex-wrap items-center gap-2'>
          {targets.length > 0 && (
            <Button type='button' variant='outline' onClick={() => choose([])}>
              {t('Clear')}
            </Button>
          )}
          <Button
            className='ms-auto'
            type='submit'
            disabled={
              update.isPending ||
              !model ||
              !available.includes(model) ||
              failed ||
              loading ||
              !targets.length ||
              (mode === 'inherit' &&
                !targets.some((group) => rules[model]?.[group])) ||
              (!defaults && mode !== 'inherit')
            }
          >
            {t('Save')}
          </Button>
        </div>
      </form>
      <div className='space-y-2 border-t pt-3'>
        <h4 className='text-sm font-medium'>
          {t('Configured')} · {formatNumber(saved.length)}
        </h4>
        {saved.map(({ name, group, rule }) => (
          <div
            key={JSON.stringify([name, group])}
            className='flex flex-wrap items-center gap-2 text-sm'
          >
            <span className='font-medium'>{name}</span>
            <span className='bg-muted rounded-md px-2 py-1'>{group}</span>
            <span className='text-muted-foreground'>
              {rule.mode === 'standard' ? (
                t('Standard price')
              ) : (
                <>
                  {t('Custom')} · {labels.threshold}{' '}
                  {formatNumber(rule.threshold)}
                </>
              )}
            </span>
            <Button
              className='ms-auto'
              type='button'
              variant='outline'
              size='sm'
              onClick={() => {
                choose([group], name)
              }}
            >
              {t('Edit')}
            </Button>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              disabled={update.isPending}
              onClick={() => setReset({ name, groups: [group] })}
            >
              {t('Reset to default')}
            </Button>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={!!reset}
        onOpenChange={(open) => {
          if (!open) setReset(null)
        }}
        title={t('Reset to default')}
        desc={
          reset
            ? [
                reset.name,
                reset.groups.join(', '),
                t('Inherit global default'),
              ].join(' · ')
            : ''
        }
        confirmText={t('Reset to default')}
        isLoading={update.isPending}
        handleConfirm={() => {
          if (!reset) return
          persist(clearContextRules(rules, reset.name, reset.groups), true)
        }}
      />
    </section>
  )
}
