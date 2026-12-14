import { useTranslation } from 'react-i18next'

import { toIntlLocale } from '@/i18n/languages'
import { formatLogQuota, formatNumber, formatPercent } from '@/lib/format'

import { cacheHitRate } from '../../lib/operations'
import type { DashboardMetricStats } from '../../types'

export function UsageMetric({
  stats,
  metric,
}: {
  stats: DashboardMetricStats
  metric: 'upstream' | 'original' | 'hit'
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const isRate = metric === 'hit'
  const label = t(
    {
      hit: 'Cache Hit Rate',
      upstream: 'Upstream cost',
      original: 'Original cost',
    }[metric]
  )
  const value = isRate ? cacheHitRate(stats) : stats[metric]
  const covered = isRate ? stats.inputCount : stats[`${metric}Count`]
  const partial = covered != null && covered < stats.count
  const title = partial
    ? `${label} · ${t('Requests')} ${formatNumber(covered, locale)} / ${formatNumber(stats.count, locale)}`
    : label
  if (value == null) {
    const missing = stats.count ? t('Not recorded') : '—'
    return <span title={label}>{isRate ? `${label} —` : missing}</span>
  }
  return (
    <span title={title} className='whitespace-nowrap'>
      {isRate
        ? `${label} ${formatPercent(value, locale)}`
        : formatLogQuota(value)}
      {partial && <span className='ms-1 text-[0.85em]'>{t('Partial')}</span>}
    </span>
  )
}
