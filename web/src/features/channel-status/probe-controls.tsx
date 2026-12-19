import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Radar } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { formatLatency } from '@/features/performance-metrics/lib/format'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import type { Target } from './types'

const intervals = [5, 15, 30, 60]
const schema = z.object({
  enabled: z.boolean(),
  smart: z.boolean(),
  interval_minutes: z.number().refine((value) => intervals.includes(value)),
  failure_threshold: z.number().int().min(1).max(10),
  notify: z.boolean(),
  targets: z.array(
    z.object({
      channel_id: z.number().int().positive(),
      model: z.string().min(1),
    })
  ),
})
type Settings = z.infer<typeof schema>
type Destination = Settings['targets'][number]
type Props = { targets: readonly Target[]; onRefresh: () => void }
const path = '/api/channel-status/probes'
const targetKey = (item: Destination) => String(item.channel_id)

export function ProbeControls(props: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const userId = useAuthStore((state) => state.auth.user?.id)
  const query = useQuery({
    queryKey: ['channel-status-probes', userId],
    enabled: open,
    queryFn: async () =>
      schema.parse(requireServerSuccess((await api.get(path)).data).data),
    retry: false,
    refetchOnWindowFocus: false,
  })
  return (
    <>
      <Button variant='outline' size='sm' onClick={() => setOpen(true)}>
        <Radar />
        {t('Probe settings')}
      </Button>
      {open && (
        <Dialog
          open
          title={t('Probe settings')}
          contentClassName='sm:max-w-xl'
          onOpenChange={setOpen}
          description={t(
            'Probes send real requests to the upstream provider and may incur charges.'
          )}
        >
          {query.isError ? (
            <ErrorState onRetry={() => void query.refetch()} />
          ) : null}
          {!query.isError && (query.isFetching || !query.data) && (
            <LoadingState />
          )}
          {query.isSuccess && !query.isFetching && (
            <ProbeForm
              {...props}
              settings={query.data}
              onClose={() => setOpen(false)}
            />
          )}
        </Dialog>
      )}
    </>
  )
}

