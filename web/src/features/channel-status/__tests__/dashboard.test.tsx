import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  render,
  screen,
  within,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import dayjs from 'dayjs'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { AdminChannelHealth, ChannelStatus } from '..'
import { defaultPolicy } from '../lib/policy'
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
  p50_ttft_ms: 620,
  p95_ttft_ms: 10000,
  timing_samples: 18,
  slow_samples: 4,
  critical_samples: 1,
  error_counts: { timeout: 1 },
  ignored_counts: { client: 3, cancelled: 2 },
  requests: [
    { at: now - 7200, total: 12, failed: 0 },
    { at: now - 3600, total: 8, failed: 1 },
  ],
  probes: [{ at: now - 3600, total: 2, failed: 2 }],
  probe_enabled: true,
  channel_id: 7,
  channel_name: 'Private channel',
  last_error: 'Upstream timed out',
}
let client: QueryClient
function setup(
  channel?: Record<string, boolean>,
  targets = [target],
  adminPage = false,
  policy = defaultPolicy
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
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        now,
        targets,
        policy,
        logging: { consume_enabled: true, errors_enabled: false },
      },
    },
  })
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
  expect(card.getByText('Fluctuating')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: /Insufficient samples/ })
  ).toBeNull()
  expect(screen.getByText('90% – < 98%')).toBeVisible()
  expect(card.getByText('95%')).toBeVisible()
  expect(card.queryByText('0%')).toBeNull()
  expect(card.getByText('620ms')).toBeVisible()
  expect(card.queryByText('850ms')).toBeNull()
  await user.click(card.getByRole('button', { name: 'View details' }))
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveTextContent('0 succeeded · 2 failed')
  expect(dialog).toHaveTextContent('710ms')
  expect(dialog).toHaveTextContent('19 succeeded · 1 failed · 95%')
  expect(dialog).toHaveTextContent('850ms')
  expect(dialog).toHaveTextContent('Timing samples: 18')
  expect(within(dialog).getByText('10.00s')).toHaveClass('text-red-700')
  expect(dialog).not.toHaveTextContent('Excluded errors')
  expect(document.body).not.toHaveTextContent('Private channel')
  expect(document.body).not.toHaveTextContent('ERROR_LOG_ENABLED')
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
  expect(
    screen.queryByRole('button', { name: 'Monitoring settings' })
  ).toBeNull()
  expect(
    screen.queryByRole('button', { name: 'User dashboard visibility' })
  ).toBeNull()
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
    expect(document.body).toHaveTextContent('ERROR_LOG_ENABLED')
    expect(!!screen.queryByRole('button', { name: 'Probe settings' })).toBe(
      permissions.write && permissions.operate
    )
    expect(
      !!screen.queryByRole('button', { name: 'User dashboard visibility' })
    ).toBe(permissions.write)
    expect(
      !!screen.queryByRole('button', { name: 'Monitoring settings' })
    ).toBe(permissions.write)
    await user.click(screen.getByRole('button', { name: 'View details' }))
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Upstream timed out'
    )
    expect(screen.getByRole('dialog')).toHaveTextContent('Excluded errors · 5')
    expect(screen.getByRole('dialog')).toHaveTextContent('Client3Cancelled2')
    expect(screen.getByRole('dialog')).toHaveTextContent('Timeout1')
    expect(screen.getByRole('dialog')).toHaveTextContent(/≥ 3(?:\.00)?s: 4/)
    await user.keyboard('{Escape}')
  }
)

it('applies server sample limits, distinguishes idle groups and colors latency independently', async () => {
  const { user } = setup(
    undefined,
    [
      { ...target, p50_ttft_ms: 620 },
      {
        ...target,
        group: 'idle',
        recent: { at: now, total: 0, failed: 0 },
        p50_ttft_ms: undefined,
      },
    ],
    false,
    { ...defaultPolicy, min_samples: 5, healthy: 95, slow_ms: 620 }
  )
  await screen.findByText('standard')
  await user.click(screen.getByRole('button', { name: /Insufficient samples/ }))
  const card = within(screen.getByRole('article'))
  expect(card.getByText('95%')).toHaveClass('text-emerald-700')
  expect(card.getByText('620ms')).toHaveClass('text-orange-700')
  await user.click(screen.getByRole('button', { name: /No samples/ }))
  expect(within(screen.getByRole('article')).getByText('—')).toBeVisible()
})

it('validates ordered thresholds and saves only permitted exclusions and probe settings', async () => {
  const { user, get } = setup({ read: true, write: true }, [target], true)
  await screen.findByRole('article')
  get.mockResolvedValueOnce({ data: { success: true, data: defaultPolicy } })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValueOnce({ data: { success: false } })
    .mockResolvedValueOnce({ data: { success: true } })
  await user.click(screen.getByRole('button', { name: 'Monitoring settings' }))
  const panel = within(await screen.findByRole('dialog'))
  const warning = await panel.findByRole('spinbutton', { name: /Warning/ })
  expect(get).toHaveBeenLastCalledWith('/api/channel-status/policy')
  await user.clear(warning)
  await user.type(warning, '98')
  const save = panel.getByRole('button', { name: 'Save' })
  await user.click(save)
  expect(warning).toHaveAttribute('aria-invalid', 'true')
  expect(put).not.toHaveBeenCalled()
  await user.clear(warning)
  await user.type(warning, '91')
  await user.click(panel.getByRole('checkbox', { name: 'Client' }))
  await user.click(panel.getByRole('checkbox', { name: 'Probe idle channels' }))
  await user.click(save)
  expect(await panel.findByText('Failed to save')).toBeVisible()
  await user.click(save)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(put).toHaveBeenLastCalledWith('/api/channel-status/policy', {
    ...defaultPolicy,
    warning: 91,
    ignored_errors: ['cancelled', 'policy'],
    probe_idle: false,
  })
})

