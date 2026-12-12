import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CreditCard, Eye, EyeOff, RefreshCw, Wallet } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import {
  fetchSelfSubscription,
  getPublicPlans,
} from '@/features/subscriptions/api'
import { formatWindowDuration } from '@/features/subscriptions/lib'
import type { UserSubscription } from '@/features/subscriptions/types'
import { useIsSidebarModuleVisible } from '@/hooks/use-sidebar-config'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import {
  formatNumber,
  formatQuota,
  formatQuotaPrecise,
  formatTimestamp,
  formatTimestampRelative,
} from '@/lib/format'
import { parseHeaderNavModulesFromStatus } from '@/lib/nav-modules'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import { usePersonalBalance } from './use-personal-balance'

function remainingPercent(remaining: number, total: number) {
  return Math.max(0, Math.min(100, (remaining / total) * 100))
}

function subscriptionPercent(plan: UserSubscription) {
  if (plan.quota_windows?.length) {
    return Math.min(
      ...plan.quota_windows.map((period) =>
        remainingPercent(period.remaining, period.quota_limit)
      )
    )
  }
  if (!plan.amount_total) return null
  return remainingPercent(
    plan.amount_total - plan.amount_used,
    plan.amount_total
  )
}

function warningColor(percent: number | null) {
  if (percent === null || percent >= 20) return undefined
  return percent === 0
    ? 'text-destructive'
    : 'text-amber-700 dark:text-amber-400'
}

