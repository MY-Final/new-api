import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { DataTableFacetedFilter } from '@/components/data-table'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import {
  intervals,
  pairKey,
  settingsSchema,
  type Dashboard,
  type Settings,
  type Target,
} from './lib/schema'
import { TargetPicker } from './TargetPicker'

export function ProbeSettings(props: {
  data: Dashboard
  canProbe: boolean
  busy: boolean
  onSave: (value: Settings) => void
  onRun: (value: Target) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const form = useForm<Settings>({
    resolver: zodResolver(settingsSchema),
    defaultValues: props.data.settings,
  })
  const values = useWatch({ control: form.control })
  const targets = useWatch({ control: form.control, name: 'targets' })
  const disabled = !props.canProbe || props.busy
  const available = new Set(
    props.data.options
      .filter(
        (option) =>
          (!values.sync || option.visible) &&
          option.channels.some((channel) => channel.reason === '')
      )
      .map(pairKey)
  )
  const invalid =
    values.enabled &&
    (!targets.length ||
      targets.some((target) => !available.has(pairKey(target))))
  const switches = {
    enabled: t('Scheduled probes'),
    sync: t('Sync with user dashboard'),
    smart: t('Skip probes when recent traffic is healthy'),
    notify: t('Notify on failure and recovery'),
  }
  const fields = [
    ['daily_limit', t('Daily group probe attempts (UTC)'), 1, 10000],
    ['retries', t('Maximum retries'), 0, 1],
    ['failure_threshold', t('Consecutive failures before alert'), 1, 10],
  ] as const
  return (
    <form
      className='bg-card space-y-4 rounded-xl border p-3'
      onSubmit={form.handleSubmit((settings) => {
        if (!disabled && !invalid) props.onSave(settings)
      })}
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h3 className='font-semibold'>{t('Probe settings')}</h3>
        {props.canProbe && (
          <div className='flex gap-2'>
            {form.formState.isDirty && (
              <Button
                type='button'
                variant='outline'
                disabled={disabled}
                onClick={() => form.reset()}
              >
                {t('Cancel')}
              </Button>
            )}
            <Button
              type='submit'
              disabled={disabled || !form.formState.isDirty || invalid}
            >
              {t('Save')}
            </Button>
          </div>
        )}
      </div>
      <div className='grid gap-3 sm:grid-cols-2'>
        {(['enabled', 'sync', 'smart', 'notify'] as const).map((name) => (
          <label className='flex items-center gap-2' key={name}>
            <Switch
              checked={values[name]}
              disabled={disabled}
              onCheckedChange={(value) =>
                form.setValue(name, value, { shouldDirty: true })
              }
            />
            {switches[name]}
          </label>
        ))}
      </div>
      <div className='grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-4'>
        <fieldset className='min-w-0' disabled={disabled}>
          <DataTableFacetedFilter
            title={t('Test interval (minutes)')}
            translateOptionLabels={false}
            options={intervals.map((n) => ({
              value: String(n),
              label: formatNumber(n, locale),
            }))}
            requiredChoice={{
              value: String(values.interval_minutes),
              onChange: (value) =>
                form.setValue('interval_minutes', Number(value), {
                  shouldDirty: true,
                }),
            }}
          />
        </fieldset>
        {fields.map(([name, label, min, max]) => (
          <label className='grid gap-1.5' key={name}>
            {label}
            <Input
              type='number'
              className='text-sm'
              min={min}
              max={max}
              required
              disabled={disabled}
              {...form.register(name, { valueAsNumber: true })}
            />
          </label>
        ))}
      </div>
      <p className='text-muted-foreground'>
        {t(
          'Choose one model per group, up to 10 groups. New or changed pairs need confirmation before they run.'
        )}{' '}
        {values.sync &&
          t(
            'With sync enabled, only confirmed pairs visible on the user dashboard run.'
          )}
      </p>
      {invalid && (
        <p role='alert' className='text-destructive'>
          {t(
            'Select at least one available target and remove unavailable targets.'
          )}
        </p>
      )}
      <TargetPicker
        sync={!!values.sync}
        data={props.data}
        targets={targets}
        disabled={disabled}
        canProbe={props.canProbe}
        onChange={(items) =>
          form.setValue('targets', items, { shouldDirty: true })
        }
        onRun={props.onRun}
      />
    </form>
  )
}
