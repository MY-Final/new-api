import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  render,
  screen,
  within,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { AdminChannelHealth, ChannelStatus } from '..'
import type { Target } from '../types'

const originalAuth = useAuthStore.getState().auth
const now = 1700000000
const target: Target = {
  model: 'sample-model',
  group: 'standard',
  ratio: 1,
  categories: [
    { id: 'text', name: 'Text', color: '#555555', icon: '', sort: 1 },
  ],
  recent: { at: now - 900, total: 4, failed: 1, ttft_ms: 710 },
  window_ttft_ms: 850,
  requests: [
    { at: now - 7200, total: 12, failed: 0 },
    { at: now - 3600, total: 8, failed: 1 },
  ],
  probes: [{ at: now - 3600, total: 2, failed: 2 }],
  channel_id: 7,
  channel_name: 'Private channel',
  last_error: 'Upstream timed out',
}
let client: QueryClient
function setup(
  channel?: Record<string, boolean>,
  targets = [target],
  adminPage = false
) {
  const user = userEvent.setup()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  useAuthStore.setState({
    auth: {
      ...originalAuth,
      user: {
        id: 1,
        username: 'test',
        role: channel ? ROLE.ADMIN : ROLE.USER,
        permissions: { admin_permissions: { channel: channel ?? {} } },
      },
    },
  })
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: { now, targets } } })
  render(
    <QueryClientProvider client={client}>
      {adminPage ? <AdminChannelHealth /> : <ChannelStatus />}
    </QueryClientProvider>
  )
  return { get, user }
}

afterEach(() => {
  cleanup()
  client.clear()
  vi.restoreAllMocks()
  useAuthStore.setState({ auth: originalAuth })
})

it('keeps real request rates separate from probes and excludes private fields from user details', async () => {
  const { get, user } = setup()
  const card = within(await screen.findByRole('article'))
  expect(get).toHaveBeenCalledWith('/api/channel-status', {
    params: { hours: 24 },
  })
  expect(screen.queryByRole('switch', { name: 'Management view' })).toBeNull()
  expect(card.getByText('75%')).toBeVisible()
  expect(card.getByText('95%')).toBeVisible()
  expect(card.getByText('0%')).toBeVisible()
  expect(card.getByText('850ms')).toBeVisible()
  await user.click(card.getByRole('button', { name: 'View details' }))
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveTextContent('0 succeeded · 2 failed')
  expect(dialog).toHaveTextContent('710ms')
  expect(dialog).toHaveTextContent('19 succeeded · 1 failed · 95%')
  expect(dialog).toHaveTextContent('850ms')
  expect(document.body).not.toHaveTextContent('Private channel')
  expect(document.body).not.toHaveTextContent('Upstream timed out')
})

it('never loads management data on the user page, including for administrators', async () => {
  const { get } = setup({ read: true, write: true, operate: true })
  await screen.findByRole('article')
  expect(get).toHaveBeenCalledTimes(1)
  expect(get).toHaveBeenCalledWith('/api/channel-status', {
    params: { hours: 24 },
  })
  expect(screen.queryByRole('switch', { name: 'Management view' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'By channel' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Probe settings' })).toBeNull()
  expect(document.body).not.toHaveTextContent('Private channel')
})

it.each([undefined, { read: false, write: true, operate: true }])(
  'does not mount the management dashboard without admin read access: %j',
  (permissions) => {
    const { get } = setup(permissions, [target], true)
    expect(get).not.toHaveBeenCalled()
    expect(screen.queryByRole('article')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Probe settings' })).toBeNull()
  }
)

it.each([
  { write: true, operate: false },
  { write: false, operate: true },
  { write: true, operate: true },
])(
  'loads the dedicated admin endpoint and gates probes with write=$write operate=$operate',
  async (permissions) => {
    const { get, user } = setup({ read: true, ...permissions }, [target], true)
    await screen.findByRole('article')
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/api/channel-status/admin', {
      params: { hours: 24 },
    })
    expect(screen.queryByRole('button', { name: 'By model' })).toBeNull()
    expect(document.body).toHaveTextContent('Private channel')
    expect(!!screen.queryByRole('button', { name: 'Probe settings' })).toBe(
      permissions.write && permissions.operate
    )
    await user.click(screen.getByRole('button', { name: 'View details' }))
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Upstream timed out'
    )
    await user.keyboard('{Escape}')
  }
)

it('finds a channel by any of its models and shows the latest probe independently of real requests', async () => {
  const { user } = setup(
    { read: true },
    [
      {
        ...target,
        models: ['sample-model', 'another-model'],
        groups: ['standard', 'backup'],
        probe_supported: true,
        last_probe: { at: now - 10, ok: true, model: 'sample-model' },
        recent: { at: now - 900, total: 0, failed: 0 },
      },
    ],
    true
  )
  await screen.findByRole('article')
  await user.type(screen.getByRole('searchbox'), 'another-model')
  const card = within(screen.getByRole('article'))
  expect(card.getByText('Healthy')).toBeVisible()
  expect(card.getByText(/Test Model · sample-model/)).toBeVisible()
  expect(card.getByText('standard, backup')).toBeVisible()
  expect(card.getByText('95%')).toBeVisible()
})

it('filters by recent status, retains alternatives in details and clears an unmatched search', async () => {
  const { user } = setup(undefined, [
    target,
    {
      ...target,
      group: 'backup',
      categories: [],
      recent: { at: now - 900, total: 0, failed: 0 },
    },
  ])
  await screen.findByText('standard')
  await user.click(screen.getByRole('button', { name: /Fluctuating/ }))
  expect(screen.getAllByRole('article')).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'View details' }))
  expect(await screen.findByRole('dialog')).toHaveTextContent('backup')
  await user.keyboard('{Escape}')
  await user.type(screen.getByRole('searchbox'), 'absent')
  await user.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(screen.getAllByRole('article')).toHaveLength(2)
})

