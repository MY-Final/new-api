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
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTableServerPagination } from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { Progress } from '@/components/ui/progress'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import { formatPercent, formatQuota } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { TOP_SPENDER_COUNT, useTopSpenders } from '../../hooks/use-top-spenders'
import { PanelWrapper } from '../ui/panel-wrapper'

interface TopSpendersPanelProps {
  range: { start: Date; end: Date }
}

export function TopSpendersPanel(props: TopSpendersPanelProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  // Subscribe so quota amounts re-render when the display currency changes.
  useSystemConfigStore((state) => state.config.currency)
  const [source, setSource] = useState<'wallet' | 'subscription'>('wallet')
  const [pagination, setPagination] = useState({ range: props.range, page: 1 })
  const page = pagination.range === props.range ? pagination.page : 1
  const spenderQuery = useTopSpenders(props.range, false, source, page)
  const ranking = spenderQuery.data
  const failed =
    spenderQuery.error || (ranking && ranking.billing_source !== source)
  const items = ranking?.items ?? []
  const total = ranking?.summary.user_cost ?? 0
  const offset = (page - 1) * TOP_SPENDER_COUNT

  return (
    <PanelWrapper
      title={t('Top spenders')}
      description={t('User charges after refunds')}
      loading={spenderQuery.loading}
      empty={!failed && items.length === 0 && page === 1}
      emptyMessage={t('No usage data')}
      height='h-64'
      className='flex h-full min-w-0 flex-col rounded-xl shadow-none'
      contentClassName='flex flex-1 flex-col justify-center gap-3 sm:py-4'
      headerActions={
        <Tabs
          value={source}
          className='max-w-full'
          onValueChange={(value) => {
            setSource(value === 'subscription' ? 'subscription' : 'wallet')
            setPagination({ range: props.range, page: 1 })
          }}
        >
          <TabsList
            aria-label={t('Funding source')}
            className='max-w-full flex-wrap group-data-horizontal/tabs:h-auto'
          >
            <TabsTrigger value='wallet'>{t('Wallet')}</TabsTrigger>
            <TabsTrigger value='subscription'>{t('Subscription')}</TabsTrigger>
          </TabsList>
        </Tabs>
      }
    >
      {failed ? (
        <ErrorState
          title={t('Failed to load statistics')}
          onRetry={() => void spenderQuery.refetch()}
          className='min-h-48'
        />
      ) : (
        <>
          <ol start={offset + 1} className='flex flex-1 flex-col gap-1'>
            {items.map((item, index) => {
              const name = item.username || `#${item.user_id}`
              const share = total > 0 ? (item.user_cost / total) * 100 : 0
              const percent = formatPercent(share, locale)

              return (
                <li
                  key={item.user_id}
                  className='grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 py-1.5 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_5.5rem_4rem]'
                >
                  <span
                    className={cn(
                      'bg-muted text-muted-foreground flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-[11px] font-semibold tabular-nums',
                      offset + index < 3 && 'bg-primary/10 text-primary'
                    )}
                    aria-hidden='true'
                  >
                    {offset + index + 1}
                  </span>
                  <span className='min-w-0 truncate text-sm' title={name}>
                    {name}
                  </span>
                  <Progress
                    value={Math.min(100, Math.max(0, share))}
                    aria-label={name}
                    aria-valuetext={percent}
                    className={cn(
                      'hidden min-w-0 gap-0 sm:flex',
                      source === 'wallet'
                        ? '[&_[data-slot=progress-indicator]]:bg-success'
                        : '[&_[data-slot=progress-indicator]]:bg-info'
                    )}
                  />
                  <span className='text-right font-mono text-xs font-medium break-all tabular-nums'>
                    {formatQuota(item.user_cost)}
                  </span>
                  <span className='text-muted-foreground hidden text-right text-xs tabular-nums sm:block'>
                    {percent}
                  </span>
                </li>
              )
            })}
          </ol>
          <div className='text-muted-foreground flex items-center justify-between gap-3 border-t pt-3 text-xs'>
            <span>
              {source === 'wallet'
                ? t('Consumed from wallet')
                : t('Consumed from subscriptions')}
            </span>
            <span className='text-foreground font-mono font-medium tabular-nums'>
              {formatQuota(total)}
            </span>
          </div>
          {ranking && (ranking.total > TOP_SPENDER_COUNT || page > 1) && (
            <DataTableServerPagination
              compact
              page={page}
              pageSize={TOP_SPENDER_COUNT}
              total={ranking.total}
              onPageChange={(next) =>
                setPagination({ range: props.range, page: next })
              }
            />
          )}
        </>
      )}
    </PanelWrapper>
  )
}
