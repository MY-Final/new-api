import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { ErrorState } from '@/components/error-state'
import { LogsDrilldownLink } from '@/components/logs-drilldown-link'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import { getFreeGroupUsage } from '@/features/home/api'
import { FreeGroupScheduleDialog } from '@/features/home/components/free-group-schedule'
import type { FreeGroupUsage } from '@/features/home/types'
import { useSidebarModuleVisibility } from '@/hooks/use-sidebar-config'
import { toIntlLocale } from '@/i18n/languages'
import { getUserModels } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { FREE_QUOTA_DAY_MS, freeQuotaDayStart } from '../../lib/free-quota'
import { PanelWrapper } from '../ui/panel-wrapper'

function ResetTime(props: { resetAt: number }) {
  const { t } = useTranslation()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((props.resetAt - now) / 1000))
  const time = [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((value) => String(value).padStart(2, '0'))
    .join(':')
  return (
    <span
      className='tabular-nums'
      title={t('The daily limit resets at midnight UTC+8.')}
    >
      {t('Resets in {{time}}', { time })}
    </span>
  )
}

export function FreeQuotaDetails(props: {
  usage: FreeGroupUsage
  start: number
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const personal = props.usage.user
  const remaining =
    personal && personal.limit > 0
      ? Math.min(personal.remaining, props.usage.remaining)
      : props.usage.remaining
  const rows = []
  if (personal) {
    rows.push({
      label: t('Your calls today'),
      used: personal.used,
      limit: personal.limit,
    })
  }
  rows.push({
    label: t('Site total'),
    used: props.usage.used,
    limit: props.usage.daily_limit,
  })
  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex min-w-0 flex-wrap items-center gap-2'>
          <Badge
            variant='secondary'
            className='max-w-full break-all whitespace-normal'
          >
            {props.usage.group}
          </Badge>
          <CopyButton
            value={props.usage.group}
            className='size-6'
            tooltip={t('Copy group name')}
          />
          <span className='text-sm font-medium'>
            {remaining > 0
              ? t('Remaining today: {{remaining}}', {
                  remaining: formatNumber(remaining, locale),
                })
              : t('Daily limit reached')}
          </span>
        </div>
        <div className='text-muted-foreground text-xs'>
          <ResetTime resetAt={props.start + FREE_QUOTA_DAY_MS} />
        </div>
      </div>
      {rows.map((row) => (
        <div key={row.label} className='space-y-1.5'>
          <div className='flex flex-wrap justify-between gap-2 text-xs'>
            <span className='text-muted-foreground'>{row.label}</span>
            <span className='font-medium tabular-nums'>
              {formatNumber(row.used, locale)} /{' '}
              {row.limit ? formatNumber(row.limit, locale) : t('Unlimited')}
            </span>
          </div>
          {row.limit > 0 && (
            <Progress
              aria-label={row.label}
              value={Math.min(100, (100 * row.used) / row.limit)}
              className='[&_[data-slot=progress-track]]:h-1.5'
            />
          )}
        </div>
      ))}
      {remaining <= 0 && (
        <p className='text-muted-foreground text-xs' role='status'>
          {t(
            'Wait for the daily reset or select another group on the API Keys page. Other groups may charge for requests.'
          )}
        </p>
      )}
    </div>
  )
}

export function FreeQuotaPanel(props: { userId: number }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const visible = useSidebarModuleVisibility()
  const user = useAuthStore((state) => state.auth.user)
  const query = useQuery({
    queryKey: ['dashboard', 'free-quota', props.userId],
    queryFn: async () => {
      const start = freeQuotaDayStart(Date.now())
      const usage = requireServerSuccess(await getFreeGroupUsage()).data
      if (!usage || (usage.enabled && !usage.user)) {
        throw new Error('Free quota unavailable')
      }
      return { usage, start }
    },
    refetchInterval: (state) => {
      const now = Date.now()
      const interval =
        state.state.data?.usage.enabled === false ? 300_000 : 60_000
      return Math.min(
        interval,
        freeQuotaDayStart(now) + FREE_QUOTA_DAY_MS - now + 100
      )
    },
    staleTime: 0,
    retry: false,
    meta: { errorToast: false },
  })
  const data = query.data
  const group = data?.usage.group
  const models = useQuery({
    queryKey: ['free-group-models', props.userId, group],
    queryFn: async () =>
      requireServerSuccess(await getUserModels(group, 'connect')).data ?? [],
    enabled: Boolean(!query.isError && data?.usage.enabled && group),
    staleTime: 60_000,
    retry: false,
    meta: { errorToast: false },
  })
  if (data && !data.usage.enabled) return null
  return (
    <PanelWrapper
      title={t('Free quota')}
      loading={query.isLoading}
      height='h-44'
      headerActions={
        data && !query.isError ? <FreeGroupScheduleDialog /> : undefined
      }
      className='min-w-0'
    >
      {query.isError && (
        <ErrorState
          title={t('Unavailable')}
          onRetry={() => void query.refetch()}
          className='min-h-36'
        />
      )}
      {data && !query.isError && (
        <>
          <FreeQuotaDetails usage={data.usage} start={data.start} />
          <div className='mt-5 flex flex-wrap gap-2'>
            <Popover>
              <PopoverTrigger render={<Button size='sm' variant='outline' />}>
                {t('Available Models')}{' '}
                {!models.isError &&
                  models.data &&
                  formatNumber(models.data.length, locale)}
                <ChevronDown />
              </PopoverTrigger>
              <PopoverContent
                className='max-h-64 max-w-[calc(100vw-2rem)] overflow-y-auto'
                align='start'
              >
                <PopoverTitle>{t('Available Models')}</PopoverTitle>
                {models.isLoading && t('Loading...')}
                {models.isError && (
                  <ErrorState
                    title={t('Failed to load models')}
                    className='min-h-24'
                    onRetry={() => void models.refetch()}
                  />
                )}
                {models.isSuccess && !models.data.length && (
                  <p className='text-muted-foreground text-xs'>
                    {t('No models found')}
                  </p>
                )}
                {models.isSuccess &&
                  models.data.map((model) => (
                    <code key={model} className='block text-xs break-all'>
                      {model}
                    </code>
                  ))}
              </PopoverContent>
            </Popover>
            {visible('/keys') && (
              <Button variant='outline' size='sm' render={<Link to='/keys' />}>
                {t('API Keys')}
              </Button>
            )}
            {visible('/usage-logs') && (
              <LogsDrilldownLink
                group={group}
                start={new Date(data.start)}
                end={new Date(data.start + FREE_QUOTA_DAY_MS - 1)}
                username={
                  user && user.role >= ROLE.ADMIN ? user.username : undefined
                }
                showLabel
              />
            )}
          </div>
          <div className='text-muted-foreground mt-3 space-y-1 text-xs leading-relaxed [overflow-wrap:anywhere]'>
            {visible('/keys') && models.isSuccess && models.data.length > 0 && (
              <p>
                {t(
                  'For free calls, select {{group}} on your API key. The free group may change daily.',
                  { group }
                )}
              </p>
            )}
            <p>
              {t(
                'Free group usage resets at midnight UTC+8. Counts include reserved calls that may later fail.'
              )}
            </p>
          </div>
        </>
      )}
    </PanelWrapper>
  )
}
