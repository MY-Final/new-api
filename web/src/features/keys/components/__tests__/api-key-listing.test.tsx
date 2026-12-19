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
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { Toaster, toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import zh from '@/i18n/locales/zh.json'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'
import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import { apiKeySchema, type ApiKey } from '../../types'
import { ApiKeyQuotaCell } from '../api-key-quota-cell'
import { useApiKeysColumns } from '../api-keys-columns'
import { ApiKeysDialogs } from '../api-keys-dialogs'
import { ApiKeysPrimaryButtons } from '../api-keys-primary-buttons'
import { ApiKeysProvider } from '../api-keys-provider'
import { ApiKeysTable } from '../api-keys-table'

const now = 1_700_000_000_000
const testCurrency = {
  ...DEFAULT_CURRENCY_CONFIG,
  quotaDisplayType: 'USD' as const,
}
const key = apiKeySchema.parse({
  id: 7,
  name: 'production',
  key: 'demo********1234',
  status: 1,
  remain_quota: 40_000_000,
  used_quota: 60_000_000,
  unlimited_quota: false,
  expired_time: -1,
  created_time: 0,
  accessed_time: 0,
  group: 'default',
  model_limits_enabled: false,
})
const i18n = createInstance()
await i18n.init({
  lng: 'en',
  resources: { en: { translation: {} } },
  initAsync: false,
})
const clients: QueryClient[] = []

function NameTable(props: { apiKey: ApiKey }) {
  const columns = useApiKeysColumns(now).filter(
    (column) => 'accessorKey' in column && column.accessorKey === 'name'
  )
  // oxlint-disable-next-line react/incompatible-library -- This fixture exercises the real TanStack Table instance without compiler memoization.
  const table = useReactTable({
    columns,
    data: [props.apiKey],
    getCoreRowModel: getCoreRowModel(),
  })
  return (
    <table>
      <thead>
        {table.getHeaderGroups().map((group) => (
          <tr key={group.id}>
            {group.headers.map((header) => (
              <th key={header.id}>
                {flexRender(
                  header.column.columnDef.header,
                  header.getContext()
                )}
              </th>
            ))}
          </tr>
        ))}
      </thead>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getVisibleCells().map((cell) => (
              <td key={cell.id}>
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function QuotaTable(props: { apiKey: ApiKey }) {
  const columns = useApiKeysColumns(now).filter(
    (column) => column.id === 'quota'
  )
  // oxlint-disable-next-line react/incompatible-library -- This fixture exercises the real TanStack Table instance without compiler memoization.
  const table = useReactTable({
    columns,
    data: [props.apiKey],
    getCoreRowModel: getCoreRowModel(),
  })
  return (
    <table>
      <thead>
        {table.getHeaderGroups().map((group) => (
          <tr key={group.id}>
            {group.headers.map((header) => (
              <th key={header.id}>
                {flexRender(
                  header.column.columnDef.header,
                  header.getContext()
                )}
              </th>
            ))}
          </tr>
        ))}
      </thead>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getVisibleCells().map((cell) => (
              <td key={cell.id}>
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function renderQuota(apiKey: ApiKey = key) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  })
  clients.push(client)
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <QuotaTable apiKey={apiKey} />
      </QueryClientProvider>
    </I18nextProvider>
  )
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  localStorage.clear()
  useSystemConfigStore.getState().setConfig({ currency: testCurrency })
  vi.spyOn(api, 'get').mockResolvedValue({ data: { success: true, data: {} } })
})
afterEach(() => {
  cleanup()
  toast.dismiss()
  localStorage.clear()
  clients.splice(0).forEach((client) => client.clear())
  useSystemConfigStore.getState().setConfig({ currency: testCurrency })
})

it('shows the note and a left color border beside the API key name', () => {
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <NameTable
          apiKey={{ ...key, note: 'Production app', color: 'purple' }}
        />
      </QueryClientProvider>
    </I18nextProvider>
  )

  expect(screen.getByText('production')).toBeVisible()
  expect(screen.getByText('Production app')).toBeVisible()
  expect(screen.queryByText('Purple')).not.toBeInTheDocument()
  expect(screen.getByText('production').parentElement).toHaveClass('border-l-2')
  expect(screen.getByText('production').parentElement).toHaveStyle({
    borderLeftColor: 'var(--color-purple-500)',
  })
})

it('shows a custom hexadecimal left color border', () => {
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <NameTable apiKey={{ ...key, color: '#12abef' }} />
      </QueryClientProvider>
    </I18nextProvider>
  )

  expect(screen.getByText('production').parentElement).toHaveStyle({
    borderLeftColor: '#12abef',
  })
  expect(screen.queryByText('#12abef')).not.toBeInTheDocument()
})

it('shows desktop remaining and used amounts side by side without labels, with the currency only in the header', () => {
  renderQuota()
  expect(
    screen.getByRole('columnheader', { name: 'Quota ($)' })
  ).toBeInTheDocument()
  const trigger = screen.getByRole('button', {
    name: /Remaining 80; Remaining percentage 40%; Used amount 120/,
  })
  expect(trigger).toHaveTextContent('80120')
  expect(trigger).not.toHaveTextContent(/Remaining|Used amount/)
  expect(
    trigger.querySelector('[data-slot="api-key-quota-values"]')
  ).toHaveClass('grid-cols-2')
  expect(within(trigger).getByText('80')).toHaveClass('text-left')
  expect(within(trigger).getByText('120')).toHaveClass('text-right')
  expect(trigger.parentElement).toHaveClass('max-w-45')
  expect(trigger).not.toHaveTextContent('$')
  expect(trigger.querySelector('svg')).toBeNull()
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40')
})

it.each([
  ['unused', 500000, 0, 100, 'text-emerald-500'],
  ['low remaining', 150000, 350000, 30, 'text-amber-500'],
  ['critical remaining', 50000, 450000, 10, 'text-rose-500'],
  ['exhausted', 0, 500000, 0, null],
  ['overdrawn', -50000, 500000, 0, null],
  ['zero total', 0, 0, 0, null],
  ['negative total', -500000, 100000, 0, null],
])(
  'renders the %s progress without invalid values or hiding negative balances',
  (_label, remaining, used, percentage, color) => {
    renderQuota({ ...key, remain_quota: remaining, used_quota: used })
    const button = screen.getByRole('button')
    const progress = screen.getByRole('progressbar')
    expect(progress).toHaveAttribute('aria-valuenow', String(percentage))
    if (color) expect(progress).toHaveClass(color)
    if (remaining < 0) {
      expect(
        within(button).getByText(remaining === -500000 ? '-1' : '-0.1')
      ).toHaveClass('text-destructive')
    }
  }
)

it('shows unlimited with cumulative usage and explains it on demand', async () => {
  renderQuota({ ...key, unlimited_quota: true })
  const button = screen.getByRole('button', { name: /Unlimited/ })
  expect(button).toHaveTextContent('Unlimited')
  expect(button).toHaveTextContent('Unlimited120')
  expect(button).not.toHaveTextContent(/Remaining|Used amount/)
  expect(within(button).getByText('Unlimited')).toHaveClass('text-left')
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  await userEvent.click(button)
  const detail = await screen.findByRole('dialog')
  expect(within(detail).getByText('120')).toBeInTheDocument()
  expect(detail).toHaveTextContent(
    'This API key has no quota limit. Requests still require available wallet or subscription quota.'
  )
})

it('keeps small custom-currency amounts exact and shows full values in the detail', async () => {
  useSystemConfigStore.getState().setConfig({
    currency: {
      ...DEFAULT_CURRENCY_CONFIG,
      quotaDisplayType: 'CUSTOM',
      customCurrencySymbol: '🐱',
    },
  })
  renderQuota({ ...key, remain_quota: 1900, used_quota: 1100 })
  expect(
    screen.getByRole('columnheader', { name: 'Quota (🐱)' })
  ).toBeInTheDocument()
  const button = screen.getByRole('button')
  expect(button).toHaveTextContent('0.0038')
  expect(button).not.toHaveTextContent('🐱')
  await userEvent.click(button)
  const detail = await screen.findByRole('dialog')
  expect(within(detail).getByText('0.0022')).toBeInTheDocument()
  expect(within(detail).getByText('0.006')).toBeInTheDocument()
})

it.each([
  ['disabled', { status: 2 }],
  ['expired status', { status: 3 }],
  ['exhausted status', { status: 4 }],
  ['expired timestamp', { expired_time: now / 1000 - 1 }],
])('renders the %s progress bar in a neutral color', (_label, overrides) => {
  renderQuota({ ...key, ...overrides })
  expect(screen.getByRole('progressbar')).toHaveClass(
    'text-muted-foreground/60'
  )
})

it('recalculates the progress when remaining quota is edited', () => {
  const { rerender } = render(
    <I18nextProvider i18n={i18n}>
      <ApiKeyQuotaCell apiKey={key} now={now} />
    </I18nextProvider>
  )
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40')
  rerender(
    <I18nextProvider i18n={i18n}>
      <ApiKeyQuotaCell
        apiKey={{ ...key, remain_quota: 90_000_000 }}
        now={now}
      />
    </I18nextProvider>
  )
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '60')
  expect(screen.getByText('180')).toBeInTheDocument()
})

it('opens details with the keyboard and restores focus when Escape closes them', async () => {
  renderQuota()
  const user = userEvent.setup()
  const button = screen.getByRole('button')
  act(() => button.focus())
  await user.keyboard('{Enter}')
  const detail = await screen.findByRole('dialog')
  expect(within(detail).getByText('80')).toBeInTheDocument()
  expect(within(detail).getByText('120')).toBeInTheDocument()
  expect(within(detail).getByText('200')).toBeInTheDocument()
  expect(within(detail).getByText('Remaining percentage')).toBeInTheDocument()
  expect(within(detail).getByText('40%')).toBeInTheDocument()
  await user.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  expect(button).toHaveFocus()
})

it('keeps a long amount within its column while showing the full amount in details', async () => {
  renderQuota({ ...key, remain_quota: 123456789000000, used_quota: 0 })
  const button = screen.getByRole('button')
  expect(button).toHaveClass('w-full', 'min-w-0')
  expect(within(button).getByText('246,913,578')).toHaveClass('truncate')
  await userEvent.click(button)
  expect(
    within(await screen.findByRole('dialog')).getAllByText('246,913,578')
  ).toHaveLength(2)
})

function KeysPage() {
  return (
    <ApiKeysProvider>
      <ApiKeysPrimaryButtons />
      <ApiKeysTable />
      <ApiKeysDialogs />
      <Toaster />
    </ApiKeysProvider>
  )
}

async function renderKeysPage(
  status = 1,
  overrides: Partial<ApiKey> = {},
  statusData: Record<string, unknown> = {},
  initialItems?: ApiKey[]
) {
  let currentKey = { ...key, status, ...overrides }
  vi.mocked(api.get).mockImplementation(async (url) => {
    if (url.startsWith('/api/token/search')) {
      return {
        data: { success: true, data: { items: [], total: 0 } },
      }
    }
    if (url === '/api/token/auto-groups') {
      return {
        data: { success: true, data: { groups: [], max_count: 3 } },
      }
    }
    if (url === `/api/token/${currentKey.id}`) {
      return { data: { success: true, data: currentKey } }
    }
    if (url === '/api/token/group-categories') {
      return {
        data: {
          success: true,
          data: {
            categories: [
              {
                id: 'text',
                name: 'Text models',
                icon: 'OpenAI',
                color: '#224466',
                sort: 1,
              },
            ],
            groups: { default: ['text'] },
          },
        },
      }
    }
    if (url === '/api/token/group-health') {
      const samples = Array.from({ length: 10 }, (_, i) => ({
        at: 1700000000 + i,
        ok: i !== 6,
      }))
      return {
        data: { success: true, data: { default: { samples, ttft_ms: 1240 } } },
      }
    }
    if (url === '/api/pricing') {
      return {
        data: {
          success: true,
          vendors: [],
          data: [{ model_name: 'gpt-4o', enable_groups: ['default'] }],
        },
      }
    }
    if (url.startsWith('/api/token/')) {
      const items = initialItems ?? [currentKey]
      return {
        data: { success: true, data: { items, total: items.length } },
      }
    }
    if (url === '/api/user/models') {
      return { data: { success: true, data: [] } }
    }
    if (url === '/api/user/self/groups') {
      return {
        data: {
          success: true,
          data: { default: { desc: 'Standard', ratio: 1 } },
        },
      }
    }
    return { data: { success: true, data: { default: { ratio: 1 } } } }
  })
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: { key: 'fake-key-for-test-only' } },
  })
  const put = vi.spyOn(api, 'put').mockImplementation(async (_url, data) => {
    const update = data as { id: number; status: number }
    currentKey = { ...currentKey, status: update.status }
    return { data: { success: true, data: currentKey } }
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(['status'], statusData)
  clients.push(client)
  const root = createRootRoute()
  const auth = createRoute({ getParentRoute: () => root, id: '_authenticated' })
  const keysRoute = createRoute({
    getParentRoute: () => auth,
    path: 'keys/',
    component: KeysPage,
  })
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([keysRoute])]),
    history: createMemoryHistory({ initialEntries: ['/keys/'] }),
  })
  await router.load()
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>
  )
  if (initialItems) {
    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith(
        expect.stringContaining('/api/token/')
      )
    )
  } else {
    await screen.findByText(currentKey.name)
  }
  return { post, put, client }
}

