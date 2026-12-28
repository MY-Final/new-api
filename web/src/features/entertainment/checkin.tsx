import { CalendarDays } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { Main } from '@/components/layout'
import { CheckinCalendarCard } from '@/features/profile/components/checkin-calendar-card'
import { useStatus } from '@/hooks/use-status'
import { isTurnstileRequired } from '@/lib/turnstile'

export function EntertainmentCheckin() {
  const { t } = useTranslation()
  const { status } = useStatus()

  if (!status) return <Main />

  return (
    <Main className='overflow-y-auto'>
      <div className='mx-auto w-full max-w-7xl px-3 py-4 sm:px-4 sm:py-6'>
        {status?.checkin_enabled ? (
          <CheckinCalendarCard
            checkinEnabled
            turnstileEnabled={isTurnstileRequired(status, 'checkin')}
            turnstileSiteKey={status.turnstile_site_key || ''}
          />
        ) : (
          <EmptyState
            icon={CalendarDays}
            title={t('Check-in feature is not enabled')}
          />
        )}
      </div>
    </Main>
  )
}