it('edits exact group/model pairs and keeps selections outside the search', async () => {
  const { get, user } = setup({ read: true, write: true }, [target], true)
  await screen.findByRole('article')
  const options = [
    { group: 'A', model: 'one' },
    { group: 'A', model: 'two' },
    { group: 'B', model: 'one' },
  ]
  get.mockResolvedValueOnce({
    data: { success: true, data: { options, selected: options } },
  })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  await user.click(
    screen.getByRole('button', { name: 'User dashboard visibility' })
  )
  const panel = await screen.findByRole('dialog')
  expect(panel).toHaveClass(
    'sm:w-[960px]',
    'h-[720px]',
    'sm:max-w-[calc(100%-2rem)]'
  )
  const dialog = within(panel)
  await user.click(await dialog.findByRole('checkbox', { name: 'A' }))
  expect(dialog.getByRole('searchbox').parentElement).toHaveClass(
    'sticky',
    'top-0'
  )
  const option = dialog.getByRole('checkbox', { name: 'A / one' })
  expect(option).toHaveClass('size-4')
  expect(option.closest('label')).toHaveClass('text-sm')
  expect(option.closest('label')?.parentElement).toHaveClass('sm:grid-cols-2')
  expect(dialog.getByRole('checkbox', { name: 'A / one' })).not.toBeChecked()
  expect(dialog.getByRole('checkbox', { name: 'B / one' })).toBeChecked()
  await user.type(dialog.getByRole('searchbox'), 'two')
  await user.click(dialog.getByRole('button', { name: 'Select all' }))
  await user.clear(dialog.getByRole('searchbox'))
  expect(dialog.getByRole('checkbox', { name: 'A / two' })).toBeChecked()
  await user.click(dialog.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/channel-status/visibility', {
      selected: options.slice(1),
    })
  )
})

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
  const range = screen.getByRole('button', {
    name: /Time range.*Last 24 hours/,
  })
  await user.click(range)
  await user.type(await screen.findByPlaceholderText('Time range'), '7')
  expect(screen.queryByRole('option', { name: 'Last hour' })).toBeNull()
  await user.click(await screen.findByRole('option', { name: 'Last 7 days' }))
  expect(range).toHaveTextContent('Last 7 days')
  expect(range).toHaveAttribute('aria-expanded', 'false')
  await waitFor(() =>
    expect(get).toHaveBeenLastCalledWith('/api/channel-status', {
      params: { hours: 168 },
    })
  )
})

it('keeps independent model timelines with separate probe details', async () => {
  const { user } = setup(undefined, [
    target,
    {
      ...target,
      model: 'second',
      probe_enabled: false,
      probes: [],
      categories: [],
      requests: [{ at: now - 3600, total: 5, failed: 5 }],
      window_ttft_ms: 420,
    },
  ])
  const card = within(await screen.findByRole('article'))
  expect(
    card.getByRole('button', { name: /sample-model · Real requests/ }).children
  ).toHaveLength(2)
  expect(
    card.getByRole('button', { name: /second · Real requests/ }).children
  ).toHaveLength(1)
  expect(card.queryByRole('button', { name: /Active probes/ })).toBeNull()
  expect(card.getByText('25 requests · 6 failed')).toBeVisible()
  await user.click(card.getByRole('button', { name: 'second' }))
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.queryByText(/Active probes/)).toBeNull()
  expect(dialog.getByText(/420ms/)).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'sample-model' }))
  expect(dialog.getByText(/850ms/)).toBeVisible()
})

