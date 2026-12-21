import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Input } from '@/components/ui/input'

import { useUpdateOption } from '../hooks/use-update-option'
import type { BillingSettings } from '../types'
import { safeJsonParse } from '../utils/json-parser'
import { parseContextPrice, type ContextRule } from './group-context'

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
  const rules = safeJsonParse<Record<string, Record<string, ContextRule>>>(
    settings[key],
    { fallback: {} }
  )
  const models = Object.keys(expressions).filter(
    (name) =>
      modes[name] === 'tiered_expr' && parseContextPrice(expressions[name])
  )
  const [selected, setSelected] = useState('')
  const model = selected || models[0] || Object.keys(rules)[0] || ''
  const [targets, setTargets] = useState<string[]>([])
  const [mode, setMode] = useState('inherit')
  const [draft, setDraft] = useState<Record<string, string>>({})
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
    ...new Set([...Object.keys(groups), ...Object.keys(rules[model] ?? {})]),
  ]
    .filter((group) => group !== 'auto')
    .map((value) => ({ value, label: value }))
  function choose(next: string[]) {
    setTargets(next)
    if (next.length > 1) return
    const rule = next.length === 1 ? rules[model]?.[next[0]] : undefined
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
      {!model ? (
        <p className='text-muted-foreground text-sm'>
          {t('No matching models')}
        </p>
      ) : (
        <form
          className='space-y-3'
          onSubmit={(event) => {
            event.preventDefault()
            const next = { ...rules }
            const entries = { ...rules[model] }
            const prices = Object.fromEntries(
              Object.entries(defaults?.prices ?? {}).map(([field, value]) => [
                field,
                Number(draft[field] ?? value),
              ])
            )
            for (const group of targets) {
              if (mode === 'inherit') {
                delete entries[group]
                continue
              }
              entries[group] =
                mode === 'standard'
                  ? { mode: 'standard' }
                  : {
                      mode: 'custom',
                      threshold: Number(draft.threshold ?? defaults?.threshold),
                      prices,
                    }
            }
            if (Object.keys(entries).length) next[model] = entries
            else delete next[model]
            update.mutate(
              { key, value: JSON.stringify(next) },
              {
                onSuccess: (result) => {
                  if (result.success) {
                    choose([])
                    void queryClient.invalidateQueries({
                      queryKey: ['pricing'],
                    })
                  }
                },
              }
            )
          }}
        >
          <div className='grid gap-3 md:grid-cols-3'>
            <Combobox
              aria-label={t('Model')}
              options={[...new Set([...models, ...Object.keys(rules)])].map(
                (value) => ({ value, label: value })
              )}
              value={model}
              onValueChange={(value) => {
                if (value) {
                  setSelected(value)
                  choose([])
                }
              }}
            />
            <MultiSelect
              options={options}
              selected={targets}
              onChange={choose}
              placeholder={t('Select groups')}
            />
            <Combobox
              aria-label={t('Pricing mode')}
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
            {Object.entries(rules[model] ?? {}).map(([group, rule]) => (
              <Button
                type='button'
                key={group}
                variant='outline'
                size='sm'
                onClick={() => choose([group])}
              >
                {group} ·{' '}
                {rule.mode === 'standard' ? t('Standard price') : t('Custom')}
              </Button>
            ))}
            <Button
              className='ms-auto'
              type='submit'
              disabled={
                update.isPending ||
                !model ||
                !targets.length ||
                (!defaults && mode !== 'inherit')
              }
            >
              {t('Save')}
            </Button>
          </div>
        </form>
      )}
    </section>
  )
}