it('shares current group history between inherited and explicit keys, with no update on history clicks', async () => {
  useAuthStore
    .getState()
    .auth.setUser({ id: 7, username: 'user', role: 1, group: 'default' })
  try {
    const { put } = await renderKeysPage(1, {}, {}, [
      key,
      { ...key, id: 8, name: 'Inherited key', group: '' },
    ])
    const histories = await screen.findAllByRole('img', {
      name: /Last 10 requests/,
    })
    expect(histories).toHaveLength(2)
    expect(screen.getAllByText('90%')).toHaveLength(2)
    expect(await screen.findAllByTitle('Text models')).toHaveLength(2)
    expect(screen.queryByTitle('OpenAI')).toBeNull()
    await userEvent.click(histories[0].children[19])
    expect(await screen.findByText('4 succeeded · 1 failed')).toBeVisible()
    expect(screen.queryByPlaceholderText('Search...')).toBeNull()
    expect(put).not.toHaveBeenCalled()
    expect(
      vi
        .mocked(api.get)
        .mock.calls.filter(([url]) => url === '/api/token/group-health')
    ).toHaveLength(1)
  } finally {
    act(() => useAuthStore.getState().auth.setUser(null))
  }
})

it('combines creation and last use while keeping expiry, models and IP restrictions separate', async () => {
  await renderKeysPage()
  for (const name of ['Name', 'API Key', 'Group', 'Models', 'IP Restriction']) {
    expect(screen.getByRole('columnheader', { name })).toBeInTheDocument()
  }
  expect(screen.getByRole('columnheader', { name: 'Time' })).toBeInTheDocument()
  expect(
    screen.getByRole('columnheader', { name: 'Expires' })
  ).toBeInTheDocument()
  const timeCell = screen.getByRole('cell', { name: /Created.*Last Used/ })
  expect(within(timeCell).getByText('Last Used')).toBeInTheDocument()
  const quotaHeader = screen.getByRole('columnheader', { name: 'Quota ($)' })
  const quotaTrigger = screen.getByRole('button', {
    name: /Remaining 80; Remaining percentage 40%; Used amount 120/,
  })
  expect(quotaHeader).not.toHaveClass('pr-8')
  expect(quotaTrigger.closest('td')).not.toHaveClass('pr-8')
})

