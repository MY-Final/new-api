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
import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { Skeleton } from '@/components/ui/skeleton'
import { getSelfSubscriptionFull } from '@/features/subscriptions/api'
import { toIntlLocale } from '@/i18n/languages'
import { formatLogQuota, formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import { getLogStats, getUserLogStats } from '../api'
import { DEFAULT_LOG_STATS } from '../constants'
import { buildApiParams } from '../lib/utils'
import { useLogsViewScope, useUsageLogsContext } from './usage-logs-provider'

const route = getRouteApi('/_authenticated/usage-logs/$section')

function StatBadge(props: {
  label: string
  value: string | number
  accent: string
}) {
  return (
    <span className='border-border/60 bg-muted/25 inline-flex h-7 items-center gap-2 rounded-md border px-2.5 text-xs shadow-xs'>
      <span className={cn('h-3.5 w-0.5 rounded-xs', props.accent)} />
      <span className='text-muted-foreground'>{props.label}</span>
      <span className='text-foreground/85 font-mono font-semibold tabular-nums'>
        {props.value}
      </span>
    </span>
  )
}

export function CommonLogsStats() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { isAdminView: isAdmin } = useLogsViewScope()
  const searchParams = route.useSearch()
  const { sensitiveVisible, autoRefreshInterval } = useUsageLogsContext()

  const {
    data: stats,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ['usage-logs-stats', isAdmin, searchParams],
    queryFn: async () => {
      const params = buildApiParams({
        page: 1,
        pageSize: 1,
        searchParams,
        columnFilters: [],
        isAdmin,
      })

      const result = isAdmin
        ? requireServerSuccess(await getLogStats(params))
        : requireServerSuccess(await getUserLogStats(params))

      return result.success
        ? result.data || DEFAULT_LOG_STATS
        : DEFAULT_LOG_STATS
    },
    placeholderData: (previousData) => previousData,
    refetchInterval: autoRefreshInterval > 0 ? autoRefreshInterval : false,
  })

  const { data: subscriptionRemaining = 0 } = useQuery({
    queryKey: ['usage-logs-subscription-remaining'],
    enabled: !isAdmin,
    queryFn: async () => {
      const result = await getSelfSubscriptionFull()
      if (!result.success) {
        return 0
      }

      const subscriptions = result.data?.subscriptions
      if (!Array.isArray(subscriptions)) {
        return 0
      }

      let remaining = 0
      for (const item of subscriptions) {
        const sub = item?.subscription
        if (!sub) continue
        const total = Number(sub.amount_total ?? 0)
        const used = Number(
          sub.amount_used_with_reserved ?? sub.amount_used ?? 0
        )
        if (!Number.isFinite(total) || !Number.isFinite(used)) continue
        remaining += Math.max(total - used, 0)
      }

      return remaining
    },
    refetchInterval: autoRefreshInterval > 0 ? autoRefreshInterval : false,
    meta: { errorToast: false },
  })

  if (isError) {
    return (
      <span role='alert' className='text-destructive text-xs'>
        {t('Failed to query statistics')}
      </span>
    )
  }
  if (isLoading) {
    return (
      <div className='flex flex-wrap items-center gap-2'>
        <Skeleton className='h-7 w-[150px] rounded-md' />
        <Skeleton className='h-7 w-[100px] rounded-md' />
        <Skeleton className='h-7 w-[120px] rounded-md' />
      </div>
    )
  }

  const unknownQuota = stats?.unknown_quota || 0

  return (
    <div className='flex flex-wrap items-center gap-2'>
      <div
        role='group'
        aria-label={t('Selected period')}
        className='flex flex-wrap items-center gap-2'
      >
        <span className='text-muted-foreground text-xs'>
          {t('Selected period')}
        </span>
        <StatBadge
          label={t('Usage')}
          value={sensitiveVisible ? formatLogQuota(stats?.quota || 0) : '••••'}
          accent='bg-sky-500/70'
        />
        <StatBadge
          label={t('Wallet')}
          value={
            sensitiveVisible ? formatLogQuota(stats?.wallet_quota || 0) : '••••'
          }
          accent='bg-emerald-500/70'
        />
        <StatBadge
          label={t('Subscription')}
          value={
            sensitiveVisible
              ? formatLogQuota(stats?.subscription_quota || 0)
              : '••••'
          }
          accent='bg-violet-500/70'
        />
        {!isAdmin && subscriptionRemaining > 0 && (
          <StatBadge
            label={t('Subscription remaining')}
            value={
              sensitiveVisible ? formatLogQuota(subscriptionRemaining) : '••••'
            }
            accent='bg-indigo-500/70'
          />
        )}
        {unknownQuota > 0 && (
          <StatBadge
            label={t('Other')}
            value={sensitiveVisible ? formatLogQuota(unknownQuota) : '••••'}
            accent='bg-amber-500/70'
          />
        )}
      </div>
      <div
        role='group'
        aria-label={t('Last 60 seconds')}
        className='flex flex-wrap items-center gap-2'
      >
        <span className='text-muted-foreground text-xs'>
          {t('Last 60 seconds')}
        </span>
        <StatBadge
          label={t('RPM')}
          value={formatNumber(stats?.rpm, locale)}
          accent='bg-rose-500/65'
        />
        <StatBadge
          label={t('TPM')}
          value={formatNumber(stats?.tpm, locale)}
          accent='bg-slate-400/70'
        />
      </div>
    </div>
  )
}