it('allows manual refresh while paused and requests the chosen interval', async () => {
  const { user, get } = setup({ read: false, write: true, operate: true }, [])
  await screen.findByText('No monitored targets')
  expect(screen.queryByRole('switch', { name: 'Management view' })).toBeNull()
  const toggle = screen.getByRole('switch', { name: 'Auto refresh (30s)' })
  await user.click(toggle)
  expect(toggle).not.toBeChecked()
  await user.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(get).toHaveBeenCalledTimes(2)
  await user.click(screen.getByRole('combobox', { name: 'Time range' }))
  await user.click(await screen.findByRole('option', { name: 'Last 7 days' }))
  await waitFor(() =>
    expect(get).toHaveBeenLastCalledWith('/api/channel-status', {
      params: { hours: 168 },
    })
  )
})

it('counts a multi-category target once and preserves long model names when regrouping', async () => {
  const model = 'model-with-a-long-name-'.repeat(10)
  const { user } = setup(undefined, [
    {
      ...target,
      model,
      categories: [
        ...target.categories,
        { id: 'code', name: 'Code', sort: 0, icon: '', color: '#333' },
      ],
    },
  ])
  await screen.findByRole('heading', { name: /Code/ })
  expect(
    screen.getByRole('button', { name: /Monitored targets/ })
  ).toHaveTextContent('1')
  expect(screen.getAllByRole('article')).toHaveLength(2)
  await user.click(screen.getByRole('button', { name: /Code/ }))
  expect(screen.getAllByRole('article')).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'By model' }))
  expect(screen.getByRole('button', { name: 'By model' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(screen.getByTitle(model)).toHaveClass('truncate')
  expect(
    screen.getByRole('heading', { name: /model-with-a-long-name/ })
  ).toHaveTextContent(model)
  expect(screen.getByRole('article').parentElement).toHaveClass(
    'grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))]'
  )
})

it('shows the hovered block and supports keyboard navigation between intervals', async () => {
  const { user } = setup()
  const timeline = await screen.findByRole('button', { name: /Real requests/ })
  await user.hover(timeline.children[0])
  expect(await screen.findByRole('tooltip')).toHaveTextContent(
    '12 succeeded · 0 failed'
  )
  await user.click(timeline.children[0])
  await user.keyboard('{ArrowRight}')
  expect(await screen.findByRole('tooltip')).toHaveTextContent(
    '7 succeeded · 1 failed'
  )
})

it('hides server error details and retries a failed refresh', async () => {
  const { get, user } = setup()
  await screen.findByRole('article')
  get.mockResolvedValueOnce({
    data: { success: false, message: 'private server error' },
  })
  await user.click(screen.getByRole('button', { name: 'Refresh' }))
  await screen.findByText('Failed to load channel status')
  expect(document.body).not.toHaveTextContent('private server error')
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() =>
    expect(screen.queryByText('Failed to load channel status')).toBeNull()
  )
})
