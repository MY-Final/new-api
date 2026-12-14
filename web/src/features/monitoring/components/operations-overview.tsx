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
import {
  AlertTriangle,
  ArrowLeftRight,
  Activity,
  Layers,
  Download,
  ScrollText,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { LogsDrilldownLink } from '@/components/logs-drilldown-link'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { downloadCsv } from '@/lib/csv'
import dayjs from '@/lib/dayjs'
import { formatNumber } from '@/lib/format'
import type { LogsDrilldownTarget } from '@/lib/logs-drilldown'
import { cn } from '@/lib/utils'

import type {
  ConnectionPool,
  Distribution,
  LogAnalysisData,
  RuntimeMetrics,
} from '../types'
import { MonitoringChart } from './monitoring-charts'
import { rateSeries, type Rules } from './operations'

const good = 'text-emerald-600 dark:text-emerald-400'
const warning = 'text-amber-600 dark:text-amber-400'
const tile = 'bg-muted/50 min-w-0 rounded-xl p-3 text-xs tabular-nums'

function Metric(props: {
  title: string
  value: ReactNode
  children?: ReactNode
  target?: LogsDrilldownTarget
  warn?: boolean
}) {
  return (
    <section className={tile}>
      <div className='text-muted-foreground flex min-h-6 items-center justify-between gap-1 font-medium'>
        {props.title}
        {props.target && <LogsDrilldownLink {...props.target} />}
      </div>
      <div
        className={cn(
          'my-1 flex flex-wrap items-baseline gap-1 text-2xl font-bold tracking-tight',
          props.warn && warning
        )}
      >
        {props.value}
      </div>
      <div className='text-muted-foreground space-y-1'>{props.children}</div>
    </section>
  )
}

function Percentiles(props: {
  title: string
  stats: Distribution | null
  speed?: boolean
  target: LogsDrilldownTarget
  warn?: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const stats = props.stats
  const primary = props.speed ? 'p50' : 'p99'
  const fields = props.speed
    ? (['p5', 'p10'] as const)
    : (['p95', 'p90', 'p50', 'max'] as const)
  return (
    <Metric
      title={props.title}
      target={props.target}
      warn={props.warn}
      value={
        stats ? (
          <>
            {formatNumber(stats[primary], locale)}
            <span className='text-muted-foreground text-xs font-medium'>
              {props.speed ? 'tok/s' : 'ms'} · {primary.toUpperCase()}
            </span>
          </>
        ) : (
          '—'
        )
      }
    >
      {stats && (
        <div className='grid grid-cols-2 gap-1'>
          {fields.map((field) => (
            <span key={field}>
              {field === 'max' ? t('Max') : field.toUpperCase()}{' '}
              <b className='text-foreground font-medium'>
                {formatNumber(stats[field], locale)}
              </b>
            </span>
          ))}
          <span>
            {t('Average')}{' '}
            <b className='text-foreground font-medium'>
              {formatNumber(stats.avg, locale)}
            </b>
          </span>
          <span>n = {formatNumber(stats.count, locale)}</span>
        </div>
      )}
    </Metric>
  )
}

function Pool(props: { label: string; pool?: ConnectionPool }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const pool = props.pool
  return (
    <div className={tile}>
      <p className='text-muted-foreground'>{props.label}</p>
      {pool ? (
        <>
          <p className='my-1 text-base font-semibold'>
            {pool.limit > 0
              ? `${formatNumber((pool.total / pool.limit) * 100, locale)}%`
              : formatNumber(pool.total, locale)}
          </p>
          <span>
            {formatNumber(pool.total, locale)} /{' '}
            {pool.limit ? formatNumber(pool.limit, locale) : '∞'} ·{' '}
            {t('Idle connections')} {formatNumber(pool.idle, locale)}
          </span>
        </>
      ) : (
        <p className='mt-2'>{props.label === 'Redis' ? t('Disabled') : '—'}</p>
      )}
    </div>
  )
}

export function OperationsDashboard(props: {
  data: LogAnalysisData
  runtime?: RuntimeMetrics
  target: LogsDrilldownTarget
  rules: Rules
  onWindowChange: (minutes: number) => void
  errorLogsDisabled: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const number = (value: number) => formatNumber(value, locale)
  const { summary, realtime, operations: ops } = props.data
  if (!ops) return null
  const { runtime, rules, target } = props
  const start = target.start.getTime() / 1000
  const end = target.end.getTime() / 1000
  const span = end - start + 1
  const requests = summary.consume_count + summary.error_count
  const errors = { ...target, errorOnly: true }
  const complete = !props.errorLogsDisabled && !props.data.error_logs_truncated
  const slaTotal = requests - ops.client_errors
  const sla =
    complete && slaTotal > 0 ? (summary.consume_count / slaTotal) * 100 : null
  const rate = (count: number) =>
    requests > 0 && !props.errorLogsDisabled
      ? `${number((count / requests) * 100)}%`
      : '—'
  const active = realtime.consume_count + realtime.error_count
  const series = rateSeries(
    props.data.trend,
    start,
    end,
    props.data.bucket_seconds
  )
  const live = rateSeries(
    ops.realtime_trend,
    ops.realtime_end - realtime.minutes * 60 + 1,
    ops.realtime_end,
    ops.realtime_bucket
  )
  const current = live.at(-1)
  const alerts = []
  if (sla != null && sla < rules.sla) alerts.push('SLA')
  if (ops.ttft && ops.ttft.p99 >= rules.ttft) alerts.push('TTFT')
  if (runtime && runtime.cpu >= rules.cpu) alerts.push('CPU')
  if (runtime && runtime.memory >= rules.memory) alerts.push(t('Memory'))
  let health = t('Healthy')
  let color = good
  if (!active || props.errorLogsDisabled) {
    health = active ? t('No data') : t('Standby')
    color = 'text-muted-foreground'
  }
  if (alerts.length) {
    health = t('Warning')
    color = warning
  }
  const tasks = runtime?.tasks
  const queued = (tasks?.QUEUED ?? 0) + (tasks?.NOT_START ?? 0)
  const running = (tasks?.IN_PROGRESS ?? 0) + (tasks?.SUBMITTED ?? 0)
  return (
    <>
      <section className='bg-card rounded-2xl border p-3 sm:p-4'>
        <div className='text-muted-foreground mb-3 flex flex-wrap items-center gap-2 text-xs'>
          <span className={cn('size-2 rounded-full bg-current', color)} />
          {health}
          <span>
            · {t('Updated')}{' '}
            {dayjs.unix(ops.realtime_end).format('YYYY-MM-DD HH:mm:ss')}
          </span>
          {alerts.length > 0 && (
            <span
              role='alert'
              className={cn('flex items-center gap-1', warning)}
            >
              <AlertTriangle className='size-3.5' />
              {alerts.join(' · ')}
            </span>
          )}
          {ops.sample_count < summary.consume_count && (
            <span>
              {t(
                'Timing and switches use the latest {{count}} successful logs.',
                { count: number(ops.sample_count) }
              )}
            </span>
          )}
          {props.data.error_logs_truncated && (
            <span>
              {t('Distribution estimated from the most recent error logs')}
            </span>
          )}
        </div>
        <div className='grid gap-3 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]'>
          <div className='bg-muted/50 flex min-w-0 flex-col items-center justify-center gap-4 rounded-xl p-4 sm:flex-row'>
            <div className='flex shrink-0 flex-col items-center gap-2 sm:border-r sm:pr-4'>
              <div
                className={cn(
                  'grid size-24 place-items-center rounded-full border-[7px] border-current text-center text-sm font-bold',
                  color
                )}
              >
                {health}
              </div>
              <span className='text-muted-foreground text-xs'>
                {t('Health')}
              </span>
            </div>
            <div className='w-full min-w-0 space-y-4 text-xs tabular-nums'>
              <div className='flex flex-wrap items-center justify-between gap-1'>
                <b>{t('Realtime')}</b>
                <div
                  role='group'
                  aria-label={t('Realtime window')}
                  className='flex gap-1'
                >
                  {[1, 5, 15, 30, 60].map((min) => (
                    <Button
                      key={min}
                      type='button'
                      className='h-6 px-1.5 text-[11px]'
                      size='sm'
                      variant={realtime.minutes === min ? 'default' : 'outline'}
                      aria-pressed={realtime.minutes === min}
                      onClick={() => props.onWindowChange(min)}
                    >
                      {min === 60 ? '1h' : `${min}m`}
                    </Button>
                  ))}
                </div>
              </div>
              <div className='grid grid-cols-[auto_1fr_1fr] items-baseline gap-x-2 gap-y-2 text-right'>
                <span />
                <b className='text-blue-500'>QPS</b>
                <b className='text-emerald-500'>TPS</b>
                <span className='text-left'>{t('Current')}</span>
                <b className='text-xl'>{number(current?.qps ?? 0)}</b>
                <b className='text-xl'>{number(current?.tps ?? 0)}</b>
                <span className='text-left'>{t('Peak')}</span>
                <span>{number(Math.max(0, ...live.map((p) => p.qps)))}</span>
                <span>{number(Math.max(0, ...live.map((p) => p.tps)))}</span>
                <span className='text-left'>{t('Average')}</span>
                <span>{number(active / (realtime.minutes * 60))}</span>
                <span>{number(realtime.tpm / 60)}</span>
              </div>
              <MonitoringChart mode='live' series={live} />
              <div className='text-muted-foreground flex flex-wrap justify-between gap-2'>
                <span>
                  {t('Active users')} {number(realtime.active_users)}
                </span>
                <span>RPM {number(realtime.rpm)}</span>
                <span>TPM {number(realtime.tpm)}</span>
              </div>
            </div>
          </div>
          <div className='grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3'>
            <Metric
              title={t('Requests')}
              target={target}
              value={number(requests)}
            >
              <p>
                {t('Total tokens')} {number(summary.tokens)}
              </p>
              <p>
                {t('Average')} QPS {number(requests / span)} · TPS{' '}
                {number(summary.tokens / span)}
              </p>
            </Metric>
            <Metric
              title={t('SLA excluding local 4xx')}
              target={target}
              value={
                sla == null ? (
                  '—'
                ) : (
                  <span className={sla < rules.sla ? warning : good}>
                    {sla.toFixed(3)}%
                  </span>
                )
              }
            >
              {sla != null && <Progress value={sla} className='my-2 h-1.5' />}
              <p>
                {t('Errors')}{' '}
                {complete
                  ? number(summary.error_count - ops.client_errors)
                  : '—'}
              </p>
            </Metric>
            <Metric
              title={t('Request errors')}
              target={errors}
              value={rate(summary.error_count)}
              warn={summary.error_count > 0}
            >
              <p>
                {t('Errors')}{' '}
                {props.errorLogsDisabled ? '—' : number(summary.error_count)}
              </p>
              <p>
                {t('Local 4xx')} {complete ? number(ops.client_errors) : '—'}
              </p>
            </Metric>
            <Percentiles
              title={t('Request duration')}
              stats={ops.duration}
              target={target}
            />
            <Percentiles
              title='TTFT'
              stats={ops.ttft}
              target={target}
              warn={alerts.includes('TTFT')}
            />
            <Metric
              title={t('Upstream errors')}
              target={errors}
              value={complete ? rate(ops.upstream_errors) : '—'}
              warn={ops.upstream_errors > 0}
            >
              <p>5xx (≠ 529) {complete ? number(ops.upstream_errors) : '—'}</p>
              <p>429 / 529 · {complete ? number(ops.upstream_limited) : '—'}</p>
            </Metric>
            <Percentiles
              title={t('Output TPS')}
              stats={ops.output_tps}
              target={target}
              speed
            />
          </div>
        </div>
        {runtime && (
          <div className='mt-4 grid grid-cols-2 gap-2 border-t pt-4 md:grid-cols-3 xl:grid-cols-6'>
            {[
              { label: 'CPU', value: runtime.cpu, limit: rules.cpu },
              {
                label: t('Memory'),
                value: runtime.memory,
                limit: rules.memory,
              },
            ].map((item) => (
              <div className={tile} key={item.label}>
                <p className='text-muted-foreground'>{item.label}</p>
                <p
                  className={cn(
                    'my-1 text-base font-semibold',
                    item.value >= item.limit ? warning : good
                  )}
                >
                  {number(item.value)}%
                </p>
                {t('Warning')} ≥ {number(item.limit)}%
              </div>
            ))}
            <Pool label={t('Database')} pool={runtime.database} />
            <Pool label='Redis' pool={runtime.redis} />
            <div className={tile}>
              <p className='text-muted-foreground'>{t('Goroutines')}</p>
              <p className='my-1 text-base font-semibold'>
                {number(runtime.goroutines)}
              </p>
              {t('Disk')} {number(runtime.disk)}%
            </div>
            <div className={tile}>
              <div className='text-muted-foreground flex items-center justify-between'>
                {t('Background tasks')}
                <Button
                  variant='ghost'
                  size='icon-sm'
                  className='-my-1 h-6'
                  aria-label={t('Task logs')}
                  render={
                    <Link
                      to='/usage-logs/$section'
                      params={{ section: 'task' }}
                    />
                  }
                >
                  <ScrollText className='size-3.5' />
                </Button>
              </div>
              <p className='my-1 text-base font-semibold'>
                {tasks ? number(running + queued) : '—'}
              </p>
              {t('Running')} {tasks ? number(running) : '—'}
            </div>
          </div>
        )}
      </section>
      <div className='grid gap-3 md:grid-cols-2 xl:grid-cols-4'>
        <section className='bg-card rounded-xl border p-4'>
          <h3 className='mb-4 flex items-center gap-2 text-sm font-semibold'>
            <Layers className='size-4 text-blue-500' />
            {t('Concurrency')} / {t('Queued')}
          </h3>
          {[
            [t('Active relay connections'), runtime?.active],
            [t('Running'), tasks ? running : undefined],
            [t('Queued'), tasks ? queued : undefined],
          ].map(([label, count]) => (
            <div
              key={label}
              className='flex justify-between border-b py-3 text-xs last:border-0'
            >
              <span>{label}</span>
              <b>{typeof count === 'number' ? number(count) : '—'}</b>
            </div>
          ))}
        </section>
        <section className='bg-card min-w-0 rounded-xl border p-4'>
          <h3 className='mb-4 flex items-center gap-2 text-sm font-semibold'>
            <ArrowLeftRight className='size-4 text-teal-500' />
            {t('Average channel switches')}
          </h3>
          <MonitoringChart mode='switches' series={series} />
        </section>
        <section className='bg-card min-w-0 rounded-xl border p-4 md:col-span-2'>
          <div className='mb-4 flex flex-wrap items-center gap-2 text-xs'>
            <Activity className='size-4 text-blue-500' />
            <h3 className='mr-auto text-sm font-semibold'>
              {t('Throughput trend')}
            </h3>
            <span className='text-blue-500'>● QPS</span>
            <span className='text-emerald-500'>● TPS</span>
            <LogsDrilldownLink {...target} />
            <Button
              aria-label={t('Download')}
              variant='ghost'
              size='icon-sm'
              onClick={() =>
                downloadCsv(`throughput-${start}-${end}.csv`, [
                  ['UTC', 'QPS', 'TPS', t('Average channel switches')],
                  ...series.map((point) => [
                    new Date(point.ts * 1000).toISOString(),
                    point.qps,
                    point.tps,
                    point.switches,
                  ]),
                ])
              }
            >
              <Download />
            </Button>
          </div>
          <MonitoringChart mode='throughput' series={series} />
        </section>
      </div>
    </>
  )
}
