import dayjs from 'dayjs'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { formatLatency } from '@/features/performance-metrics/lib/format'

import type { Sample } from './lib/schema'

function Outcome(props: { ok: boolean; ttft_ms: number }) {
  const { t } = useTranslation()
  return (
    <span className='flex flex-wrap gap-2 tabular-nums'>
      <span
        className={
          props.ok
            ? 'text-emerald-700 dark:text-emerald-400'
            : 'text-destructive'
        }
      >
        {props.ok ? t('Probe succeeded') : t('Probe failed')}
      </span>
      {props.ttft_ms > 0 && (
        <span>
          {t('First token')} {formatLatency(props.ttft_ms)}
        </span>
      )}
    </span>
  )
}

export function ProbeResult({ sample }: { sample: Sample }) {
  const { t } = useTranslation()
  return (
    <Collapsible className='border-t'>
      <CollapsibleTrigger
        render={
          <Button
            variant='ghost'
            className='h-auto w-full flex-wrap justify-start gap-3 py-3 text-start text-sm whitespace-normal'
          />
        }
      >
        <span className='text-muted-foreground tabular-nums'>
          {dayjs.unix(sample.at).format('YYYY-MM-DD HH:mm:ss')}
        </span>
        <span className='min-w-0 flex-1 basis-44 wrap-anywhere'>
          {sample.group} · {sample.model}
        </span>
        <Outcome {...sample} />
        <span className='sr-only'>{t('View details')}</span>
        <ChevronDown aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className='bg-muted/40 space-y-2 rounded-md p-3'>
        {!sample.attempts.length && t('No samples')}
        {sample.attempts.map((attempt, index) => (
          <div
            className='flex flex-wrap gap-x-3 gap-y-1 wrap-anywhere'
            key={JSON.stringify([attempt.channel_id, attempt.model, index])}
          >
            <span>
              {t('Channel')}{' '}
              {attempt.channel_id ? `#${attempt.channel_id}` : '—'} ·{' '}
              {attempt.model || sample.model}
            </span>
            <Outcome {...attempt} />
            {attempt.error && (
              <span className='text-destructive'>{t(attempt.error)}</span>
            )}
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}
