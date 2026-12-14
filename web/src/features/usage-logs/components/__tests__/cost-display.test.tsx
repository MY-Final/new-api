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
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import type React from 'react'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest'

import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import { LogCostDisplay } from '../log-cost-display'

// The shipped default currency is the deployment's custom currency, so these
// assertions state the unit they expect instead of inheriting that default.
const testCurrency = {
  ...DEFAULT_CURRENCY_CONFIG,
  quotaDisplayType: 'USD' as const,
}

function renderCost(
  props: React.ComponentProps<typeof LogCostDisplay>
): ReturnType<typeof render> {
  return render(<LogCostDisplay {...props} />)
}

describe('log cost display', () => {
  beforeAll(() => {
    i18next.addResourceBundle('en', 'translation', {
      Subscription: 'Subscription',
      Wallet: 'Wallet',
      'Includes tool-call surcharge': 'Includes tool-call surcharge',
    })
  })

  beforeEach(() => {
    useSystemConfigStore.setState(useSystemConfigStore.getInitialState(), true)
    useSystemConfigStore.getState().setConfig({ currency: testCurrency })
  })

  afterEach(() => {
    useSystemConfigStore.setState(useSystemConfigStore.getInitialState(), true)
    localStorage.clear()
  })

  test('shows original and declared Sub2API costs only to administrators', async () => {
    const user = userEvent.setup()
    const props = {
      quota: 0,
      other: {
        group_ratio: 0,
        admin_info: {
          billing_detail: {
            original_quota: 17664,
            cost_source: 'sub2api' as const,
            resolved_rate_multiplier: 0.08,
            upstream_cost_ratio: 0.12,
            upstream_cost_quota: 2119.68,
          },
        },
      },
    }
    const view = renderCost(props)
    expect(screen.queryByText(/0.035328/)).not.toBeInTheDocument()
    view.rerender(<LogCostDisplay {...props} isAdmin />)
    expect(screen.getByText('$0')).toBeVisible()
    const estimated = screen.getByText('$0.004239')
    expect(screen.getByRole('group', { name: /User charge/ })).toHaveClass(
      'justify-items-start'
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(estimated.closest('[data-slot="status-badge"]')).toBe(
      screen.getByText('$0').closest('[data-slot="status-badge"]')
    )
    await user.hover(estimated)
    expect(await screen.findByText('Sub2API')).toBeVisible()
    expect(screen.getByText('0.08×')).toBeVisible()
    expect(screen.getByText('0.12×')).toBeVisible()
    expect(screen.getByText('$0.035328')).toBeVisible()
    await user.click(estimated)
    expect(screen.getByText('$0.004239')).toBeVisible()
  })

  test('shows the upstream estimate beside a full-price charge and hides duplicate original amounts', () => {
    const detail = { original_quota: 28088, upstream_cost_quota: 3791.88 }
    const props = {
      quota: 28088,
      isAdmin: true,
      other: { group_ratio: 1, admin_info: { billing_detail: detail } },
    }
    const view = renderCost(props)
    expect(screen.getByText('$0.056176')).toBeVisible()
    expect(screen.getByText('$0.007584')).toBeVisible()
    expect(screen.getAllByText(/0.056176/)).toHaveLength(1)

    const other = { admin_info: { billing_detail: { original_quota: 28088 } } }
    view.rerender(<LogCostDisplay {...props} other={other} />)
    expect(screen.getAllByText(/0.056176/)).toHaveLength(1)
    view.rerender(<LogCostDisplay {...props} other={other} quota={14044} />)
    expect(screen.queryByText('$0.056176')).not.toBeInTheDocument()
    expect(screen.getByText('$0.028088')).toBeVisible()
  })

  test('shows only the custom currency symbol and amount with an accessible cost label', () => {
    useSystemConfigStore.getState().setConfig({
      currency: {
        ...testCurrency,
        quotaDisplayType: 'CUSTOM',
        customCurrencySymbol: '🥚',
        customCurrencyExchangeRate: 1,
      },
    })
    renderCost({
      quota: 28088,
      isAdmin: true,
      other: {
        admin_info: {
          billing_detail: {
            original_quota: 28088,
            upstream_cost_quota: 3791.88,
          },
        },
      },
    })
    const cost = screen.getByText(/0.007584/)
    expect(cost).toHaveTextContent(/^🥚\s*0\.007584$/)
    expect(
      screen.getByRole('group', { name: /Estimated upstream cost.*0\.007584/ })
    ).toBeVisible()
  })

  test('keeps an explicit zero upstream cost visible', () => {
    renderCost({
      quota: 28088,
      isAdmin: true,
      other: {
        admin_info: {
          billing_detail: { original_quota: 28088, upstream_cost_quota: 0 },
        },
      },
    })
    expect(screen.getByText('$0')).toBeVisible()
  })

  test.each([
    { consumed: 12500, expected: '$0.025' },
    { consumed: 0, expected: '$0' },
    { consumed: 1, expected: '$0.000002' },
    { consumed: undefined, expected: '$0.01' },
  ])(
    'shows subscription deduction $consumed without hover, falling back only when absent',
    ({ consumed, expected }) => {
      renderCost({
        quota: 5000,
        other: {
          billing_source: 'subscription',
          subscription_consumed: consumed,
        },
        showBillingSource: true,
      })

      expect(screen.getByText(expected)).toBeVisible()
      expect(screen.getByRole('img', { name: 'Subscription' })).toBeVisible()
      expect(screen.queryByText('Subscription')).not.toBeInTheDocument()
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    }
  )

  test('shows wallet cost and source icon without using subscription metadata', () => {
    renderCost({
      quota: 5000,
      other: { billing_source: 'wallet', subscription_consumed: 12500 },
      showBillingSource: true,
    })

    expect(screen.getByText('$0.01')).toBeVisible()
    expect(screen.getByRole('img', { name: 'Wallet' })).toBeVisible()
    expect(screen.queryByText('Wallet')).not.toBeInTheDocument()
    expect(screen.queryByText('Subscription')).not.toBeInTheDocument()
  })

  test('hides the wallet icon when subscriptions are unavailable', () => {
    renderCost({
      quota: 5000,
      other: { billing_source: 'wallet' },
      showBillingSource: false,
    })

    expect(screen.getByText('$0.01')).toBeVisible()
    expect(screen.queryByText('Wallet')).not.toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  test('keeps the subscription icon on a subscription-billed log when billing sources are hidden', () => {
    renderCost({
      quota: 5000,
      other: { billing_source: 'subscription', subscription_consumed: 12500 },
      showBillingSource: false,
    })

    expect(screen.getByText('$0.025')).toBeVisible()
    expect(screen.getByRole('img', { name: 'Subscription' })).toBeVisible()
    expect(
      screen.queryByRole('img', { name: 'Wallet' })
    ).not.toBeInTheDocument()
  })

  test('keeps legacy cost visible without inventing a funding source', () => {
    renderCost({ quota: 5000, other: null })

    expect(screen.getByText('$0.01')).toBeVisible()
    expect(screen.queryByText('Wallet')).not.toBeInTheDocument()
    expect(screen.queryByText('Subscription')).not.toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  test('keeps a large amount unabridged in a single-line cost bubble', () => {
    const rendered = renderCost({
      quota: 2147483647,
      other: { billing_source: 'subscription' },
      showBillingSource: true,
    })

    const amount = screen.getByText('$4,294.9673')
    expect(amount).toBeVisible()
    expect(amount).toHaveClass('whitespace-nowrap')
    expect(amount.closest('[data-slot="status-badge"]')).toHaveClass(
      'border',
      'rounded-md',
      'tabular-nums'
    )
    expect(rendered.container.firstElementChild).toHaveClass('inline-flex')
    expect(rendered.container.firstElementChild).not.toHaveClass('flex-col')
    expect(screen.getByRole('img', { name: 'Subscription' })).toBeVisible()
  })

  test.each([
    { source: 'subscription', label: 'Subscription' },
    { source: 'wallet', label: 'Wallet' },
  ])(
    'vertically centers the $source icon within its container',
    ({ source, label }) => {
      renderCost({
        quota: 5000,
        other: { billing_source: source },
        showBillingSource: true,
      })

      // Mobile cards give inline-flex descendants a minimum height, so the
      // source container must center its smaller icon independently of the badge.
      expect(screen.getByRole('img', { name: label })).toHaveClass(
        'inline-flex',
        'items-center'
      )
    }
  )

  test.each([
    { source: 'subscription', label: 'Subscription' },
    { source: 'wallet', label: 'Wallet' },
  ])(
    'reveals the $source label on hover and keyboard focus',
    async ({ source, label }) => {
      const user = userEvent.setup()
      renderCost({
        quota: 5000,
        other: { billing_source: source },
        showBillingSource: true,
      })

      const marker = screen.getByRole('img', { name: label })
      expect(screen.queryByText(label)).not.toBeInTheDocument()

      await user.hover(marker)
      expect(await screen.findByText(label)).toBeVisible()
      await user.unhover(marker)
      await waitFor(() =>
        expect(screen.queryByText(label)).not.toBeInTheDocument()
      )
      await user.tab()
      expect(marker).toHaveFocus()
      expect(await screen.findByText(label)).toBeVisible()
    }
  )

  test('keeps the regular cost visible and adds an accessible surcharge marker', () => {
    renderCost({
      quota: 12500,
      other: {
        tool_surcharges: [{ name: 'lookup_customer', count: 1, price: 5 }],
      },
    })

    expect(screen.getByText('$0.025')).toBeVisible()
    const marker = screen.getByRole('img', {
      name: 'Includes tool-call surcharge',
    })
    expect(marker).toHaveAttribute('data-tool-surcharge-indicator', 'true')
    expect(marker).toHaveAttribute('tabindex', '0')
  })

  test('shows subscription cost and source alongside the legacy surcharge marker', () => {
    renderCost({
      quota: 5000,
      other: {
        billing_source: 'subscription',
        web_search: true,
        web_search_call_count: 1,
        web_search_price: 10,
      },
      showBillingSource: true,
    })

    expect(screen.getByText('$0.01')).toBeVisible()
    expect(screen.getByRole('img', { name: 'Subscription' })).toBeVisible()
    expect(
      screen.getByRole('img', { name: 'Includes tool-call surcharge' })
    ).toHaveAttribute('data-tool-surcharge-indicator', 'true')
  })
})