it('copies an API endpoint when its labeled address is clicked', async () => {
  const endpoints = [
    { name: '默认', url: 'https://kuncode.120403.xyz' },
    { name: '直连', url: 'https://wcnmb.fun' },
  ]
  await renderKeysPage(1, {}, { api_base_endpoints: endpoints })

  const endpointRegion = screen.getByLabelText('API endpoints')
  const rows = within(endpointRegion).getAllByRole('listitem')
  expect(rows).toHaveLength(endpoints.length)
  const user = userEvent.setup()
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  for (const [index, endpoint] of endpoints.entries()) {
    expect(rows[index]).toHaveTextContent(endpoint.name)
    expect(rows[index]).toHaveTextContent(endpoint.url)
    expect(
      within(rows[index]).getByRole('button', {
        name: `Copy API endpoint: ${endpoint.url}`,
      })
    ).toBeVisible()
  }
  expect(within(endpointRegion).queryByRole('link')).not.toBeInTheDocument()

  await user.click(
    within(rows[0]).getByRole('button', {
      name: `Copy API endpoint: ${endpoints[0].url}`,
    })
  )
  expect(copy).toHaveBeenCalledWith(endpoints[0].url)
  expect(
    await within(rows[0]).findByRole('button', { name: 'Copied' })
  ).toBeVisible()
})

