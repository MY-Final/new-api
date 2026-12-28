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
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import { getMyUsage, getUserUsageRequests } from '../api'
import { UsageStatistics } from '../index'
import type { UserUsage } from '../types'

vi.mock('../api', () => ({
  getMyUsage: vi.fn(),
  getUserUsageRequests: vi.fn(async () => ({
    success: true,
    data: { items: [], total: 0, page: 1, page_size: 20 },
  })),
}))

vi.mock('@/lib/use-chart-theme', () => ({
  useChartTheme: () => ({ resolvedTheme: 'light', themeReady: true }),
}))

vi.mock('@visactor/react-vchart', () => ({
  VChart: () => null,
}))

const getMyUsageMock = vi.mocked(getMyUsage)
const getUserUsageRequestsMock = vi.mocked(getUserUsageRequests)

const emptyUsage: UserUsage = {
  user: {
    id: 1,
    username: 'usage-user',
    display_name: '',
    quota: 0,
    used_quota: 0,
    request_count: 0,
  },
  summary: {
    request_count: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 0,
    consumed_quota: 0,
    refunded_quota: 0,
    net_quota: 0,
    user_cost: 0,
  },
  daily: [],
  models: [],
}

let client: QueryClient

beforeEach(() => {
  localStorage.clear()
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  getMyUsageMock.mockResolvedValue({ success: true, data: emptyUsage })
})

afterEach(() => {
  cleanup()
  client.clear()
  useSystemConfigStore.getState().setConfig({
    currency: { ...DEFAULT_CURRENCY_CONFIG },
  })
  vi.restoreAllMocks()
  localStorage.clear()
})

async function renderUsageStatistics() {
  const router = createRouter({
    routeTree: createRootRoute({ component: UsageStatistics }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

describe('usage statistics empty state', () => {
  it('guides new users to create an API key instead of showing empty charts', async () => {
    await renderUsageStatistics()

    expect(await screen.findByText('No usage data')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Create API Key' })
    ).toBeInTheDocument()
    expect(screen.queryByText('Period Summary')).not.toBeInTheDocument()
    expect(screen.queryByText('Usage Trends')).not.toBeInTheDocument()
    expect(screen.queryByText('Request Details')).not.toBeInTheDocument()
  })

  it('hides the channel column in request details on the user page', async () => {
    getMyUsageMock.mockResolvedValue({
      success: true,
      data: {
        ...emptyUsage,
        summary: {
          ...emptyUsage.summary,
          request_count: 1,
          input_tokens: 100,
          output_tokens: 50,
          total_tokens: 150,
          user_cost: 20,
        },
        daily: [
          {
            day: '2026-12-08',
            request_count: 1,
            prompt_tokens: 100,
            completion_tokens: 50,
            input_tokens: 100,
            output_tokens: 50,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            reasoning_tokens: 0,
            total_tokens: 150,
            consumed_quota: 20,
            refunded_quota: 0,
            net_quota: 20,
            user_cost: 20,
          },
        ],
        models: [
          {
            model_name: 'gpt-6.2-sol',
            request_count: 1,
            prompt_tokens: 100,
            completion_tokens: 50,
            input_tokens: 100,
            output_tokens: 50,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            reasoning_tokens: 0,
            total_tokens: 150,
            consumed_quota: 20,
            refunded_quota: 0,
            net_quota: 20,
            user_cost: 20,
          },
        ],
      },
    })
    getUserUsageRequestsMock.mockResolvedValue({
      success: true,
      data: {
        items: [
          {
            created_at: 1765177286,
            request_id: 'req-1',
            model_name: 'gpt-6.2-sol',
            channel_id: 9,
            channel_name: 'hl-GPT-Fast',
            success: true,
            input_tokens: 100,
            output_tokens: 50,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            reasoning_tokens: 0,
            total_tokens: 150,
            user_cost: 20,
          },
        ],
        total: 1,
        page: 1,
        page_size: 20,
      },
    })

    await renderUsageStatistics()

    expect(await screen.findByText('Request Details')).toBeInTheDocument()
    expect(await screen.findByText('req-1')).toBeInTheDocument()
    expect(screen.queryByText('Channel')).not.toBeInTheDocument()
    expect(screen.queryByText('hl-GPT-Fast')).not.toBeInTheDocument()
  })

  it('renders custom currency KPIs, cache hit rate, blended price, and breakdown charts', async () => {
    useSystemConfigStore.getState().setConfig({
      currency: {
        ...DEFAULT_CURRENCY_CONFIG,
        quotaDisplayType: 'CUSTOM',
        customCurrencySymbol: '🥚',
        customCurrencyExchangeRate: 1,
      },
    })
    getMyUsageMock.mockResolvedValue({
      success: true,
      data: {
        ...emptyUsage,
        summary: {
          ...emptyUsage.summary,
          request_count: 10,
          input_tokens: 400_000,
          output_tokens: 100_000,
          cache_read_tokens: 100_000,
          reasoning_tokens: 20_000,
          total_tokens: 500_000,
          consumed_quota: 1_000_000,
          net_quota: 1_000_000,
          user_cost: 1_000_000,
        },
        daily: [
          {
            day: '2026-12-08',
            request_count: 10,
            prompt_tokens: 400_000,
            completion_tokens: 100_000,
            input_tokens: 400_000,
            output_tokens: 100_000,
            cache_read_tokens: 100_000,
            cache_write_tokens: 0,
            reasoning_tokens: 20_000,
            total_tokens: 500_000,
            consumed_quota: 1_000_000,
            refunded_quota: 0,
            net_quota: 1_000_000,
            user_cost: 1_000_000,
          },
        ],
        models: [
          {
            model_name: 'claude-sonnet-4',
            request_count: 10,
            prompt_tokens: 400_000,
            completion_tokens: 100_000,
            input_tokens: 400_000,
            output_tokens: 100_000,
            cache_read_tokens: 100_000,
            cache_write_tokens: 0,
            reasoning_tokens: 20_000,
            total_tokens: 500_000,
            consumed_quota: 1_000_000,
            refunded_quota: 0,
            net_quota: 1_000_000,
            user_cost: 1_000_000,
          },
        ],
      },
    })

    await renderUsageStatistics()

    expect(
      (await screen.findByText('Total Spend')).nextElementSibling
    ).toHaveTextContent('🥚 2')
    expect(
      screen.getByText('Cache Hit Rate').nextElementSibling
    ).toHaveTextContent('25%')
    expect(
      screen.getByText('Blended Price / 1M').nextElementSibling
    ).toHaveTextContent('🥚 4')
    expect(screen.getByText('Daily Spend')).toBeInTheDocument()
    expect(screen.getByText('Daily Requests')).toBeInTheDocument()
    expect(screen.getByText('Token Breakdown')).toBeInTheDocument()
    expect(screen.getByText('Prompt Token Caching')).toBeInTheDocument()
  })
})
