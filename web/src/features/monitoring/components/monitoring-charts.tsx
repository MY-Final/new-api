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
import { useTranslation } from 'react-i18next'
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import { toIntlLocale } from '@/i18n/languages'
import dayjs from '@/lib/dayjs'
import { formatNumber } from '@/lib/format'

import type { rateSeries } from './operations'

export function MonitoringChart(props: {
  series: ReturnType<typeof rateSeries>
  mode: 'live' | 'throughput' | 'switches'
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const switches = props.mode === 'switches'
  const compact = props.mode === 'live'
  const label = switches ? t('Average channel switches') : t('Throughput trend')
  const multiDay =
    (props.series.at(-1)?.ts ?? 0) - (props.series[0]?.ts ?? 0) >= 86400
  const timeFormat = compact ? 'HH:mm:ss' : 'HH:mm'
  const formatTime = (ts: number) =>
    dayjs.unix(ts).format(multiDay ? 'MM-DD HH:mm' : timeFormat)
  const data = props.series.map((point) => ({
    ...point,
    qps: Number(point.qps.toFixed(4)),
    tps: Number(point.tps.toFixed(3)),
  }))
  if (switches && data.every((point) => point.switches == null)) {
    return (
      <div className='text-muted-foreground grid h-44 place-items-center text-xs'>
        {t('No data')}
      </div>
    )
  }
  return (
    <ChartContainer
      className={compact ? 'h-20 w-full' : 'h-48 w-full'}
      aria-label={label}
      config={{
        qps: { label: 'QPS', color: 'var(--color-blue-500)' },
        tps: { label: 'TPS', color: 'var(--color-emerald-500)' },
        switches: { label, color: 'var(--color-teal-500)' },
      }}
    >
      <LineChart data={data} margin={{ left: 4, right: 4, top: 8, bottom: 2 }}>
        {!compact && <CartesianGrid vertical={false} />}
        <XAxis
          hide={compact}
          dataKey='ts'
          minTickGap={24}
          tickFormatter={formatTime}
          axisLine={false}
          tickLine={false}
        />
        <YAxis
          hide={compact}
          width={44}
          tickFormatter={(value) => formatNumber(value, locale)}
          axisLine={false}
          tickLine={false}
        />
        {!switches && (
          <YAxis
            hide={compact}
            yAxisId='tokens'
            orientation='right'
            width={44}
            tickFormatter={(value) => formatNumber(value, locale)}
            axisLine={false}
            tickLine={false}
          />
        )}
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) =>
                formatTime(payload[0]?.payload.ts)
              }
            />
          }
        />
        {switches ? (
          <Line
            dataKey='switches'
            stroke='var(--color-switches)'
            strokeWidth={2}
            dot={{ r: 2 }}
            isAnimationActive={false}
          />
        ) : (
          <>
            <Line
              dataKey='qps'
              stroke='var(--color-qps)'
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
            <Line
              dataKey='tps'
              yAxisId='tokens'
              stroke='var(--color-tps)'
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          </>
        )}
      </LineChart>
    </ChartContainer>
  )
}
