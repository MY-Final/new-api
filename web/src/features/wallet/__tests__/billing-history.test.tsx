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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'

import { formatQuotaPrecise, formatTimestamp } from '@/lib/format'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { BillingHistoryPage } from '../billing-history-page'
import type { BillingRecord } from '../types'

const reason = `线下充值 <credit> {{bonus}} ${'补充说明'.repeat(52)}`
const credit: BillingRecord = {
  id: 1,
  user_id: 7,
  record_type: 'manual_credit',
  trade_no: 'MC-1',
  status: 'success',
  create_time: 1721900000,
  amount: 0,
  money: 0,
  payment_method: 'wechat',
  credited_quota: 3000000,
  paid_quota: 2500000,
  bonus_quota: 500000,
  reason,
}

const redemption: BillingRecord = {
  id: 1,
  user_id: 7,
  record_type: 'redemption',
  trade_no: '',
  status: 'used',
  create_time: 1721800000,
  amount: 0,
  money: 0,
  payment_method: '',
  redemption_key: 'shop-2026',
  redemption_name: 'Shop credit',
  redemption_type: 'paid',
  redemption_quota: 5500000,
  redemption_paid_quota: 5000000,
  redemption_bonus_quota: 500000,
}

afterEach(() => useAuthStore.getState().auth.reset())

function renderHistory(admin: boolean, manual = credit) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  })
  const user = admin
    ? { id: 1, username: 'admin', role: ROLE.ADMIN }
    : { id: 7, username: 'alice', role: ROLE.USER }
  useAuthStore.getState().auth.setUser(user)
  const filters = { page: 1, pageSize: 20, keyword: '' }
  const key = ['billing-history', user.id, admin]
  client.setQueryData(['finance-refund-users', ''], [])
  client.setQueryData([...key, filters], {
    items: admin ? [{ ...manual, username: 'alice' }] : [manual, redemption],
    total: admin ? 1 : 2,
  })
  client.setQueryData([...key, { ...filters, recordType: 'redemption' }], {
    items: [redemption],
    total: 1,
  })
  client.setQueryData([...key, { ...filters, recordType: 'topup' }], {
    items: [],
    total: 0,
  })
  client.setQueryData(
    [
      ...key,
      {
        ...filters,
        recordType: 'redemption',
        startTime: new Date(2025, 11, 1),
        endTime: new Date(2026, 0, 31, 23, 59, 59),
      },
    ],
    { items: [], total: 0 }
  )
  render(
    <QueryClientProvider client={client}>
      <BillingHistoryPage />
    </QueryClientProvider>
  )
}

test('personal history shows the full reason and funding breakdown for entries sharing an ID', () => {
  renderHistory(false)
  const table = within(screen.getByRole('table'))
  expect(
    table.queryByRole('columnheader', { name: 'User' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('combobox', { name: 'User' })
  ).not.toBeInTheDocument()
  const manual = within(table.getByRole('row', { name: /MC-1/ }))
  expect(manual.getByText(reason)).toHaveClass(
    'whitespace-pre-wrap',
    'wrap-anywhere'
  )
  expect(manual.getByText(formatQuotaPrecise(3000000))).toBeVisible()
  expect(manual.getByText(/Paid credit/)).toHaveTextContent(
    formatQuotaPrecise(2500000)
  )
  expect(manual.getByText(/Promotional credit/)).toHaveTextContent(
    formatQuotaPrecise(500000)
  )
  const code = within(table.getByRole('row', { name: /shop-2026/ }))
  expect(code.getByText('Redeemed')).toBeVisible()
  expect(code.getByText('Paid code')).toBeVisible()
  expect(code.getByText(formatQuotaPrecise(5500000))).toBeVisible()
})

test.each([false, true])(
  'reversed credit retains both reasons and the reversal timestamp (admin %s)',
  (admin) => {
    renderHistory(admin, {
      ...credit,
      status: 'reversed',
      reverse_reason: 'Incorrect recipient',
      reversed_at: 1721900600,
    })
    const row = within(screen.getByRole('row', { name: /MC-1/ }))
    expect(row.getByText('Reversed')).toBeVisible()
    expect(row.getByText(reason)).toBeVisible()
    expect(row.getByText('Incorrect recipient')).toBeVisible()
    expect(row.getByText(/Reversed at/)).toHaveTextContent(
      formatTimestamp(1721900600)
    )
    expect(
      row.queryByRole('button', { name: 'Reverse' })
    ).not.toBeInTheDocument()
  }
)

test('switching source shows matching records, an empty result and the reset action', async () => {
  renderHistory(false)
  const user = userEvent.setup()
  const codeFilter = screen.getByRole('button', { name: 'Redemption code' })
  await user.click(codeFilter)
  expect(codeFilter).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByText('MC-1')).not.toBeInTheDocument()
  expect(screen.getByText('shop-2026')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Online top-up' }))
  expect(screen.getByText('No billing records found')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.getByText('MC-1')).toBeVisible()
})

test('admin history identifies recipients and offers a user filter', () => {
  renderHistory(true)
  expect(screen.getByRole('columnheader', { name: 'User' })).toBeVisible()
  expect(screen.getByRole('row', { name: /MC-1/ })).toHaveTextContent('alice#7')
  expect(screen.getByRole('combobox', { name: 'User' })).toBeVisible()
})

test('a custom range accepts more than 30 days and clearing it keeps the selected source', async () => {
  renderHistory(false)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Redemption code' }))
  await user.click(screen.getByRole('button', { name: 'All time' }))
  const picker = within(await screen.findByRole('dialog'))
  for (const name of [
    'Today',
    '7 Days',
    'This week',
    '30 Days',
    'Current month',
  ]) {
    expect(picker.getByRole('button', { name })).toBeVisible()
  }
  fireEvent.change(picker.getByLabelText('Start Time'), {
    target: { value: '2025-12-01T00:00:00' },
  })
  const end = picker.getByLabelText('End Time')
  fireEvent.change(end, { target: { value: '2025-11-30T00:00:00' } })
  const confirm = picker.getByRole('button', { name: 'Confirm' })
  expect(confirm).toBeDisabled()
  expect(picker.getByRole('alert')).toHaveTextContent('Invalid time range')
  fireEvent.change(end, { target: { value: '2026-01-31T23:59:59' } })
  await user.click(confirm)
  expect(await screen.findByText('No billing records found')).toBeVisible()
  const selectedRange = screen.getByRole('button', {
    name: '2025-12-01 00:00:00 ~ 2026-01-31 23:59:59',
  })
  expect(selectedRange).toHaveClass('max-sm:h-auto', 'max-w-full')
  await user.click(selectedRange)
  await user.click(
    within(await screen.findByRole('dialog')).getByRole('button', {
      name: 'All time',
    })
  )
  expect(screen.getByText('shop-2026')).toBeVisible()
  expect(screen.queryByText('MC-1')).not.toBeInTheDocument()
})
