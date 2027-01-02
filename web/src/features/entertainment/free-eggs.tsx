/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import {
  useIsFetching,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  Clock,
  Crown,
  Gift,
  Key,
  Layers,
  Lock,
  RefreshCw,
  Settings,
  Sparkles,
  Users,
  Wallet,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { Main } from '@/components/layout'
import { LogsDrilldownLink } from '@/components/logs-drilldown-link'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { IconBadge } from '@/components/ui/icon-badge'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { FreeGroupUsage as AdminFreeGroupUsage } from '@/features/dashboard/components/free-group/free-group-usage'
import {
  FREE_QUOTA_DAY_MS,
  freeQuotaDayStart,
} from '@/features/dashboard/lib/free-quota'
import { getFreeGroupUsage } from '@/features/home/api'
import { FreeGroupScheduleDialog } from '@/features/home/components/free-group-schedule'
import type { FreeGroupUsage } from '@/features/home/types'
import { useSidebarModuleVisibility } from '@/hooks/use-sidebar-config'
import { toIntlLocale } from '@/i18n/languages'
import { getUserModels } from '@/lib/api'
import { formatCompactTokens, formatNumber, formatQuota } from '@/lib/format'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

function ResetCountdown(props: { resetAt: number }) {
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
      {time}
    </span>
  )
}

