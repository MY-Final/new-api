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
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'
import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import { CommonLogsStats } from '../common-logs-stats'
import { UsageLogsProvider, useUsageLogsContext } from '../usage-logs-provider'

const testCurrency = {
  ...DEFAULT_CURRENCY_CONFIG,
  quotaDisplayType: 'USD' as const,
}

interface MockStats {
  quota?: number
  wallet_quota?: number
  subscription_quota?: number
  unknown_quota?: number
  rpm?: number
  tpm?: number
}

interface MockSubscriptionItem {
  subscription: {
    amount_total: number
    amount_used: number
    amount_used_with_reserved?: number
    status?: string
  }
}

function StatsFixture() {
  const { sensitiveVisible, setSensitiveVisible, viewScope, setViewScope } =
    useUsageLogsContext()
  return (
    <>
      <button
        type='button'
        onClick={() => setSensitiveVisible(!sensitiveVisible)}
      >
        Toggle sensitive
      </button>
      <button
        type='button'
        onClick={() => setViewScope(viewScope === 'all' ? 'self' : 'all')}
      >
        Switch scope
      </button>
      <CommonLogsStats />
    </>
  )
}

async function renderStats(options: {
  role?: number
  stats?: MockStats
  subscriptions?: MockSubscriptionItem[]
  statsSuccess?: boolean
} = {}) {
  useAuthStore.getState().auth.setUser({
    id: 1,
    username: 'tester',
    role: options.role ?? ROLE.USER,
  })
  useSystemConfigStore.getState().setConfig({ currency: testCurrency })

  const statsResponse: Required<MockStats> = {
    quota: 1_500_000,
    wallet_quota: 500_000,
    subscription_quota: 1_000_000,
    unknown_quota: 0,
    rpm: 12,
    tpm: 3456,
    ...options.stats,
  }

  const getSpy = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (
      url.startsWith('/api/log/stat') ||
      url.startsWith('/api/log/self/stat')
    ) {
      if (options.statsSuccess === false) {
        return { data: { success: false, message: 'Unavailable' } }
      }
      return { data: { success: true, data: statsResponse } }
    }
    if (url === '/api/subscription/self') {
      return {
        data: {
          success: true,
          data: {
            billing_preference: 'subscription_first',
            subscriptions: options.subscriptions ?? [],
            all_subscriptions: options.subscriptions ?? [],
          },
        },
      }
    }
    return { data: { success: true, data: {} } }
  })
  const root = createRootRoute()
  const auth = createRoute({ getParentRoute: () => root, id: '_authenticated' })
  const logs = createRoute({
    getParentRoute: () => auth,
    path: '/usage-logs/$section',
    component: StatsFixture,
    validateSearch: (search: Record<string, unknown>) => search,
  })
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([logs])]),
    history: createMemoryHistory({ initialEntries: ['/usage-logs/common'] }),
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <UsageLogsProvider>
        <RouterProvider router={router} />
      </UsageLogsProvider>
    </QueryClientProvider>
  )
  if (options.statsSuccess !== false) {
    await screen.findByText('Usage')
  }
  await waitFor(() => expect(client.isFetching()).toBe(0))
  return { client, getSpy }
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  useSystemConfigStore.setState(useSystemConfigStore.getInitialState(), true)
  localStorage.clear()
})

test('hides the Other badge when unknown_quota is 0 while keeping core stats', async () => {
  await renderStats({
    stats: {
      quota: 1_500_000,
      wallet_quota: 500_000,
      subscription_quota: 1_000_000,
      unknown_quota: 0,
      rpm: 12,
      tpm: 3456,
    },
  })

  expect(screen.queryByText('Other')).not.toBeInTheDocument()
  expect(screen.queryByText('Unknown')).not.toBeInTheDocument()
  expect(screen.getByText('Usage').nextElementSibling).toHaveTextContent('$3')
  expect(screen.getByText('Wallet').nextElementSibling).toHaveTextContent('$1')
  expect(screen.getByText('Subscription').nextElementSibling).toHaveTextContent(
    '$2'
  )
  expect(screen.getByText('RPM').nextElementSibling).toHaveTextContent('12')
  expect(screen.getByText('TPM').nextElementSibling).toHaveTextContent('3,456')
})

test('shows the Other badge with formatted quota when unknown_quota is positive', async () => {
  await renderStats({
    stats: { unknown_quota: 250_000 },
  })

  expect(screen.queryByText('Unknown')).not.toBeInTheDocument()
  expect(screen.getByText('Other').nextElementSibling).toHaveTextContent('$0.5')
})

