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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import traditionalChinese from '@/i18n/locales/zh-TW.json'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/time'
import { useAuthStore } from '@/stores/auth-store'
import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import { TokenActivityCard } from '../token-activity-card'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    children: React.ReactNode
    to: string
  }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))

vi.mock('@visactor/react-vchart', () => ({
  VChart: () => null,
}))

vi.mock('@/lib/use-chart-theme', () => ({
  useChartTheme: () => ({ resolvedTheme: 'light', themeReady: true }),
}))

vi.mock('@/hooks/use-sidebar-config', () => ({
  useIsSidebarModuleVisible: () => true,
}))

const dailyUsage = [
  {
    day: '2025-11-12',
    total_tokens: 250,
    user_cost: 500_000,
    request_count: 1,
  },
  {
    day: '2026-11-10',
    total_tokens: 300,
    user_cost: 1_000_000,
    request_count: 2,
  },
  {
    day: '2026-11-11',
    total_tokens: 500,
    user_cost: 2_000_000,
    request_count: 4,
  },
]
const topModels = [
  {
    model_name: 'claude-sonnet-4',
    request_count: 4,
    total_tokens: 500,
    user_cost: 2_000_000,
  },
  {
    model_name: 'gpt-5',
    request_count: 2,
    total_tokens: 300,
    user_cost: 1_000_000,
  },
]

let queryClient: QueryClient

function renderCard() {
  return render(
    <QueryClientProvider client={queryClient}>
      <TokenActivityCard />
    </QueryClientProvider>
  )
}

function mockUsage() {
  let activeRequests = 0
  let peakRequests = 0
  const requests = vi
    .spyOn(api, 'get')
    .mockImplementation(async (_, config) => {
      activeRequests++
      peakRequests = Math.max(peakRequests, activeRequests)
      await Promise.resolve()
      activeRequests--
      const params = config?.params as {
        start_timestamp: number
        end_timestamp: number
      }
      const start = formatDate(params.start_timestamp)
      const end = formatDate(params.end_timestamp)
      return {
        data: {
          success: true,
          data: {
            daily: dailyUsage.filter(
              (day) => day.day >= start && day.day <= end
            ),
            models: topModels,
          },
        },
      }
    })
  return { requests, peakRequests: () => peakRequests }
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 10, 11, 15).getTime())
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  useAuthStore.getState().auth.setUser({ id: 7, username: 'user', role: 1 })
  useSystemConfigStore.getState().setConfig({
    currency: {
      ...DEFAULT_CURRENCY_CONFIG,
      quotaDisplayType: 'CUSTOM',
      customCurrencySymbol: '🥚',
      customCurrencyExchangeRate: 1,
    },
  })
})

afterEach(async () => {
  queryClient.clear()
  useAuthStore.getState().auth.reset()
  useSystemConfigStore.getState().setConfig({
    currency: { ...DEFAULT_CURRENCY_CONFIG },
  })
  vi.restoreAllMocks()
  await i18next.changeLanguage('en')
  i18next.removeResourceBundle('zhTW', 'translation')
})