it('hides the Canvas import button when Canvas is hidden in the sidebar', async () => {
  await renderKeysPage(
    1,
    {},
    {
      SidebarModulesAdmin: JSON.stringify({ chat: { canvas: false } }),
    }
  )

  expect(
    screen.queryByRole('button', { name: 'Import to Canvas' })
  ).not.toBeInTheDocument()
})

it('hides the API endpoint row when no endpoints are configured', async () => {
  await renderKeysPage()
  expect(screen.queryByLabelText('API endpoints')).not.toBeInTheDocument()
})

it('restores dates hidden by the old default and preserves unrelated column preferences', async () => {
  localStorage.setItem(
    'api-keys:column-visibility',
    JSON.stringify({
      created_time: false,
      accessed_time: false,
      expired_time: false,
      model_limits: false,
    })
  )
  await renderKeysPage()
  expect(screen.getByRole('columnheader', { name: 'Time' })).toBeInTheDocument()
  expect(
    screen.getByRole('columnheader', { name: 'Expires' })
  ).toBeInTheDocument()
  expect(
    screen.queryByRole('columnheader', { name: 'Models' })
  ).not.toBeInTheDocument()
})

it.each([
  [1, 'Disable', 2, 'Disabled'],
  [2, 'Enable', 1, 'Enabled'],
])(
  'keeps status %s toggling at its original row button without fetching a full key',
  async (status, action, nextStatus, nextLabel) => {
    const { post, put } = await renderKeysPage(status)
    const user = userEvent.setup()
    const button = screen.getByRole('button', { name: action })
    act(() => button.focus())
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('/api/token/?status_only=true', {
        id: 7,
        status: nextStatus,
      })
    )
    await screen.findByText(nextLabel)
    expect(post).not.toHaveBeenCalled()
  }
)