function ProbeForm(props: Props & { settings: Settings; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const client = useQueryClient()
  const form = useForm<Settings>({
    resolver: zodResolver(schema),
    defaultValues: props.settings,
  })
  const [enabled, minutes, targets] = useWatch({
    control: form.control,
    name: ['enabled', 'interval_minutes', 'targets'],
  })
  const [single, setSingle] = useState<string | null>(null)
  const [singleModel, setSingleModel] = useState('')
  const [confirm, setConfirm] = useState(false)
  // Each channel gets one representative model, independent of group count.
  const available = useMemo(() => {
    const byKey = new Map<
      string,
      { value: string; label: string; target: Destination; models: string[] }
    >()
    for (const row of props.targets) {
      if (!row.channel_id || !row.probe_supported) continue
      const target = { channel_id: row.channel_id, model: row.model }
      const value = targetKey(target)
      if (byKey.has(value)) continue
      byKey.set(value, {
        value,
        label: `#${row.channel_id} ${row.channel_name ?? ''}`,
        models: row.probe_models ?? [row.model],
        target,
      })
    }
    return byKey
  }, [props.targets])
  const options = [...available.values()]
  const selected = single ? available.get(single) : undefined
  const save = useMutation({
    mutationFn: async (settings: Settings) => {
      requireServerSuccess((await api.put(path, settings)).data)
    },
    onSuccess: () => {
      props.onClose()
      props.onRefresh()
      void client.invalidateQueries({ queryKey: ['channel-status-probes'] })
      toast.success(t('Saved successfully'))
    },
    onError: (error) => handleServerError(error),
  })
  const run = useMutation({
    mutationFn: async (
      target: Destination
    ): Promise<{ ok: boolean; error?: string; ttft_ms?: number }> => {
      const response = await api.post('/api/channel-status/probe', target, {
        timeout: 60000,
      })
      return requireServerSuccess(response.data).data
    },
    onSuccess: (result) => {
      if (result.ok) toast.success(t('Probe succeeded'))
      else toast.error(t('Test failed'))
      props.onRefresh()
    },
    onError: (error) => handleServerError(error),
    onSettled: () => setConfirm(false),
  })
  const busy = run.isPending || save.isPending
  const invalidSelection =
    targets.length > 10 ||
    (enabled &&
      (!targets.length ||
        targets.some(
          (item) => !available.get(targetKey(item))?.models.includes(item.model)
        )))
  return (
    <div className='grid gap-5 p-1'>
      <div className='grid gap-2'>
        <Label htmlFor='single-probe'>{t('One-time probe')}</Label>
        <div className='flex items-center gap-2'>
          <Combobox
            id='single-probe'
            className='min-w-0 flex-1'
            options={options}
            value={single}
            onValueChange={(value) => {
              setSingle(value)
              setSingleModel(available.get(value ?? '')?.target.model ?? '')
              run.reset()
            }}
            disabled={busy}
            placeholder={t('Select a channel')}
          />
          <Button
            type='button'
            variant='outline'
            disabled={!selected?.models.includes(singleModel) || busy}
            onClick={() => setConfirm(true)}
          >
            {t('Run now')}
          </Button>
        </div>
        {selected && (
          <div className='grid gap-1.5'>
            <Label htmlFor='single-model'>{t('Test Model')}</Label>
            <Combobox
              id='single-model'
              disabled={busy}
              options={selected.models.map((value) => ({
                value,
                label: value,
              }))}
              value={singleModel}
              onValueChange={(value) => {
                if (value) {
                  setSingleModel(value)
                  run.reset()
                }
              }}
            />
          </div>
        )}
        {run.data && (
          <p role='status' className='text-muted-foreground text-xs'>
            {run.data.ok ? t('Probe succeeded') : t('Test failed')}{' '}
            {run.data.ttft_ms
              ? `${t('First token')} ${formatLatency(run.data.ttft_ms)}`
              : null}{' '}
            {run.data.error && t(run.data.error)}
          </p>
        )}
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('One-time probe')}
        desc={
          <>
            {selected?.label} · {singleModel}
            <br />
            {t(
              'Probes send real requests to the upstream provider and may incur charges.'
            )}
          </>
        }
        handleConfirm={() => {
          if (selected?.models.includes(singleModel)) {
            run.mutate({ ...selected.target, model: singleModel })
          }
        }}
        confirmText={t('Test')}
        isLoading={run.isPending}
        disabled={!selected}
      />
      <Form {...form}>
        <form
          onSubmit={form.handleSubmit((values) => {
            if (!busy && !invalidSelection) save.mutate(values)
          })}
          className='grid gap-4 border-t pt-4'
        >
          <FormField
            control={form.control}
            name='enabled'
            render={({ field }) => (
              <FormItem className='flex items-center justify-between'>
                <FormLabel>{t('Scheduled probes')}</FormLabel>
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    disabled={busy}
                  />
                </FormControl>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name='targets'
            render={({ field }) => (
              <FormItem>
                <FormLabel>
                  {t('Probe targets')} · {formatNumber(targets.length, locale)}{' '}
                  / 10
                </FormLabel>
                <FormControl>
                  <MultiSelect
                    options={options}
                    selected={field.value.map(targetKey)}
                    maxVisibleChips={5}
                    disabled={busy}
                    placeholder={t('Select a channel')}
                    onChange={(keys) => {
                      const previous = new Map(
                        field.value.map((value) => [targetKey(value), value])
                      )
                      field.onChange(
                        keys.flatMap(
                          (key) =>
                            previous.get(key) ??
                            available.get(key)?.target ??
                            []
                        )
                      )
                    }}
                  />
                </FormControl>
                {field.value.map((item, index) => {
                  const channel = available.get(targetKey(item))
                  if (!channel) return null
                  const id = `probe-model-${item.channel_id}`
                  return (
                    <div
                      key={id}
                      className='grid min-w-0 items-center gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]'
                    >
                      <Label htmlFor={id} className='min-w-0'>
                        <span className='truncate' title={channel.label}>
                          {channel.label}
                        </span>
                        <span className='sr-only'>{t('Test Model')}</span>
                      </Label>
                      <Combobox
                        id={id}
                        disabled={busy}
                        options={channel.models.map((value) => ({
                          value,
                          label: value,
                        }))}
                        value={item.model}
                        onValueChange={(model) => {
                          if (model) {
                            form.setValue(`targets.${index}.model`, model, {
                              shouldDirty: true,
                            })
                          }
                        }}
                      />
                    </div>
                  )
                })}
                {invalidSelection && (
                  <p role='alert' className='text-destructive text-xs'>
                    {targets.length > 10
                      ? t('Select up to 10 targets.')
                      : t(
                          'Select at least one available target and remove unavailable targets.'
                        )}
                  </p>
                )}
              </FormItem>
            )}
          />
          <div className='grid gap-4 sm:grid-cols-2'>
            <FormField
              control={form.control}
              name='interval_minutes'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Test interval (minutes)')}</FormLabel>
                  <Select
                    disabled={busy}
                    value={String(field.value)}
                    onValueChange={(value) => {
                      if (value) field.onChange(Number(value))
                    }}
                  >
                    <FormControl>
                      <SelectTrigger className='w-full'>
                        <SelectValue>
                          {formatNumber(field.value, locale)}
                        </SelectValue>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {intervals.map((value) => (
                        <SelectItem key={value} value={String(value)}>
                          {formatNumber(value, locale)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='failure_threshold'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {t('Consecutive failures before alert')}
                  </FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type='number'
                      required
                      min={1}
                      max={10}
                      disabled={busy}
                      value={Number.isNaN(field.value) ? '' : field.value}
                      onChange={(event) =>
                        field.onChange(event.target.valueAsNumber)
                      }
                    />
                  </FormControl>
                </FormItem>
              )}
            />
          </div>
          {(['smart', 'notify'] as const).map((name) => (
            <FormField
              key={name}
              control={form.control}
              name={name}
              render={({ field }) => (
                <FormItem className='flex items-center justify-between gap-4'>
                  <FormLabel>
                    {name === 'smart'
                      ? t('Skip probes when recent traffic is healthy')
                      : t('Notify on failure and recovery')}
                  </FormLabel>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={busy}
                    />
                  </FormControl>
                </FormItem>
              )}
            />
          ))}
          <p className='bg-muted rounded-lg p-3 text-sm' aria-live='polite'>
            {t('Estimated requests per day: {{total}}', {
              total: formatNumber(
                enabled ? (targets.length * 1440) / minutes : 0,
                locale
              ),
            })}
          </p>
          <div className='flex justify-end gap-2'>
            <Button
              type='button'
              variant='outline'
              onClick={props.onClose}
              disabled={busy}
            >
              {t('Cancel')}
            </Button>
            <Button
              type='submit'
              disabled={busy || invalidSelection || !form.formState.isDirty}
            >
              {t('Save')}
            </Button>
          </div>
        </form>
      </Form>
    </div>
  )
}