function MyFreeEggsView(props: {
  usage: FreeGroupUsage
  start: number
  userId: number
  isAdmin: boolean
  username?: string
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const visible = useSidebarModuleVisibility()
  const { usage, start } = props
  const personal = usage.user
  const isLocked = Boolean(personal?.locked)

  const hasCallLimits = usage.daily_limit > 0 || (personal?.limit ?? 0) > 0
  const hasTokenLimits =
    (usage.daily_token_limit ?? 0) > 0 || (personal?.token_limit ?? 0) > 0
  const tokenPrimary = !hasCallLimits && hasTokenLimits

  let remainingCalls = usage.remaining
  if (isLocked) {
    remainingCalls = 0
  } else if (personal && personal.limit > 0) {
    remainingCalls =
      usage.daily_limit > 0
        ? Math.min(personal.remaining, usage.remaining)
        : personal.remaining
  }

  let remainingTokens = usage.tokens_remaining ?? 0
  if (isLocked) {
    remainingTokens = 0
  } else if (personal && (personal.token_limit ?? 0) > 0) {
    remainingTokens =
      (usage.daily_token_limit ?? 0) > 0
        ? Math.min(personal.tokens_remaining ?? 0, usage.tokens_remaining ?? 0)
        : (personal.tokens_remaining ?? 0)
  }

  const models = useQuery({
    queryKey: ['free-group-models', props.userId, usage.group],
    queryFn: async () =>
      requireServerSuccess(await getUserModels(usage.group, 'connect')).data ??
      [],
    enabled: Boolean(usage.enabled && usage.group),
    staleTime: 60_000,
    retry: false,
    meta: { errorToast: false },
  })

  const paidRecharge = personal?.paid_recharge_quota ?? 0
  const nextTier = personal?.next_tier
  const tiers = usage.recharge_tiers ?? []
  const windowDays = usage.recharge_window_days ?? 0
  const subCallLimit = usage.subscriber_daily_limit ?? 0
  const subTokenLimit = usage.subscriber_daily_token_limit ?? 0
  const showRulesCard =
    tiers.length > 0 || subCallLimit > 0 || subTokenLimit > 0

  const formatBenefit = (calls: number, tokens?: number) =>
    [
      calls > 0
        ? t('{{limit}} calls/day', { limit: formatNumber(calls, locale) })
        : null,
      (tokens ?? 0) > 0
        ? t('{{tokens}} tokens/day', {
            tokens: formatCompactTokens(tokens, locale),
          })
        : null,
    ]
      .filter(Boolean)
      .join(' · ')

  const activeTierThreshold = tiers.reduce<number | null>((best, tier) => {
    if (paidRecharge >= tier.min_recharge_quota) {
      return tier.min_recharge_quota
    }
    return best
  }, null)

  let primaryPersonalRemaining: string
  if (isLocked) {
    primaryPersonalRemaining = t('Locked')
  } else if (tokenPrimary) {
    primaryPersonalRemaining = formatCompactTokens(remainingTokens, locale)
  } else {
    primaryPersonalRemaining = formatNumber(remainingCalls, locale)
  }
  const primaryPersonalUsed = tokenPrimary
    ? formatCompactTokens(personal?.tokens_used ?? 0, locale)
    : formatNumber(personal?.used ?? 0, locale)
  const primaryPersonalLimitNum = tokenPrimary
    ? (personal?.token_limit ?? 0)
    : (personal?.limit ?? 0)
  const primaryPersonalUsedNum = tokenPrimary
    ? (personal?.tokens_used ?? 0)
    : (personal?.used ?? 0)
  let primaryPersonalLimit: string
  if (isLocked) {
    primaryPersonalLimit = '0'
  } else if (primaryPersonalLimitNum > 0) {
    primaryPersonalLimit = tokenPrimary
      ? formatCompactTokens(primaryPersonalLimitNum, locale)
      : formatNumber(primaryPersonalLimitNum, locale)
  } else {
    primaryPersonalLimit = t('Unlimited')
  }

  const primarySiteRemaining = tokenPrimary
    ? formatCompactTokens(usage.tokens_remaining ?? 0, locale)
    : formatNumber(usage.remaining, locale)
  const primarySiteUsedNum = tokenPrimary ? (usage.tokens_used ?? 0) : usage.used
  const primarySiteLimitNum = tokenPrimary
    ? (usage.daily_token_limit ?? 0)
    : usage.daily_limit
  const primarySiteUsed = tokenPrimary
    ? formatCompactTokens(primarySiteUsedNum, locale)
    : formatNumber(primarySiteUsedNum, locale)
  const primarySiteLimit = tokenPrimary
    ? formatCompactTokens(primarySiteLimitNum, locale)
    : formatNumber(primarySiteLimitNum, locale)

  const nextTierBenefit = nextTier
    ? formatBenefit(nextTier.daily_limit, nextTier.daily_token_limit)
    : ''
  let nextTierPrompt = ''
  if (nextTier && nextTierBenefit) {
    const remaining = formatQuota(nextTier.remaining_quota)
    if (isLocked) {
      nextTierPrompt =
        windowDays > 0
          ? t(
              'Recharge {{remaining}} more in {{days}} days to unlock {{benefit}}',
              { remaining, days: windowDays, benefit: nextTierBenefit }
            )
          : t('Recharge {{remaining}} more to unlock {{benefit}}', {
              remaining,
              benefit: nextTierBenefit,
            })
    } else {
      nextTierPrompt =
        windowDays > 0
          ? t(
              'Recharge {{remaining}} more in {{days}} days to upgrade to {{benefit}}',
              { remaining, days: windowDays, benefit: nextTierBenefit }
            )
          : t('Recharge {{remaining}} more to upgrade to {{benefit}}', {
              remaining,
              benefit: nextTierBenefit,
            })
    }
  }

  return (
    <div className='space-y-5'>
      <div className='grid gap-4 md:grid-cols-3'>
        <Card
          data-card-hover='false'
          className={cn(
            'min-w-0 rounded-xl py-0',
            isLocked
              ? 'border-amber-500/35 bg-amber-500/[0.04]'
              : 'border-emerald-500/30 bg-emerald-500/[0.04]'
          )}
        >
          <CardContent className='flex h-full flex-col justify-between gap-3 p-4 sm:p-5'>
            <div className='flex items-center justify-between gap-2'>
              <span className='text-muted-foreground text-xs font-medium'>
                {tokenPrimary
                  ? t('Your remaining tokens today')
                  : t('Your remaining calls today')}
              </span>
              <IconBadge
                size='sm'
                tone={isLocked ? 'warning' : 'success'}
                className='shrink-0'
              >
                {isLocked ? <Lock /> : <Gift />}
              </IconBadge>
            </div>
            <div>
              <div
                className={cn(
                  'truncate text-2xl font-bold tracking-tight tabular-nums sm:text-3xl',
                  isLocked
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-foreground'
                )}
              >
                {primaryPersonalRemaining}
              </div>
              <div className='text-muted-foreground mt-1 flex items-center justify-between text-xs tabular-nums'>
                <span>
                  {tokenPrimary
                    ? t('Your tokens today')
                    : t('Your calls today')}
                </span>
                <span>
                  {primaryPersonalUsed} / {primaryPersonalLimit}
                </span>
              </div>
              {!isLocked && primaryPersonalLimitNum > 0 && (
                <Progress
                  aria-label={
                    tokenPrimary
                      ? t('Your tokens today')
                      : t('Your calls today')
                  }
                  value={Math.min(
                    100,
                    (100 * primaryPersonalUsedNum) / primaryPersonalLimitNum
                  )}
                  className='mt-2 [&_[data-slot=progress-track]]:h-1.5'
                />
              )}
              {hasCallLimits && hasTokenLimits && !isLocked && (
                <div className='text-muted-foreground mt-2 flex items-center justify-between border-t pt-2 text-xs tabular-nums'>
                  <span>{t('Your tokens today')}</span>
                  <span>
                    {formatCompactTokens(personal?.tokens_used ?? 0, locale)} /{' '}
                    {(personal?.token_limit ?? 0) > 0
                      ? formatCompactTokens(personal?.token_limit, locale)
                      : t('Unlimited')}
                  </span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card data-card-hover='false' className='min-w-0 rounded-xl py-0'>
          <CardContent className='flex h-full flex-col justify-between gap-3 p-4 sm:p-5'>
            <div className='flex items-center justify-between gap-2'>
              <span className='text-muted-foreground text-xs font-medium'>
                {tokenPrimary
                  ? t('Site tokens remaining today')
                  : t('Site pool remaining today')}
              </span>
              <IconBadge size='sm' tone='info' className='shrink-0'>
                <Layers />
              </IconBadge>
            </div>
            <div>
              <div className='truncate text-2xl font-bold tracking-tight tabular-nums sm:text-3xl'>
                {primarySiteRemaining}
              </div>
              <div className='text-muted-foreground mt-1 flex items-center justify-between text-xs tabular-nums'>
                <span>
                  {tokenPrimary ? t('Site tokens today') : t('Site total')}
                </span>
                <span>
                  {primarySiteUsed} / {primarySiteLimit}
                </span>
              </div>
              {primarySiteLimitNum > 0 && (
                <Progress
                  aria-label={
                    tokenPrimary ? t('Site tokens today') : t('Site total')
                  }
                  value={Math.min(
                    100,
                    (100 * primarySiteUsedNum) / primarySiteLimitNum
                  )}
                  className='mt-2 [&_[data-slot=progress-track]]:h-1.5'
                />
              )}
              {hasCallLimits && hasTokenLimits && (
                <div className='text-muted-foreground mt-2 flex items-center justify-between border-t pt-2 text-xs tabular-nums'>
                  <span>{t('Site tokens today')}</span>
                  <span>
                    {formatCompactTokens(usage.tokens_used ?? 0, locale)} /{' '}
                    {formatCompactTokens(usage.daily_token_limit ?? 0, locale)}
                  </span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card data-card-hover='false' className='min-w-0 rounded-xl py-0'>
          <CardContent className='flex h-full flex-col justify-between gap-3 p-4 sm:p-5'>
            <div className='flex items-center justify-between gap-2'>
              <span className='text-muted-foreground text-xs font-medium'>
                {t('Next daily reset')}
              </span>
              <IconBadge size='sm' tone='chart-3' className='shrink-0'>
                <Clock />
              </IconBadge>
            </div>
            <div>
              <div className='text-2xl font-bold tracking-tight tabular-nums sm:text-3xl'>
                <ResetCountdown resetAt={start + FREE_QUOTA_DAY_MS} />
              </div>
              <div className='mt-2 flex flex-wrap items-center gap-1.5'>
                <Badge variant='secondary' className='font-mono text-xs'>
                  {usage.group}
                </Badge>
                <CopyButton
                  value={usage.group}
                  className='size-6'
                  tooltip={t('Copy group name')}
                />
                {personal?.has_active_subscription && (
                  <Badge
                    variant='outline'
                    className='border-primary/30 bg-primary/10 text-primary text-xs'
                  >
                    <Sparkles className='mr-1 size-3' />
                    {t('Subscriber bonus')}
                  </Badge>
                )}
              </div>
              <p className='text-muted-foreground mt-1.5 text-xs'>
                {t('The daily limit resets at midnight UTC+8.')}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      {showRulesCard && (
        <Card data-card-hover='false' className='min-w-0 rounded-xl py-0'>
          <CardContent className='space-y-4 p-4 sm:p-5'>
            <div className='flex flex-wrap items-start justify-between gap-3'>
              <div className='space-y-0.5'>
                <h3 className='text-sm font-semibold'>
                  {t('Recharge Tiers & Subscriber Allowance')}
                </h3>
                <p className='text-muted-foreground text-xs'>
                  {windowDays > 0
                    ? t('Paid recharge counted over the last {{days}} days', {
                        days: windowDays,
                      })
                    : t('All-time cumulative paid recharge')}
                  {personal?.paid_recharge_quota !== undefined && (
                    <>
                      {' · '}
                      {t('Your paid recharge: {{amount}}', {
                        amount: formatQuota(paidRecharge),
                      })}
                    </>
                  )}
                </p>
              </div>
              {visible('/wallet') && (isLocked || nextTier) && (
                <Button
                  size='sm'
                  variant={isLocked ? 'default' : 'outline'}
                  render={<Link to='/wallet' />}
                >
                  <Wallet className='mr-1.5 size-3.5' />
                  {t('Recharge')}
                </Button>
              )}
            </div>

            {nextTier &&
              personal?.paid_recharge_quota !== undefined &&
              nextTierBenefit && (
                <div
                  className={cn(
                    'space-y-1.5 rounded-lg border px-3.5 py-2.5 text-xs',
                    isLocked
                      ? 'border-amber-500/35 bg-amber-500/[0.06]'
                      : 'bg-muted/30'
                  )}
                >
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <span className='text-muted-foreground'>
                      {nextTierPrompt}
                    </span>
                    <span className='font-medium tabular-nums'>
                      {formatQuota(paidRecharge)} /{' '}
                      {formatQuota(nextTier.min_recharge_quota)}
                    </span>
                  </div>
                  {nextTier.min_recharge_quota > 0 && (
                    <Progress
                      aria-label={t('Recharge progress')}
                      value={Math.min(
                        100,
                        (100 * paidRecharge) / nextTier.min_recharge_quota
                      )}
                      className='[&_[data-slot=progress-track]]:h-1.5'
                    />
                  )}
                </div>
              )}

            <div className='grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4'>
              {tiers.map((tier) => {
                const isCurrent =
                  activeTierThreshold === tier.min_recharge_quota
                const benefit = formatBenefit(
                  tier.daily_limit,
                  tier.daily_token_limit
                )
                return (
                  <div
                    key={tier.min_recharge_quota}
                    className={cn(
                      'rounded-lg border px-3.5 py-3',
                      isCurrent
                        ? 'border-primary/40 bg-primary/[0.05]'
                        : 'bg-muted/20'
                    )}
                  >
                    <div className='flex items-center justify-between gap-2'>
                      <span className='text-muted-foreground text-xs'>
                        {tier.min_recharge_quota === 0
                          ? t('No recharge required')
                          : t('Paid ≥ {{amount}}', {
                              amount: formatQuota(tier.min_recharge_quota),
                            })}
                      </span>
                      {isCurrent && (
                        <Badge variant='secondary' className='h-5 text-[10px]'>
                          {t('Current tier')}
                        </Badge>
                      )}
                    </div>
                    <div className='mt-1 text-sm font-semibold tabular-nums'>
                      {benefit || t('Locked')}
                    </div>
                  </div>
                )
              })}
              {(subCallLimit > 0 || subTokenLimit > 0) && (
                <div
                  className={cn(
                    'rounded-lg border px-3.5 py-3',
                    personal?.has_active_subscription
                      ? 'border-primary/40 bg-primary/[0.05]'
                      : 'bg-muted/20'
                  )}
                >
                  <div className='flex items-center justify-between gap-2'>
                    <span className='text-muted-foreground inline-flex items-center gap-1 text-xs'>
                      <Crown className='size-3' />
                      {t('Active subscriber')}
                    </span>
                    {personal?.has_active_subscription && (
                      <Badge variant='secondary' className='h-5 text-[10px]'>
                        {t('Active')}
                      </Badge>
                    )}
                  </div>
                  <div className='mt-1 text-sm font-semibold tabular-nums'>
                    {formatBenefit(subCallLimit, subTokenLimit)}
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <Card data-card-hover='false' className='min-w-0 rounded-xl py-0'>
        <CardContent className='space-y-4 p-4 sm:p-5'>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <div>
              <h3 className='text-sm font-semibold'>
                {t('Available Models')}{' '}
                {!models.isError && models.data && (
                  <span className='text-muted-foreground font-normal tabular-nums'>
                    ({formatNumber(models.data.length, locale)})
                  </span>
                )}
              </h3>
              <p className='text-muted-foreground mt-0.5 text-xs'>
                {t(
                  'For free calls, select {{group}} on your API key. The free group may change daily.',
                  { group: usage.group }
                )}
              </p>
            </div>
            <div className='flex flex-wrap items-center gap-2'>
              {visible('/keys') && (
                <Button variant='outline' size='sm' render={<Link to='/keys' />}>
                  <Key className='mr-1.5 size-3.5' />
                  {t('API Keys')}
                </Button>
              )}
              {visible('/usage-logs') && (
                <LogsDrilldownLink
                  group={usage.group}
                  start={new Date(start)}
                  end={new Date(start + FREE_QUOTA_DAY_MS - 1)}
                  username={props.isAdmin ? props.username : undefined}
                  showLabel
                />
              )}
            </div>
          </div>

          {models.isLoading && (
            <div className='flex flex-wrap gap-2'>
              {['m1', 'm2', 'm3', 'm4', 'm5'].map((k) => (
                <Skeleton key={k} className='h-7 w-32 rounded-md' />
              ))}
            </div>
          )}
          {models.isError && (
            <ErrorState
              title={t('Failed to load models')}
              onRetry={() => void models.refetch()}
              className='min-h-24'
            />
          )}
          {models.isSuccess && models.data.length === 0 && (
            <p className='text-muted-foreground text-xs'>
              {t('No models found')}
            </p>
          )}
          {models.isSuccess && models.data.length > 0 && (
            <div className='flex flex-wrap gap-2'>
              {models.data.map((model) => (
                <div
                  key={model}
                  className='bg-muted/40 inline-flex max-w-full items-center gap-1 rounded-md border px-2.5 py-1 text-xs'
                >
                  <code className='truncate font-mono'>{model}</code>
                  <CopyButton
                    value={model}
                    className='size-5'
                    iconClassName='size-3'
                    tooltip={t('Copy model name')}
                  />
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export function FreeEggsPage() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const user = useAuthStore((state) => state.auth.user)
  const isAdmin = (user?.role ?? 0) >= ROLE.ADMIN
  const isSuperAdmin = (user?.role ?? 0) >= ROLE.SUPER_ADMIN
  const [tab, setTab] = useState<'personal' | 'site'>('personal')
  const siteFetching = useIsFetching({ queryKey: ['free-group', 'users'] })
  const modelsFetching = useIsFetching({ queryKey: ['free-group-models'] })

  const query = useQuery({
    queryKey: ['free-eggs', 'usage', user?.id ?? 0],
    queryFn: async () => {
      const start = freeQuotaDayStart(Date.now())
      const usage = requireServerSuccess(await getFreeGroupUsage()).data
      if (!usage) {
        throw new Error('Free quota unavailable')
      }
      return { usage, start }
    },
    refetchInterval: 60_000,
    staleTime: 0,
    retry: false,
  })

  const isRefreshing =
    tab === 'site' && isAdmin
      ? siteFetching > 0
      : query.isFetching || modelsFetching > 0

  const handleRefresh = () => {
    if (tab === 'site' && isAdmin) {
      void queryClient.refetchQueries({ queryKey: ['free-group', 'users'] })
      return
    }
    void query.refetch()
    void queryClient.refetchQueries({
      queryKey: ['free-group-models', user?.id ?? 0],
    })
  }

  return (
    <Main className='overflow-y-auto'>
      <div className='mx-auto w-full max-w-6xl space-y-5 px-3 py-4 sm:px-4 sm:py-6'>
        <div className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
          <div className='flex items-center gap-3'>
            <IconBadge size='title' tone='warning'>
              <Gift />
            </IconBadge>
            <div>
              <h1 className='text-xl font-bold tracking-tight sm:text-2xl'>
                {t('Free Eggs')}
              </h1>
              <p className='text-muted-foreground text-xs sm:text-sm'>
                {t(
                  'Check your remaining daily free-group allowance and available models.'
                )}
              </p>
            </div>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={isRefreshing}
              onClick={handleRefresh}
            >
              <RefreshCw
                className={cn('mr-1.5 size-3.5', isRefreshing && 'animate-spin')}
              />
              {t('Refresh')}
            </Button>
            {query.data?.usage.enabled && <FreeGroupScheduleDialog />}
            {isSuperAdmin && (
              <Button
                variant='outline'
                size='sm'
                render={
                  <Link
                    to='/system-settings/custom/$section'
                    params={{ section: 'free-group' }}
                  />
                }
              >
                <Settings className='mr-1.5 size-3.5' />
                {t('Free group settings')}
              </Button>
            )}
          </div>
        </div>

        {isAdmin ? (
          <Tabs
            value={tab}
            onValueChange={(value) => {
              if (value === 'personal' || value === 'site') setTab(value)
            }}
            className='space-y-4'
          >
            <TabsList>
              <TabsTrigger value='personal'>
                <Gift className='size-3.5' />
                {t('My Allowance')}
              </TabsTrigger>
              <TabsTrigger value='site'>
                <Users className='size-3.5' />
                {t('Site Statistics')}
              </TabsTrigger>
            </TabsList>

            <TabsContent value='personal' className='mt-0'>
              {query.isLoading && (
                <div className='grid gap-4 md:grid-cols-3'>
                  {['s1', 's2', 's3'].map((k) => (
                    <Skeleton key={k} className='h-36 rounded-xl' />
                  ))}
                </div>
              )}
              {query.isError && (
                <ErrorState
                  title={t('Unavailable')}
                  onRetry={() => void query.refetch()}
                />
              )}
              {query.data && !query.data.usage.enabled && (
                <EmptyState
                  icon={Gift}
                  title={t('Free group is not enabled')}
                  description={t(
                    'Enable the free group in System Settings to grant daily free calls or tokens.'
                  )}
                />
              )}
              {query.data && query.data.usage.enabled && (
                <MyFreeEggsView
                  usage={query.data.usage}
                  start={query.data.start}
                  userId={user?.id ?? 0}
                  isAdmin={isAdmin}
                  username={user?.username}
                />
              )}
            </TabsContent>

            <TabsContent value='site' className='mt-0'>
              <AdminFreeGroupUsage showRefresh={false} />
            </TabsContent>
          </Tabs>
        ) : (
          <>
            {query.isLoading && (
              <div className='grid gap-4 md:grid-cols-3'>
                {['s1', 's2', 's3'].map((k) => (
                  <Skeleton key={k} className='h-36 rounded-xl' />
                ))}
              </div>
            )}
            {query.isError && (
              <ErrorState
                title={t('Unavailable')}
                onRetry={() => void query.refetch()}
              />
            )}
            {query.data && !query.data.usage.enabled && (
              <EmptyState
                icon={Gift}
                title={t('Free group is not enabled')}
              />
            )}
            {query.data && query.data.usage.enabled && (
              <MyFreeEggsView
                usage={query.data.usage}
                start={query.data.start}
                userId={user?.id ?? 0}
                isAdmin={false}
              />
            )}
          </>
        )}
      </div>
    </Main>
  )
}
