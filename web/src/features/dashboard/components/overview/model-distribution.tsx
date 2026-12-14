import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Pie, PieChart } from 'recharts'

import { StaticDataTable } from '@/components/data-table'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import { toIntlLocale } from '@/i18n/languages'
import { formatCompactNumber, formatLogQuota, formatNumber } from '@/lib/format'
import { buildLogsDrilldownSearch } from '@/lib/logs-drilldown'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { OVERVIEW_SERIES_COLORS } from '../../constants'
import type { DashboardModelStats } from '../../types'
import { PanelWrapper } from '../ui/panel-wrapper'
import { UsageMetric } from './usage-metric'

export function ModelDistribution(props: {
  models: DashboardModelStats[]
  admin: boolean
  loading: boolean
  range: { start: Date; end: Date }
}) {
  const { t, i18n } = useTranslation()
  useSystemConfigStore((state) => state.config.currency)
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const rows = [...props.models].sort(
    (a, b) => b.count - a.count || b.tokens - a.tokens
  )
  const slices = rows.slice(0, 5).map((row, index) => ({
    name: row.model || t('Unknown'),
    value: row.count,
    fill: OVERVIEW_SERIES_COLORS[index],
  }))
  if (rows.length > slices.length) {
    slices.push({
      name: t('Other'),
      value: rows.slice(5).reduce((sum, row) => sum + row.count, 0),
      fill: 'var(--muted-foreground)',
    })
  }
  return (
    <PanelWrapper
      title={t('Model distribution')}
      description={t('Requests')}
      loading={props.loading}
      empty={!rows.length}
      emptyMessage={t('No usage data')}
      className='@container flex min-w-0 flex-col rounded-xl shadow-none'
      contentClassName='flex flex-1 flex-col items-center justify-center gap-4 @2xl:flex-row'
    >
      <ChartContainer
        config={{ value: { label: t('Requests') } }}
        className='aspect-square size-36 shrink-0 @3xl:size-44'
      >
        <PieChart>
          <Pie
            data={slices}
            dataKey='value'
            nameKey='name'
            innerRadius='63%'
            outerRadius='98%'
            strokeWidth={2}
            isAnimationActive={false}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                hideLabel
                nameKey='name'
                formatter={(value, name) => (
                  <span>
                    {name} · {formatNumber(Number(value), locale)}
                  </span>
                )}
              />
            }
          />
        </PieChart>
      </ChartContainer>
      <StaticDataTable
        className='max-h-72 w-full min-w-0 overflow-auto border-0'
        tableClassName='text-xs tabular-nums'
        data={rows}
        getRowKey={(row) => row.model}
        columns={[
          {
            id: 'model',
            header: t('Model'),
            cell: (row, index) => (
              <div className='flex items-center gap-1.5'>
                <span
                  className='size-2 shrink-0 rounded-full'
                  style={{ backgroundColor: slices[Math.min(index, 5)]?.fill }}
                />
                {row.model ? (
                  <Link
                    className='text-primary max-w-40 truncate hover:underline'
                    title={row.model}
                    to='/usage-logs/$section'
                    params={{ section: 'common' }}
                    search={buildLogsDrilldownSearch({
                      ...props.range,
                      model: row.model,
                    })}
                  >
                    {row.model}
                  </Link>
                ) : (
                  t('Unknown')
                )}
              </div>
            ),
          },
          {
            id: 'count',
            header: t('Requests'),
            className: 'text-right',
            cellClassName: 'text-right',
            cell: (row) => formatNumber(row.count, locale),
          },
          {
            id: 'tokens',
            header: t('Tokens'),
            className: 'text-right',
            cellClassName: 'text-right',
            cell: (row) => (
              <span title={formatNumber(row.tokens, locale)}>
                {formatCompactNumber(row.tokens, locale)}
              </span>
            ),
          },
          {
            id: 'cost',
            header: t('Cost'),
            className: 'text-right',
            cellClassName: 'text-right text-success',
            cell: (row) => formatLogQuota(row.quota),
          },
          ...(props.admin
            ? [
                {
                  id: 'upstream',
                  header: t('Upstream cost'),
                  className: 'text-right',
                  cellClassName:
                    'text-right text-orange-600 dark:text-orange-400',
                  cell: (row: DashboardModelStats) => (
                    <UsageMetric stats={row} metric='upstream' />
                  ),
                },
                {
                  id: 'original',
                  header: t('Original cost'),
                  className: 'text-right',
                  cellClassName: 'text-right text-muted-foreground',
                  cell: (row: DashboardModelStats) => (
                    <UsageMetric stats={row} metric='original' />
                  ),
                },
              ]
            : []),
        ]}
      />
    </PanelWrapper>
  )
}
