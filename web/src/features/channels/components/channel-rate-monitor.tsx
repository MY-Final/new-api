import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, ArrowLeft, History, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { StaticDataTable } from '@/components/data-table'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Skeleton } from '@/components/ui/skeleton'
import { formatMultiplier } from '@/features/subscriptions/lib/format'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatPercent } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'
import { formatDateTimeObject } from '@/lib/time'
import { useAuthStore } from '@/stores/auth-store'

type RatePoint = {
  at: number
  resolved_rate_multiplier: number
  effective_rate_multiplier: number
}
type RateChannel = {
  id: number
  name: string
  groups: string[]
  enabled: boolean
  override: number | null
  state: { checked_at: number; failures: number; history: RatePoint[] | null }
}
type MonitorConfig = { minutes: number; increase: number; failures: number }
type Monitor = { config: MonitorConfig; status: string; items: RateChannel[] }
const endpoint = '/api/channel/rate_monitor'

function checking(status?: string) {
  return status === 'running' || status === 'pending'
}

export function ChannelRateMonitor({ canEdit }: { canEdit: boolean }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [open, setOpen] = useState(false)
  const [channelID, setChannelID] = useState<number>()
  const [search, setSearch] = useState('')
  const client = useQueryClient()
  const userID = useAuthStore((s) => s.auth.user?.id)
  const query = useQuery({
    queryKey: ['channel-rate-monitor', userID],
    enabled: open,
    queryFn: async () => {
      const response = await api.get<{ success: boolean; data: Monitor }>(
        endpoint
      )
      return requireServerSuccess(response.data).data
    },
    refetchInterval: (query) =>
      checking(query.state.data?.status) ? 2000 : 60000,
    retry: false,
  })
  const monitor = query.data
  const wasChecking = useRef(false)
  useEffect(() => {
    if (!monitor) return
    if (wasChecking.current && !checking(monitor.status)) {
      void client.invalidateQueries({ queryKey: ['channels', 'sub2api-rate'] })
    }
    wasChecking.current = checking(monitor.status)
  }, [monitor, client])
  const save = useMutation({
    mutationFn: async (config: MonitorConfig) =>
      requireServerSuccess((await api.put(endpoint, config)).data),
    onSuccess: () => {
      toast.success(t('Saved'))
      void query.refetch()
    },
    onError: (error) => handleServerError(error),
  })
  const check = useMutation({
    mutationFn: async () =>
      requireServerSuccess((await api.post(`${endpoint}/check`)).data),
    onSuccess: () => {
      wasChecking.current = true
      return query.refetch()
    },
    onError: (error) => handleServerError(error),
  })
  const busy = check.isPending || checking(monitor?.status)
  const selected = monitor?.items.find((item) => item.id === channelID)
  const filter = search.trim().toLowerCase()
  const rows =
    monitor?.items.filter((row) =>
      `${row.name} #${row.id} ${row.groups.join(' ')}`
        .toLowerCase()
        .includes(filter)
    ) ?? []
  rows.sort(
    (a, b) =>
      Number(b.enabled) - Number(a.enabled) ||
      (b.state.history?.[0]?.at ?? 0) - (a.state.history?.[0]?.at ?? 0)
  )
  const rate = (value?: number | null) =>
    value == null ? '—' : formatMultiplier(value, locale)
  const date = (value: number) =>
    value ? formatDateTimeObject(new Date(value * 1000)) : t('Never')
  const change = (current?: RatePoint, previous?: RatePoint) => {
    if (!current || !previous) return '—'
    const before = previous.effective_rate_multiplier
    const diff = current.effective_rate_multiplier - before
    if (!diff) return formatPercent(0, locale)
    return (
      <span className={diff > 0 ? 'text-destructive' : 'text-success'}>
        {diff > 0 ? '+' : ''}
        {before ? formatPercent((diff * 100) / before, locale) : rate(diff)}
      </span>
    )
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setChannelID(undefined)
          setSearch('')
        }
      }}
      title={t('Rate monitor')}
      contentClassName='sm:max-w-6xl'
      description={t(
        'Checks enabled single-key Sub2API channels. Automatic checks notify channel watchers of increases and repeated failures.'
      )}
      trigger={
        <Button size='sm' variant='outline'>
          <Activity />
          {t('Rate monitor')}
        </Button>
      }
    >
      {query.isPending && <Skeleton className='h-48 w-full' />}
      {query.isError && <ErrorState onRetry={() => void query.refetch()} />}
      {monitor && !selected && (
        <div className='space-y-4'>
          <form
            key={`${monitor.config.minutes}-${monitor.config.increase}-${monitor.config.failures}`}
            className='bg-muted/40 flex flex-wrap items-end gap-3 rounded-lg border p-3'
            onSubmit={(event) => {
              event.preventDefault()
              const data = new FormData(event.currentTarget)
              save.mutate({
                minutes: Number(data.get('minutes')),
                increase: Number(data.get('increase')),
                failures: Number(data.get('failures')),
              })
            }}
          >
            <Label className='grid gap-2'>
              {t('Automatic checks')}
              <NativeSelect
                name='minutes'
                disabled={!canEdit}
                defaultValue={monitor.config.minutes}
              >
                <NativeSelectOption value={0}>{t('Off')}</NativeSelectOption>
                {[5, 10, 30].map((minutes) => (
                  <NativeSelectOption key={minutes} value={minutes}>
                    {t('Every {{minutes}} minutes', { minutes })}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Label>
            <Label className='grid gap-2'>
              {t('Increase alert (%)')}
              <Input
                className='w-28'
                name='increase'
                type='number'
                min={1}
                max={1000}
                required
                disabled={!canEdit}
                defaultValue={monitor.config.increase}
              />
            </Label>
            <Label className='grid gap-2'>
              {t('Consecutive failures')}
              <Input
                className='w-28'
                name='failures'
                type='number'
                min={1}
                max={20}
                required
                disabled={!canEdit}
                defaultValue={monitor.config.failures}
              />
            </Label>
            {canEdit && (
              <Button size='sm' type='submit' disabled={save.isPending}>
                {t('Save')}
              </Button>
            )}
          </form>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <Input
              className='w-full sm:w-72'
              aria-label={t('Channel name or ID')}
              placeholder={t('Channel name or ID')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {monitor.status === 'failed' && (
              <span className='text-destructive text-sm'>{t('Failed')}</span>
            )}
            <Button
              size='sm'
              variant='outline'
              disabled={busy || !monitor.items.some((row) => row.enabled)}
              onClick={() => check.mutate()}
            >
              <RefreshCw className={busy ? 'animate-spin' : undefined} />
              {busy ? t('Running') : t('Check now')}
            </Button>
          </div>
          <StaticDataTable<RateChannel>
            data={rows}
            getRowKey={(row) => row.id}
            emptyContent={t('No records found. Try adjusting your filters.')}
            columns={[
              {
                id: 'name',
                header: t('Channel'),
                cell: (row) => (
                  <>
                    {row.name}{' '}
                    <span className='text-muted-foreground'>#{row.id}</span>
                    <div className='text-muted-foreground max-w-60 text-xs whitespace-normal'>
                      {row.groups.join(', ')}
                    </div>
                  </>
                ),
              },
              {
                id: 'current',
                header: t('Upstream multiplier'),
                cell: (row) =>
                  rate(row.state.history?.[0]?.effective_rate_multiplier),
              },
              {
                id: 'previous',
                header: t('Previous multiplier'),
                cell: (row) =>
                  rate(row.state.history?.[1]?.effective_rate_multiplier),
              },
              {
                id: 'change',
                header: t('Rate change'),
                cell: (row) =>
                  change(row.state.history?.[0], row.state.history?.[1]),
              },
              {
                id: 'override',
                header: t('Manual multiplier'),
                cell: (row) => rate(row.override),
              },
              {
                id: 'check',
                header: t('Last checked'),
                cell: (row) => (
                  <>
                    {date(row.state.checked_at)}
                    {!row.enabled ? (
                      <div className='text-muted-foreground'>
                        {t('Disabled')}
                      </div>
                    ) : (
                      row.state.failures > 0 && (
                        <div className='text-destructive'>
                          {t('Failed')} × {row.state.failures}
                        </div>
                      )
                    )}
                  </>
                ),
              },
              {
                id: 'history',
                header: t('Change history'),
                cell: (row) => (
                  <Button
                    size='sm'
                    variant='ghost'
                    disabled={!row.state.history?.length}
                    onClick={() => setChannelID(row.id)}
                  >
                    <History />
                    {t('View')}
                  </Button>
                ),
              },
            ]}
          />
        </div>
      )}
      {selected && (
        <div className='space-y-3'>
          <div className='flex items-center gap-3'>
            <Button
              size='sm'
              variant='outline'
              onClick={() => setChannelID(undefined)}
            >
              <ArrowLeft />
              {t('Back')}
            </Button>
            {selected.name} #{selected.id}
          </div>
          <StaticDataTable<RatePoint>
            data={selected.state.history ?? []}
            getRowKey={(_, index) => index}
            columns={[
              {
                id: 'time',
                header: t('Time'),
                cell: (point) => date(point.at),
              },
              {
                id: 'base',
                header: t('Base multiplier'),
                cell: (point) => rate(point.resolved_rate_multiplier),
              },
              {
                id: 'effective',
                header: t('Upstream multiplier'),
                cell: (point) => rate(point.effective_rate_multiplier),
              },
              {
                id: 'change',
                header: t('Rate change'),
                cell: (point, index) =>
                  change(point, selected.state.history?.[index + 1]),
              },
            ]}
          />
        </div>
      )}
    </Dialog>
  )
}
