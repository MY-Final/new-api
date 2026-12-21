import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, RefreshCw, TrendingUp } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { getSelfSubscriptionUsageStatistics } from '@/features/subscriptions/api'
import { SubscriptionUsageChart } from '@/features/subscriptions/components/subscription-usage-chart'
import type { SubscriptionUsageStatistics } from '@/features/subscriptions/types'
import { useIsSidebarModuleVisible } from '@/hooks/use-sidebar-config'
import { toIntlLocale } from '@/i18n/languages'
import { formatLogQuota, formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { PanelWrapper } from '../ui/panel-wrapper'
import { DailyBudget } from './daily-budget'

export function SpendingDetails(props: {
  statistics: SubscriptionUsageStatistics
  userId: number
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [days, setDays] = useState(7)
  const balance = useAuthStore((state) => state.auth.user?.quota)
  useSystemConfigStore((state) => state.config.currency)
  const stats = props.statistics
  const period = days === 7 ? stats.last_7_days : stats.last_30_days
  const history = stats.daily.slice(-days)
  const lastWeek = stats.daily.slice(-8, -1)
  const average = lastWeek.reduce((sum, day) => sum + day.quota, 0) / 7
  const unusual =
    lastWeek.length === 7 && average > 0 && stats.today.quota >= 2 * average
  const walletDays =
    balance != null && period.wallet_quota > 0
      ? (Math.max(0, balance) * days) / period.wallet_quota
      : null
  const details = [
    [t('Wallet'), formatLogQuota(period.wallet_quota)],
    [t('Subscription'), formatLogQuota(period.subscription_quota)],
    [t('Refunded'), formatLogQuota(period.refunded_quota)],
    [t('Pending settlement'), formatLogQuota(stats.pending_quota)],
  ]

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex min-w-0 flex-wrap items-baseline gap-2'>
          <span className='text-xl font-semibold tracking-tight break-all tabular-nums'>
            {formatLogQuota(period.quota)}
          </span>
          <span className='text-muted-foreground text-xs'>
            {t('Net spending')} ·{' '}
            {t('{{value}} requests', {
              value: formatNumber(period.request_count, locale),
            })}
          </span>
        </div>
        <Tabs value={days} onValueChange={(value) => setDays(Number(value))}>
          <TabsList aria-label={t('Spending period')}>
            <TabsTrigger value={7}>{t('7 days')}</TabsTrigger>
            <TabsTrigger value={30}>{t('30 days')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <dl className='grid grid-cols-2 gap-2 sm:grid-cols-4'>
        {details.map(([label, value]) => (
          <div key={label} className='min-w-0 space-y-0.5'>
            <dt className='text-muted-foreground text-xs'>{label}</dt>
            <dd className='text-sm font-medium break-all tabular-nums'>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {period.quota > 0 && <SubscriptionUsageChart data={history} compact />}
      <p className='text-muted-foreground text-xs leading-relaxed'>
        {walletDays == null
          ? t('No wallet spending in this period.')
          : t(
              'Estimated wallet coverage: {{days}} days at {{amount}} per day.',
              {
                days: formatNumber(walletDays, locale),
                amount: formatLogQuota(period.wallet_quota / days),
              }
            )}
      </p>
      {unusual && (
        <Alert
          role='status'
          className='bg-warning/10 text-foreground border-warning/30 text-xs'
        >
          <TrendingUp aria-hidden='true' />
          <AlertTitle>
            {t(
              'Today’s net spending is at least twice the previous 7-day average of {{amount}}.',
              { amount: formatLogQuota(average) }
            )}
          </AlertTitle>
        </Alert>
      )}
      <DailyBudget userId={props.userId} spent={stats.today.quota} />
    </div>
  )
}

export function SpendingPanel(props: { userId: number }) {
  const { t } = useTranslation()
  const usageVisible = useIsSidebarModuleVisible('/usage')
  const statistics = useQuery({
    queryKey: ['subscription', 'self', 'usage', 'statistics', props.userId],
    queryFn: async () => {
      const data = requireServerSuccess(
        await getSelfSubscriptionUsageStatistics()
      ).data
      if (!data) throw new Error('Failed to load statistics')
      return data
    },
    staleTime: 60_000,
    refetchInterval: 180_000,
    retry: false,
    meta: { errorToast: false },
  })
  return (
    <PanelWrapper
      title={t('Personal spending')}
      className='min-w-0'
      loading={statistics.isLoading}
      height='h-44'
      headerActions={
        <div className='flex flex-wrap gap-1'>
          {usageVisible && (
            <Button
              variant='ghost'
              size='sm'
              render={<Link to='/usage' search={{ period: 'month' }} />}
            >
              {t('Monthly report')}
              <ArrowUpRight />
            </Button>
          )}
          <Button
            variant='ghost'
            size='icon-sm'
            aria-label={t('Refresh spending')}
            onClick={() => void statistics.refetch()}
            disabled={statistics.isFetching}
          >
            <RefreshCw
              className={statistics.isFetching ? 'animate-spin' : undefined}
            />
          </Button>
        </div>
      }
    >
      {statistics.isError && (
        <ErrorState
          title={t('Failed to load statistics')}
          onRetry={() => void statistics.refetch()}
          className='min-h-32'
        />
      )}
      {!statistics.isError && statistics.data && (
        <SpendingDetails userId={props.userId} statistics={statistics.data} />
      )}
    </PanelWrapper>
  )
}
