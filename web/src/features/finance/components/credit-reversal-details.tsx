import { useTranslation } from 'react-i18next'

import { formatTimestamp } from '@/lib/format'

export function CreditReversalDetails(props: {
  reversed_at?: number
  reverse_reason?: string
}) {
  const { t } = useTranslation()
  if (!props.reversed_at) return null

  return (
    <div className='max-w-sm space-y-0.5 wrap-anywhere whitespace-pre-wrap'>
      <div>
        <span className='text-muted-foreground'>{t('Reversal reason')} </span>
        <span>{props.reverse_reason}</span>
      </div>
      <div className='text-muted-foreground text-xs tabular-nums'>
        {t('Reversed at')} {formatTimestamp(props.reversed_at)}
      </div>
    </div>
  )
}