it('keeps expired status when the server refuses reactivation', async () => {
  const { put, post } = await renderKeysPage(3)
  put.mockResolvedValue({ data: { success: false, message: 'Token expired' } })
  await userEvent.click(screen.getByRole('button', { name: 'Enable' }))
  await screen.findByText('Token expired')
  expect(screen.getByText('Expired')).toBeInTheDocument()
  expect(screen.queryByText('Enabled')).not.toBeInTheDocument()
  expect(post).not.toHaveBeenCalled()
})

it.each([true, false])(
  'fetches a full key only on explicit copy and honors permission success=%s',
  async (success) => {
    const user = userEvent.setup()
    const { post } = await renderKeysPage()
    post.mockResolvedValue(
      success
        ? { data: { success: true, data: { key: 'fake-key-for-test-only' } } }
        : { data: { success: false, message: 'Verification required' } }
    )
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(post).not.toHaveBeenCalled()
    await user.click(screen.getByRole('menuitem', { name: 'Copy Key' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/token/7/key'))
    if (success) {
      await waitFor(() =>
        expect(copy).toHaveBeenCalledWith('sk-fake-key-for-test-only')
      )
    } else {
      await screen.findByText('Verification required')
      expect(copy).not.toHaveBeenCalled()
    }
  }
)

it('keeps client imports outside the overflow menu', async () => {
  const { post } = await renderKeysPage()
  const user = userEvent.setup()

  expect(screen.getByRole('button', { name: 'CC Switch' })).toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Import to Canvas' })
  ).toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Import to Magpie' })
  ).toBeInTheDocument()
  expect(post).not.toHaveBeenCalled()

  await user.click(screen.getByRole('button', { name: 'Open menu' }))
  expect(
    screen.queryByRole('menuitem', { name: 'CC Switch' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('menuitem', { name: 'Import to Canvas' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('menuitem', { name: 'Import to Magpie' })
  ).not.toBeInTheDocument()
  await user.keyboard('{Escape}')

  await user.click(screen.getByRole('button', { name: 'CC Switch' }))
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/token/7/key'))
})

it('fetches the full API key before opening the Magpie import dialog', async () => {
  const { post } = await renderKeysPage()
  const user = userEvent.setup()

  expect(post).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Import to Magpie' }))

  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/token/7/key'))
  const magpieDialog = await screen.findByRole('dialog', {
    name: 'Import to Magpie',
  })
  expect(within(magpieDialog).getByLabelText('Name')).toHaveValue('production')
})

it('opens an AstrLink link with fetched group models for an unlimited key', async () => {
  const user = userEvent.setup()
  const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
  const { post } = await renderKeysPage(
    1,
    {
      name: '测试gpt',
      group: 'gpt-ultrafast',
      model_limits_enabled: false,
      model_limits: '',
    },
    {
      system_name: 'New API',
      server_address: 'https://relay.example.com/',
    }
  )
  const getSpy = vi.mocked(api.get)
  const previousImpl = getSpy.getMockImplementation()
  getSpy.mockImplementation(async (url, config) => {
    if (url === '/api/user/models') {
      return {
        data: { success: true, data: ['gpt-5.4', 'gpt-5.4-mini'] },
      }
    }
    return previousImpl
      ? previousImpl(url, config)
      : { data: { success: true, data: {} } }
  })

  try {
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(post).not.toHaveBeenCalled()
    await user.click(screen.getByRole('menuitem', { name: 'AstrLink' }))

    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/token/7/key'))
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1))
    expect(getSpy).toHaveBeenCalledWith('/api/user/models', {
      params: { group: 'gpt-ultrafast' },
    })

    const [openedUrl, target, features] = openSpy.mock.calls[0]
    expect(target).toBe('_blank')
    expect(features).toBe('noopener')
    expect(String(openedUrl)).toMatch(/^astrlink:\/\/v1\/providers\/import\?/)
    const params = new URLSearchParams(
      String(openedUrl).slice('astrlink://v1/providers/import?'.length)
    )
    expect(params.get('kind')).toBe('newapi')
    expect(params.get('name')).toBe('New API - 测试gpt')
    expect(params.get('base_url')).toBe('https://relay.example.com')
    expect(params.get('api_key')).toBe('sk-fake-key-for-test-only')
    expect(params.get('models')).toBe('gpt-5.4,gpt-5.4-mini')
  } finally {
    openSpy.mockRestore()
  }
})

it('uses explicit model limits for AstrLink without fetching user models', async () => {
  const user = userEvent.setup()
  const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
  const { post } = await renderKeysPage(
    1,
    {
      name: '限定模型',
      group: 'default',
      model_limits_enabled: true,
      model_limits: 'gpt-5.4,claude-sonnet-4-6',
    },
    {
      system_name: 'New API',
      server_address: 'https://relay.example.com/',
    }
  )
  const getSpy = vi.mocked(api.get)
  getSpy.mockClear()

  try {
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    await user.click(screen.getByRole('menuitem', { name: 'AstrLink' }))

    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/token/7/key'))
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1))
    expect(getSpy).not.toHaveBeenCalledWith(
      '/api/user/models',
      expect.anything()
    )
    expect(getSpy).not.toHaveBeenCalledWith('/api/user/models')

    const params = new URLSearchParams(
      String(openSpy.mock.calls[0][0]).slice(
        'astrlink://v1/providers/import?'.length
      )
    )
    expect(params.get('models')).toBe('gpt-5.4,claude-sonnet-4-6')
  } finally {
    openSpy.mockRestore()
  }
})

it('merges models across custom auto_groups and still opens AstrLink if model lookup fails', async () => {
  const user = userEvent.setup()
  const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
  await renderKeysPage(
    1,
    {
      name: '自动分组',
      group: 'auto',
      auto_groups: ['vip', 'default'],
      model_limits_enabled: false,
    },
    {
      server_address: 'https://relay.example.com',
    }
  )
  const getSpy = vi.mocked(api.get)
  const previousImpl = getSpy.getMockImplementation()
  getSpy.mockImplementation(async (url, config) => {
    if (url === '/api/user/models') {
      const group = (config as { params?: { group?: string } } | undefined)
        ?.params?.group
      if (group === 'vip') {
        return { data: { success: true, data: ['claude-opus-4-6', 'gpt-5.4'] } }
      }
      if (group === 'default') {
        return { data: { success: true, data: ['gpt-5.4', 'deepseek-chat'] } }
      }
    }
    return previousImpl
      ? previousImpl(url, config)
      : { data: { success: true, data: {} } }
  })

  try {
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    await user.click(screen.getByRole('menuitem', { name: 'AstrLink' }))

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1))
    const params = new URLSearchParams(
      String(openSpy.mock.calls[0][0]).slice(
        'astrlink://v1/providers/import?'.length
      )
    )
    expect(params.get('models')).toBe('claude-opus-4-6,gpt-5.4,deepseek-chat')

    // Degrade cleanly if model lookup rejects on a later click.
    openSpy.mockClear()
    getSpy.mockImplementation(async (url, config) => {
      if (url === '/api/user/models') {
        throw new Error('network error')
      }
      return previousImpl
        ? previousImpl(url, config)
        : { data: { success: true, data: {} } }
    })
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    await user.click(screen.getByRole('menuitem', { name: 'AstrLink' }))
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1))
    const degradedParams = new URLSearchParams(
      String(openSpy.mock.calls[0][0]).slice(
        'astrlink://v1/providers/import?'.length
      )
    )
    expect(degradedParams.has('models')).toBe(false)
  } finally {
    openSpy.mockRestore()
  }
})

