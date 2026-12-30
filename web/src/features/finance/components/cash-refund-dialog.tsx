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
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useState } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import z from 'zod'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { formatCurrency } from '@/features/wallet/lib/format'
import { formatQuotaPrecise } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import {
  previewCreditReversal,
  refundFinanceRedemption,
  refundFinanceTopup,
  reverseManualCredit,
} from '../api'
import type { CreditReversalPreview, FinanceAction } from '../types'

const refundSchema = z.object({
  reason: z.string().trim().min(1).max(255),
  externalConfirmed: z.boolean().refine(Boolean),
  negativeConfirmed: z.boolean(),
})

type DeductionAction = Extract<
  FinanceAction,
  { kind: 'topup-refund' | 'redemption-refund' | 'credit-reverse' }
>

function deductionDetails(
  action: DeductionAction,
  preview: CreditReversalPreview | undefined,
  t: TFunction
) {
  if (action.kind === 'credit-reverse') {
    const credit = action.item
    return {
      title: t('Reverse manual credit'),
      description: t(
        'The full credit and any related referral rebate will be reversed. No external payment will be made.'
      ),
      recipient: `${credit.target_username} · #${credit.target_user_id}`,
      identifier: `MC-${credit.id}`,
      principal: credit.target_main_delta,
      balance: preview?.balance,
      rebate: preview?.rebate_quota,
    }
  }

  const description = t(
    'This changes local accounting only. Complete the external refund first.'
  )
  const rebate = Math.max(
    0,
    (action.item.rebate_quota || 0) - (action.item.rebate_reversed_quota || 0)
  )
  if (action.kind === 'topup-refund') {
    const order = action.item
    return {
      title: t('Refund top-up'),
      description,
      rebate,
      recipient: `${order.username || ''} · #${order.user_id}`,
      identifier: order.trade_no,
      principal: order.credited_quota,
      balance: order.user_quota,
    }
  }
  const redemption = action.item
  return {
    title: t('Refund redemption'),
    description,
    rebate,
    recipient: `${redemption.used_username || ''} · #${redemption.used_user_id}`,
    identifier: `#${redemption.id} · ${redemption.name}`,
    principal: redemption.quota,
    balance: redemption.used_user_quota,
  }
}

