/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useQuery } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { DataTableServerPagination } from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { LogsDrilldownLink } from '@/components/logs-drilldown-link'
import { StatusBadge } from '@/components/status-badge'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatNumber, formatLogQuota, formatTimestamp } from '@/lib/format'
import { cn } from '@/lib/utils'

import {
  getUserUsageRequests,
  type UsageStatisticsParams,
  type PersonalUsageRange,
} from '../api'

const SKELETON_ROWS = ['row-1', 'row-2', 'row-3', 'row-4', 'row-5']

interface UsageRequestsTableProps {
  endpoint: string
  params:
    | Omit<UsageStatisticsParams, 'p' | 'page_size' | 'sort_by'>
    | PersonalUsageRange
  queryKey: string
  showChannel?: boolean
  logs?: { start?: Date; end: Date; username?: string }
}

export function UsageRequestsTable(props: UsageRequestsTableProps) {
  const { t } = useTranslation()
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const requestParams = {
    ...props.params,
    p: page,
    page_size: pageSize,
  }
  const requestsQuery = useQuery({
    queryKey: [
      'usage-statistics',
      props.queryKey,
      props.endpoint,
      requestParams,
    ],
    queryFn: async () => {
      const result = await getUserUsageRequests(props.endpoint, requestParams)
      if (!result.success || !result.data) {
        throw new Error(result.message || t('Failed to load request details'))
      }
      return result.data
    },
    placeholderData: (previous) => previous,
  })

  if (requestsQuery.isError) {
    return (
      <ErrorState
        className='min-h-40'
        title={t('Failed to load request details')}
        description={
          requestsQuery.error instanceof Error
            ? requestsQuery.error.message
            : undefined
        }
        onRetry={() => requestsQuery.refetch()}
      />
    )
  }

  const data = requestsQuery.data
  const colSpan = props.showChannel ? 12 : 11
  let tableBody: ReactNode
  if (requestsQuery.isLoading) {
    tableBody = SKELETON_ROWS.map((rowKey) => (
      <TableRow key={rowKey}>
        <TableCell>
          <Skeleton className='h-4 w-32' />
        </TableCell>
        <TableCell className='hidden xl:table-cell'>
          <Skeleton className='h-4 w-28' />
        </TableCell>
        <TableCell>
          <Skeleton className='h-5 w-24 rounded-md' />
        </TableCell>
        {props.showChannel && (
          <TableCell className='hidden lg:table-cell'>
            <Skeleton className='h-4 w-20' />
          </TableCell>
        )}
        <TableCell>
          <Skeleton className='h-5 w-14 rounded-full' />
        </TableCell>
        <TableCell className='hidden lg:table-cell'>
          <Skeleton className='ms-auto h-4 w-14' />
        </TableCell>
        <TableCell className='hidden lg:table-cell'>
          <Skeleton className='ms-auto h-4 w-14' />
        </TableCell>
        <TableCell className='hidden xl:table-cell'>
          <Skeleton className='ms-auto h-4 w-12' />
        </TableCell>
        <TableCell className='hidden xl:table-cell'>
          <Skeleton className='ms-auto h-4 w-12' />
        </TableCell>
        <TableCell className='hidden xl:table-cell'>
          <Skeleton className='ms-auto h-4 w-12' />
        </TableCell>
        <TableCell>
          <Skeleton className='ms-auto h-4 w-16' />
        </TableCell>
        <TableCell>
          <Skeleton className='ms-auto h-4 w-16' />
        </TableCell>
      </TableRow>
    ))
  } else if (data?.items.length) {
    tableBody = data.items.map((item) => (
      <TableRow
        key={`${item.created_at}-${item.request_id}`}
        className='hover:bg-muted/30 transition-colors'
      >
        <TableCell className='text-muted-foreground text-xs whitespace-nowrap tabular-nums'>
          {formatTimestamp(item.created_at)}
        </TableCell>
        <TableCell className='hidden max-w-44 xl:table-cell'>
          {item.request_id ? (
            <div className='flex min-w-0 items-center gap-1'>
              <span
                className='text-muted-foreground truncate font-mono text-xs'
                title={item.request_id}
              >
                {item.request_id}
              </span>
              <CopyButton
                value={item.request_id}
                size='sm'
                className='size-5 shrink-0 p-0 opacity-60 transition-opacity hover:opacity-100'
                iconClassName='size-3'
              />
            </div>
          ) : (
            <span className='text-muted-foreground/60'>-</span>
          )}
        </TableCell>
        <TableCell className='max-w-48'>
          <span
            className='bg-muted/60 text-foreground inline-block max-w-full truncate rounded-md px-2 py-0.5 font-mono text-xs font-medium'
            title={item.model_name}
          >
            {item.model_name || '-'}
          </span>
        </TableCell>
        {props.showChannel && (
          <TableCell
            className='text-muted-foreground hidden max-w-36 truncate text-xs lg:table-cell'
            title={item.channel_name}
          >
            {item.channel_name ||
              (item.channel_id ? `#${item.channel_id}` : '-')}
          </TableCell>
        )}
        <TableCell>
          <StatusBadge
            label={item.success ? t('Success') : t('Failed')}
            variant={item.success ? 'success' : 'danger'}
            size='sm'
            copyable={false}
          />
        </TableCell>
        <TableCell
          className={cn(
            'hidden text-right font-mono text-xs tabular-nums lg:table-cell',
            item.input_tokens === 0 && 'text-muted-foreground/50'
          )}
        >
          {formatNumber(item.input_tokens)}
        </TableCell>
        <TableCell
          className={cn(
            'hidden text-right font-mono text-xs tabular-nums lg:table-cell',
            item.output_tokens === 0 && 'text-muted-foreground/50'
          )}
        >
          {formatNumber(item.output_tokens)}
        </TableCell>
        <TableCell
          className={cn(
            'hidden text-right font-mono text-xs tabular-nums xl:table-cell',
            item.cache_read_tokens === 0 && 'text-muted-foreground/50'
          )}
        >
          {formatNumber(item.cache_read_tokens)}
        </TableCell>
        <TableCell
          className={cn(
            'hidden text-right font-mono text-xs tabular-nums xl:table-cell',
            item.cache_write_tokens === 0 && 'text-muted-foreground/50'
          )}
        >
          {formatNumber(item.cache_write_tokens)}
        </TableCell>
        <TableCell
          className={cn(
            'hidden text-right font-mono text-xs tabular-nums xl:table-cell',
            item.reasoning_tokens === 0 && 'text-muted-foreground/50'
          )}
        >
          {formatNumber(item.reasoning_tokens)}
        </TableCell>
        <TableCell className='text-right font-mono text-xs font-medium tabular-nums'>
          {formatNumber(item.total_tokens)}
        </TableCell>
        <TableCell className='text-foreground text-right font-mono text-xs font-semibold tabular-nums'>
          <div className='inline-flex items-center justify-end gap-1'>
            {formatLogQuota(item.user_cost)}
            {props.logs && item.request_id && (
              <LogsDrilldownLink
                username={props.logs.username}
                start={
                  props.logs.start ?? new Date((item.created_at - 60) * 1000)
                }
                end={
                  props.logs.start
                    ? props.logs.end
                    : new Date((item.created_at + 60) * 1000)
                }
                requestId={item.request_id}
              />
            )}
          </div>
        </TableCell>
      </TableRow>
    ))
  } else {
    tableBody = (
      <TableRow>
        <TableCell colSpan={colSpan} className='h-28 text-center'>
          <div className='text-muted-foreground flex flex-col items-center justify-center gap-1.5 text-sm'>
            <ReceiptText className='size-5 opacity-50' aria-hidden='true' />
            <span>{t('No request records')}</span>
          </div>
        </TableCell>
      </TableRow>
    )
  }

  return (
    <div className='space-y-3'>
      <div className='bg-card overflow-x-auto rounded-xl border shadow-xs'>
        <Table className='min-w-[540px] lg:min-w-[820px] xl:min-w-[1060px]'>
          <TableHeader className='bg-muted/40'>
            <TableRow className='hover:bg-transparent'>
              <TableHead className='text-muted-foreground text-xs font-medium'>
                {t('Time')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-xs font-medium xl:table-cell'>
                {t('Request ID')}
              </TableHead>
              <TableHead className='text-muted-foreground text-xs font-medium'>
                {t('Model')}
              </TableHead>
              {props.showChannel && (
                <TableHead className='text-muted-foreground hidden text-xs font-medium lg:table-cell'>
                  {t('Channel')}
                </TableHead>
              )}
              <TableHead className='text-muted-foreground text-xs font-medium'>
                {t('Status')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium lg:table-cell'>
                {t('Input Tokens')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium lg:table-cell'>
                {t('Output Tokens')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium xl:table-cell'>
                {t('Cache Read')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium xl:table-cell'>
                {t('Cache Write')}
              </TableHead>
              <TableHead className='text-muted-foreground hidden text-right text-xs font-medium xl:table-cell'>
                {t('Reasoning')}
              </TableHead>
              <TableHead className='text-muted-foreground text-right text-xs font-medium'>
                {t('Total Tokens')}
              </TableHead>
              <TableHead className='text-muted-foreground text-right text-xs font-medium'>
                {t('User Cost')}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>{tableBody}</TableBody>
        </Table>
      </div>
      <DataTableServerPagination
        page={page}
        pageSize={pageSize}
        total={data?.total ?? 0}
        onPageChange={setPage}
        onPageSizeChange={(nextPageSize) => {
          setPage(1)
          setPageSize(nextPageSize)
        }}
      />
    </div>
  )
}
