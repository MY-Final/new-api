import { useTranslation } from 'react-i18next'

export function useHealthLabels() {
  const { t } = useTranslation()
  return {
    healthy: t('Healthy'),
    warning: t('Warning'),
    insufficient: t('Insufficient samples'),
    fluctuating: t('Fluctuating'),
    unhealthy: t('Unhealthy'),
    idle: t('No samples'),
  }
}

export function useErrorLabels() {
  const { t } = useTranslation()
  return {
    client: t('Client'),
    cancelled: t('Cancelled'),
    policy: t('Policy rejection'),
    upstream: t('Upstream'),
    timeout: t('Timeout'),
    rate_limit: t('Rate limit'),
    auth: t('Authentication'),
    stream: t('Stream'),
    empty: t('Empty response'),
    other: t('Other'),
  }
}