function SubscriptionDetails(props: {
  plan: UserSubscription
  title?: string
  hidden: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const plan = props.plan
  const queued = plan.status === 'queued'
  const windows = plan.quota_windows ?? []
  const limits = windows.length
    ? windows
    : [
        {
          quota_limit: plan.amount_total,
          remaining: Math.max(0, plan.amount_total - plan.amount_used),
          next_release_at: plan.next_reset_time,
          window_seconds: 0,
        },
      ]
  return (
    <section className='space-y-2 border-t py-3 text-xs'>
      <h4 className='text-sm font-medium wrap-anywhere'>
        {plan.plan_title ||
          props.title ||
          `${t('Subscription')} #${plan.plan_id}`}
      </h4>
      {!queued &&
        !props.hidden &&
        limits.map((period) => {
          if (!period.quota_limit) {
            return <div key={period.window_seconds}>{t('Unlimited')}</div>
          }
          const percent = remainingPercent(period.remaining, period.quota_limit)
          const label = period.window_seconds
            ? formatWindowDuration(period.window_seconds, t)
            : t('Remaining')
          return (
            <div className='space-y-1.5' key={period.window_seconds}>
              <div className='flex flex-wrap justify-between gap-1'>
                <span>
                  {label} · {formatQuota(period.remaining)} /{' '}
                  {formatQuota(period.quota_limit)}
                </span>
                <span className={warningColor(percent)}>
                  {formatNumber(percent, locale)}%
                </span>
              </div>
              <Progress aria-label={label} value={percent} className='h-1.5' />
              {!!period.next_release_at &&
                period.next_release_at > Date.now() / 1000 && (
                  <div className='text-muted-foreground'>
                    {period.window_seconds
                      ? t('Next release')
                      : t('Next reset')}
                    :{' '}
                    {formatTimestampRelative(
                      period.next_release_at,
                      'seconds',
                      locale
                    )}
                  </div>
                )}
            </div>
          )
        })}
      <div className='text-muted-foreground'>
        {queued ? t('Estimated Start') : t('Until')}:{' '}
        {formatTimestamp(queued ? plan.start_time : plan.end_time)}
      </div>
    </section>
  )
}

export function HeaderAssets() {
  const userId = useAuthStore((state) => state.auth.user?.id)
  const { status } = useStatus()
  const config = parseHeaderNavModulesFromStatus(status)
  const wallet =
    useIsSidebarModuleVisible('/wallet') && config.assetBalance !== false
  const subscriptions =
    useIsSidebarModuleVisible('/subscription-plans') &&
    config.assetSubscriptions !== false
  if (
    !userId ||
    !status ||
    config.assets === false ||
    (!wallet && !subscriptions)
  ) {
    return null
  }
  return (
    <AssetPopover
      key={userId}
      userId={userId}
      wallet={wallet}
      subscriptions={subscriptions}
      warning={
        config.assetWarning !== false && status.quota_remind_enabled !== false
      }
      threshold={status.quota_remind_threshold ?? 0}
    />
  )
}

function AssetPopover(props: {
  userId: number
  wallet: boolean
  subscriptions: boolean
  warning: boolean
  threshold: number
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const storageKey = `header-assets-hidden:${props.userId}`
  const [hidden, setHidden] = useState(
    () => localStorage.getItem(storageKey) === '1'
  )
  const [open, setOpen] = useState(false)
  const balance = usePersonalBalance(
    {
      quotaRemindEnabled: props.warning,
      quotaRemindThreshold: props.threshold,
    },
    props.wallet
  )
  const subscriptions = useQuery({
    queryKey: ['header-subscriptions', props.userId],
    enabled: props.subscriptions,
    queryFn: fetchSelfSubscription,
    refetchInterval: 60_000,
    meta: { errorToast: false },
  })
  const active = props.subscriptions
    ? (subscriptions.data?.subscriptions ?? [])
        .map((item) => item.subscription)
        .filter(
          (plan) =>
            plan.status === 'active' && plan.end_time > Date.now() / 1000
        )
    : []
  const queued = props.subscriptions
    ? (subscriptions.data?.all_subscriptions ?? [])
        .map((item) => item.subscription)
        .filter((plan) => plan.status === 'queued')
        .sort((first, second) => first.start_time - second.start_time)
    : []
  const plans = useQuery({
    queryKey: ['header-plans', props.userId],
    enabled: open && [...active, ...queued].some((plan) => !plan.plan_title),
    queryFn: async () =>
      requireServerSuccess(await getPublicPlans()).data ?? [],
    staleTime: 300_000,
    meta: { errorToast: false },
  })
  const percent = active.length === 1 ? subscriptionPercent(active[0]) : null
  let summary = '∞'
  if (active.length > 1) summary = `×${formatNumber(active.length, locale)}`
  else if (percent !== null) summary = `${formatNumber(percent, locale)}%`
  else if (!active.length) summary = '–'
  const low = balance.low && !hidden && 'text-amber-700 dark:text-amber-400'
  const masked = hidden ? '••••' : null
  const showPlan = !props.wallet || active.length > 0
  const refresh = () => {
    if (props.wallet) void balance.query.refetch()
    if (props.subscriptions) void subscriptions.refetch()
  }
  const privacyLabel = hidden ? t('Show') : t('Hide')
  const valid = Number.isFinite(balance.quota)
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) refresh()
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant='outline'
            size='sm'
            aria-label={t('My assets')}
            title={t('My assets')}
            className='size-8 gap-2 px-0 tabular-nums xl:w-auto xl:px-2.5'
          />
        }
      >
        {props.wallet && (
          <>
            <Wallet className={cn('size-4', low)} />
            <span className={cn('hidden max-w-28 truncate xl:block', low)}>
              {masked ?? (valid ? formatQuota(balance.quota) : '–')}
            </span>
          </>
        )}
        {showPlan && (
          <span
            className={cn(
              'items-center gap-1.5',
              props.wallet ? 'hidden border-s ps-2 xl:flex' : 'flex',
              !hidden && warningColor(percent)
            )}
          >
            <CreditCard className='size-4' />
            <span className='hidden xl:block'>{masked ?? summary}</span>
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        align='end'
        className='max-h-[min(75svh,var(--available-height))] w-80 max-w-[calc(100vw-1.5rem)] gap-3 overflow-y-auto tabular-nums'
      >
        <div className='flex items-center gap-1'>
          <PopoverTitle className='me-auto'>{t('My assets')}</PopoverTitle>
          <Button
            variant='ghost'
            size='icon-sm'
            title={privacyLabel}
            aria-label={privacyLabel}
            onClick={() => {
              setHidden(!hidden)
              localStorage.setItem(storageKey, hidden ? '0' : '1')
            }}
          >
            {hidden ? <EyeOff /> : <Eye />}
          </Button>
          <Button
            variant='ghost'
            size='icon-sm'
            title={t('Refresh')}
            aria-label={t('Refresh')}
            onClick={refresh}
          >
            <RefreshCw
              className={cn(
                (balance.query.isFetching || subscriptions.isFetching) &&
                  'animate-spin'
              )}
            />
          </Button>
        </div>
        {props.wallet && (
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div>
              <div className='text-muted-foreground text-xs'>
                {t('Balance')}
              </div>
              <strong className={cn('text-lg wrap-anywhere', low)}>
                {masked ?? (valid ? formatQuotaPrecise(balance.quota) : '–')}
              </strong>
              {balance.query.isError && (
                <div className='text-destructive text-xs'>
                  {t('Failed to load')}
                </div>
              )}
            </div>
            <Button
              size='sm'
              nativeButton={false}
              render={<Link to='/wallet' onClick={() => setOpen(false)} />}
            >
              {t('Recharge')}
            </Button>
          </div>
        )}
        {props.subscriptions && (
          <div>
            {subscriptions.isError && (
              <p className='text-destructive text-xs'>{t('Failed to load')}</p>
            )}
            {subscriptions.isPending && <p>{t('Loading...')}</p>}
            {subscriptions.isSuccess && !active.length && !queued.length && (
              <p className='text-muted-foreground text-xs'>
                {t('No active subscriptions')}
              </p>
            )}
            {active.map((plan) => (
              <SubscriptionDetails
                key={plan.id}
                plan={plan}
                hidden={hidden}
                title={
                  plans.data?.find((entry) => entry.plan.id === plan.plan_id)
                    ?.plan.title
                }
              />
            ))}
            {queued.length > 0 && (
              <div className='text-muted-foreground mb-2 text-xs font-medium'>
                {t('Pending activation')}
              </div>
            )}
            {queued.map((plan) => (
              <SubscriptionDetails
                key={plan.id}
                plan={plan}
                hidden={hidden}
                title={
                  plans.data?.find((entry) => entry.plan.id === plan.plan_id)
                    ?.plan.title
                }
              />
            ))}
          </div>
        )}
        <div className='flex flex-wrap justify-between gap-2 border-t pt-3 text-xs font-medium'>
          {props.wallet && (
            <Link
              to='/wallet'
              className='hover:underline'
              onClick={() => setOpen(false)}
            >
              {t('Wallet')}
            </Link>
          )}
          {props.subscriptions && (
            <Link
              to='/subscription-plans'
              className='hover:underline'
              onClick={() => setOpen(false)}
            >
              {t('Subscription Plans')}
            </Link>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
