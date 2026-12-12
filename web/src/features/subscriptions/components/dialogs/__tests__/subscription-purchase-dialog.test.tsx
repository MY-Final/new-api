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
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import type { ComponentProps } from 'react'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { PlanRecord } from '../../../types'
import { SubscriptionPurchaseDialog } from '../subscription-purchase-dialog'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  paySubscriptionBalance: vi.fn(),
  paySubscriptionStripe: vi.fn(),
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
}))

vi.mock('sonner', () => ({ toast: mocks.toast }))

vi.mock('@/features/subscriptions/api', () => ({
  paySubscriptionBalance: mocks.paySubscriptionBalance,
  paySubscriptionCreem: vi.fn(),
  paySubscriptionEpay: vi.fn(),
  paySubscriptionStripe: mocks.paySubscriptionStripe,
  paySubscriptionWaffoPancake: vi.fn(),
}))

const planRecord: PlanRecord = {
  plan: {
    id: 1,
    title: 'Starter',
    price_amount: 10,
    currency: 'CNY',
    duration_unit: 'month',
    duration_value: 1,
    quota_reset_period: 'monthly',
    enabled: true,
    sort_order: 0,
    allow_balance_pay: true,
    allow_wallet_overflow: true,
    max_purchase_per_user: 0,
    total_amount: 1_000_000,
    stripe_price_id: 'price_starter',
  },
}

let queryClient: QueryClient

const activeSubscription = {
  id: 82,
  plan_id: 1,
  user_id: 10,
  amount_total: 1_000_000,
  amount_used: 10,
  status: 'active',
  start_time: 1_700_000_000,
  end_time: 4_102_444_800,
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  mocks.navigate.mockReset()
  mocks.paySubscriptionBalance.mockReset()
  mocks.paySubscriptionStripe.mockReset()
  mocks.toast.error.mockReset()
  mocks.toast.success.mockReset()
})

function renderDialog(
  overrides: Partial<ComponentProps<typeof SubscriptionPurchaseDialog>> = {}
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18next}>
        <SubscriptionPurchaseDialog
          open
          onOpenChange={vi.fn()}
          plan={planRecord}
          userQuota={0}
          enableStripe
          {...overrides}
        />
      </I18nextProvider>
    </QueryClientProvider>
  )
}