it('does not open AstrLink when resolving the API key fails', async () => {
  const user = userEvent.setup()
  const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
  const { post } = await renderKeysPage()
  post.mockResolvedValue({
    data: { success: false, message: 'Verification required' },
  })

  try {
    await user.click(screen.getByRole('button', { name: 'Open menu' }))
    await user.click(screen.getByRole('menuitem', { name: 'AstrLink' }))

    await screen.findByText('Verification required')
    expect(openSpy).not.toHaveBeenCalled()
  } finally {
    openSpy.mockRestore()
  }
})

it('keeps full mobile information without group or quota section headings', async () => {
  const matchMedia = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    ...matchMedia(query),
    matches: query.includes('max-width'),
  }))
  i18n.addResourceBundle('zh', 'translation', zh.translation)
  await i18n.changeLanguage('zh')
  try {
    await renderKeysPage()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByText('额度 ($)')).not.toBeInTheDocument()
    expect(screen.getByText('($)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /剩余 80;/ })).toBeInTheDocument()
    expect(screen.getByText('80')).toBeInTheDocument()
    expect(screen.getByText('120')).toBeInTheDocument()
    expect(screen.getByText(zh.translation['Created'])).toBeInTheDocument()
    expect(screen.getByText(zh.translation['Last Used'])).toBeInTheDocument()
    expect(screen.getByText(zh.translation['Expires'])).toBeInTheDocument()
    expect(
      screen.queryByText(zh.translation['Group'], { exact: true })
    ).not.toBeInTheDocument()
    expect(screen.getByText('default')).toBeInTheDocument()
    expect(screen.getByText('1x')).toBeInTheDocument()
    expect(screen.getByText(zh.translation['Models'])).toBeInTheDocument()
    expect(
      screen.getByText(zh.translation['IP Restriction'])
    ).toBeInTheDocument()
  } finally {
    await i18n.changeLanguage('en')
  }
})