export function CashRefundDialog(props: {
  action: DeductionAction
  onClose: () => void
  onSuccess: () => void
}) {
  const { t } = useTranslation()
  const action = props.action
  const manual = action.kind === 'credit-reverse' ? action.item : null
  const preview = useQuery({
    queryKey: ['credit-reversal-preview', action.item.id],
    queryFn: () => previewCreditReversal(action.item.id),
    enabled: Boolean(manual),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    meta: { errorToast: false },
  })
  const [confirming, setConfirming] = useState(false)
  const form = useForm<z.infer<typeof refundSchema>>({
    resolver: zodResolver(refundSchema),
    mode: 'onChange',
    defaultValues: {
      reason: '',
      externalConfirmed: Boolean(manual),
      negativeConfirmed: false,
    },
  })
  const values = useWatch({ control: form.control })
  const topup = action.kind === 'topup-refund' ? action.item : null
  const {
    title,
    description,
    recipient,
    identifier,
    principal,
    balance,
    rebate,
  } = deductionDetails(action, preview.data, t)
  const validSnapshot =
    principal !== undefined &&
    principal > 0 &&
    Number.isSafeInteger(principal) &&
    balance !== undefined &&
    Number.isSafeInteger(balance) &&
    Number.isSafeInteger(balance - principal)
  const after = validSnapshot ? balance - principal : undefined
  const negative = after !== undefined && after < 0
  const reasonLabel = manual ? t('Reversal reason') : t('Reason')
  const mutation = useMutation({
    mutationFn: async (reason: string) => {
      if (manual) {
        const result = await reverseManualCredit(
          manual.id,
          reason,
          negative ? after : undefined
        )
        return result.already_reversed
      }
      if (topup) await refundFinanceTopup(topup.trade_no, reason)
      else await refundFinanceRedemption(action.item.id, reason)
      return false
    },
    onSuccess: (alreadyReversed) => {
      if (alreadyReversed) toast.info(t('Manual credit already reversed'))
      else toast.success(t('Financial operation completed'))
      props.onSuccess()
      props.onClose()
    },
    onError: (error) => {
      handleServerError(error, t('Financial operation failed'))
      if (manual) {
        setConfirming(false)
        form.setValue('negativeConfirmed', false)
        void preview.refetch()
      }
    },
  })
  if (manual && (preview.isFetching || preview.isError || !preview.data)) {
    return (
      <ConfirmDialog
        open
        title={title}
        desc={description}
        disabled={preview.isFetching}
        confirmText={t('Retry')}
        handleConfirm={() => void preview.refetch()}
        onOpenChange={(open) => {
          if (!open) props.onClose()
        }}
      >
        {preview.isError ? (
          <ErrorState title={getServerErrorMessage(preview.error)} />
        ) : (
          <LoadingState />
        )}
      </ConfirmDialog>
    )
  }
  const rows = [
    {
      label: t('Target user'),
      value: recipient,
    },
    {
      label:
        action.kind === 'redemption-refund'
          ? t('Redemption code')
          : t('Order number'),
      value: identifier,
    },
    {
      label: t('Current balance'),
      value: balance !== undefined ? formatQuotaPrecise(balance) : t('Unknown'),
    },
    {
      label: manual ? t('Balance change') : t('Principal deduction'),
      value:
        principal !== undefined
          ? `−${formatQuotaPrecise(principal)}`
          : t('Unknown'),
    },
    {
      label: t('After operation'),
      value: after !== undefined ? formatQuotaPrecise(after) : t('Unknown'),
    },
    {
      label: t('Inviter rebate'),
      value: formatQuotaPrecise(rebate ?? 0),
    },
  ]
  if (manual && preview.data) {
    rows.push(
      {
        label: t('Paid credit'),
        value: formatQuotaPrecise(manual.target_paid_delta),
      },
      {
        label: t('Promotional credit'),
        value: formatQuotaPrecise(manual.target_bonus_delta),
      }
    )
  }
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (open || mutation.isPending) return
        if (confirming) setConfirming(false)
        else props.onClose()
      }}
      title={confirming ? `${t('Confirm')}: ${title}` : title}
      desc={confirming ? t('This action cannot be undone.') : description}
      className='data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-2xl'
      destructive={confirming}
      cancelBtnText={confirming ? t('Back') : t('Cancel')}
      confirmText={confirming ? t('Confirm') : t('Continue')}
      isLoading={mutation.isPending}
      disabled={
        !form.formState.isValid ||
        !validSnapshot ||
        (negative && !values.negativeConfirmed)
      }
      handleConfirm={() => {
        if (!validSnapshot || (negative && !values.negativeConfirmed)) return
        void form.handleSubmit((input) => {
          if (!confirming) setConfirming(true)
          else mutation.mutate(input.reason)
        })()
      }}
    >
      {!manual && (
        <div className='bg-muted/40 rounded-lg border p-3 text-sm'>
          <p className='font-medium'>
            {t('Cash returned externally → balance deducted here')}
          </p>
          <p className='text-muted-foreground mt-1 text-xs'>
            {t(
              'The full original credit is deducted. Related referral rebates are reversed automatically. Partial refunds are not supported here.'
            )}
          </p>
        </div>
      )}
      <dl
        className={cn(
          'grid gap-3 rounded-lg border p-3 text-sm sm:grid-cols-2',
          manual && 'grid-cols-2'
        )}
      >
        {rows.map((row) => (
          <div key={row.label} className='min-w-0'>
            <dt className='text-muted-foreground text-xs'>{row.label}</dt>
            <dd className='mt-1 font-medium wrap-anywhere tabular-nums'>
              {row.value}
            </dd>
          </div>
        ))}
        {manual &&
          preview.data &&
          preview.data.bonus_debit < manual.target_bonus_delta && (
            <div className='text-muted-foreground col-span-full'>
              {t(
                'The promotional balance is insufficient. Deduct {{bonus}} from the promotional balance and {{paid}} from the paid balance.',
                {
                  bonus: formatQuotaPrecise(preview.data.bonus_debit),
                  paid: formatQuotaPrecise(preview.data.paid_debit),
                }
              )}
            </div>
          )}
        {topup ? (
          <div className='min-w-0 sm:col-span-2'>
            <dt className='text-muted-foreground text-xs'>
              {t('Original payment amount')}
            </dt>
            <dd className='mt-1 font-medium'>
              {t('{{amount}} (order currency)', {
                amount: formatCurrency(topup.money),
              })}{' '}
              · {topup.payment_method}
            </dd>
          </div>
        ) : null}
      </dl>
      {!validSnapshot ? (
        <p role='alert' className='text-destructive text-sm'>
          {t(
            'Balance or original credit is unavailable. Refresh the order before refunding.'
          )}
        </p>
      ) : null}
      {negative ? (
        <div
          role='alert'
          className='border-destructive/30 bg-destructive/5 text-destructive rounded-lg border p-3 text-sm'
        >
          {manual
            ? t(
                'Balance shortfall: {{amount}}. The resulting balance will be negative.',
                { amount: formatQuotaPrecise(-after) }
              )
            : t(
                'The original credit exceeds the current balance. Registering this refund will leave a negative balance.'
              )}
        </div>
      ) : null}
      {confirming ? (
        <div className='space-y-2 text-sm'>
          <p className='text-muted-foreground'>{reasonLabel}</p>
          <p className='wrap-anywhere whitespace-pre-wrap'>{values.reason}</p>
          {!manual && (
            <p>{t('I confirm the external refund has been completed')}</p>
          )}
          {negative ? (
            <p>{t('I confirm the resulting negative balance')}</p>
          ) : null}
        </div>
      ) : (
        <div className='space-y-3'>
          <div className='space-y-1.5'>
            <Label htmlFor='cash-refund-reason'>{reasonLabel}</Label>
            <Textarea
              id='cash-refund-reason'
              maxLength={255}
              {...form.register('reason')}
            />
            <p className='text-muted-foreground text-xs'>
              {manual
                ? t(
                    'The recipient can see this reason in their top-up history.'
                  )
                : t(
                    'Include the refund channel and transaction reference in the reason.'
                  )}
            </p>
          </div>
          {!manual && (
            <Controller
              control={form.control}
              name='externalConfirmed'
              render={({ field }) => (
                <div className='flex items-start gap-2'>
                  <Checkbox
                    id='cash-refund-external'
                    checked={field.value}
                    onCheckedChange={(value) => field.onChange(value === true)}
                  />
                  <Label
                    htmlFor='cash-refund-external'
                    className='text-sm leading-5'
                  >
                    {t('I confirm the external refund has been completed')}
                  </Label>
                </div>
              )}
            />
          )}
          {negative ? (
            <Controller
              control={form.control}
              name='negativeConfirmed'
              render={({ field }) => (
                <div className='flex items-start gap-2'>
                  <Checkbox
                    id='cash-refund-negative'
                    checked={field.value}
                    onCheckedChange={(value) => field.onChange(value === true)}
                  />
                  <Label
                    htmlFor='cash-refund-negative'
                    className='text-sm leading-5'
                  >
                    {t('I confirm the resulting negative balance')}
                  </Label>
                </div>
              )}
            />
          ) : null}
        </div>
      )}
    </ConfirmDialog>
  )
}
