import { useQuery } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { LayoutGrid, RefreshCw } from 'lucide-react'
import { lazy, Suspense, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTableFacetedFilter } from '@/components/data-table'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { hasPermission } from '@/lib/admin-permissions'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import { GroupCard } from './group-card'
import { defaultPolicy, type Policy } from './lib/policy'
import { canReadChannelHealth } from './permissions'
import { PolicyControls } from './policy-controls'
import { ProbeControls } from './probe-controls'
import {
  colors,
  partitionTargets,
  requestBlockRules,
  targetKey,
  type Health,
} from './status'
import { CategoryMark, TargetCard, TargetDetails } from './target-card'
import { probePattern } from './timeline'
import type { Target, View, WindowHours } from './types'
import { useHealthLabels } from './use-health-labels'
import { VisibilityControls } from './visibility-controls'

const GroupProbes = lazy(() => import('./group-probes'))
const emptyTargets: Target[] = []
const states = [
  'healthy',
  'warning',
  'fluctuating',
  'unhealthy',
  'insufficient',
  'idle',
] as const
const views = ['group', 'model'] as const

async function loadStatus(hours: WindowHours, admin: boolean) {
  const response = await api.get<{
    success: boolean
    data: {
      now: number
      group_probes_enabled?: boolean
      targets: Target[]
      policy?: Policy
      logging?: { consume_enabled: boolean; errors_enabled: boolean }
    }
  }>(admin ? '/api/channel-status/admin' : '/api/channel-status', {
    params: { hours },
  })
  const data = requireServerSuccess(response.data).data
  // Keep channel identifiers and diagnostics out of the user-view cache.
  if (!admin) {
    return {
      now: data.now,
      logging: undefined,
      policy: { ...defaultPolicy, ...data.policy },
      targets: data.targets.map(
        ({
          group,
          model,
          ratio,
          categories,
          recent,
          last_request_at,
          requests,
          probes,
          probe_enabled,
          group_check,
          window_ttft_ms,
          p50_ttft_ms,
          p95_ttft_ms,
          timing_samples,
        }) => ({
          group,
          model,
          ratio,
          categories,
          recent,
          last_request_at,
          window_ttft_ms,
          p50_ttft_ms,
          p95_ttft_ms,
          timing_samples,
          requests,
          probes,
          probe_enabled,
          group_check,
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
  const [realOnly, setRealOnly] = useState(false)
  const [hideEmpty, setHideEmpty] = useState(false)
  const combined = !admin && !realOnly && hours !== 'recent'
  const [search, setSearch] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [status, setStatus] = useState<Health | 'all'>('all')
  const [view, setView] = useState<View>(admin ? 'channel' : 'group')
  const [details, setDetails] = useState('')
  const [showGroups, setShowGroups] = useState(false)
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
  const policy = query.data?.policy ?? defaultPolicy
  const result = useMemo(
    () =>
      partitionTargets(
        targets,
        search,
        categoryId,
        status,
        view,
        policy,
        hideEmpty,
        combined
      ),
    [targets, search, categoryId, status, view, policy, hideEmpty, combined]
  )
  const selected = details
    ? targets.find((target) => targetKey(target) === details)
    : undefined
  const labels = { all: t('Monitored targets'), ...useHealthLabels() }
  const visibleStates = states.filter(
    (key) => key !== 'insufficient' || policy.min_samples > 1 || status === key
  )
  const filters = ['all', ...visibleStates] as const
  const thresholds = hours === 'recent' ? requestBlockRules : policy
  const legend = {
    healthy: `≥ ${formatNumber(thresholds.healthy, locale)}%`,
    warning: `${formatNumber(thresholds.warning, locale)}% – < ${formatNumber(thresholds.healthy, locale)}%`,
    fluctuating: `${formatNumber(thresholds.critical, locale)}% – < ${formatNumber(thresholds.warning, locale)}%`,
    unhealthy: `< ${formatNumber(thresholds.critical, locale)}%`,
    insufficient: `${labels.insufficient} (< ${formatNumber(policy.min_samples, locale)})`,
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
    recent: t('Latest 100 requests'),
  }
  const intervals = {
    1: t('5 minutes per block'),
    24: t('1 hour per block'),
    168: t('6 hours per block'),
    recent: t('Up to 5 requests per block, 100 per model in each group.'),
  }
  const placeholder = admin
    ? t('Search channels, models or groups')
    : t('Search models or groups')
  function resetFilters() {
    setSearch('')
    setCategoryId('')
    setStatus('all')
    setHideEmpty(false)
  }
  const monitoringSwitch = admin &&
    query.isSuccess &&
    'group_probes_enabled' in query.data &&
    query.data.group_probes_enabled === true && (
      <div className='bg-muted mb-4 inline-flex flex-wrap gap-1 rounded-lg p-0.5'>
        {[false, true].map((groups) => (
          <Button
            key={String(groups)}
            variant='ghost'
            size='sm'
            className='aria-pressed:bg-background text-sm aria-pressed:shadow-xs'
            aria-pressed={showGroups === groups}
            onClick={() => setShowGroups(groups)}
          >
            {groups ? t('Group monitoring') : t('Channel monitoring')}
          </Button>
        ))}
      </div>
    )
  if (monitoringSwitch && showGroups) {
    return (
      <SectionPageLayout>
        <SectionPageLayout.Title>
          {t('Channel health checks')}
        </SectionPageLayout.Title>
        <SectionPageLayout.Content>
          {monitoringSwitch}
          <Suspense fallback={<LoadingState />}>
            <GroupProbes canProbe={props.canProbe} />
          </Suspense>
        </SectionPageLayout.Content>
      </SectionPageLayout>
    )
  }
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>
        {admin ? t('Channel health checks') : t('Channel status')}
      </SectionPageLayout.Title>
      <SectionPageLayout.Content>
        {monitoringSwitch}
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
              <span className='text-muted-foreground me-1 text-sm'>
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
                  <span className='text-muted-foreground flex items-center gap-1.5 text-sm'>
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
            <div
              role='group'
              aria-label={t('Model categories')}
              className='grid grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))] gap-2'
            >
              {[
                { category: null, count: result.matches },
                ...result.categories,
              ].map(({ category, count }) => (
                <Button
                  key={category?.id ?? ''}
                  size='sm'
                  className='group/category aria-pressed:border-primary aria-pressed:bg-primary/5 h-10 min-w-0 justify-start gap-2 rounded-lg px-3 text-sm shadow-none'
                  variant='outline'
                  aria-pressed={categoryId === (category?.id ?? '')}
                  onClick={() => setCategoryId(category?.id ?? '')}
                >
                  {category ? (
                    <CategoryMark category={category} />
                  ) : (
                    <LayoutGrid aria-hidden />
                  )}
                  <span className='truncate' title={category?.name}>
                    {category?.name ?? t('All categories')}
                  </span>
                  <span className='bg-muted text-muted-foreground group-aria-pressed/category:bg-primary group-aria-pressed/category:text-primary-foreground ms-auto min-w-5 rounded-md px-1.5 text-sm leading-5 tabular-nums'>
                    {formatNumber(count, locale)}
                  </span>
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
                      className='aria-pressed:bg-background text-sm aria-pressed:shadow-xs'
                      aria-pressed={view === key}
                      onClick={() => setView(key)}
                    >
                      {groups[key]}
                    </Button>
                  ))}
                </div>
              )}
              <DataTableFacetedFilter
                title={t('Time range')}
                translateOptionLabels={false}
                options={Object.entries(windows)
                  .filter(([value]) => !admin || value !== 'recent')
                  .map(([value, label]) => ({
                    value,
                    label,
                  }))}
                requiredChoice={{
                  value: String(hours),
                  onChange: (value) => {
                    if (value === 'recent' && !admin) return setHours('recent')
                    const next = Number(value)
                    if (next === 1 || next === 24 || next === 168) {
                      setHours(next)
                    }
                  },
                }}
              />
              {!admin && (
                <div className='flex flex-wrap items-center gap-3 text-sm'>
                  <label className='flex items-center gap-2'>
                    <Switch
                      size='sm'
                      checked={!combined}
                      disabled={hours === 'recent'}
                      onCheckedChange={setRealOnly}
                    />
                    {t('Real requests only')}
                  </label>
                  <label className='flex items-center gap-2'>
                    <Switch
                      size='sm'
                      checked={hideEmpty}
                      onCheckedChange={setHideEmpty}
                    />
                    {t('Hide models without samples')}
                  </label>
                </div>
              )}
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
                <>
                  <PolicyControls />
                  <VisibilityControls />
                </>
              )}
              {admin && props.canProbe && query.isSuccess && (
                <ProbeControls
                  targets={targets}
                  onRefresh={() => void query.refetch()}
                />
              )}
            </div>
          </div>
          {admin && query.data?.logging?.errors_enabled === false && (
            <p
              role='status'
              className='text-sm text-amber-700 dark:text-amber-400'
            >
              {t(
                'Error logging is disabled. Set ERROR_LOG_ENABLED=true to record failed requests.'
              )}
            </p>
          )}
          {admin && query.data?.logging?.consume_enabled === false && (
            <p
              role='status'
              className='text-sm text-amber-700 dark:text-amber-400'
            >
              {t('Usage logs')}: {t('Disabled')}
            </p>
          )}
          <div className='text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-2 text-sm'>
            {combined && (
              <>
                <span className='flex items-center gap-1.5'>
                  <span className='bg-foreground h-4 w-3 rounded-sm' />
                  {t('Real requests')}
                </span>
                <span className='flex items-center gap-1.5'>
                  <span
                    className={`bg-foreground h-4 w-3 rounded-sm ${probePattern}`}
                  />
                  {t('Probes fill gaps only')}
                </span>
              </>
            )}
            {visibleStates
              .filter(
                (key) => key !== 'insufficient' || thresholds.min_samples > 1
              )
              .map((key) => (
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
          {query.data && (
            <div className='@container/status-grid'>
              <div
                className={cn(
                  'grid grid-cols-1 items-start gap-x-3 gap-y-5',
                  !admin &&
                    '@min-[45rem]/status-grid:grid-cols-2 @min-[68rem]/status-grid:grid-cols-3 @min-[91rem]/status-grid:grid-cols-4 @min-[114rem]/status-grid:grid-cols-5'
                )}
              >
                {result.sections.map(({ key, cards, category }) => (
                  <section
                    key={key}
                    className={cn(
                      'grid min-w-0 grid-cols-subgrid gap-y-2 pt-1',
                      cards.size > 1 && '@min-[45rem]/status-grid:col-span-2',
                      cards.size > 2 && '@min-[68rem]/status-grid:col-span-3',
                      cards.size > 3 && '@min-[91rem]/status-grid:col-span-4',
                      cards.size > 4 && '@min-[114rem]/status-grid:col-span-5',
                      admin && 'col-span-full!'
                    )}
                  >
                    <h3 className='col-span-full flex items-center gap-2 font-semibold'>
                      {category && <CategoryMark category={category} />}
                      <span className='wrap-anywhere'>
                        {admin && t('Channels')}
                        {view === 'model' && key}
                        {view === 'group' &&
                          (category?.name ??
                            (key === 'image'
                              ? t('Images')
                              : t('Uncategorized')))}
                      </span>{' '}
                      <span className='text-muted-foreground text-sm font-normal'>
                        {formatNumber(cards.size, locale)}
                      </span>
                    </h3>
                    <div
                      className={
                        admin
                          ? 'col-span-full grid grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))] items-start gap-3'
                          : 'col-span-full grid grid-cols-subgrid items-start gap-3'
                      }
                    >
                      {Array.from(cards, ([id, rows]) =>
                        admin ? (
                          <TargetCard
                            policy={policy}
                            key={id}
                            target={rows[0]}
                            now={query.data.now}
                            period={windows[hours]}
                            onDetails={setDetails}
                          />
                        ) : (
                          <GroupCard
                            combined={combined}
                            recent={hours === 'recent'}
                            policy={policy}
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
              </div>
            </div>
          )}
          {selected && (
            <TargetDetails
              policy={policy}
              target={selected}
              onDetails={setDetails}
              admin={admin}
              combined={combined}
              now={query.data?.now ?? 0}
              targets={targets}
              period={windows[hours]}
              onClose={() => setDetails('')}
            />
          )}
          <p className='text-muted-foreground border-t pt-3 text-sm leading-relaxed'>
            {admin
              ? t(
                  'The latest probe in the last 15 minutes determines channel status. Without a recent probe, status uses real traffic.'
                )
              : t(
                  'Status uses real requests from the last 15 minutes. Older requests are marked stale. Rates and median time to first token (P50) use real requests only.'
                )}
          </p>
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