it('keeps mobile quota readable and opens complete model and IP restrictions by tapping', async () => {
  const matchMedia = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    ...matchMedia(query),
    matches: query.includes('max-width'),
  }))
  await renderKeysPage(1, {
    name: 'production-with-a-long-key-name',
    used_quota: 2245080000,
    unlimited_quota: true,
    model_limits_enabled: true,
    model_limits: 'model-alpha,model-beta-with-a-long-name',
    allow_ips: '192.0.2.1\n2001:db8::1',
  })
  const quota = screen.getByRole('button', {
    name: /Unlimited; Used amount 4,490.16/,
  })
  expect(quota).toHaveTextContent('Remaining($)UnlimitedUsed amount4,490.16')
  expect(quota.parentElement).toHaveClass('w-full')
  expect(quota.parentElement).not.toHaveClass('max-w-45')
  expect(quota.querySelector('[data-slot="api-key-quota-values"]')).toHaveClass(
    'grid-cols-[auto_minmax(0,1fr)]'
  )
  expect(within(quota).getByText('Unlimited')).toHaveClass(
    'text-right',
    'text-sm',
    'font-normal'
  )
  expect(within(quota).getByText('4,490.16')).toHaveClass(
    'tabular-nums',
    'text-sm',
    'font-normal',
    'text-right'
  )
  await userEvent.click(screen.getByRole('button', { name: /Models: 2 model/ }))
  let details = await screen.findByRole('dialog')
  expect(within(details).getByText('model-alpha')).toBeVisible()
  expect(within(details).getByText('model-beta-with-a-long-name')).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await userEvent.click(
    screen.getByRole('button', { name: /IP Restriction: 2 IP/ })
  )
  details = await screen.findByRole('dialog')
  expect(within(details).getByText('192.0.2.1')).toBeVisible()
  expect(within(details).getByText('2001:db8::1')).toBeVisible()
})

it('opens a single scrolling create form with fixed actions from the empty state', async () => {
  await renderKeysPage(1, {}, {}, [])
  await screen.findByText('No API Keys Found')

  const emptyState = document.querySelector('[data-slot="empty"]')
  expect(emptyState).not.toBeNull()
  const emptyAction = within(emptyState as HTMLElement).getByRole('button', {
    name: 'Create API Key',
  })
  const user = userEvent.setup()
  await user.click(emptyAction)

  const dialog = await screen.findByRole('dialog', { name: 'Create API Key' })
  const editor = within(dialog)
  expect(dialog).toHaveClass(
    'sm:w-[800px]',
    'sm:max-w-[calc(100%-2rem)]',
    'h-[700px]',
    'overflow-y-hidden'
  )
  expect(dialog.style.getPropertyValue('--dialog-content-height')).toBe('100%')
  const body = dialog.querySelector('[data-slot="dialog-body"]')
  expect(body).toHaveClass('overflow-y-auto')
  expect(body).toContainElement(editor.getByLabelText('Name'))
  expect(body).toContainElement(editor.getByLabelText('Quantity'))
  expect(editor.queryByRole('tablist')).toBeNull()
  const save = editor.getByRole('button', { name: 'Create API Key' })
  expect(dialog.querySelector('[data-slot="dialog-footer"]')).toContainElement(
    save
  )
  await waitFor(() => expect(save).toBeEnabled())
  const quantity = editor.getByLabelText('Quantity')
  expect(quantity).toBeEnabled()
  expect(quantity.closest('[data-slot="input-group"]')).toHaveClass(
    'has-disabled:opacity-100'
  )
  const expiry = editor.getByRole('button', { name: 'Expiration Time' })
  expect(expiry.closest('[data-slot="collapsible"]')).toBeNull()
  expect(
    editor
      .getByRole('switch', { name: 'Unlimited Quota' })
      .closest('[data-slot="collapsible"]')
  ).toContainElement(editor.getByRole('button', { name: /Quota Settings/ }))
  expect(editor.getByRole('button', { name: 'Decrease' })).toBeDisabled()
  await user.click(editor.getByRole('button', { name: 'Increase' }))
  expect(editor.getByLabelText('Quantity')).toHaveValue(2)
  await user.click(editor.getByRole('button', { name: 'Decrease' }))
  expect(editor.getByLabelText('Quantity')).toHaveValue(1)
})

