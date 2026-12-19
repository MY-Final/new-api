import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Fragment } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useDialog } from '@/hooks/use-dialog'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { exclusions, policySchema, type Policy } from './lib/policy'
import { useErrorLabels } from './use-health-labels'

const path = '/api/channel-status/policy'

export function PolicyControls() {
  const { t } = useTranslation()
  const [open, dialog] = useDialog()
  return (
    <>
      <Button variant='outline' aria-haspopup='dialog' onClick={dialog.open}>
        {t('Monitoring settings')}
      </Button>
      {open && <PolicyDialog close={dialog.close} />}
    </>
  )
}

function PolicyDialog(props: { close: () => void }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const userId = useAuthStore((s) => s.auth.user?.id)
  const query = useQuery({
    queryKey: ['channel-status-policy', userId],
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    meta: { errorToast: false },
    queryFn: async () =>
      policySchema.parse(requireServerSuccess((await api.get(path)).data).data),
  })
  const save = useMutation({
    mutationFn: async (policy: Policy) =>
      requireServerSuccess((await api.put(path, policy)).data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['channel-status'] })
      void client.invalidateQueries({ queryKey: ['admin-channel-health'] })
      toast.success(t('Saved successfully'))
      props.close()
    },
  })
  return (
    <Dialog
      open
      title={t('Monitoring settings')}
      contentClassName='sm:max-w-[min(800px,calc(100%-2rem))]'
      onOpenChange={(next) => {
        if (!next && !save.isPending) props.close()
      }}
      footer={
        <>
          <Button
            variant='outline'
            disabled={save.isPending}
            onClick={props.close}
          >
            {t('Cancel')}
          </Button>
          <Button
            type='submit'
            form='monitoring-policy'
            disabled={!query.isSuccess || save.isPending}
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      {query.isPending && <LoadingState />}
      {query.isError && <ErrorState onRetry={() => void query.refetch()} />}
      {query.isSuccess && (
        <PolicyForm
          policy={query.data}
          pending={save.isPending}
          submit={save.mutate}
        />
      )}
      {save.isError && (
        <p role='alert' className='text-destructive text-sm'>
          {t('Failed to save')}
        </p>
      )}
    </Dialog>
  )
}

function PolicyForm(props: {
  policy: Policy
  pending: boolean
  submit: (value: Policy) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const labels = useErrorLabels()
  const form = useForm<Policy>({
    defaultValues: props.policy,
    resolver: zodResolver(policySchema),
  })
  const fields = [
    ['healthy', `${t('Healthy')} ≥ (%)`, 100],
    ['warning', `${t('Warning')} ≥ (%)`, 100],
    ['critical', `${t('Fluctuating')} ≥ (%)`, 100],
    ['min_samples', t('Minimum samples'), 10000],
    ['slow_ms', t('Slow TTFT (ms)'), 600000],
    ['critical_ms', t('Critical TTFT (ms)'), 600000],
    [
      'smart_min_samples',
      t('Minimum samples to skip a probe on healthy traffic'),
      5000,
    ],
  ] as const
  return (
    <form
      id='monitoring-policy'
      noValidate
      onSubmit={form.handleSubmit((value) => {
        if (!props.pending) props.submit(value)
      })}
    >
      <fieldset
        className='grid grid-cols-1 gap-3 text-sm sm:grid-cols-2'
        disabled={props.pending}
      >
        <legend className='mb-2 font-medium'>{t('Success rate')}</legend>
        {fields.map(([key, label, max]) => {
          const error = form.formState.errors[key]
          let message = `${t('Invalid input')} (1–${formatNumber(max, locale)})`
          if (error?.message === 'order') {
            message =
              key === 'warning'
                ? t('Healthy > Warning > Fluctuating')
                : t('Slow TTFT must be lower than critical TTFT')
          }
          return (
            <Fragment key={key}>
              {key === 'slow_ms' && (
                <h4 className='col-span-full border-t pt-3 font-medium'>
                  {t('First token')}
                </h4>
              )}
              {key === 'smart_min_samples' && (
                <h4 className='col-span-full border-t pt-3 font-medium'>
                  {t('Scheduled probes')} ·{' '}
                  {t('Skip probes when recent traffic is healthy')}
                </h4>
              )}
              <div className='flex flex-col gap-1'>
                <label htmlFor={key}>{label}</label>
                <Input
                  className='mt-auto'
                  type='number'
                  min={1}
                  max={max}
                  step={1}
                  id={key}
                  aria-invalid={!!error}
                  aria-describedby={error ? `${key}-error` : undefined}
                  {...form.register(key, { valueAsNumber: true })}
                />
                {error && (
                  <span
                    id={`${key}-error`}
                    role='alert'
                    className='text-destructive text-xs'
                  >
                    {message}
                  </span>
                )}
              </div>
            </Fragment>
          )
        })}
        <Controller
          control={form.control}
          name='probe_idle'
          render={({ field }) => (
            <label className='flex items-center gap-2'>
              <Checkbox
                disabled={props.pending}
                checked={field.value}
                onCheckedChange={field.onChange}
              />
              {t('Probe idle channels')}
            </label>
          )}
        />
        <fieldset className='col-span-full flex flex-wrap gap-3 border-t pt-2'>
          <legend className='font-medium'>{t('Excluded errors')}</legend>
          <Controller
            control={form.control}
            name='ignored_errors'
            render={({ field }) => (
              <>
                {exclusions.map((key) => (
                  <label key={key} className='flex items-center gap-2'>
                    <Checkbox
                      disabled={props.pending}
                      checked={field.value.includes(key)}
                      onCheckedChange={(checked) =>
                        field.onChange(
                          checked
                            ? [...field.value, key]
                            : field.value.filter((v) => v !== key)
                        )
                      }
                    />
                    {labels[key]}
                  </label>
                ))}
              </>
            )}
          />
        </fieldset>
      </fieldset>
    </form>
  )
}
