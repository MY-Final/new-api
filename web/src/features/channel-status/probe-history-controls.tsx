import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { History } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { DataTableFacetedFilter } from '@/components/data-table'
import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import type { Target } from './types'

const path = '/api/channel-status/history'
const retention = [1, 3, 7, 15, 30]
const summarySchema = z.object({
  count: z.number(),
  failed: z.number(),
  latest_at: z.number(),
})
const historySchema = z.object({
  as_of: z.number().int().positive(),
  retention_days: z.number(),
  entries: z.array(
    summarySchema.extend({
      channel_id: z.number(),
      model: z.string(),
      older: z.record(z.string(), summarySchema),
    })
  ),
})
type Props = { targets: readonly Target[]; onRefresh: () => void }

export function ProbeHistoryControls(props: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const userId = useAuthStore((state) => state.auth.user?.id)
  const query = useQuery({
    queryKey: ['channel-status-history', userId],
    enabled: open,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () =>
      historySchema.parse(
        requireServerSuccess((await api.get(path)).data).data
      ),
  })
  return (
    <>
      <Button variant='outline' onClick={() => setOpen(true)}>
        <History />
        {t('Probe history')}
      </Button>
      {open && (
        <Dialog
          open
          onOpenChange={setOpen}
          title={t('Probe history')}
          contentClassName='h-[720px] overflow-y-hidden sm:w-[960px] sm:max-w-[calc(100%-2rem)]'
        >
          {query.isError && <ErrorState onRetry={() => void query.refetch()} />}
          {(query.isFetching || query.isPending) && <LoadingState />}
          {query.isSuccess && !query.isFetching && (
            <HistoryManager {...props} history={query.data} />
          )}
        </Dialog>
      )}
    </>
  )
}