it('reopens quota settings and focuses an invalid rolling limit when saving', async () => {
  const { post } = await renderKeysPage()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Create API Key' }))
  const dialog = await screen.findByRole('dialog', { name: 'Create API Key' })
  const editor = within(dialog)
  const save = editor.getByRole('button', { name: 'Create API Key' })
  await waitFor(() => expect(save).toBeEnabled())
  await user.type(editor.getByLabelText('Name'), 'limits')
  const toggle = editor.getByRole('button', { name: /Quota Settings/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  toggle.focus()
  await user.keyboard('{Enter}')
  await user.type(editor.getByLabelText('5 hours'), '-1')
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await user.click(save)
  await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'))
  const limit = editor.getByLabelText('5 hours')
  expect(limit).toHaveAttribute('aria-invalid', 'true')
  await waitFor(() => expect(limit).toHaveFocus())
  expect(post).not.toHaveBeenCalled()
})

it('shows saved metadata while keeping access and quota settings separate when editing', async () => {
  await renderKeysPage(1, { note: 'internal', max_concurrency: 4 })
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Edit' }))
  const editor = within(
    await screen.findByRole('dialog', { name: 'Update API Key' })
  )
  await waitFor(() =>
    expect(editor.getByLabelText('Name')).toHaveValue(key.name)
  )
  expect(editor.queryByLabelText('Quantity')).toBeNull()
  expect(editor.getByLabelText('Note')).toHaveValue('internal')
  expect(editor.getByRole('group', { name: 'Color' })).toBeVisible()
  const access = editor.getByRole('button', { name: /Advanced Settings/ })
  expect(access).toHaveAttribute('aria-expanded', 'false')
  await user.click(access)
  expect(editor.getByText('Model Limits')).toBeVisible()
  expect(editor.getByLabelText('IP Whitelist (supports CIDR)')).toBeVisible()
  expect(editor.queryByLabelText('Concurrency Limit')).toBeNull()
  await user.click(editor.getByRole('button', { name: /Quota Settings/ }))
  expect(editor.getByLabelText('Concurrency Limit')).toHaveValue(4)
})

it('does not offer the empty-state create action while a search filter is active', async () => {
  await renderKeysPage(1, {}, {}, [])
  await screen.findByText('No API Keys Found')
  const user = userEvent.setup()

  await user.type(
    screen.getByPlaceholderText('Filter by name...'),
    'missing-key'
  )

  const emptyState = document.querySelector('[data-slot="empty"]')
  expect(emptyState).not.toBeNull()
  await waitFor(() =>
    expect(
      within(emptyState as HTMLElement).queryByRole('button', {
        name: 'Create API Key',
      })
    ).not.toBeInTheDocument()
  )
})

it.each([
  { count: 1, prefix: '' },
  { count: 2, prefix: '' },
  { count: 1, prefix: 'sk-' },
])(
  'shows and copies complete keys after creating $count key(s) with response prefix "$prefix"',
  async ({ count, prefix }) => {
    const { post } = await renderKeysPage(
      1,
      {},
      {
        api_base_endpoints: [
          { name: '默认', url: 'https://kuncode.120403.xyz' },
          { name: '直连', url: 'https://wcnmb.fun' },
        ],
      }
    )
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
    const expectedKeys = Array.from(
      { length: count },
      (_, index) => `sk-fake-key-for-test-only-${index}`
    )
    for (let index = 0; index < count; index++) {
      post.mockResolvedValueOnce({
        data: {
          success: true,
          data: { key: `${prefix}fake-key-for-test-only-${index}` },
        },
      })
    }

    await user.click(screen.getByRole('button', { name: 'Create API Key' }))
    const drawer = await screen.findByRole('dialog', { name: 'Create API Key' })
    const nameInput = within(drawer).getByLabelText('Name')
    await user.type(nameInput, 'first-key')
    if (count > 1) {
      const quantity = within(drawer).getByLabelText('Quantity')
      fireEvent.input(quantity, { target: { value: String(count) } })
    }
    await waitFor(() =>
      expect(
        within(drawer).getByRole('button', { name: 'Create API Key' })
      ).toBeEnabled()
    )
    await user.click(
      within(drawer).getByRole('button', { name: 'Create API Key' })
    )

    const nextStep = await screen.findByRole('dialog', {
      name: 'API Key created',
    })
    const copyButtons = within(nextStep).getAllByRole('button', {
      name: 'Copy API key: first-key',
    })
    expect(copyButtons).toHaveLength(count)
    for (const [index, completeKey] of expectedKeys.entries()) {
      expect(within(nextStep).getByText(completeKey)).toBeVisible()
      await user.click(copyButtons[index])
      expect(writeText).toHaveBeenNthCalledWith(index + 1, completeKey)
    }
    expect(within(nextStep).getByRole('button', { name: 'Done' })).toBeVisible()
    expect(
      within(nextStep).queryByRole('button', { name: 'Open Playground' })
    ).not.toBeInTheDocument()
    for (const url of ['https://kuncode.120403.xyz', 'https://wcnmb.fun']) {
      expect(
        within(nextStep).getByRole('button', {
          name: `Copy API URL: ${url}`,
        })
      ).toBeVisible()
    }
  }
)
