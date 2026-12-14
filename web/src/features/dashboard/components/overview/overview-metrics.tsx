import {
  Coins,
  Database,
  Hash,
  KeyRound,
  Layers,
  RadioTower,
  Timer,
  Users,
  Zap,
} from 'lucide-react'
import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'

import { toIntlLocale } from '@/i18n/languages'
import {
  formatCompactNumber,
  formatLogQuota,
  formatNumber,
  formatPercent,
} from '@/lib/format'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { cacheHitRate } from '../../lib/operations'
import type { DashboardMetricStats, DashboardOverview } from '../../types'
import { PerformanceSuccessCard } from '../models/performance-overview'
import { PersonalBalanceCard } from '../models/personal-balance-card'
import { StatCard } from '../ui/stat-card'
import { UsageMetric } from './usage-metric'

export function OverviewMetrics(props: {
  admin: boolean
  detailed: boolean
  stats?: DashboardOverview
  summary: DashboardMetricStats
  loading: boolean
  error: boolean
}) {
  const { t, i18n } = useTranslation()
  useSystemConfigStore((state) => state.config.currency)
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { stats, summary, admin, detailed } = props
  const site = stats?.admin
  const count = (value?: number) =>
    value == null ? '—' : formatNumber(value, locale)
  const compact = (value?: number) =>
    value == null ? '—' : formatCompactNumber(value, locale)
  const cards: ComponentProps<typeof StatCard>[] = []
  if (detailed) {
    cards.push({
      title: t('API Keys'),
      icon: KeyRound,
      iconTone: 'info',
      value: count(stats?.keys),
      description: `${t('Enabled')} ${count(stats?.enabled_keys)}`,
    })
  }
  if (admin) {
    cards.push(
      {
        title: t('Channels'),
        icon: RadioTower,
        iconTone: 'chart-3',
        value: count(site?.channels),
        description: `${t('Enabled')} ${count(site?.enabled_channels)}`,
      },
      {
        title: t('Users'),
        icon: Users,
        iconTone: 'success',
        value: count(site?.users),
        description: `${t('Registrations')} ${count(site?.new_users)}`,
      }
    )
  } else {
    cards.push({
      title: t('Period consumption'),
      icon: Coins,
      iconTone: 'success',
      value: formatLogQuota(summary.quota),
      valueClassName: 'text-success',
      description: [
        `${t('Wallet')} ${formatLogQuota(summary.walletQuota)}`,
        `${t('Subscription')} ${formatLogQuota(summary.subscriptionQuota)}`,
        ...(summary.quota !== summary.walletQuota + summary.subscriptionQuota
          ? [
              `${t('Unknown')} ${formatLogQuota(summary.quota - summary.walletQuota - summary.subscriptionQuota)}`,
            ]
          : []),
      ].join(' · '),
    })
  }
  cards.push(
    {
      title: t('Requests'),
      icon: Hash,
      iconTone: 'success',
      value: count(summary.count),
      description: `${t('Total Requests')} ${count(stats?.total_requests)}`,
    },
    {
      title: t('Total Tokens'),
      icon: Layers,
      iconTone: 'warning',
      value: compact(summary.tokens),
      action: admin && !props.loading && !props.error && (
        <span className='text-xs font-medium text-violet-600 dark:text-violet-400'>
          <UsageMetric stats={summary} metric='hit' />
        </span>
      ),
      description: admin ? (
        <span className='flex flex-wrap gap-x-1.5 tabular-nums'>
          <span className='text-success' title={t('User quota consumption')}>
            <span className='sr-only'>{t('User quota consumption')}</span>
            {formatLogQuota(summary.quota)}
          </span>
          /{' '}
          <span className='text-orange-600 dark:text-orange-400'>
            <span className='sr-only'>{t('Upstream cost')}</span>
            <UsageMetric stats={summary} metric='upstream' />
          </span>
          /{' '}
          <span>
            <span className='sr-only'>{t('Original cost')}</span>
            <UsageMetric stats={summary} metric='original' />
          </span>
        </span>
      ) : (
        `${t('Input')} ${compact(summary.input)} · ${t('Output')} ${compact(summary.output)}`
      ),
    }
  )
  if (detailed && !admin) {
    const rate = cacheHitRate(summary)
    cards.push({
      title: t('Cache Hit Rate'),
      icon: Database,
      iconTone: 'info',
      value: rate == null ? '—' : formatPercent(rate, locale),
      description: `${t('Cache Read')} ${compact(summary.read)} · ${t('Cache Write')} ${compact(summary.write)}`,
    })
  }
  if (detailed) {
    cards.push(
      {
        title: t('Last 60 seconds'),
        icon: Zap,
        iconTone: 'chart-3',
        value: `${count(stats?.rpm)} RPM`,
        description: `${count(stats?.tpm)} TPM`,
      },
      {
        title: t('Average latency'),
        icon: Timer,
        iconTone: 'destructive',
        value:
          stats?.average_ms == null
            ? '—'
            : `${count(stats.average_ms / 1000)}s`,
        description: stats?.truncated
          ? t('Latest {{count}} requests', { count: stats.samples })
          : `${t('Requests')} ${count(stats?.samples)}`,
      }
    )
  }
  return (
    <div className='grid min-w-0 grid-cols-2 gap-3 xl:grid-cols-4 [&>section]:rounded-xl [&>section]:border [&>section]:shadow-xs'>
      {!admin && <PersonalBalanceCard compact />}
      {cards.map((card) => (
        <section
          key={card.title}
          aria-label={card.title}
          className='bg-card min-w-0 p-3 sm:p-4'
        >
          <StatCard
            {...card}
            compact
            loading={props.loading}
            error={props.error}
            descriptionClassName='line-clamp-none break-words'
          />
        </section>
      ))}
      {detailed && admin && <PerformanceSuccessCard compact />}
    </div>
  )
}
