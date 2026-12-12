import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api } from '@/lib/api'
import { formatTimestamp } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'

type Circuit = {
  channel: number
  model: string
  status: number
  phase: 'open' | 'probing' | 'recovering' | 'closed'
  at: number
  until: number
}

export function CircuitActivity() {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: ['channel-circuits'],
    refetchInterval: 10000,
    queryFn: async () => {
      const response = await api.get<{
        success: boolean
        data: { active: Circuit[]; events: Circuit[] | null }
      }>('/api/option/channel_circuits')
      return requireServerSuccess(response.data).data
    },
  })
  if (query.isError) return <p role='alert'>{t('Failed to load')}</p>
  if (!query.data) return <p role='status'>{t('Loading')}</p>
  const phases = {
    open: t('Circuit open'),
    probing: t('Probing'),
    recovering: t('Recovering'),
    closed: t('Recovered'),
  }
  return (
    <>
      {(
        [
          ['active', t('Active circuits')],
          ['events', t('Recent circuit events')],
        ] as const
      ).map(([key, label]) => {
        const rows = query.data[key] ?? []
        return (
          <section key={key} aria-label={label} className='space-y-2 text-sm'>
            <h4 className='font-medium'>{label}</h4>
            {rows.length === 0 ? (
              <p className='text-muted-foreground'>{t('No data')}</p>
            ) : (
              <ul className='max-h-56 divide-y overflow-auto'>
                {rows.map((row) => (
                  <li
                    key={`${row.channel}:${row.model}:${row.at}:${row.phase}:${row.until}`}
                    className='flex flex-wrap items-baseline gap-x-4 py-2 tabular-nums'
                  >
                    <span className='min-w-0 flex-1 basis-40 break-all'>
                      #{row.channel} · {row.model || t('All models')}
                    </span>
                    <span
                      className={
                        row.phase === 'open'
                          ? 'text-destructive'
                          : 'text-muted-foreground'
                      }
                    >
                      {phases[row.phase]} · HTTP {row.status}
                    </span>
                    <span>
                      {formatTimestamp(row.at)}
                      {key === 'active' &&
                        row.until > 0 &&
                        ` → ${formatTimestamp(row.until)}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </>
  )
}
