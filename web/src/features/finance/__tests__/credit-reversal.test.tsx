import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import { formatQuotaPrecise } from '@/lib/format'

import { CashRefundDialog } from '../components/cash-refund-dialog'
import type { FinancialOperation } from '../types'

const credit: FinancialOperation = {
  id: 8,
  operation_type: 'manual_credit',
  operation_key: 'manual_credit:1:8',
  reversal_of_id: 0,
  operator_id: 1,
  operator_username: 'root',
  target_user_id: 17,
  target_username: 'alice',
  source_type: 'manual_credit',
  source_id: 'receipt-8',
  principal_quota: 600000,
  target_main_delta: 600000,
  target_main_before: 0,
  target_main_after: 600000,
  target_paid_delta: 500000,
  target_bonus_delta: 100000,
  related_user_id: 0,
  related_username: '',
  rebate_quota: 0,
  related_main_delta: 0,
  related_affiliate_delta: 0,
  related_main_before: 0,
  related_main_after: 0,
  related_affiliate_before: 0,
  related_affiliate_after: 0,
  reason: 'Offline credit',
  created_at: 1700000000,
}

test.each([600000, 400000])(
  'a credit reversal requires a reason and confirmation for balance %i',
  async (balance) => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity } },
    })
    const negative = balance === 400000
    client.setQueryData(['credit-reversal-preview', credit.id], {
      balance,
      rebate_quota: 50000,
      paid_debit: negative ? 600000 : 500000,
      bonus_debit: negative ? 0 : 100000,
    })
    const user = userEvent.setup()
    const view = render(
      <QueryClientProvider client={client}>
        <CashRefundDialog
          action={{ kind: 'credit-reverse', item: credit }}
          onClose={() => view.unmount()}
          onSuccess={() => {
            throw new Error('Unexpected submission')
          }}
        />
      </QueryClientProvider>
    )
    expect(screen.getByText('MC-8')).toBeVisible()
    expect(screen.getByText('MC-8').closest('dl')).toHaveClass('grid-cols-2')
    expect(screen.getByText('alice · #17')).toBeVisible()
    expect(screen.getByText(formatQuotaPrecise(50000))).toBeVisible()
    const reason = screen.getByRole('textbox', { name: 'Reversal reason' })
    const next = screen.getByRole('button', { name: 'Continue' })
    await user.type(reason, '   ')
    expect(next).toBeDisabled()
    await user.type(reason, 'Wrong account')
    if (negative) {
      const split = screen.getByText(/promotional balance is insufficient/)
      expect(split).toHaveClass('col-span-full')
      expect(split).toHaveTextContent(formatQuotaPrecise(600000))
      expect(screen.getByRole('alert')).toHaveTextContent(
        formatQuotaPrecise(200000)
      )
      expect(next).toBeDisabled()
      await user.click(
        screen.getByRole('checkbox', {
          name: 'I confirm the resulting negative balance',
        })
      )
    } else {
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    }
    await user.click(next)
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled()
    expect(screen.getByText('Wrong account')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('textbox')).toHaveValue('   Wrong account')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  }
)