describe('SubscriptionPurchaseDialog', () => {
  test('renders plan currency, rolling windows, and concurrency from the snapshot', () => {
    renderDialog({
      plan: {
        plan: {
          ...planRecord.plan,
          price_amount: 6,
          currency: 'CNY',
          quota_windows: [
            { window_seconds: 5 * 60 * 60, quota_limit: 300, sort_order: 0 },
            {
              window_seconds: 7 * 24 * 60 * 60,
              quota_limit: 700,
              sort_order: 1,
            },
          ],
          max_concurrency: 3,
          max_output_tokens: 8192,
        },
      },
    })

    expect(screen.getByText(/6\.00/)).toBeVisible()
    expect(screen.getByText('5 hours')).toBeVisible()
    expect(screen.getByText('7 days')).toBeVisible()
    expect(screen.getByText('Account Concurrency')).toBeVisible()
    expect(screen.getByText('3')).toBeVisible()
    expect(screen.getByText('Max Output Tokens per Request')).toBeVisible()
    expect(screen.getByText('8,192')).toBeVisible()
    expect(screen.queryByText('$6.00')).not.toBeInTheDocument()
  })

  test('shows plan coverage groups and opens the key creation page', async () => {
    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    renderDialog({
      onOpenChange,
      plan: {
        plan: {
          ...planRecord.plan,
          upgrade_group: 'deepseek-day',
          route_groups: ['deepseek-a', 'deepseek-b'],
        },
      },
    })

    expect(screen.getByText('deepseek-a')).toBeVisible()
    expect(screen.getByText('deepseek-b')).toBeVisible()
    expect(
      screen.getAllByText('Inherits the normal group multiplier')
    ).toHaveLength(2)
    expect(
      screen.getByText(
        /Use an API key set to one of these plan coverage groups/
      )
    ).toBeVisible()
    await user.click(
      screen.getByRole('button', { name: 'Create an Auto group API Key' })
    )

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/keys' })
  })

  test('reports renewal when the balance purchase extends the same plan', async () => {
    const onPurchaseSuccess = vi.fn()
    const user = userEvent.setup()
    mocks.paySubscriptionBalance.mockResolvedValue({
      success: true,
      data: { renewed: true },
    })
    renderDialog({
      userQuota: 100_000_000,
      onPurchaseSuccess,
    })

    await user.click(screen.getByRole('button', { name: 'Pay with Balance' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Pay with Balance',
      })
    )

    await waitFor(() => {
      expect(mocks.toast.success).toHaveBeenCalledWith(
        'Subscription renewed successfully'
      )
    })
    expect(onPurchaseSuccess).toHaveBeenCalledOnce()
  })

  test('queues an early purchase and shows the estimated start instead of immediate activation', async () => {
    const user = userEvent.setup()
    mocks.paySubscriptionBalance.mockResolvedValue({
      success: true,
      data: { queued: true, renewed: true },
    })
    renderDialog({
      userQuota: 100_000_000,
      plan: { plan: { ...planRecord.plan, renewal_policy: 'queue' } },
      activeSubscription,
      queuedUntil: 4_105_123_200,
    })

    expect(screen.getByText('Estimated Start')).toBeVisible()
    expect(
      screen.getByText(/One-time purchase. No automatic renewal/)
    ).toBeVisible()
    expect(
      screen.queryByText('Immediately upon payment')
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Pay with Balance' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Pay with Balance',
      })
    )

    await waitFor(() => {
      expect(mocks.toast.success).toHaveBeenCalledWith('Subscription queued')
      expect(mocks.paySubscriptionBalance).toHaveBeenCalledWith({ plan_id: 1 })
    })
  })

  test('starts a fresh term after a non-resetting quota is consumed', () => {
    renderDialog({
      userQuota: 100_000_000,
      plan: {
        plan: {
          ...planRecord.plan,
          renewal_policy: 'queue',
          quota_reset_period: 'never',
        },
      },
      activeSubscription: { ...activeSubscription, amount_used: 1_000_000 },
    })
    expect(screen.getByText('Immediately upon payment')).toBeVisible()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  test('does not start a queued renewal when a rolling window is depleted', () => {
    renderDialog({
      plan: {
        plan: {
          ...planRecord.plan,
          renewal_policy: 'queue',
          quota_reset_period: 'never',
        },
      },
      activeSubscription: {
        ...activeSubscription,
        amount_used: 1_000_000,
        quota_windows: [
          {
            window_seconds: 300,
            quota_limit: 1_000_000,
            used: 1_000_000,
            remaining: 0,
            next_release_at: 4_102_444_800,
            sort_order: 0,
          },
        ],
      },
    })
    expect(screen.getByText('Estimated Start')).toBeVisible()
    expect(
      screen.queryByText('Immediately upon payment')
    ).not.toBeInTheDocument()
  })

  test('does not authorize forfeiture when the current term is already exhausted', async () => {
    const user = userEvent.setup()
    mocks.paySubscriptionStripe.mockResolvedValue({ message: 'failed' })
    renderDialog({
      plan: {
        plan: {
          ...planRecord.plan,
          renewal_policy: 'immediate',
          quota_reset_period: 'never',
        },
      },
      activeSubscription: { ...activeSubscription, amount_used: 1_000_000 },
    })
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Stripe' }))
    expect(mocks.paySubscriptionStripe).toHaveBeenCalledWith({ plan_id: 1 })
  })

  test('requires confirmation for an immediate restart and binds payment to this subscription', async () => {
    const user = userEvent.setup()
    mocks.paySubscriptionBalance.mockResolvedValue({
      success: true,
      data: { renewed: false },
    })
    renderDialog({
      userQuota: 100_000_000,
      plan: { plan: { ...planRecord.plan, renewal_policy: 'immediate' } },
      activeSubscription,
    })

    const payButton = screen.getByRole('button', { name: 'Pay with Balance' })
    expect(payButton).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Stripe' })).toBeDisabled()

    await user.click(
      screen.getByRole('checkbox', {
        name: 'I agree to restart this plan and forfeit its remaining time and quota.',
      })
    )
    expect(payButton).toBeEnabled()
    await user.click(payButton)

    const confirmDialog = await screen.findByRole('alertdialog')
    expect(confirmDialog).toBeInTheDocument()
    await user.click(
      within(confirmDialog).getByRole('button', { name: 'Pay with Balance' })
    )

    await waitFor(() =>
      expect(mocks.paySubscriptionBalance).toHaveBeenCalledWith({
        plan_id: 1,
        renewal_target_id: 82,
      })
    )
  })

  test('offers Add Funds for an insufficient balance, closes, and navigates to the wallet', async () => {
    const calls: string[] = []
    const onOpenChange = vi.fn(() => calls.push('close'))
    mocks.navigate.mockImplementation(() => calls.push('navigate'))
    const user = userEvent.setup()

    renderDialog({ onOpenChange })

    const addFunds = screen.getByRole('button', { name: 'Add Funds' })
    expect(addFunds).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Pay with Balance' })
    ).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Stripe' })).toBeVisible()

    await user.click(addFunds)

    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/wallet' })
    expect(calls).toEqual(['close', 'navigate'])
  })

  test('disables balance payment when only gift quota is available', () => {
    renderDialog({ userQuota: 100_000_000, userPaidQuota: 0 })

    expect(
      screen.getByText(
        'Insufficient recharge balance: gift balance cannot be used to purchase a subscription plan'
      )
    ).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Pay with Balance' })
    ).toBeDisabled()
  })

  test('does not offer Add Funds when balance payment is disallowed', () => {
    renderDialog({
      plan: {
        plan: { ...planRecord.plan, allow_balance_pay: false },
      },
    })

    expect(
      screen.queryByRole('button', { name: 'Add Funds' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Pay with Balance' })
    ).toBeDisabled()
    expect(
      screen.getByText('This plan does not allow balance redemption')
    ).toBeVisible()
  })

  test('disables balance payment for plans denominated in another currency', () => {
    renderDialog({
      plan: {
        plan: { ...planRecord.plan, currency: 'USD' },
      },
    })

    expect(
      screen.getByText('Balance payment is available only for CNY plans')
    ).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Pay with Balance' })
    ).toBeDisabled()
  })

  test('shows effective time, estimated expiry, and multiplier comparison', () => {
    renderDialog({
      plan: {
        plan: {
          ...planRecord.plan,
          route_groups: ['kunrouter'],
          route_group_ratios: { kunrouter: 0.18 },
        },
      },
      groupRatioMap: { kunrouter: 0.2 },
    })

    expect(screen.getByText('Effective Time')).toBeVisible()
    expect(screen.getByText('Immediately upon payment')).toBeVisible()
    expect(screen.getByText('Estimated Expiry')).toBeVisible()
    expect(screen.getByText('Wallet Multiplier')).toBeVisible()
    expect(screen.getByText('Plan Multiplier')).toBeVisible()
    expect(screen.getByText('0.2×')).toBeVisible()
    expect(screen.getByText('0.18×')).toBeVisible()
  })
})
