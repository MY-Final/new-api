import { useQuery } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { hasPermission } from '@/lib/admin-permissions'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { GroupCard } from './group-card'
import { canReadChannelHealth } from './permissions'
import { ProbeControls } from './probe-controls'
import { colors, partitionTargets, targetKey, type Health } from './status'
import { CategoryMark, TargetCard, TargetDetails } from './target-card'
import type { Target, View, WindowHours } from './types'
import { useHealthLabels } from './use-health-labels'
import { VisibilityControls } from './visibility-controls'

const emptyTargets: Target[] = []
const states = ['healthy', 'fluctuating', 'unhealthy', 'idle'] as const
const filters = ['all', ...states] as const
const views = ['group', 'model'] as const

async function loadStatus(hours: WindowHours, admin: boolean) {
  const response = await api.get<{
    success: boolean
    data: { now: number; targets: Target[] }
  }>(admin ? '/api/channel-status/admin' : '/api/channel-status', {
    params: { hours },
  })
  const data = requireServerSuccess(response.data).data
  // Keep channel identifiers and diagnostics out of the user-view cache.
  if (!admin) {
    return {
      now: data.now,
      targets: data.targets.map(
        ({
          group,
          model,
          ratio,
          categories,
          recent,
          requests,
          probes,
          probe_enabled,
          window_ttft_ms,
        }) => ({
          group,
          model,
          ratio,
          categories,
          recent,
          window_ttft_ms,
          requests,
          probes,
          probe_enabled,
        })
      ),
    }
  }
  return data
}

export function ChannelStatus() {
  const userId = useAuthStore((state) => state.auth.user?.id)
  return <Dashboard key={userId} admin={false} canProbe={false} />
}

export function AdminChannelHealth() {
  const user = useAuthStore((state) => state.auth.user)
  if (!canReadChannelHealth(user)) return null
  return (
    <Dashboard
      key={user?.id}
      admin
      canProbe={
        hasPermission(user, 'channel', 'write') &&
        hasPermission(user, 'channel', 'operate')
      }
    />
  )
}

