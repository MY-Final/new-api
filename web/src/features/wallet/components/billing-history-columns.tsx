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
import type { TFunction } from 'i18next'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { StatusBadge } from '@/components/status-badge'
import { TableId } from '@/components/table-id'
import { CreditReversalDetails } from '@/features/finance/components/credit-reversal-details'
import { paymentChannels } from '@/features/finance/lib/manual-credit'
import { toIntlLocale } from '@/i18n/languages'
import { formatCurrencyFromUSD } from '@/lib/currency'
import { formatNumber, formatQuotaPrecise } from '@/lib/format'

import {
  formatTimestamp,
  getPaymentMethodName,
  getStatusConfig,
} from '../lib/billing'
import type { BillingRecord } from '../types'

function renderBillingAmount(record: BillingRecord, t: TFunction) {
  if (record.record_type === 'topup') {
    const quota = record.credited_quota || record.credit_quota
    if (quota != null) return <strong>{formatQuotaPrecise(quota)}</strong>
    if (record.payment_provider === 'creem') {
      return <strong>{formatQuotaPrecise(record.amount)}</strong>
    }
    return (
      <strong>
        {formatCurrencyFromUSD(record.amount, { abbreviate: false })}
      </strong>
    )
  }

  const total = record.redemption_quota ?? record.credited_quota ?? 0
  const paid = record.redemption_paid_quota ?? record.paid_quota ?? 0
  const bonus = record.redemption_bonus_quota ?? record.bonus_quota ?? 0
  return (
    <div className='space-y-0.5 wrap-anywhere whitespace-normal tabular-nums'>
      <strong>{formatQuotaPrecise(total)}</strong>
      <div className='text-muted-foreground flex flex-wrap gap-x-3 text-xs'>
        <span>
          {t('Paid credit')} {formatQuotaPrecise(paid)}
        </span>
        <span>
          {t('Promotional credit')} {formatQuotaPrecise(bonus)}
        </span>
      </div>
    </div>
  )
}

export function useBillingHistoryColumns(
  isAdmin: boolean
): ColumnDef<BillingRecord>[] {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)

  return useMemo(() => {
    const sources = {
      manual_credit: t('Manual credit'),
      redemption: t('Redemption code'),
      topup: t('Online top-up'),
    }
    const columns: ColumnDef<BillingRecord>[] = [
      {
        accessorKey: 'record_type',
        header: t('Source'),
        meta: { mobileTitle: true },
        size: 124,
        cell: ({ row }) => {
          const record = row.original
          let method = ''
          if (record.record_type === 'topup' && record.payment_method) {
            method = getPaymentMethodName(record.payment_method, t)
          }
          if (record.record_type === 'manual_credit') {
            const channel = paymentChannels.find(
              (item) => item.value === record.payment_method
            )
            method = channel ? t(channel.label) : ''
          }
          if (record.record_type === 'redemption') {
            method =
              record.redemption_type === 'paid'
                ? t('Paid code')
                : t('Reward code')
          }
          return (
            <div className='wrap-anywhere whitespace-normal'>
              <div className='font-medium'>{sources[record.record_type]}</div>
              {method && (
                <div className='text-muted-foreground text-xs'>{method}</div>
              )}
            </div>
          )
        },
      },
    ]
    if (isAdmin) {
      columns.push({
        accessorKey: 'user_id',
        header: t('User'),
        size: 124,
        cell: ({ row }) => (
          <div className='wrap-anywhere whitespace-normal'>
            {row.original.username && <div>{row.original.username}</div>}
            <TableId value={`#${row.original.user_id}`} className='text-xs' />
          </div>
        ),
      })
    }
    columns.push(
      {
        accessorKey: 'trade_no',
        header: t('Order number or code'),
        size: 210,
        cell: ({ row }) => {
          const record = row.original
          const identifier =
            record.redemption_key || record.trade_no || `#${record.id}`
          return (
            <div className='flex max-w-60 items-center gap-1'>
              <code className='min-w-0 text-xs break-all whitespace-normal'>
                {identifier}
              </code>
              <CopyButton value={identifier} className='size-7' />
            </div>
          )
        },
      },
      {
        id: 'amount',
        header: t('Amount'),
        size: 190,
        cell: ({ row }) => renderBillingAmount(row.original, t),
      },
      {
        id: 'details',
        header: t('Details'),
        size: 220,
        cell: ({ row }) => {
          const record = row.original
          return (
            <div className='max-w-sm space-y-1 wrap-anywhere whitespace-pre-wrap'>
              {record.record_type === 'manual_credit' && (
                <div>
                  <span className='text-muted-foreground'>{t('Reason')} </span>
                  <span className='wrap-anywhere whitespace-pre-wrap'>
                    {record.reason || '—'}
                  </span>
                  <CreditReversalDetails
                    reversed_at={record.reversed_at}
                    reverse_reason={record.reverse_reason}
                  />
                </div>
              )}
              {record.record_type === 'redemption' && (
                <div>
                  {record.redemption_name} <TableId value={`#${record.id}`} />
                </div>
              )}
              {record.record_type === 'topup' && (
                <div>
                  {t('Payment')} {formatNumber(record.money, locale)}
                </div>
              )}
              {record.refund_reason && (
                <div>
                  <span className='text-muted-foreground'>
                    {t('Refund reason')}{' '}
                  </span>
                  {record.refund_reason}
                </div>
              )}
            </div>
          )
        },
      },
      {
        accessorKey: 'status',
        header: t('Status'),
        meta: { mobileBadge: true },
        size: 108,
        cell: ({ row }) => {
          const config = getStatusConfig(row.original.status)
          return (
            <StatusBadge
              label={t(config.label)}
              variant={config.variant}
              showDot
              copyable={false}
            />
          )
        },
      },
      {
        accessorKey: 'create_time',
        header: t('Time'),
        size: 154,
        cell: ({ row }) => (
          <span className='text-muted-foreground text-xs whitespace-normal tabular-nums'>
            {formatTimestamp(
              row.original.redeemed_time || row.original.create_time
            )}
          </span>
        ),
      }
    )
    return columns
  }, [isAdmin, locale, t])
}
