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
  Activity,
  BarChart3,
  Crown,
  TrendingUp,
  WalletCards,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { IconBadge, type IconBadgeTone } from '@/components/ui/icon-badge'
import { Skeleton } from '@/components/ui/skeleton'
import { toIntlLocale } from '@/i18n/languages'
import {
  formatCompactNumber,
  formatPercent,
  formatQuota,
  formatQuotaPrecise,
  resolveUserUsageBreakdown,
} from '@/lib/format'
import { cn } from '@/lib/utils'

import type { UserWalletData } from '../types'

interface WalletStatsCardProps {
  user: UserWalletData | null
  loading?: boolean
}

const statsLayout =
  'grid grid-cols-2 gap-3 @min-[68rem]/wallet:grid-cols-[1.6fr_1.25fr_1fr_1fr_1fr]'
const statPanel =
  'bg-card min-w-0 rounded-lg border p-4 first:col-span-2 @min-[68rem]/wallet:first:col-span-1'

export function WalletStatsCard(props: WalletStatsCardProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  if (props.loading) {
    return (
      <div className={statsLayout}>
        {['balance', 'total', 'wallet', 'subscription', 'requests'].map(
          (key) => (
            <div key={key} className={statPanel}>
              <Skeleton className='h-3.5 w-full' />
              <Skeleton className='mt-2 h-6 w-full sm:h-7' />
              <Skeleton className='mt-1.5 hidden h-3.5 w-24 md:block' />
            </div>
          )
        )}
      </div>
    )
  }

  const walletQuota = props.user?.quota ?? 0
  const hasDebt = walletQuota < 0
  const displayedQuota = Math.abs(walletQuota)
  const bonusQuota = Math.max(props.user?.bonus_quota ?? 0, 0)
  const paidQuota = props.user?.paid_quota ?? 0
  const usage = resolveUserUsageBreakdown(props.user ?? {})
  const stats: {
    label: string
    value: string
    description: string
    icon: typeof WalletCards
    tone: IconBadgeTone
  }[] = [
    {
      label: hasDebt ? t('Debt') : t('Current Balance'),
      value: formatQuotaPrecise(displayedQuota),
      description: hasDebt
        ? t('Recharge to settle debt')
        : `${t('Bonus Balance')}: ${formatQuotaPrecise(bonusQuota)} · ${t('Paid Balance')}: ${formatQuotaPrecise(paidQuota)}`,
      icon: WalletCards,
      tone: hasDebt ? 'destructive' : 'success',
    },
    {
      label: t('Total Usage'),
      value: formatQuota(usage.totalUsedQuota),
      description: `${t('Wallet')}: ${formatQuota(usage.walletUsedQuota)} · ${t('Subscription')}: ${formatQuota(usage.subscriptionUsedQuota)}`,
      icon: TrendingUp,
      tone: 'chart-4',
    },
    {
      label: t('Wallet Usage'),
      value: formatQuota(usage.walletUsedQuota),
      description: t('{{percent}} of total usage', {
        percent: formatPercent(usage.walletUsageRatio, locale),
      }),
      icon: BarChart3,
      tone: 'info',
    },
    {
      label: t('Subscription Usage'),
      value: formatQuota(usage.subscriptionUsedQuota),
      description: t('{{percent}} of total usage', {
        percent: formatPercent(usage.subscriptionUsageRatio, locale),
      }),
      icon: Crown,
      tone: 'warning',
    },
    {
      label: t('API Requests'),
      value: formatCompactNumber(props.user?.request_count ?? 0),
      description: `${t('Wallet')}: ${formatCompactNumber(usage.walletRequestCount)} · ${t('Subscription')}: ${formatCompactNumber(usage.subscriptionRequestCount)}`,
      icon: Activity,
      tone: 'chart-4',
    },
  ]

  return (
    <div className={statsLayout}>
      {stats.map((item, index) => (
        <section
          aria-label={item.label}
          key={item.label}
          className={cn(
            statPanel,
            index === 0 &&
              (hasDebt
                ? 'border-destructive/25 bg-destructive/5'
                : 'border-emerald-500/25 bg-emerald-500/5')
          )}
        >
          <div className='flex items-center gap-1.5 sm:gap-2.5'>
            <IconBadge tone={item.tone} size='stat'>
              <item.icon />
            </IconBadge>
            <div className='text-muted-foreground text-xs font-medium wrap-anywhere'>
              {item.label}
            </div>
          </div>

          <div
            className={cn(
              'mt-3 font-semibold wrap-anywhere tabular-nums',
              index === 0 ? 'text-2xl' : 'text-lg @min-[40rem]/wallet:text-2xl',
              index === 0 && hasDebt && 'text-destructive'
            )}
          >
            {item.value}
          </div>
          <div
            className={cn(
              'text-muted-foreground mt-1.5 text-xs leading-5 wrap-anywhere',
              index !== 0 && 'hidden @min-[40rem]/wallet:block'
            )}
          >
            {item.description}
          </div>
        </section>
      ))}
    </div>
  )
}
