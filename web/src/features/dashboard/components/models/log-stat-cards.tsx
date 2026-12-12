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
import { Coins, Hash, Layers } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { toIntlLocale } from '@/i18n/languages'
import { formatCompactNumber, formatNumber, formatQuota } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useSystemConfigStore } from '@/stores/system-config-store'

import type { DashboardAnalytics, DashboardMetricStats } from '../../types'
import { StatDelta } from '../stat-delta'
import { StatCard } from '../ui/stat-card'
import { PerformanceSuccessCard } from './performance-overview'
import { PersonalBalanceCard } from './personal-balance-card'

interface LogStatCardsProps {
  data: DashboardAnalytics
  previous?: DashboardMetricStats
  loading: boolean
  error: boolean
  personal?: boolean
  compact?: boolean
}

export function UsageSummaryGrid(
  props: LogStatCardsProps & { refetchInterval?: number | false }
) {
  return (
    <div className='bg-border grid min-w-0 grid-cols-2 gap-px xl:grid-cols-4'>
      {props.personal && <PersonalBalanceCard compact />}
      <LogStatCards
        data={props.data}
        personal={props.personal}
        loading={props.loading}
        error={props.error}
        compact
      />
      {!props.personal && (
        <PerformanceSuccessCard
          refetchInterval={props.refetchInterval}
          compact
        />
      )}
    </div>
  )
}

export function LogStatCards(props: LogStatCardsProps) {
  useSystemConfigStore((state) => state.config.currency)
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const items = [
    {
      key: 'quota' as const,
      title: props.personal
        ? t('Period consumption')
        : t('User quota consumption'),
      description: props.personal
        ? t('Your charges in the selected period')
        : t('User-side charges in the selected period'),
      icon: Coins,
      tone: 'accent-1' as const,
      iconTone: 'chart-1' as const,
    },
    {
      key: 'count' as const,
      title: t('Requests'),
      description: t('Calls in the selected period'),
      icon: Hash,
      tone: 'accent-2' as const,
      iconTone: 'chart-2' as const,
    },
    {
      key: 'tokens' as const,
      title: t('Total Tokens'),
      description: t('Input and output tokens'),
      icon: Layers,
      tone: 'accent-3' as const,
      iconTone: 'chart-3' as const,
    },
  ]

  return items.map((item) => {
    const value = props.data.summary[item.key]
    let display = formatNumber(value, locale)
    if (item.key === 'tokens') {
      display = formatCompactNumber(value, 'en')
    } else if (display.length > 9) {
      display = formatCompactNumber(value, locale)
    }
    if (item.key === 'quota') display = formatQuota(value)
    return (
      <section
        key={item.key}
        aria-label={item.title}
        className={cn(
          'bg-card flex min-w-0 flex-col',
          props.compact ? 'p-3 sm:p-4' : 'rounded-xl border p-3 sm:p-4'
        )}
      >
        <StatCard
          title={item.title}
          value={display}
          description={item.description}
          icon={item.icon}
          iconTone={item.iconTone}
          compact={props.compact}
          className='h-full justify-start'
          descriptionClassName='line-clamp-none'
          tone={item.tone}
          sparklineVariant='line'
          sparkline={
            props.error || props.loading
              ? []
              : props.data.timeline.map((bucket) => bucket[item.key])
          }
          showVisualizationInCompact={!props.loading && !props.error}
          visualization={
            item.key === 'quota' && !props.loading && !props.error ? (
              <div className='text-muted-foreground flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums'>
                <span className='break-all'>
                  <span
                    aria-hidden='true'
                    className='bg-success mr-1 inline-block size-2 rounded-full'
                  />
                  {t('Wallet')}: {formatQuota(props.data.summary.walletQuota)}
                </span>
                <span className='break-all'>
                  <span
                    aria-hidden='true'
                    className='bg-info mr-1 inline-block size-2 rounded-full'
                  />
                  {t('Subscription')}:{' '}
                  {formatQuota(props.data.summary.subscriptionQuota)}
                </span>
                {props.data.unknownQuota !== 0 && (
                  <span className='break-all'>
                    {t('Unknown')}: {formatQuota(props.data.unknownQuota)}
                  </span>
                )}
              </div>
            ) : undefined
          }
          loading={props.loading}
          error={props.error}
          action={
            !props.loading && !props.error && props.previous ? (
              <StatDelta current={value} previous={props.previous[item.key]} />
            ) : undefined
          }
        />
      </section>
    )
  })
}