describe('token activity calendar', () => {
  it('displays custom currency spend summary, top models, and 365-day streak stats', async () => {
    const { requests, peakRequests } = mockUsage()
    renderCard()

    expect(
      await screen.findByRole('button', { name: 'Nov 11, 2026: 🥚 4' })
    ).toBeInTheDocument()
    expect(screen.getByText('claude-sonnet-4')).toBeInTheDocument()
    expect(screen.getByText('gpt-5')).toBeInTheDocument()
    expect(
      screen.getByText('Longest streak').nextElementSibling
    ).toHaveTextContent('2 days')
    expect(screen.getByText('Total').nextElementSibling).toHaveTextContent(
      '🥚 7'
    )

    // 1 window summary request + 12 bounded 31-day heatmap chunks
    expect(requests.mock.calls).toHaveLength(13)
    expect(peakRequests()).toBeLessThanOrEqual(4)

    const yearRanges = requests.mock.calls
      .slice(1)
      .map(
        ([, config]) =>
          config?.params as {
            start_timestamp: number
            end_timestamp: number
          }
      )
      .sort((left, right) => left.start_timestamp - right.start_timestamp)
    expect(yearRanges).toHaveLength(12)
    expect(yearRanges[0].start_timestamp).toBe(
      new Date(2025, 10, 12).getTime() / 1000
    )
    expect(yearRanges.at(-1)?.end_timestamp).toBe(
      new Date(2026, 10, 11, 23, 59, 59).getTime() / 1000
    )
    for (const [index, range] of yearRanges.entries()) {
      expect(range.end_timestamp - range.start_timestamp).toBeLessThanOrEqual(
        31 * 86400
      )
      if (index > 0) {
        expect(range.start_timestamp).toBe(
          yearRanges[index - 1].end_timestamp + 1
        )
      }
    }
  })

  it('switches to tokens and supports pointer and keyboard navigation', async () => {
    const user = userEvent.setup()
    mockUsage()
    renderCard()

    await screen.findByRole('button', { name: 'Nov 11, 2026: 🥚 4' })
    await user.click(screen.getByRole('tab', { name: 'Tokens' }))

    const todayButton = await screen.findByRole('button', {
      name: 'Nov 11, 2026: 500 tokens',
    })
    const yesterdayButton = screen.getByRole('button', {
      name: 'Nov 10, 2026: 300 tokens',
    })
    const emptyButton = screen.getByRole('button', {
      name: 'Nov 9, 2026: 0 tokens',
    })
    expect(todayButton).toHaveAttribute('aria-pressed', 'true')
    expect(todayButton).toHaveAttribute('data-level', '4')
    expect(yesterdayButton).toHaveAttribute('data-level', '3')
    expect(emptyButton).toHaveAttribute('data-level', '0')

    fireEvent.click(yesterdayButton)
    expect(yesterdayButton).toHaveAttribute('aria-pressed', 'true')
    expect(todayButton).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText('Nov 10, 2026: 300 tokens')).toBeInTheDocument()

    fireEvent.keyDown(yesterdayButton, { key: 'ArrowUp' })
    expect(emptyButton).toHaveFocus()
    expect(emptyButton).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Nov 9, 2026: 0 tokens')).toBeInTheDocument()
    const calendar = screen.getByRole('grid', {
      name: 'Token activity calendar',
    })
    expect(calendar.querySelectorAll('button[tabindex="0"]')).toHaveLength(1)
  })

  it('keeps the calendar usable when there is no recorded usage', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: { success: true, data: { daily: [], models: [] } },
    })
    renderCard()

    expect(
      await screen.findByRole('button', { name: 'Nov 11, 2026: 🥚 0' })
    ).toBeInTheDocument()
    expect(
      screen.getByText('Longest streak').nextElementSibling
    ).toHaveTextContent('0 days')
    expect(screen.getByText('No usage during this period')).toBeInTheDocument()
  })

  it('updates date and number labels when the interface language changes', async () => {
    const user = userEvent.setup()
    mockUsage()
    renderCard()

    await screen.findByRole('button', { name: 'Nov 11, 2026: 🥚 4' })
    await user.click(screen.getByRole('tab', { name: 'Tokens' }))
    await screen.findByRole('button', { name: 'Nov 11, 2026: 500 tokens' })

    i18next.addResourceBundle(
      'zhTW',
      'translation',
      traditionalChinese.translation
    )
    await act(async () => {
      await i18next.changeLanguage('zhTW')
    })

    expect(
      screen.getByRole('button', { name: '2026年11月11日：500 個 Token' })
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('offers a retry instead of reporting a partial total when a request fails', async () => {
    let failCount = 2
    vi.spyOn(api, 'get').mockImplementation(async () => {
      if (failCount > 0) {
        failCount--
        return { data: { success: false, message: 'Unavailable' } }
      }
      return { data: { success: true, data: { daily: [], models: [] } } }
    })
    renderCard()

    expect(
      (await screen.findAllByText('Failed to load usage details')).length
    ).toBeGreaterThan(0)
    expect(screen.queryByText('Longest streak')).not.toBeInTheDocument()
    const retryButtons = screen.getAllByRole('button', { name: 'Retry' })
    for (const button of retryButtons) {
      fireEvent.click(button)
    }
    expect(
      await screen.findByRole('button', { name: 'Nov 11, 2026: 🥚 0' })
    ).toBeInTheDocument()
  })

  it('stops requesting further ranges after leaving the page', async () => {
    const releases: Array<() => void> = []
    const requests = vi.spyOn(api, 'get').mockImplementation(async () => {
      await new Promise<void>((resolve) => releases.push(resolve))
      return { data: { success: true, data: { daily: [], models: [] } } }
    })
    const view = renderCard()

    await waitFor(() => expect(requests).toHaveBeenCalledTimes(4))
    view.unmount()
    await act(async () => {
      releases.forEach((release) => release())
    })
    expect(requests).toHaveBeenCalledTimes(4)
  })

  it('starts scrolled to the most recent dates on narrow screens', async () => {
    mockUsage()
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(1000)
    renderCard()

    await screen.findByRole('button', { name: 'Nov 11, 2026: 🥚 4' })
    const scroller = screen.getByRole('region', {
      name: 'Token activity calendar',
    })
    expect(scroller).toHaveClass('overflow-x-auto')
    await waitFor(() => expect(scroller.scrollLeft).toBe(1000))
  })

  it('moves today forward after local midnight', async () => {
    mockUsage()
    renderCard()

    await screen.findByRole('button', { name: 'Nov 11, 2026: 🥚 4' })
    vi.mocked(Date.now).mockReturnValue(
      new Date(2026, 10, 12, 0, 0, 1).getTime()
    )
    fireEvent(document, new Event('visibilitychange'))

    expect(
      await screen.findByRole('button', { name: 'Nov 12, 2026: 🥚 0' })
    ).toHaveAttribute('aria-pressed', 'true')
  })
})
