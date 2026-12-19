import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import {
  dashboardSchema,
  sampleSchema,
  type Settings,
  type Target,
} from './lib/schema'
import { ProbeResult } from './ProbeResult'
import { ProbeSettings } from './ProbeSettings'

const path = '/api/channel-status/group-probes'
type Action =
  | { kind: 'save'; settings: Settings }
  | { kind: 'run'; target: Target }
  | { kind: 'clear' }

async function applyAction(action: Action) {
  if (action.kind === 'run') {
    const response = await api.post(
      `${path}/run`,
      { ...action.target, confirm: true },
      { timeout: 120000 }
    )
    return sampleSchema.parse(requireServerSuccess(response.data).data)
  }
  const response =
    action.kind === 'save'
      ? await api.put(path, { settings: action.settings, confirm: true })
      : await api.post(`${path}/clear`, { confirm: true })
  requireServerSuccess(response.data)
}

export default function GroupProbes(props: { canProbe: boolean }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const userId = useAuthStore((state) => state.auth.user?.id)
  const client = useQueryClient()
  const queryKey = ['channel-status-group-probes', userId]
  const [action, setAction] = useState<Action>()
  const query = useQuery({
    queryKey,
    queryFn: async () =>
      dashboardSchema.parse(
        requireServerSuccess((await api.get(path)).data).data
      ),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    meta: { errorToast: false },
  })
  const mutation = useMutation({
    mutationFn: applyAction,
    retry: false,
    onSuccess: (sample, request) => {
      if (request.kind === 'save') toast.success(t('Saved successfully'))
      if (sample) {
        if (sample.ok) toast.success(t('Probe succeeded'))
        else toast.error(t('Probe failed'))
      }
    },
    onSettled: async () => {
      setAction(undefined)
      void client.invalidateQueries({ queryKey: ['channel-status'] })
      await client.invalidateQueries({ queryKey })
    },
  })
  if (query.isPending) return <LoadingState />
  if (query.isError) return <ErrorState onRetry={() => void query.refetch()} />
  const data = query.data
  const busy = query.isFetching || mutation.isPending
  const titles = {
    save: t('Save changes'),
    run: t('One-time probe'),
    clear: t('Clear group probe history'),
  }
  const history = [...data.history].sort((a, b) => b.at - a.at)
  const latest = mutation.data
  if (
    latest &&
    !history.some(
      (item) =>
        item.at === latest.at &&
        item.group === latest.group &&
        item.model === latest.model
    )
  ) {
    history.unshift(latest)
  }
  return (
    <div className='space-y-4 pb-4 text-sm'>
      <div className='flex flex-wrap items-center gap-3 tabular-nums'>
        {data.used >= data.settings.daily_limit && (
          <span role='status' className='text-destructive'>
            {t('Group probe budget exhausted.')}
          </span>
        )}
        <span>
          {t('Scheduled probes')}:{' '}
          {data.settings.enabled ? t('Enabled') : t('Disabled')}
        </span>
        <span>
          {t('Today (UTC)')}: {formatNumber(data.used, locale)} /{' '}
          {formatNumber(data.settings.daily_limit, locale)}
        </span>
        {data.next > 0 && (
          <span>
            {t('Next probe')}:{' '}
            {dayjs.unix(data.next).format('YYYY-MM-DD HH:mm:ss')}
          </span>
        )}
        <Button
          className='ms-auto'
          variant='outline'
          disabled={busy}
          onClick={() => {
            mutation.reset()
            void query.refetch()
          }}
        >
          {t('Refresh')}
        </Button>
      </div>
      <ProbeSettings
        key={JSON.stringify(data.settings)}
        data={data}
        canProbe={props.canProbe}
        busy={busy}
        onSave={(settings) => setAction({ kind: 'save', settings })}
        onRun={(target) => setAction({ kind: 'run', target })}
      />
      <section className='bg-card rounded-xl border p-3'>
        <div className='flex flex-wrap items-center justify-between gap-2 pb-2'>
          <h3 className='font-semibold'>
            {t('Probe history')} · {t('Latest 100 requests')}
          </h3>
          {props.canProbe && (
            <Button
              variant='outline'
              disabled={busy || !history.length}
              onClick={() => setAction({ kind: 'clear' })}
            >
              {titles.clear}
            </Button>
          )}
        </div>
        {!history.length && <EmptyState title={t('No samples')} />}
        {history.map((sample, index) => (
          <ProbeResult
            key={JSON.stringify([sample.group, sample.model, sample.at, index])}
            sample={sample}
          />
        ))}
      </section>
      {props.canProbe && action && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setAction(undefined)
          }}
          title={titles[action.kind]}
          destructive={action.kind === 'clear'}
          isLoading={mutation.isPending}
          disabled={busy}
          handleConfirm={() => {
            if (!busy) mutation.mutate(action)
          }}
          confirmText={t('Confirm')}
          desc={
            action.kind === 'clear'
              ? t(
                  'Only group probe history will be deleted. Channel history and real requests are preserved.'
                )
              : t(
                  'Probes send real requests to the upstream provider and may incur charges.'
                )
          }
        >
          {action.kind === 'run' && (
            <p className='text-sm wrap-anywhere'>
              {action.target.group} · {action.target.model}
            </p>
          )}
          {action.kind === 'save' && (
            <div className='max-h-[45vh] space-y-1 overflow-auto text-sm wrap-anywhere'>
              <p>
                {t('Scheduled probes')}:{' '}
                {action.settings.enabled ? t('Enabled') : t('Disabled')}
              </p>
              <p>
                {t('Daily group probe attempts (UTC)')}:{' '}
                {formatNumber(action.settings.daily_limit, locale)}
              </p>
              <p>
                {t('Probe targets')}:{' '}
                {formatNumber(action.settings.targets.length, locale)}
              </p>
              {action.settings.targets.map((item) => (
                <p key={item.group}>
                  {item.group} · {item.model}
                </p>
              ))}
            </div>
          )}
        </ConfirmDialog>
      )}
    </div>
  )
}
