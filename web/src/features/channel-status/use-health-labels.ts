import { useTranslation } from 'react-i18next'

export function useHealthLabels() {
  const { t } = useTranslation()
  return {
    healthy: t('Healthy'),
    fluctuating: t('Fluctuating'),
    unhealthy: t('Unhealthy'),
    idle: t('No samples'),
  }
}
