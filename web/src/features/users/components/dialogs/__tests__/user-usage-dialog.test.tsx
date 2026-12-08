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
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import { getAdminUserUsage } from '@/features/usage-statistics/api'

import { getUserUsage } from '../../../api'
import { UserUsageDialog } from '../user-usage-dialog'

vi.mock('@/features/usage-statistics/api', () => ({
  getAdminUserUsage: vi.fn(),
  getUserUsageRequests: vi.fn().mockResolvedValue({
    success: true,
    data: { items: [], total: 0, page: 1, page_size: 20 },
  }),
}))

vi.mock('../../../api', () => ({
  getUserUsage: vi.fn(),
}))

vi.mock('@/lib/use-chart-theme', () => ({
  useChartTheme: () => ({ resolvedTheme: 'light', themeReady: true }),
}))

vi.mock('@visactor/react-vchart', () => ({
  VChart: () => null,
}))

const getUserUsageMock = vi.mocked(getUserUsage)
const originalGetAnimations = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'getAnimations'
)

const usageData = {
  user: {
    id: 7,
    username: 'usage-user',
    display_name: 'Usage User',
    quota: 900,
    used_quota: 700,
    request_count: 12,
  },
  summary: {
    request_count: 2,
    prompt_tokens: 300,
    completion_tokens: 150,
    input_tokens: 300,
    output_tokens: 150,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 450,
    user_cost: 350,
    consumed_quota: 400,
    refunded_quota: 50,
    net_quota: 350,
  },
  daily: [
    {
      day: '2025-01-10',
      request_count: 2,
      prompt_tokens: 300,
      completion_tokens: 150,
      input_tokens: 300,
      output_tokens: 150,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      reasoning_tokens: 0,
      total_tokens: 450,
      user_cost: 350,
      consumed_quota: 400,
      refunded_quota: 50,
      net_quota: 350,
    },
  ],
  models: [
    {
      model_name: 'model-a',
      request_count: 2,
      prompt_tokens: 300,
      completion_tokens: 150,
      input_tokens: 300,
      output_tokens: 150,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      reasoning_tokens: 0,
      total_tokens: 450,
      user_cost: 350,
      consumed_quota: 400,
      refunded_quota: 50,
      net_quota: 350,
    },
  ],
}

function renderDialog() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <UserUsageDialog
        open
        userId={7}
        username='usage-user'
        onOpenChange={() => undefined}
      />
    </QueryClientProvider>
  )
}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
    configurable: true,
    value: () => [],
  })
})

afterAll(() => {
  if (originalGetAnimations) {
    Object.defineProperty(
      HTMLElement.prototype,
      'getAnimations',
      originalGetAnimations
    )
    return
  }
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations')
})

describe('UserUsageDialog', () => {
  test('requests the selected user and renders usage aggregates', async () => {
    getUserUsageMock.mockResolvedValue({ success: true, data: usageData })
    renderDialog()

    expect(await screen.findByText('model-a')).toBeInTheDocument()
    expect(screen.getByText('Period Summary')).toBeInTheDocument()
    expect(screen.getByText('Channel')).toBeInTheDocument()
    expect(screen.getAllByText('Input Tokens').length).toBeGreaterThan(0)
    expect(screen.getAllByText('User Cost').length).toBeGreaterThan(0)
    expect(getUserUsageMock).toHaveBeenCalledWith(
      7,
      expect.any(Number),
      expect.any(Number)
    )
  })

  test('grows past the default dialog cap so the token tables are not clipped', async () => {
    getUserUsageMock.mockResolvedValue({ success: true, data: usageData })
    renderDialog()
    await screen.findByText('model-a')

    // The token tables need roughly 1120-1180px; the default 1152px dialog cap
    // left the last column behind a horizontal scrollbar on wide screens.
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveClass('sm:max-w-6xl')
    expect(dialog).toHaveClass('lg:max-w-[min(94vw,1680px)]')
  })

  test('defaults the usage period to the current day', async () => {
    getUserUsageMock.mockClear()
    getUserUsageMock.mockResolvedValue({ success: true, data: usageData })
    renderDialog()
    await screen.findByText('model-a')

    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    const firstCall = getUserUsageMock.mock.calls[0]
    expect(firstCall?.[0]).toBe(7)
    expect(firstCall?.[1]).toBe(Math.floor(startOfToday.getTime() / 1000))
    expect(firstCall?.[2]).toBeGreaterThanOrEqual(firstCall?.[1] as number)
  })

  test('requeries after changing the date range and blocks ranges over 31 days', async () => {
    getUserUsageMock.mockResolvedValue({ success: true, data: usageData })
    renderDialog()
    await screen.findByText('model-a')
    const initialCallCount = getUserUsageMock.mock.calls.length

    fireEvent.click(screen.getByRole('button', { name: /~/ }))
    const dateInputs = screen.getAllByDisplayValue(/T/)
    fireEvent.change(dateInputs[0], { target: { value: '2025-01-01T00:00' } })
    fireEvent.change(dateInputs[1], { target: { value: '2025-03-01T00:00' } })
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()

    fireEvent.change(dateInputs[1], { target: { value: '2025-01-20T00:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))

    await waitFor(() => {
      expect(getUserUsageMock.mock.calls.length).toBeGreaterThan(
        initialCallCount
      )
    })
    const lastCall = getUserUsageMock.mock.calls.at(-1)
    expect(lastCall?.[0]).toBe(7)
    expect(lastCall?.[1]).toBe(
      Math.floor(new Date('2025-01-01T00:00').getTime() / 1000)
    )
  })

  test('shows a retryable error when the usage request fails', async () => {
    getUserUsageMock.mockRejectedValue(new Error('request failed'))

    renderDialog()

    expect(
      await screen.findByText('Failed to load usage details')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})

test('opening from user statistics inherits the period and model/channel filters', async () => {
  const adminMock = vi.mocked(getAdminUserUsage)
  adminMock.mockResolvedValue({ success: true, data: usageData })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const range = {
    start: new Date('2025-01-01T00:00:00'),
    end: new Date('2025-01-08T00:00:00'),
  }
  render(
    <QueryClientProvider client={client}>
      <UserUsageDialog
        open
        userId={7}
        username='usage-user'
        onOpenChange={() => undefined}
        initialRange={range}
        usageFilters={{ model_name: 'model-a', channel: 7 }}
      />
    </QueryClientProvider>
  )
  await screen.findByText('model-a')
  expect(adminMock).toHaveBeenCalledWith(7, {
    start_timestamp: range.start.getTime() / 1000,
    end_timestamp: range.end.getTime() / 1000,
    model_name: 'model-a',
    channel: 7,
  })
  client.clear()
})
