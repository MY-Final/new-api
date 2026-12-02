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
import type { ColumnDef } from '@tanstack/react-table'
import { useTranslation } from 'react-i18next'

import { MaskedValueDisplay } from '@/components/masked-value-display'
import { StatusBadge } from '@/components/status-badge'
import { TableId } from '@/components/table-id'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatQuota, formatTimestampToDate } from '@/lib/format'

import { REDEMPTION_FILTER_EXPIRED, REDEMPTION_STATUSES } from '../constants'
import { isRedemptionExpired, isTimestampExpired } from '../lib'
import type { Redemption } from '../types'
import { DataTableRowActions } from './data-table-row-actions'

export function useRedemptionsColumns(): ColumnDef<Redemption>[] {
  const { t } = useTranslation()
  return [
    {
      id: 'select',
      header: ({ table }) => (
        <Checkbox
          checked={table.getIsAllPageRowsSelected()}
          indeterminate={table.getIsSomePageRowsSelected()}
          onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
          aria-label={t('Select all')}
          className='translate-y-[2px]'
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
          aria-label={t('Select row')}
          className='translate-y-[2px]'
        />
      ),
      enableSorting: false,
      enableHiding: false,
      size: 40,
    },
    {
      accessorKey: 'id',
      header: t('ID'),
      meta: { mobileHidden: true },
      cell: ({ row }) => {
        return (
          <TableId value={row.getValue('id') as number} className='w-[60px]' />
        )
      },
      size: 80,
    },
    {
      accessorKey: 'name',
      header: t('Name'),
      meta: { mobileTitle: true },
      cell: ({ row }) => (
        <span className='font-medium'>{row.getValue('name')}</span>
      ),
      size: 180,
    },
    {
      accessorKey: 'type',
      header: t('Type'),
      cell: ({ row }) => (
        <StatusBadge
          label={
            row.original.type === 'paid' ? t('Paid code') : t('Reward code')
          }
          variant={row.original.type === 'paid' ? 'success' : 'neutral'}
          copyable={false}
          className='-ml-1.5'
        />
      ),
      size: 130,
    },
    {
      accessorKey: 'status',
      header: t('Status'),
      meta: { mobileBadge: true },
      cell: ({ row }) => {
        const redemption = row.original
        const statusValue = row.getValue('status') as number

        // Check if expired
        if (isRedemptionExpired(redemption.expired_time, statusValue)) {
          return (
            <StatusBadge
              label={t('Expired')}
              variant='warning'
              copyable={false}
              className='-ml-1.5'
            />
          )
        }

        const statusConfig = REDEMPTION_STATUSES[statusValue]

        if (!statusConfig) {
          return null
        }

        return (
          <StatusBadge
            label={t(statusConfig.labelKey)}
            variant={statusConfig.variant}
            copyable={false}
            className='-ml-1.5'
          />
        )
      },
      filterFn: (row, id, value) => {
        const redemption = row.original
        const statusValue = row.getValue(id) as number

        // Check if expired status is being filtered
        if (value.includes(REDEMPTION_FILTER_EXPIRED)) {
          if (isRedemptionExpired(redemption.expired_time, statusValue)) {
            return true
          }
        }

        // Check regular status
        return value.includes(String(statusValue))
      },
      size: 120,
    },
    {
      id: 'code',
      accessorKey: 'key',
      header: t('Redemption Code'),
      cell: function CodeCell({ row }) {
        const redemption = row.original
        const key = redemption.key
        const maskedKey = `${key.slice(0, 8)}${'*'.repeat(16)}${key.slice(-8)}`

        return (
          <MaskedValueDisplay
            label={t('Full Code')}
            fullValue={key}
            maskedValue={maskedKey}
            copyTooltip={t('Copy code')}
            copyAriaLabel={t('Copy redemption code')}
          />
        )
      },
      enableSorting: false,
      size: 320,
    },
    {
      accessorKey: 'quota',
      header: t('Quota'),
      cell: ({ row }) => {
        const redemption = row.original
        const paidQuota =
          redemption.paid_quota ??
          (redemption.type === 'paid' ? redemption.quota : 0)
        const bonusQuota =
          redemption.bonus_quota ??
          (redemption.type === 'paid' ? 0 : redemption.quota)
        const totalSource = Math.max(0, paidQuota) + Math.max(0, bonusQuota)
        const paidPct =
          totalSource > 0 ? (Math.max(0, paidQuota) / totalSource) * 100 : 0
        const bonusPct =
          totalSource > 0 ? (Math.max(0, bonusQuota) / totalSource) * 100 : 0
        const formatCompactQuota = (val: number) =>
          formatQuotaWithCurrency(val, { showSymbol: false })

        return (
          <div className='flex w-full max-w-[200px] flex-col gap-1 pr-3 tabular-nums'>
            <StatusBadge
              label={formatQuota(redemption.quota)}
              variant='neutral'
              copyable={false}
              className='-ml-1.5'
            />
            {totalSource > 0 && (
              <div className='bg-muted flex h-1 w-full overflow-hidden rounded-full'>
                {paidPct > 0 && (
                  <div
                    className='h-full bg-emerald-500'
                    style={{ width: `${paidPct}%` }}
                  />
                )}
                {bonusPct > 0 && (
                  <div
                    className='h-full bg-amber-400'
                    style={{ width: `${bonusPct}%` }}
                  />
                )}
              </div>
            )}
            <div className='text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] leading-tight'>
              <span className='inline-flex items-center gap-1 whitespace-nowrap'>
                <span className='h-1.5 w-1.5 rounded-full bg-emerald-500' />
                <span>{t('Paid')}</span>
                <span className='text-foreground'>
                  {formatCompactQuota(paidQuota)}
                </span>
              </span>
              <span className='inline-flex items-center gap-1 whitespace-nowrap'>
                <span className='h-1.5 w-1.5 rounded-full bg-amber-400' />
                <span>{t('Bonus')}</span>
                <span className='text-foreground'>
                  {formatCompactQuota(bonusQuota)}
                </span>
              </span>
            </div>
          </div>
        )
      },
      size: 230,
    },
    {
      accessorKey: 'created_time',
      header: t('Created'),
      meta: { mobileHidden: true },
      cell: ({ row }) => {
        return (
          <div className='min-w-[160px] font-mono text-sm'>
            {formatTimestampToDate(row.getValue('created_time'))}
          </div>
        )
      },
      size: 180,
    },
    {
      accessorKey: 'expired_time',
      header: t('Expires'),
      meta: { mobileHidden: true },
      cell: ({ row }) => {
        const expiredTime = row.getValue('expired_time') as number
        if (expiredTime === 0) {
          return (
            <StatusBadge
              label={t('Never')}
              variant='neutral'
              copyable={false}
              className='-ml-1.5'
            />
          )
        }
        const isExpired = isTimestampExpired(expiredTime)
        return (
          <div
            className={`min-w-[160px] font-mono text-sm ${isExpired ? 'text-destructive' : ''}`}
          >
            {formatTimestampToDate(expiredTime)}
          </div>
        )
      },
      size: 180,
    },
    {
      accessorKey: 'used_user_id',
      header: t('Redeemed By'),
      meta: { mobileHidden: true },
      cell: ({ row }) => {
        const userId = row.getValue('used_user_id') as number
        const redemption = row.original

        if (userId === 0) {
          return <span className='text-muted-foreground text-sm'>-</span>
        }

        const displayName = redemption.used_username?.trim()
          ? redemption.used_username
          : t('User {{id}}', { id: userId })

        return (
          <Tooltip>
            <TooltipTrigger
              render={
                <StatusBadge
                  label={displayName}
                  variant='neutral'
                  copyable={false}
                  className='cursor-help'
                />
              }
            />
            <TooltipContent>
              <div className='space-y-1 text-xs'>
                <div>
                  {t('User ID:')} {userId}
                </div>
                {redemption.redeemed_time > 0 && (
                  <div>
                    {t('Redeemed:')}{' '}
                    {formatTimestampToDate(redemption.redeemed_time)}
                  </div>
                )}
              </div>
            </TooltipContent>
          </Tooltip>
        )
      },
      size: 140,
    },
    {
      id: 'actions',
      header: () => t('Actions'),
      cell: ({ row }) => <DataTableRowActions row={row} />,
      meta: { pinned: 'right' as const },
    },
  ]
}
