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
import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, buttonVariants } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import {
  formatCompactNumber,
  formatNumber,
  formatPercent,
  formatQuota,
} from '@/lib/format'
import { buildLogsDrilldownSearch } from '@/lib/logs-drilldown'
import { cn } from '@/lib/utils'
import { useSystemConfigStore } from '@/stores/system-config-store'

import type {
  DashboardFilters,
  DashboardMetric,
  DashboardModelStats,
} from '../../types'
import { PanelWrapper } from '../ui/panel-wrapper'

interface ModelChartsProps {
  data: DashboardModelStats[]
  loading: boolean
  defaultMetric: DashboardMetric
  filters: DashboardFilters
  title?: string
}

type RankingMetric =
  | 'walletQuota'
  | 'subscriptionQuota'
  | 'unknownQuota'
  | 'count'
  | 'tokens'

export function ModelCharts(props: ModelChartsProps) {
  useSystemConfigStore((state) => state.config.currency)
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [selected, setSelected] = useState<RankingMetric>()
  const rows = useMemo(
    () =>
      props.data.map((model) => ({
        ...model,
        unknownQuota: model.quota - model.walletQuota - model.subscriptionQuota,
      })),
    [props.data]
  )
  const hasUnknown = rows.some((model) => model.unknownQuota > 0)
  let preferred: RankingMetric = 'count'
  if (props.defaultMetric !== 'quota') {
    preferred = props.defaultMetric
  } else if (rows.some((model) => model.walletQuota > 0)) {
    preferred = 'walletQuota'
  } else if (rows.some((model) => model.subscriptionQuota > 0)) {
    preferred = 'subscriptionQuota'
  } else if (hasUnknown) {
    preferred = 'unknownQuota'
  }
  const metric =
    selected && (selected !== 'unknownQuota' || hasUnknown)
      ? selected
      : preferred
  const monetary = metric !== 'count' && metric !== 'tokens'
  const models = useMemo(
    () =>
      rows
        .filter((model) => !monetary || model[metric] > 0)
        .sort(
          (a, b) => b[metric] - a[metric] || a.model.localeCompare(b.model)
        ),
    [rows, metric, monetary]
  )
  const total = models.reduce((sum, item) => sum + item[metric], 0)
  const [expanded, setExpanded] = useState(false)
  const visibleModels = expanded ? models : models.slice(0, 5)

  return (
    <PanelWrapper
      title={props.title ?? t('Model Ranking')}
      description={t('Share of the selected metric')}
      loading={props.loading}
      empty={!models.length}
      emptyMessage={t('No usage data')}
      height='h-64'
      className='h-full rounded-xl shadow-none'
      headerActions={
        <Tabs
          className='max-w-full'
          value={metric}
          onValueChange={(value) => {
            setSelected(value as RankingMetric)
            setExpanded(false)
          }}
        >
          <TabsList
            className='max-w-full flex-wrap group-data-horizontal/tabs:h-auto'
            aria-label={t('Model ranking metric')}
          >
            <TabsTrigger value='walletQuota'>{t('Wallet')}</TabsTrigger>
            <TabsTrigger value='subscriptionQuota'>
              {t('Subscription')}
            </TabsTrigger>
            {hasUnknown && (
              <TabsTrigger value='unknownQuota'>{t('Unknown')}</TabsTrigger>
            )}
            <TabsTrigger value='count'>{t('Requests')}</TabsTrigger>
            <TabsTrigger value='tokens'>{t('Tokens')}</TabsTrigger>
          </TabsList>
        </Tabs>
      }
    >
      <div className='flex max-h-72 flex-col gap-4 overflow-y-auto overscroll-contain pr-1'>
        {visibleModels.map((model) => {
          const share = total > 0 ? (model[metric] / total) * 100 : 0
          const display = monetary
            ? formatQuota(model[metric])
            : formatCompactNumber(model[metric], locale)
          return (
            <div key={model.model} className='min-w-0'>
              <div className='mb-2 flex items-center justify-between gap-3'>
                {model.model &&
                props.filters.start_timestamp &&
                props.filters.end_timestamp ? (
                  <Link
                    className={cn(
                      buttonVariants({ variant: 'link' }),
                      'h-auto min-w-0 shrink justify-start p-0'
                    )}
                    to='/usage-logs/$section'
                    params={{ section: 'common' }}
                    search={buildLogsDrilldownSearch({
                      start: props.filters.start_timestamp,
                      end: props.filters.end_timestamp,
                      model: model.model,
                      username: props.filters.username,
                    })}
                  >
                    <span
                      className='truncate font-mono text-xs'
                      title={model.model}
                    >
                      {model.model}
                    </span>
                  </Link>
                ) : (
                  <span className='min-w-0 truncate font-mono text-xs'>
                    {model.model || t('Unknown')}
                  </span>
                )}
                <span
                  className='shrink-0 text-right text-xs tabular-nums'
                  title={
                    monetary
                      ? formatQuota(model[metric])
                      : formatNumber(model[metric], locale)
                  }
                >
                  {display}
                  <span className='text-muted-foreground ml-2'>
                    {formatPercent(share, locale)}
                  </span>
                </span>
              </div>
              <Progress
                value={Math.min(100, Math.max(0, share))}
                aria-label={model.model || t('Unknown')}
                className={cn(
                  'gap-0',
                  metric === 'walletQuota' &&
                    '[&_[data-slot=progress-indicator]]:bg-success',
                  metric === 'subscriptionQuota' &&
                    '[&_[data-slot=progress-indicator]]:bg-info'
                )}
              />
            </div>
          )
        })}
      </div>
      {models.length > 5 && (
        <Button
          variant='ghost'
          size='sm'
          className='mt-2 w-full'
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          {expanded ? t('Show less') : t('View all models')}
        </Button>
      )}
    </PanelWrapper>
  )
}