function HistoryManager(
  props: Props & { history: z.infer<typeof historySchema> }
) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const client = useQueryClient()
  const [days, setDays] = useState(props.history.retention_days)
  const [channel, setChannel] = useState(0)
  const [model, setModel] = useState('')
  const [age, setAge] = useState(0)
  const [reset, setReset] = useState(false)
  const [action, setAction] = useState<'save' | 'delete' | null>(null)
  const channels = new Map<number, string>([[0, t('All channels')]])
  const models = new Set<string>()
  for (const row of props.targets) {
    if (!row.channel_id) continue
    channels.set(row.channel_id, `#${row.channel_id} ${row.channel_name ?? ''}`)
    for (const name of row.probe_models ?? [row.model]) {
      if (name) models.add(name)
    }
  }
  for (const entry of props.history.entries) {
    if (!channels.has(entry.channel_id)) {
      channels.set(entry.channel_id, `#${entry.channel_id}`)
    }
    if (entry.model) models.add(entry.model)
  }
  const entries = props.history.entries.flatMap((entry) => {
    if (channel && channel !== entry.channel_id) return []
    if (model && model !== entry.model) return []
    if (!age) return [entry]
    const summary = entry.older[age]
    return summary ? [{ ...entry, ...summary }] : []
  })
  const count = formatNumber(
    entries.reduce((sum, item) => sum + item.count, 0),
    locale
  )
  const canDelete = entries.length > 0 || reset
  const dayLabel = (value: number) => {
    if (value === 0) return t('All time')
    if (value === 1) return t('1 day')
    return t('{{days}} days', { days: formatNumber(value, locale) })
  }
  const ageLabel = (value: number) =>
    value
      ? t('Older than {{period}}', { period: dayLabel(value) })
      : t('All time')
  const mutation = useMutation({
    retry: false,
    mutationFn: async (operation: 'save' | 'delete') => {
      const response =
        operation === 'save'
          ? await api.put(`${path}/retention`, {
              retention_days: days,
              confirm: true,
            })
          : await api.delete(path, {
              data: {
                channel_id: channel,
                model,
                older_than_days: age,
                ...(age && { as_of: props.history.as_of }),
                reset_failures: reset,
                confirm: true,
              },
            })
      if (requireServerSuccess(response.data)?.success !== true) {
        throw new Error(t('Operation failed'))
      }
    },
    onSuccess: (_, operation) => {
      toast.success(
        operation === 'save'
          ? t('Saved successfully')
          : t('Deleted successfully')
      )
      props.onRefresh()
      void client.invalidateQueries({ queryKey: ['channel-status-history'] })
    },
    onError: (error) => handleServerError(error),
    onSettled: () => setAction(null),
  })
  const saving = action === 'save'
  return (
    <div className='grid gap-5 text-sm'>
      <div className='flex flex-wrap items-center gap-3 border-b pb-4'>
        <DataTableFacetedFilter
          title={t('Probe history retention')}
          translateOptionLabels={false}
          options={retention.map((n) => ({
            value: String(n),
            label: dayLabel(n),
          }))}
          requiredChoice={{
            value: String(days),
            onChange: (value) => setDays(Number(value)),
          }}
        />
        <Button
          disabled={days === props.history.retention_days || mutation.isPending}
          onClick={() => setAction('save')}
        >
          {t('Save')}
        </Button>
      </div>
      <div className='flex flex-wrap gap-3 [&_[data-slot=badge]]:truncate [&>button]:max-w-full [&>button>div]:min-w-0'>
        <DataTableFacetedFilter
          title={t('Channel')}
          translateOptionLabels={false}
          options={Array.from(channels, ([id, label]) => ({
            value: String(id),
            label,
          }))}
          requiredChoice={{
            value: String(channel),
            onChange: (value) => {
              setChannel(Number(value))
              setReset(false)
            },
          }}
        />
        <DataTableFacetedFilter
          title={t('Model')}
          translateOptionLabels={false}
          options={[
            { value: '', label: t('All models') },
            ...Array.from(models, (value) => ({ value, label: value })),
          ]}
          requiredChoice={{
            value: model,
            onChange: (value) => {
              setModel(value)
              setReset(false)
            },
          }}
        />
        <DataTableFacetedFilter
          title={t('Cleanup range')}
          translateOptionLabels={false}
          options={[0, 1, 3, 7, 15].map((n) => ({
            value: String(n),
            label: ageLabel(n),
          }))}
          requiredChoice={{
            value: String(age),
            onChange: (value) => {
              setAge(Number(value))
              setReset(false)
            },
          }}
        />
      </div>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex items-center gap-2'>
          <Switch
            id='history-reset'
            checked={reset}
            onCheckedChange={setReset}
          />
          <Label htmlFor='history-reset'>
            {t('Reset incident counters for matching targets')}
          </Label>
        </div>
        <Button
          variant='destructive'
          disabled={mutation.isPending || !canDelete}
          onClick={() => setAction('delete')}
        >
          {t('Delete history')}
        </Button>
      </div>
      <section className='grid min-w-0 gap-2'>
        <h3 className='font-medium'>
          {ageLabel(age)} · {t('Requests')}: {count}
        </h3>
        {!entries.length && <EmptyState className='min-h-32' />}
        <ul className='divide-y'>
          {entries.map((entry) => (
            <li
              key={`${entry.channel_id}:${entry.model}`}
              className='flex flex-wrap justify-between gap-2 py-2 wrap-anywhere'
            >
              <span>
                {channels.get(entry.channel_id)} · {entry.model}
              </span>
              <span className='text-muted-foreground ms-auto tabular-nums'>
                {t('Last checked')} ·{' '}
                {dayjs.unix(entry.latest_at).format('MM-DD HH:mm')}
              </span>
              <span className='tabular-nums'>
                {t('Requests')}: {formatNumber(entry.count, locale)} ·{' '}
                {t('Failed')}: {formatNumber(entry.failed, locale)}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <ConfirmDialog
        open={action !== null}
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) setAction(null)
        }}
        isLoading={mutation.isPending}
        disabled={!saving && !canDelete}
        destructive={!saving}
        title={saving ? t('Probe history retention') : t('Delete history')}
        confirmText={saving ? t('Save') : t('Delete')}
        desc={
          <div className='grid gap-2 wrap-anywhere'>
            {saving ? (
              <p>
                {t(
                  'Records older than {{period}} may be permanently deleted.',
                  { period: dayLabel(days) }
                )}
              </p>
            ) : (
              <>
                <p>
                  {channels.get(channel)} · {model || t('All models')}
                </p>
                <p>
                  {ageLabel(age)} · {t('Requests')}: {count}
                </p>
                <p>{t('Real requests are preserved.')}</p>
                {reset && (
                  <p>{t('Reset incident counters for matching targets')}</p>
                )}
                <p>{t('This action cannot be undone.')}</p>
              </>
            )}
          </div>
        }
        handleConfirm={() => {
          if (action && !mutation.isPending && (saving || canDelete)) {
            mutation.mutate(action)
          }
        }}
      />
    </div>
  )
}