function Dashboard(props: { admin: boolean; canProbe: boolean }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const user = useAuthStore((state) => state.auth.user)
  const admin = props.admin
  const [hours, setHours] = useState<WindowHours>(24)
  const [live, setLive] = useState(true)
  const [search, setSearch] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [status, setStatus] = useState<Health | 'all'>('all')
  const [view, setView] = useState<View>(admin ? 'channel' : 'group')
  const [details, setDetails] = useState('')
  const query = useQuery({
    queryKey: [
      admin ? 'admin-channel-health' : 'channel-status',
      user?.id,
      user?.group,
      hours,
    ],
    gcTime: admin ? 0 : undefined,
    queryFn: () => loadStatus(hours, admin),
    refetchInterval: live ? 30000 : false,
    retry: false,
    meta: { errorToast: false },
  })
  const targets = query.isError
    ? emptyTargets
    : (query.data?.targets ?? emptyTargets)
  const result = useMemo(
    () => partitionTargets(targets, search, categoryId, status, view),
    [targets, search, categoryId, status, view]
  )
  const selected = details
    ? targets.find((target) => targetKey(target) === details)
    : undefined
  const labels = { all: t('Monitored targets'), ...useHealthLabels() }
  const legend = {
    healthy: t('All succeeded'),
    fluctuating: t('Some failed'),
    unhealthy: t('All failed'),
    idle: t('No samples'),
  }
  const groups = {
    group: t('By group'),
    model: t('By model'),
  }
  const windows = {
    1: t('Last hour'),
    24: t('Last 24 hours'),
    168: t('Last 7 days'),
  }
  const intervals = {
    1: t('5 minutes per block'),
    24: t('1 hour per block'),
    168: t('6 hours per block'),
  }
  const placeholder = admin
    ? t('Search channels, models or groups')
    : t('Search models or groups')
  function resetFilters() {
    setSearch('')
    setCategoryId('')
    setStatus('all')
  }
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>
        {admin ? t('Channel health checks') : t('Channel status')}
      </SectionPageLayout.Title>
      <SectionPageLayout.Content>
        <div className='space-y-4 pb-4'>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <p className='text-muted-foreground flex-1 basis-60 text-sm'>
              {admin
                ? t('One probe per channel. Real traffic includes all models.')
                : t(
                    'Compare availability and first-token latency across groups.'
                  )}
            </p>
            <div className='flex max-w-full flex-wrap items-center gap-1.5'>
              <span className='text-muted-foreground me-1 text-xs'>
                {t('Last 15 minutes')}
              </span>
              {filters.map((key) => (
                <Button
                  size='sm'
                  key={key}
                  variant={status === key ? 'secondary' : 'outline'}
                  aria-pressed={status === key}
                  className='aria-pressed:border-foreground/40 h-auto flex-col items-start gap-1 py-2'
                  onClick={() => setStatus(key)}
                >
                  <span className='text-muted-foreground flex items-center gap-1.5 text-xs'>
                    {key !== 'all' && (
                      <span className={`size-2 rounded-full ${colors[key]}`} />
                    )}
                    {labels[key]}
                  </span>
                  <span className='text-lg font-semibold tabular-nums'>
                    {query.data
                      ? formatNumber(result.counts[key], locale)
                      : '—'}
                  </span>
                </Button>
              ))}
            </div>
          </div>
          <div className='bg-card space-y-3 rounded-xl border p-3'>
            <div className='flex flex-wrap gap-1.5'>
              <Button
                size='sm'
                variant={!categoryId ? 'default' : 'ghost'}
                aria-pressed={!categoryId}
                onClick={() => setCategoryId('')}
              >
                {t('All categories')} {formatNumber(result.matches, locale)}
              </Button>
              {result.categories.map(({ category, count }) => (
                <Button
                  key={category.id}
                  size='sm'
                  className='max-w-full gap-1.5'
                  variant={categoryId === category.id ? 'default' : 'ghost'}
                  aria-pressed={categoryId === category.id}
                  onClick={() => setCategoryId(category.id)}
                >
                  <CategoryMark category={category} />
                  <span className='truncate'>{category.name}</span>
                  {formatNumber(count, locale)}
                </Button>
              ))}
            </div>
            <div className='flex flex-wrap items-center gap-2 border-t pt-3'>
              <Input
                className='min-w-0 flex-1 basis-56'
                type='search'
                value={search}
                placeholder={placeholder}
                aria-label={placeholder}
                onChange={(event) => setSearch(event.target.value)}
              />
              {!admin && (
                <div className='bg-muted flex flex-wrap gap-1 rounded-lg p-0.5'>
                  {views.map((key) => (
                    <Button
                      key={key}
                      size='sm'
                      variant='ghost'
                      className='aria-pressed:bg-background aria-pressed:shadow-xs'
                      aria-pressed={view === key}
                      onClick={() => setView(key)}
                    >
                      {groups[key]}
                    </Button>
                  ))}
                </div>
              )}
              <Select
                value={hours}
                onValueChange={(value) => {
                  if (value) setHours(value)
                }}
              >
                <SelectTrigger aria-label={t('Time range')}>
                  <SelectValue>{windows[hours]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {([1, 24, 168] as const).map((value) => (
                    <SelectItem key={value} value={value}>
                      {windows[value]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                variant='outline'
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              >
                <RefreshCw
                  aria-hidden
                  className={query.isFetching ? 'motion-safe:animate-spin' : ''}
                />
                {t('Refresh')}
              </Button>
              {admin && hasPermission(user, 'channel', 'write') && (
                <VisibilityControls />
              )}
              {admin && props.canProbe && query.isSuccess && (
                <ProbeControls
                  targets={targets}
                  onRefresh={() => void query.refetch()}
                />
              )}
            </div>
          </div>
          <div className='text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-2 text-xs'>
            {states.map((key) => (
              <span key={key} className='flex items-center gap-1.5'>
                <span className={`size-2 rounded-full ${colors[key]}`} />
                {legend[key]}
              </span>
            ))}
            <span>{intervals[hours]}</span>
            {query.data && (
              <span className='ms-auto tabular-nums'>
                {t('Updated at')}{' '}
                {dayjs.unix(query.data.now).format('HH:mm:ss')}
              </span>
            )}
            <div className='flex items-center gap-2'>
              <Switch
                size='sm'
                id='channel-status-live'
                checked={live}
                onCheckedChange={setLive}
              />
              <label htmlFor='channel-status-live'>
                {t('Auto refresh (30s)')}
              </label>
            </div>
          </div>
          {query.isPending && <LoadingState message={t('Loading...')} />}
          {query.isError && (
            <ErrorState
              title={t('Failed to load channel status')}
              onRetry={() => void query.refetch()}
            />
          )}
          {query.isSuccess && !result.sections.length && (
            <EmptyState
              bordered
              title={
                targets.length
                  ? t('No matching targets')
                  : t('No monitored targets')
              }
              action={
                targets.length > 0 && (
                  <Button variant='outline' onClick={resetFilters}>
                    {t('Clear filters')}
                  </Button>
                )
              }
            />
          )}
          {query.data &&
            result.sections.map(([key, cards]) => (
              <section key={key} className='space-y-2 pt-1'>
                {view !== 'group' && (
                  <h3 className='flex items-center gap-2 font-semibold'>
                    <span className='wrap-anywhere'>
                      {admin ? t('Channels') : key}
                    </span>
                    <span className='text-muted-foreground text-xs font-normal'>
                      {formatNumber(cards.size, locale)}
                    </span>
                  </h3>
                )}
                <div className='grid grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))] items-start gap-3'>
                  {Array.from(cards, ([id, rows]) =>
                    admin ? (
                      <TargetCard
                        key={id}
                        target={rows[0]}
                        now={query.data.now}
                        period={windows[hours]}
                        onDetails={setDetails}
                      />
                    ) : (
                      <GroupCard
                        key={id}
                        rows={rows}
                        now={query.data.now}
                        period={windows[hours]}
                        onDetails={setDetails}
                      />
                    )
                  )}
                </div>
              </section>
            ))}
          {selected && (
            <TargetDetails
              target={selected}
              onDetails={setDetails}
              admin={admin}
              targets={targets}
              period={windows[hours]}
              onClose={() => setDetails('')}
            />
          )}
          <p className='text-muted-foreground border-t pt-3 text-xs leading-relaxed'>
            {admin
              ? t(
                  'The latest probe in the last 15 minutes determines channel status. Without a recent probe, status uses real traffic.'
                )
              : t(
                  'Status uses real requests from the last 15 minutes. Average first-token latency uses recorded times in the selected period. Probes are shown separately.'
                )}
          </p>
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
