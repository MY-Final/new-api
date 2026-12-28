import { useQuery } from '@tanstack/react-query'
import { GitBranch } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  formatNumber,
  formatTimestampToDate,
  formatUseTime,
} from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { getAllLogs } from '../api'
import { LOG_TYPE_ENUM } from '../constants'
import { usageLogSchema, type UsageLog } from '../data/schema'
import { logDurationSeconds, parseLogOther } from '../lib/format'

export function RequestTrace(props: {
  log: UsageLog
  compact?: boolean
  showNames?: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const chain = parseLogOther(props.log.other)?.admin_info?.use_channel
  const count = Array.isArray(chain) ? chain.length : 0
  if (
    !props.log.request_id ||
    (props.log.type !== LOG_TYPE_ENUM.CONSUME &&
      props.log.type !== LOG_TYPE_ENUM.ERROR)
  ) {
    return null
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant='ghost'
            size='sm'
            className='h-6 gap-1 px-1 text-xs'
            aria-label={t('Retry Chain')}
            onClick={(event) => event.stopPropagation()}
          />
        }
      >
        <GitBranch
          className={
            count > 1
              ? 'size-3.5 text-amber-500'
              : 'text-muted-foreground size-3.5'
          }
        />
        {!props.compact && t('Retry Chain')}
        {count > 1 && `×${formatNumber(count)}`}
      </PopoverTrigger>
      <PopoverContent
        side='top'
        align='start'
        className='max-h-[65vh] w-96 max-w-[90vw] overflow-y-auto text-xs'
      >
        {open && <TraceRecords log={props.log} showNames={props.showNames} />}
      </PopoverContent>
    </Popover>
  )
}

function TraceRecords(props: { log: UsageLog; showNames?: boolean }) {
  const { t } = useTranslation()
  const viewer = useAuthStore((state) => state.auth.user)
  const { request_id, user_id } = props.log
  const query = useQuery({
    queryKey: [
      'usage-log-trace',
      viewer?.id,
      viewer?.role,
      user_id,
      request_id,
    ],
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
    queryFn: async () => {
      const response = requireServerSuccess(
        await getAllLogs({ request_id, p: 1, page_size: 100 })
      )
      const rows = usageLogSchema.array().parse(response.data?.items ?? [])
      const records = rows
        .filter(
          (row) =>
            row.request_id === request_id &&
            row.user_id === user_id &&
            (row.type === LOG_TYPE_ENUM.CONSUME ||
              row.type === LOG_TYPE_ENUM.ERROR)
        )
        .reverse()
      return { records, partial: (response.data?.total ?? 0) > rows.length }
    },
  })
  if (query.isPending) return <LoadingState inline message={t('Loading...')} />
  if (query.isError) {
    return <span className='text-destructive'>{t('Failed to load logs')}</span>
  }
  const attempts = query.data.records.map((log) => ({
    log,
    other: parseLogOther(log.other),
  }))
  // Each logged attempt carries the channel path up to that point. This also
  // disambiguates retries on the same channel within one second.
  const paths = attempts
    .map((item) => item.other?.admin_info?.use_channel)
    .filter(Array.isArray)
  const longest = paths.reduce<(string | number)[]>(
    (a, b) => (a.length > b.length ? a : b),
    []
  )
  if (attempts.every((item) => item.other?.admin_info?.use_channel?.length)) {
    attempts.sort(
      (a, b) =>
        (a.other?.admin_info?.use_channel?.length ?? 0) -
        (b.other?.admin_info?.use_channel?.length ?? 0)
    )
  }
  return (
    <div className='space-y-2 break-all'>
      <div className='font-medium'>
        {t('Retry Chain')} {longest.join(' → ')}
      </div>
      <div className='text-muted-foreground font-mono'>{request_id}</div>
      {!attempts.length && t('No Logs Found')}
      {query.data.partial && '…'}
      {attempts.map(({ log, other }) => {
        const failed = log.type === LOG_TYPE_ENUM.ERROR || other?.empty_failure
        const step = other?.admin_info?.use_channel?.length
        return (
          <div key={log.id} className='space-y-1 border-t pt-2'>
            <div className='flex flex-wrap items-center gap-2'>
              {step && (
                <span className='text-muted-foreground'>
                  {formatNumber(step)}.
                </span>
              )}
              <strong>
                #{log.channel} {props.showNames && log.channel_name}
              </strong>
              <span
                className={failed ? 'text-destructive' : 'text-emerald-600'}
              >
                {failed ? t('Error') : t('Success')} {other?.status_code}
              </span>
            </div>
            <div className='text-muted-foreground'>
              {formatTimestampToDate(log.created_at)} · +
              {formatUseTime(logDurationSeconds(log.use_time, other))}
            </div>
            {failed && log.content && <div>{log.content}</div>}
            {log.upstream_request_id && (
              <div className='text-muted-foreground'>
                {t('Upstream Request ID')}: {log.upstream_request_id}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
