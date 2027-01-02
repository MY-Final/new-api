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
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, Hash, Hourglass, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  DataTableServerPagination,
  StaticDataTable,
} from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { StatCard } from '@/features/dashboard/components/ui/stat-card'
import { useDebounce } from '@/hooks/use-debounce'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatCompactTokens, formatNumber, formatQuota } from '@/lib/format'
import {
  createServerError,
  requireServerSuccess,
} from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

type UserUsage = {
  user_id: number
  username: string
  count: number
  tokens?: number
  rejected_count: number
  last_rejected_at: number
  limit?: number
  remaining?: number
  token_limit?: number
  tokens_remaining?: number
  locked?: boolean
  paid_recharge_quota?: number
  tier_min_recharge_quota?: number
  has_active_subscription?: boolean
  subscriber_applied?: boolean
}
type Usage = {
  day: string
  today: string
  enabled: boolean
  group: string
  daily_limit: number
  user_limit: number
  daily_token_limit?: number
  user_token_limit?: number
  has_tier_rules?: boolean
  used: number
  tokens_used?: number
  items: UserUsage[]
  total: number
}

export function FreeGroupUsage(props: {
  refetchInterval?: number | false
  showRefresh?: boolean
}) {
  const { showRefresh = true } = props
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [day, setDay] = useState('')
  const [username, setUsername] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const search = useDebounce(username.trim(), 300)
  const query = useQuery({
    queryKey: ['free-group', 'users', day, search, page, pageSize],
    queryFn: async () => {
      const response = await api.get<{
        success: boolean
        message?: string
        data?: Usage
      }>('/api/free_group/users', {
        params: {
          day: day || undefined,
          username: search || undefined,
          p: page,
          page_size: pageSize,
        },
      })
      const payload = requireServerSuccess(response.data)
      if (!payload.data) {
        throw createServerError(payload, t('Failed to load statistics'))
      }
      return payload.data
    },
    refetchInterval: props.refetchInterval,
  })
  const usage = query.data
  const isToday = usage?.day === usage?.today
  const tokenOnly = Boolean(
    usage && usage.daily_limit === 0 && (usage.daily_token_limit ?? 0) > 0
  )
  const number = (value: number) => formatNumber(value, locale)

  const resolveRowAllowance = (row: UserUsage) => {
    const hasRowEntitlement =
      row.locked !== undefined ||
      row.limit !== undefined ||
      row.token_limit !== undefined ||
      row.paid_recharge_quota !== undefined ||
      row.tier_min_recharge_quota !== undefined
    const callLimit = hasRowEntitlement
      ? (row.limit ?? 0)
      : (usage?.user_limit ?? 0)
    const tokenLimit = hasRowEntitlement
      ? (row.token_limit ?? 0)
      : (usage?.user_token_limit ?? 0)
    const remainingCalls =
      row.remaining ?? Math.max(callLimit - row.count, 0)
    const remainingTokens =
      row.tokens_remaining ?? Math.max(tokenLimit - (row.tokens ?? 0), 0)
    return { callLimit, tokenLimit, remainingCalls, remainingTokens }
  }

  const renderTierCell = (row: UserUsage) => {
    const paidHint =
      row.paid_recharge_quota !== undefined ? (
        <div className='text-muted-foreground mt-0.5 text-[11px] tabular-nums'>
          {t('Paid')}: {formatQuota(row.paid_recharge_quota)}
        </div>
      ) : null

    if (row.locked) {
      return (
        <div>
          <Badge
            variant='outline'
            className='border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
          >
            {t('Locked')}
          </Badge>
          {paidHint}
        </div>
      )
    }
    if (row.subscriber_applied) {
      return (
        <div>
          <Badge
            variant='outline'
            className='border-primary/30 bg-primary/10 text-primary'
          >
            {t('Subscriber bonus')}
          </Badge>
          {paidHint}
        </div>
      )
    }
    if (row.tier_min_recharge_quota !== undefined) {
      return (
        <div>
          <Badge variant='secondary'>
            {row.tier_min_recharge_quota === 0
              ? t('No recharge required')
              : t('Paid ≥ {{amount}}', {
                  amount: formatQuota(row.tier_min_recharge_quota),
                })}
          </Badge>
          {paidHint}
        </div>
      )
    }
    return <Badge variant='outline'>{t('Default')}</Badge>
  }

  const renderRemainingCell = (row: UserUsage) => {
    if (row.locked) {
      return (
        <span className='font-medium text-amber-600 dark:text-amber-400'>
          {t('Locked')}
        </span>
      )
    }
    const { callLimit, tokenLimit, remainingCalls, remainingTokens } =
      resolveRowAllowance(row)
    if (tokenOnly) {
      if (tokenLimit <= 0) {
        return <span className='text-muted-foreground'>{t('Unlimited')}</span>
      }
      return (
        <span
          className={cn(
            'font-medium tabular-nums',
            remainingTokens === 0 && 'text-destructive'
          )}
        >
          {formatCompactTokens(remainingTokens, locale)}
        </span>
      )
    }
    if (callLimit > 0 && tokenLimit > 0) {
      return (
        <span
          className={cn(
            'font-medium tabular-nums',
            (remainingCalls === 0 || remainingTokens === 0) &&
              'text-destructive'
          )}
        >
          {number(remainingCalls)} ·{' '}
          {formatCompactTokens(remainingTokens, locale)}
        </span>
      )
    }
    if (callLimit > 0) {
      return (
        <span
          className={cn(
            'font-medium tabular-nums',
            remainingCalls === 0 && 'text-destructive'
          )}
        >
          {number(remainingCalls)}
        </span>
      )
    }
    if (tokenLimit > 0) {
      return (
        <span
          className={cn(
            'font-medium tabular-nums',
            remainingTokens === 0 && 'text-destructive'
          )}
        >
          {formatCompactTokens(remainingTokens, locale)}
        </span>
      )
    }
    return <span className='text-muted-foreground'>{t('Unlimited')}</span>
  }

  const renderLimitCell = (row: UserUsage) => {
    if (row.locked) {
      return '0'
    }
    const { callLimit, tokenLimit } = resolveRowAllowance(row)
    if (tokenOnly) {
      return tokenLimit > 0
        ? formatCompactTokens(tokenLimit, locale)
        : t('Unlimited')
    }
    if (callLimit > 0 && tokenLimit > 0) {
      return `${number(callLimit)} · ${formatCompactTokens(tokenLimit, locale)}`
    }
    if (callLimit > 0) {
      return number(callLimit)
    }
    if (tokenLimit > 0) {
      return formatCompactTokens(tokenLimit, locale)
    }
    return t('Unlimited')
  }

  const columns = [
    {
      id: 'user_id',
      header: t('User ID'),
      cell: (row: UserUsage) => row.user_id,
    },
    {
      id: 'username',
      header: t('Username'),
      cell: (row: UserUsage) => row.username || `#${row.user_id}`,
    },
    ...(isToday && usage?.enabled && usage.has_tier_rules
      ? [
          {
            id: 'tier',
            header: t('Current tier'),
            cell: renderTierCell,
          },
        ]
      : []),
    {
      id: 'count',
      header: t('Calls used'),
      cell: (row: UserUsage) => number(row.count),
    },
    ...(usage?.daily_token_limit || usage?.tokens_used
      ? [
          {
            id: 'tokens',
            header: t('Tokens used'),
            cell: (row: UserUsage) =>
              formatCompactTokens(row.tokens ?? 0, locale),
          },
        ]
      : []),
    ...(isToday && usage?.enabled
      ? [
          {
            id: 'remaining',
            header: t('Remaining today'),
            cell: renderRemainingCell,
          },
          {
            id: 'limit',
            header: t('Daily limit per user'),
            cell: renderLimitCell,
          },
        ]
      : []),
    {
      id: 'rejected_count',
      header: t('Limit rejections'),
      cell: (row: UserUsage) => number(row.rejected_count),
    },
    {
      id: 'last_rejected_at',
      header: t('Last limit rejection'),
      cell: (row: UserUsage) =>
        row.last_rejected_at
          ? new Intl.DateTimeFormat(locale, {
              dateStyle: 'short',
              timeStyle: 'medium',
              timeZone: 'Asia/Shanghai',
            }).format(row.last_rejected_at * 1000)
          : '—',
    },
  ]

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center gap-3'>
        <Input
          type='date'
          aria-label={t('Date')}
          value={day || usage?.day || ''}
          max={usage?.today}
          className='w-auto'
          onChange={(event) => {
            if (event.target.value) {
              setDay(event.target.value)
              setPage(1)
            }
          }}
        />
        <Input
          aria-label={t('Username')}
          placeholder={t('Search username')}
          value={username}
          onChange={(event) => {
            setUsername(event.target.value)
            setPage(1)
          }}
          className='w-full sm:w-64'
        />
        {showRefresh && (
          <Button
            type='button'
            variant='outline'
            size='sm'
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw
              className={cn('mr-1.5 size-3.5', query.isFetching && 'animate-spin')}
            />
            {t('Refresh')}
          </Button>
        )}
      </div>
      <p className='text-muted-foreground text-sm'>
        {t(
          'Free group usage resets at midnight UTC+8. Counts include reserved calls that may later fail.'
        )}
      </p>
      {query.isPending && <Skeleton className='h-48 w-full' />}
      {query.isError && <ErrorState onRetry={() => void query.refetch()} />}
      {!query.isPending && !query.isError && usage && (
        <>
          {isToday && usage.enabled && (
            <p className='text-sm'>
              {t('Free group')}: {usage.group}
            </p>
          )}
          <div className='grid gap-3 sm:grid-cols-3'>
            {isToday &&
            usage.enabled &&
            usage.daily_limit === 0 &&
            (usage.daily_token_limit ?? 0) > 0 ? (
              <>
                <div className='bg-card rounded-xl border p-4'>
                  <StatCard
                    title={t('Tokens used')}
                    value={formatCompactTokens(usage.tokens_used ?? 0, locale)}
                    description=''
                    icon={Hash}
                    compact
                  />
                </div>
                <div className='bg-card rounded-xl border p-4'>
                  <StatCard
                    title={t('Daily site token limit')}
                    value={formatCompactTokens(
                      usage.daily_token_limit ?? 0,
                      locale
                    )}
                    description=''
                    icon={CalendarDays}
                    compact
                  />
                </div>
                <div className='bg-card rounded-xl border p-4'>
                  <StatCard
                    title={t('Remaining today')}
                    value={formatCompactTokens(
                      Math.max(
                        (usage.daily_token_limit ?? 0) -
                          (usage.tokens_used ?? 0),
                        0
                      ),
                      locale
                    )}
                    description=''
                    icon={Hourglass}
                    compact
                  />
                </div>
              </>
            ) : (
              <>
                <div className='bg-card rounded-xl border p-4'>
                  <StatCard
                    title={t('Calls used')}
                    value={number(usage.used)}
                    description=''
                    icon={Hash}
                    compact
                  />
                </div>
                {isToday && usage.enabled && (
                  <>
                    <div className='bg-card rounded-xl border p-4'>
                      <StatCard
                        title={t('Daily limit')}
                        value={number(usage.daily_limit)}
                        description=''
                        icon={CalendarDays}
                        compact
                      />
                    </div>
                    <div className='bg-card rounded-xl border p-4'>
                      <StatCard
                        title={t('Remaining today')}
                        value={number(
                          Math.max(usage.daily_limit - usage.used, 0)
                        )}
                        description=''
                        icon={Hourglass}
                        compact
                      />
                    </div>
                    {(usage.daily_token_limit ?? 0) > 0 && (
                      <div className='bg-card rounded-xl border p-4'>
                        <StatCard
                          title={t('Tokens used')}
                          value={`${formatCompactTokens(usage.tokens_used ?? 0, locale)} / ${formatCompactTokens(usage.daily_token_limit ?? 0, locale)}`}
                          description=''
                          icon={Hash}
                          compact
                        />
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Historical counts are not separated by free group when settings change.'
            )}
          </p>
          <StaticDataTable
            columns={columns}
            data={usage.items}
            getRowKey={(row) => row.user_id}
            emptyContent={t('No records found. Try adjusting your filters.')}
          />
          <DataTableServerPagination
            page={page}
            pageSize={pageSize}
            total={usage.total}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size)
              setPage(1)
            }}
          />
        </>
      )}
    </div>
  )
}
