import { useQuery } from '@tanstack/react-query'
import {
  ChartNoAxesCombined,
  CircleDollarSign,
  PieChart,
  RefreshCw,
  Wallet,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StaticDataTable } from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatLogQuota, formatNumber, formatPercent } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { dateToUnixTimestamp, getRollingDateRange } from '@/lib/time'
import { useAuthStore } from '@/stores/auth-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { detectQuickRangeDays } from '../lib/filters'
import { DateRangePresets } from './date-range-presets'
import { StatCard } from './ui/stat-card'

type ProfitRow = {
  id: number
  name: string
  count: number
  covered: number
  quota: number
  covered_quota: number
  bonus: number
  subscription: number
  cost: number
  profit: number
  input: number
  read: number
}

export default function ChannelProfit() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const userID = useAuthStore((s) => s.auth.user?.id)
  useSystemConfigStore((s) => s.config.currency)
  const [range, setRange] = useState(() => getRollingDateRange(0))
  const [source, setSource] = useState('all')
  const [search, setSearch] = useState('')
  const [losses, setLosses] = useState(false)
  const start = dateToUnixTimestamp(range.start)
  const end = dateToUnixTimestamp(range.end)
  const query = useQuery({
    queryKey: ['dashboard', 'channel-profit', userID, start, end, source],
    queryFn: async ({ signal }) => {
      const response = await api.get<{ success: boolean; data: ProfitRow[] }>(
        '/api/data/channel-profit',
        {
          params: {
            start_timestamp: start,
            end_timestamp: end,
            billing_source: source === 'all' ? undefined : source,
          },
          signal,
        }
      )
      return requireServerSuccess(response.data).data
    },
    staleTime: 60000,
    retry: false,
  })
  const filter = search.trim().toLowerCase()
  const rows = (query.data ?? []).filter(
    (row) =>
      (!losses || row.profit < 0) &&
      `${row.name} #${row.id}`.toLowerCase().includes(filter)
  )
  if (losses) rows.reverse()
  const total = rows.reduce(
    (sum, row) => {
      sum.count += row.count
      sum.covered += row.covered
      sum.revenue += row.covered_quota - row.bonus
      sum.subscription += row.subscription
      sum.cost += row.cost
      sum.profit += row.profit
      return sum
    },
    { count: 0, covered: 0, revenue: 0, subscription: 0, cost: 0, profit: 0 }
  )
  const percent = (part: number, base: number) =>
    base > 0 ? formatPercent((100 * part) / base, locale) : '—'
  const amount = (
    value: number,
    row: Pick<ProfitRow, 'covered' | 'cost'> = total
  ) => (row.covered || row.cost ? formatLogQuota(value) : '—')
  const cards = [
    {
      title: t('Estimated gross profit'),
      icon: ChartNoAxesCombined,
      value: amount(total.profit),
      description: `${t('Gross margin')} ${percent(total.profit, total.revenue)}`,
    },
    {
      title: t('Net usage'),
      icon: Wallet,
      value: amount(total.revenue),
      description: `${t('Subscription')} ${amount(total.subscription)}`,
    },
    {
      title: t('Upstream cost'),
      icon: CircleDollarSign,
      value: amount(total.cost),
      description: `${t('Channel')} · ${formatNumber(rows.length, locale)}`,
    },
    {
      title: t('Cost coverage'),
      icon: PieChart,
      value: percent(total.covered, total.count),
      description: `${formatNumber(total.covered, locale)} / ${formatNumber(total.count, locale)}`,
    },
  ]
  return (
    <section className='flex min-w-0 flex-col gap-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='text-lg font-semibold'>{t('Channel profit ranking')}</h2>
        <div className='flex flex-wrap items-center gap-2'>
          <Tabs value={source} onValueChange={setSource}>
            <TabsList aria-label={t('Billing Source')}>
              <TabsTrigger value='all'>{t('All')}</TabsTrigger>
              <TabsTrigger value='wallet'>{t('Wallet')}</TabsTrigger>
              <TabsTrigger value='subscription'>
                {t('Subscription')}
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <DateRangePresets
            range={range}
            onChange={setRange}
            variant='segmented'
          />
          <Button
            size='icon-sm'
            variant='outline'
            disabled={query.isFetching}
            aria-label={t('Refresh')}
            onClick={() => {
              const next = getRollingDateRange(
                detectQuickRangeDays(range.start, range.end) ?? 0
              )
              if (dateToUnixTimestamp(next.end) === end) void query.refetch()
              else setRange(next)
            }}
          >
            <RefreshCw
              className={query.isFetching ? 'animate-spin' : undefined}
            />
          </Button>
        </div>
      </div>
      {query.isPending && <Skeleton className='h-56 w-full' />}
      {query.isError && <ErrorState onRetry={() => void query.refetch()} />}
      {query.isSuccess && (
        <>
          <div className='grid gap-3 sm:grid-cols-2 xl:grid-cols-4'>
            {cards.map((card) => (
              <div key={card.title} className='bg-card rounded-xl border p-4'>
                <StatCard {...card} compact />
              </div>
            ))}
          </div>
          <p className='text-muted-foreground text-xs'>
            {t(
              'Profit uses records with known costs. Net usage excludes refunds and recorded bonuses. Subscriptions use consumed quota.'
            )}
          </p>
          <div className='flex flex-wrap items-center gap-2'>
            <Input
              className='w-full sm:w-64'
              placeholder={t('Channel name or ID')}
              aria-label={t('Channel name or ID')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button
              variant={losses ? 'secondary' : 'outline'}
              size='sm'
              aria-pressed={losses}
              onClick={() => setLosses(!losses)}
            >
              {t('Losses only')}
            </Button>
          </div>
          <StaticDataTable<ProfitRow>
            data={rows}
            getRowKey={(row) => row.id}
            emptyContent={t('No records found. Try adjusting your filters.')}
            tableClassName='tabular-nums'
            columns={[
              {
                id: 'rank',
                header: '#',
                cell: (row, index) =>
                  row.covered || row.cost ? index + 1 : '—',
              },
              {
                id: 'channel',
                header: t('Channel'),
                cell: (row) => (
                  <>
                    {row.name}{' '}
                    <span className='text-muted-foreground'>#{row.id}</span>
                  </>
                ),
              },
              {
                id: 'profit',
                header: t('Estimated gross profit'),
                cell: (row) => amount(row.profit, row),
                cellClassName: (row) => {
                  if (row.profit < 0) return 'text-destructive font-semibold'
                  if (row.profit > 0) return 'text-success font-semibold'
                },
              },
              {
                id: 'margin',
                header: t('Gross margin'),
                cell: (row) =>
                  percent(row.profit, row.covered_quota - row.bonus),
              },
              {
                id: 'net',
                header: t('Net usage'),
                cell: (row) => amount(row.covered_quota - row.bonus, row),
              },
              {
                id: 'cost',
                header: t('Upstream cost'),
                cell: (row) => amount(row.cost, row),
              },
              {
                id: 'coverage',
                header: t('Cost coverage'),
                cell: (row) => percent(row.covered, row.count),
                cellClassName: (row) =>
                  row.covered < row.count ? 'text-warning' : undefined,
              },
              {
                id: 'quota',
                header: t('Total Usage'),
                cell: (row) => formatLogQuota(row.quota),
              },
              {
                id: 'requests',
                header: t('Requests'),
                cell: (row) => formatNumber(row.count, locale),
              },
              {
                id: 'cache',
                header: t('Cache Hit Rate'),
                cell: (row) => percent(row.read, row.input),
              },
            ]}
          />
        </>
      )}
    </section>
  )
}
