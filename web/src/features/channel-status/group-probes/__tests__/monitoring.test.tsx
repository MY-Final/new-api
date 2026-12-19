import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { AdminChannelHealth } from '../..'
import type { Dashboard } from '../lib/schema'

const path = '/api/channel-status/group-probes'
const auth = useAuthStore.getState().auth
const target = { group: 'standard', model: 'alpha' }
const option = {
  ...target,
  failures: 0,
  visible: true,
  channels: [{ id: 7, name: 'West', mapped: 'upstream', reason: '' }],
}
const settings = {
  enabled: false,
  smart: false,
  notify: false,
  sync: true,
  interval_minutes: 10,
  retries: 0,
  daily_limit: 50,
  failure_threshold: 3,
  targets: [target],
}
const sample = {
  ...target,
  at: 1700000000,
  ok: false,
  ttft_ms: 0,
  attempts: [
    {
      channel_id: 7,
      model: 'upstream',
      ok: false,
      ttft_ms: 0,
      error: 'Timeout',
    },
  ],
}
let client: QueryClient
function setup(
  overrides: Partial<Dashboard> = {},
  canProbe = true,
  enabled = true
) {
  const user = userEvent.setup()
  client = new QueryClient()
  useAuthStore.setState({
    auth: {
      ...auth,
      user: {
        id: 1,
        username: 'admin',
        role: ROLE.ADMIN,
        permissions: {
          admin_permissions: {
            channel: { read: true, write: true, operate: canProbe },
          },
        },
      },
    },
  })
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data:
        url === path
          ? {
              settings,
              options: [option],
              used: 1,
              next: 0,
              history: [],
              ...overrides,
            }
          : { now: 1700000000, targets: [], group_probes_enabled: enabled },
    },
  }))
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true, data: sample } })
  render(
    <QueryClientProvider client={client}>
      <AdminChannelHealth />
    </QueryClientProvider>
  )
  return { user, get, put, post }
}
async function openGroups(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', { name: 'Group monitoring' })
  )
  await screen.findByRole('switch', { name: 'Scheduled probes' })
}
afterEach(() => {
  cleanup()
  client.clear()
  vi.restoreAllMocks()
  useAuthStore.setState({ auth })
})

it('keeps the original channel view and skips group requests when disabled', async () => {
  const { get } = setup({}, true, false)
  await screen.findByText('No monitored targets')
  expect(screen.queryByRole('button', { name: 'Group monitoring' })).toBeNull()
  expect(get).not.toHaveBeenCalledWith(path)
})

it('allows read-only inspection of channel incompatibilities and attempt errors without actions', async () => {
  const { user } = setup(
    {
      history: [sample],
      options: [
        {
          ...option,
          channels: [{ ...option.channels[0], reason: 'unsafe_headers' }],
        },
      ],
    },
    false
  )
  await openGroups(user)
  expect(screen.getByText('Unsafe headers')).toBeVisible()
  expect(
    screen.getByRole('switch', { name: 'Scheduled probes' })
  ).toHaveAttribute('aria-disabled', 'true')
  expect(
    screen.queryByRole('button', {
      name: /Save|Run now|Clear group probe history/,
    })
  ).toBeNull()
  const trace = screen.getByRole('button', { name: /View details/ })
  trace.focus()
  await user.keyboard('{Enter}')
  expect(trace).toHaveAttribute('aria-expanded', 'true')
  expect(await screen.findByText('Timeout')).toBeVisible()
})

it('keeps new visible models pending and only saves the explicitly approved replacement for a group', async () => {
  const { user, put, post } = setup({
    options: [
      option,
      { ...option, model: 'beta' },
      { ...option, model: 'hidden', visible: false },
    ],
  })
  await openGroups(user)
  expect(screen.queryByRole('switch', { name: /hidden/ })).toBeNull()
  await user.click(screen.getByRole('switch', { name: /beta/ }))
  expect(screen.getByRole('switch', { name: /alpha/ })).not.toBeChecked()
  for (const run of screen.getAllByRole('button', { name: 'Run now' })) {
    expect(run).toBeDisabled()
  }
  await user.click(screen.getByRole('switch', { name: 'Scheduled probes' }))
  await user.click(screen.getByRole('button', { name: 'Save' }))
  const dialog = within(await screen.findByRole('alertdialog'))
  expect(dialog.getByText('standard · beta')).toBeVisible()
  expect(put).not.toHaveBeenCalled()
  await user.click(dialog.getByRole('button', { name: 'Confirm' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(path, {
      settings: {
        ...settings,
        enabled: true,
        targets: [{ group: 'standard', model: 'beta' }],
      },
      confirm: true,
    })
  )
  expect(post).not.toHaveBeenCalled()
})

it('allows stopping a schedule after the confirmed target becomes hidden', async () => {
  const { user, put } = setup({
    settings: { ...settings, enabled: true },
    options: [{ ...option, visible: false }],
  })
  await openGroups(user)
  expect(screen.getByRole('button', { name: 'Run now' })).toBeDisabled()
  await user.click(screen.getByRole('switch', { name: 'Scheduled probes' }))
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await user.click(await screen.findByRole('button', { name: 'Confirm' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(path, { settings, confirm: true })
  )
})

it('sends one confirmed pair and displays a failed manual result', async () => {
  const { user, post } = setup()
  post.mockResolvedValueOnce({
    data: {
      success: true,
      data: {
        ...sample,
        attempts: [
          { channel_id: 7, model: 'upstream', ok: false, error: 'Timeout' },
        ],
      },
    },
  })
  await openGroups(user)
  await user.click(screen.getByRole('button', { name: 'Run now' }))
  expect(post).not.toHaveBeenCalled()
  await user.click(await screen.findByRole('button', { name: 'Confirm' }))
  await screen.findByText('Probe failed')
  expect(post).toHaveBeenCalledExactlyOnceWith(
    `${path}/run`,
    { ...target, confirm: true },
    expect.anything()
  )
})

it('blocks exhausted budgets and clears only group history after confirmation', async () => {
  const { user, post } = setup({ used: 50, history: [sample] })
  await openGroups(user)
  expect(screen.getByRole('button', { name: 'Run now' })).toBeDisabled()
  await user.click(
    screen.getByRole('button', { name: 'Clear group probe history' })
  )
  expect(post).not.toHaveBeenCalled()
  await user.click(await screen.findByRole('button', { name: 'Confirm' }))
  await waitFor(() =>
    expect(post).toHaveBeenCalledExactlyOnceWith(`${path}/clear`, {
      confirm: true,
    })
  )
})