test('shows Subscription remaining after Subscription in user view with summed active remaining quota', async () => {
  await renderStats({
    role: ROLE.USER,
    subscriptions: [
      {
        subscription: {
          amount_total: 1_000_000,
          amount_used: 100_000,
          amount_used_with_reserved: 250_000,
          status: 'active',
        },
      },
      {
        subscription: {
          amount_total: 500_000,
          amount_used: 250_000,
          status: 'active',
        },
      },
      {
        subscription: {
          amount_total: 500_000,
          amount_used: 400_000,
          amount_used_with_reserved: 600_000,
          status: 'active',
        },
      },
    ],
  })

  const subscriptionBadge = screen.getByText('Subscription').parentElement
  const remainingLabel = screen.getByText('Subscription remaining')
  const remainingBadge = remainingLabel.parentElement

  expect(remainingLabel.nextElementSibling).toHaveTextContent('$2')
  expect(subscriptionBadge?.nextElementSibling).toBe(remainingBadge)
})

test('hides Subscription remaining in user view when active subscriptions have no remaining quota', async () => {
  await renderStats({
    role: ROLE.USER,
    subscriptions: [
      {
        subscription: {
          amount_total: 500_000,
          amount_used: 500_000,
          amount_used_with_reserved: 500_000,
          status: 'active',
        },
      },
    ],
  })

  expect(screen.queryByText('Subscription remaining')).not.toBeInTheDocument()
})

test('does not show Subscription remaining or request self subscriptions in admin view', async () => {
  const { getSpy } = await renderStats({
    role: ROLE.ADMIN,
    subscriptions: [
      {
        subscription: {
          amount_total: 1_000_000,
          amount_used: 0,
          status: 'active',
        },
      },
    ],
  })

  expect(screen.queryByText('Subscription remaining')).not.toBeInTheDocument()
  expect(getSpy).not.toHaveBeenCalledWith('/api/subscription/self')
})

test('shows Subscription remaining when an admin switches to self view and hides it when returning to admin view', async () => {
  const user = userEvent.setup()
  const { client, getSpy } = await renderStats({
    role: ROLE.ADMIN,
    subscriptions: [
      {
        subscription: {
          amount_total: 750_000,
          amount_used: 250_000,
          status: 'active',
        },
      },
    ],
  })

  expect(getSpy).not.toHaveBeenCalledWith('/api/subscription/self')
  expect(screen.queryByText('Subscription remaining')).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Switch scope' }))
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(getSpy).toHaveBeenCalledWith('/api/subscription/self')
  expect(
    screen.getByText('Subscription remaining').nextElementSibling
  ).toHaveTextContent('$1')

  await user.click(screen.getByRole('button', { name: 'Switch scope' }))
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(screen.queryByText('Subscription remaining')).not.toBeInTheDocument()
})

test('masks Subscription remaining and quota badges when sensitiveVisible is false', async () => {
  const user = userEvent.setup()
  await renderStats({
    role: ROLE.USER,
    stats: {
      quota: 1_500_000,
      wallet_quota: 500_000,
      subscription_quota: 1_000_000,
      unknown_quota: 250_000,
      rpm: 12,
      tpm: 3456,
    },
    subscriptions: [
      {
        subscription: {
          amount_total: 1_000_000,
          amount_used: 250_000,
          status: 'active',
        },
      },
    ],
  })

  await user.click(screen.getByRole('button', { name: 'Toggle sensitive' }))

  expect(screen.getByText('Usage').nextElementSibling).toHaveTextContent('••••')
  expect(screen.getByText('Wallet').nextElementSibling).toHaveTextContent(
    '••••'
  )
  expect(screen.getByText('Subscription').nextElementSibling).toHaveTextContent(
    '••••'
  )
  expect(
    screen.getByText('Subscription remaining').nextElementSibling
  ).toHaveTextContent('••••')
  expect(screen.getByText('Other').nextElementSibling).toHaveTextContent('••••')
  expect(screen.getByText('RPM').nextElementSibling).toHaveTextContent('12')
  expect(screen.getByText('TPM').nextElementSibling).toHaveTextContent('3,456')
})

test('identifies the last minute for rates separately from usage in the filtered period', async () => {
  await renderStats({
    stats: { quota: 500000, rpm: 1234, tpm: 8765 },
  })
  const rates = within(
    await screen.findByRole('group', { name: 'Last 60 seconds' })
  )
  expect(rates.getByText('1,234')).toBeVisible()
  expect(rates.getByText('8,765')).toBeVisible()
  const period = within(screen.getByRole('group', { name: 'Selected period' }))
  expect(period.getByText('Usage')).toBeVisible()
  expect(period.queryByText('RPM')).not.toBeInTheDocument()
})

test('does not present a failed statistics request as zero traffic', async () => {
  await renderStats({ statsSuccess: false })
  expect(await screen.findByText('Failed to query statistics')).toBeVisible()
  expect(screen.queryByText('0')).not.toBeInTheDocument()
})