it('expands natural-height cards and counts each mixed group in one section', async () => {
  const code = { id: 'code', name: 'Code', sort: 0, icon: '', color: '#333' }
  const { user } = setup(undefined, [
    { ...target, group: 'alpha' },
    { ...target, group: 'mixed', model: 'first', categories: [code] },
    { ...target, group: 'mixed', model: 'second', categories: [code] },
    { ...target, group: 'mixed', model: 'third' },
    { ...target, group: 'mixed', model: 'fourth', categories: [code] },
  ])
  const cards = await screen.findAllByRole('article')
  expect(cards).toHaveLength(2)
  expect(cards[0].parentElement).toHaveClass('items-start')
  expect(screen.getByRole('heading', { name: 'Code 1' })).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Text 1' })).toBeVisible()
  const mixed = within(cards[0])
  expect(mixed.getByRole('heading', { name: 'mixed' })).toBeVisible()
  expect(mixed.getByRole('group', { name: 'Models' })).not.toHaveClass(
    'overflow-y-auto'
  )
  expect(mixed.queryByRole('button', { name: 'fourth' })).toBeNull()
  const expand = mixed.getByRole('button', {
    name: 'Show all models',
    expanded: false,
  })
  expand.focus()
  await user.keyboard('{Enter}')
  expect(expand).toHaveAttribute('aria-expanded', 'true')
  expect(mixed.getByRole('button', { name: 'fourth' })).toBeVisible()
  await user.click(expand)
  expect(mixed.queryByRole('button', { name: 'fourth' })).toBeNull()
  expect(
    screen.getByRole('button', { name: /All categories/ })
  ).toHaveTextContent('2')
  expect(
    screen.getByRole('button', { name: /Monitored targets/ })
  ).toHaveTextContent('2')
  const filter = screen.getByRole('button', { name: /Code/ })
  expect(filter).toHaveTextContent('1')
  await user.click(filter)
  expect(filter).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getAllByRole('article')).toHaveLength(1)
  expect(screen.queryByRole('button', { name: 'third' })).toBeNull()
  expect(screen.getAllByRole('button', { name: /Real requests/ })).toHaveLength(
    3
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
  await screen.findByRole('button', { name: /Code/ })
  expect(
    screen.getByRole('button', { name: /Monitored targets/ })
  ).toHaveTextContent('1')
  expect(screen.getAllByRole('article')).toHaveLength(1)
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
    'grid-cols-subgrid',
    'items-start'
  )
})

it('fills only matching empty blocks and excludes probe samples in real-only mode', async () => {
  const { user } = setup(undefined, [
    {
      ...target,
      requests: [target.requests[0], { at: now - 3600, total: 0, failed: 0 }],
      probes: [...target.probes, { at: now - 7200, total: 2, failed: 2 }],
      group_check: { at: now - 200, ok: false },
    },
    {
      ...target,
      model: 'other',
      requests: [{ at: now - 3600, total: 0, failed: 0 }],
      probes: [],
    },
  ])
  const timeline = await screen.findByRole('button', {
    name: /sample-model · Real requests/,
  })
  expect(screen.getByText('12 requests · 0 failed')).toBeVisible()
  expect(screen.getByText('Probes fill gaps only')).toBeVisible()
  expect(screen.getByText('Probe failed')).toBeVisible()
  await user.hover(timeline.children[0])
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Real requests')
  expect(screen.getByRole('tooltip')).toHaveTextContent('12 succeeded')
  await user.hover(timeline.children[1])
  expect(screen.getByRole('tooltip')).toHaveTextContent('Active probes')
  expect(screen.getByRole('tooltip')).toHaveTextContent('2 failed')
  await user.click(
    screen.getByRole('switch', { name: 'Hide models without samples' })
  )
  expect(screen.queryByRole('button', { name: 'other' })).toBeNull()
  await user.click(screen.getByRole('switch', { name: 'Real requests only' }))
  await user.hover(timeline.children[1])
  expect(await screen.findByRole('tooltip')).toHaveTextContent('No samples')
  expect(screen.queryByText('Probes fill gaps only')).toBeNull()
  expect(screen.queryByText('Probe failed')).toBeNull()
})

it('requests the latest samples and uses actual block endpoints with a stale marker', async () => {
  const { user, get } = setup(undefined, [{ ...target, model: 'gpt-image-1' }])
  await screen.findByRole('heading', { name: 'Images 1' })
  const targets = [
    {
      ...target,
      model: 'gpt-image-1',
      last_request_at: now - 3600,
      requests: [
        { at: now - 7200, end_at: now - 3600, total: 5, failed: 1 },
        ...Array.from({ length: 19 }, () => ({ at: 0, total: 0, failed: 0 })),
      ],
      probes: [],
    },
  ]
  get.mockResolvedValueOnce({ data: { success: true, data: { now, targets } } })
  await user.click(screen.getByRole('button', { name: /Time range/ }))
  await user.click(
    await screen.findByRole('option', { name: 'Latest 100 requests' })
  )
  const timeline = await screen.findByRole('button', { name: /Real requests/ })
  expect(get).toHaveBeenLastCalledWith('/api/channel-status', {
    params: { hours: 'recent' },
  })
  expect(timeline.children).toHaveLength(20)
  expect(timeline.children[0].firstElementChild).toHaveClass('bg-yellow-400')
  expect(
    screen.getByRole('switch', { name: 'Real requests only' })
  ).toBeChecked()
  expect(screen.getByText('Stale')).toBeVisible()
  expect(
    screen.getByText('Last request').querySelector('time')
  ).toHaveAttribute('datetime', new Date((now - 3600) * 1000).toISOString())
  await user.hover(timeline.children[0])
  const tooltip = await screen.findByRole('tooltip')
  expect(tooltip).toHaveTextContent('4 succeeded · 1 failed')
  expect(tooltip).toHaveTextContent(
    dayjs.unix(now - 3600).format('YYYY-MM-DD HH:mm:ss')
  )
  await user.hover(timeline.children[1])
  expect(tooltip).not.toHaveTextContent('1970')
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
