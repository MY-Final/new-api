/* Copyright (C) 2023-2026 QuantumNous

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
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { AnnouncementItem } from '@/features/dashboard/types'
import en from '@/i18n/locales/en.json'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { AnnouncementsPanel } from '../announcements-panel'

const statusState = vi.hoisted(() => ({
  previewCount: undefined as number | undefined,
}))

vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({
    status: {
      announcements_enabled: true,
      announcements: [],
      announcements_preview_count: statusState.previewCount,
    },
    loading: false,
  }),
}))

const i18n = createInstance()
await i18n.use(initReactI18next).init({
  lng: 'en',
  resources: { en },
  interpolation: { escapeValue: false },
})

const primaryContent = `# Latest pricing

| Plan | Price |
| --- | --- |
| Pro | $10 |
| Max | $30 |

Choose the plan that fits your workflow.`

const announcements: AnnouncementItem[] = [
  {
    id: 1,
    read_key: 'id:1',
    pinned: true,
    content: primaryContent,
    publishDate: '2026-11-01T13:00:00Z',
  },
  {
    id: 2,
    read_key: 'id:2',
    content: 'Older announcement one | summary',
    publishDate: '2026-10-29T19:57:52Z',
  },
  {
    id: 3,
    read_key: 'id:3',
    content: 'Older announcement two | summary',
    publishDate: '2026-10-20T22:34:17Z',
  },
  {
    id: 4,
    read_key: 'id:4',
    content: 'Older announcement three | summary',
    publishDate: '2026-10-10T08:00:00Z',
  },
]

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <AnnouncementsPanel />
      </I18nextProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  statusState.previewCount = undefined
  window.localStorage.clear()
  useAuthStore.getState().auth.setUser({ id: 1, username: 'user', role: 1 })
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: announcements },
  } as never)
  vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: null },
  } as never)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

test('renders the primary announcement as Markdown and folds older items', async () => {
  const user = userEvent.setup()
  renderPanel()

  expect(
    await screen.findByRole('heading', { name: 'Latest pricing' })
  ).toBeVisible()
  expect(screen.getByRole('table')).toHaveTextContent('Pro')
  expect(screen.getByRole('table')).toHaveTextContent('$30')
  expect(screen.getByText('4 unread')).toBeVisible()
  expect(screen.getByText('Older announcement one summary')).toBeVisible()
  expect(screen.getByText('Older announcement two summary')).toBeVisible()
  expect(
    screen.queryByText('Older announcement three summary')
  ).not.toBeInTheDocument()

  const showMore = screen.getByRole('button', { name: 'Show more' })
  expect(showMore).toHaveAttribute('aria-expanded', 'false')
  await user.click(showMore)
  expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
    'aria-expanded',
    'true'
  )

  await user.click(screen.getByRole('button', { name: 'View all (4)' }))
  expect(screen.getByText('Older announcement three summary')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Collapse' }))
  expect(
    screen.queryByText('Older announcement three summary')
  ).not.toBeInTheDocument()
})

test('uses the configured preview count before expanding all announcements', async () => {
  statusState.previewCount = 2
  renderPanel()

  expect(await screen.findByText('4 unread')).toBeVisible()
  expect(screen.getByText('Older announcement one summary')).toBeVisible()
  expect(
    screen.queryByText('Older announcement two summary')
  ).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'View all (4)' })).toBeVisible()
})

test('opens the wider details dialog and marks the announcement read', async () => {
  const user = userEvent.setup()
  renderPanel()

  expect(await screen.findByText('4 unread')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'View details' }))

  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('Announcement Details')).toBeVisible()
  expect(within(dialog).getByRole('heading', { name: 'Content' })).toBeVisible()
  expect(within(dialog).getByRole('table')).toBeVisible()
  expect(await screen.findByText('3 unread')).toBeVisible()
  expect(api.post).toHaveBeenCalledWith('/api/user/self/announcements/read', {
    keys: ['id:1'],
  })
})
