import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { ProbeControls } from '../probe-controls'
import type { Target } from '../types'

const target: Target = {
  channel_id: 14,
  probe_supported: true,
  probe_models: ['gpt-4o', 'gpt-4.1'],
  channel_name: 'West',
  model: 'gpt-4o',
  group: 'default',
  categories: [],
  ratio: 1,
  recent: { at: 123, total: 0, failed: 0 },
  requests: [],
  probes: [],
}
const settings = {
  enabled: false,
  smart: false,
  interval_minutes: 15,
  notify: false,
  failure_threshold: 3,
  targets: [],
}

const history = {
  as_of: 600000,
  retention_days: 7,
  entries: [
    {
      channel_id: 14,
      model: 'gpt-4o',
      count: 15,
      failed: 3,
      latest_at: 600000,
      older: { 1: { count: 2, failed: 1, latest_at: 450000 } },
    },
    {
      channel_id: 55,
      model: 'archived',
      count: 7,
      failed: 1,
      latest_at: 600000,
      older: {
        1: { count: 3, failed: 1, latest_at: 400000 },
        3: { count: 1, failed: 0, latest_at: 200000 },
      },
    },
  ],
}

async function setup(dialog = 'Probe settings', extra: Target[] = []) {
  const user = userEvent.setup()
  const refresh = vi.fn()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: dialog === 'Probe history' ? history : settings,
    },
  })
  const remove = vi
    .spyOn(api, 'delete')
    .mockResolvedValue({ data: { success: true } })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: { ok: true, ttft_ms: 550 } },
  })
  render(
    <QueryClientProvider client={client}>
      <ProbeControls
        targets={[
          target,
          { ...target, group: 'vip', model: 'other-model' },
          ...extra,
        ]}
        onRefresh={refresh}
      />
    </QueryClientProvider>
  )
  expect(get).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: dialog }))
  if (dialog === 'Probe settings') {
    await screen.findByRole('switch', { name: 'Scheduled probes' })
  }
  return { user, get, put, post, remove, refresh }
}

afterEach(() => vi.restoreAllMocks())

it('confirms one request per selected channel and shows mixed results after the pending batch', async () => {
  const { user, post, refresh } = await setup('Batch probe', [
    { ...target, channel_id: 15, channel_name: 'East' },
    {
      ...target,
      channel_id: 16,
      channel_name: 'Unsupported',
      probe_supported: false,
    },
  ])
  let finish!: (response: Awaited<ReturnType<typeof api.post>>) => void
  post.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  const run = screen.getByRole('button', { name: 'Run now' })
  expect(run).toBeDisabled()
  expect(screen.getByRole('dialog')).toHaveClass(
    'sm:w-[960px]',
    'h-[720px]',
    'sm:max-w-[calc(100%-2rem)]'
  )
  await user.click(screen.getByLabelText(/Probe targets/))
  expect(screen.queryByRole('option', { name: /Unsupported/ })).toBeNull()
  await user.click(await screen.findByRole('option', { name: /West/ }))
  await user.click(await screen.findByRole('option', { name: /East/ }))
  await user.keyboard('{Escape}')
  await user.click(screen.getByLabelText(/West.*Test Model/))
  await user.click(await screen.findByRole('option', { name: 'gpt-4.1' }))
  await user.click(run)
  const alert = within(await screen.findByRole('alertdialog'))
  expect(alert.getByText('Upstream requests: 2')).toBeVisible()
  expect(post).not.toHaveBeenCalled()
  const confirm = alert.getByRole('button', { name: 'Test' })
  await user.click(confirm)
  const targets = [
    { channel_id: 14, model: 'gpt-4.1' },
    { channel_id: 15, model: 'gpt-4o' },
  ]
  expect(post).toHaveBeenCalledWith(
    '/api/channel-status/probe/batch',
    { targets, confirm: true },
    { timeout: 120000 }
  )
  expect(run).toBeDisabled()
  expect(confirm).toBeDisabled()
  finish({
    data: {
      success: true,
      data: {
        results: [
          { ...targets[0], ok: true, ttft_ms: 400 },
          { ...targets[1], ok: false, error: 'Offline' },
        ],
      },
    },
  } as Awaited<ReturnType<typeof api.post>>)
  expect(await screen.findByRole('status')).toHaveTextContent(
    /Probe succeeded.*Test failed.*Offline/
  )
  expect(refresh).toHaveBeenCalledOnce()
})

it('keeps the batch at ten distinct channels when an eleventh is selected', async () => {
  const { user } = await setup(
    'Batch probe',
    Array.from({ length: 10 }, (_, i) => ({
      ...target,
      channel_id: i + 1,
      channel_name: `Node ${i}`,
    }))
  )
  await user.click(screen.getByLabelText(/Probe targets/))
  for (let i = 0; i < 10; i++) {
    await user.click(
      await screen.findByRole('option', { name: new RegExp(`Node ${i}`) })
    )
  }
  await user.click(screen.getByRole('option', { name: /West/ }))
  await user.keyboard('{Escape}')
  expect(screen.getByText('Upstream requests: 10')).toBeVisible()
  expect(screen.queryByLabelText(/West.*Test Model/)).toBeNull()
})

it('saves confirmed retention without deleting history and reloads counts', async () => {
  const { user, get, put, remove, refresh } = await setup('Probe history')
  const select = await screen.findByRole('button', {
    name: /Probe history retention/,
  })
  expect(get).toHaveBeenCalledWith('/api/channel-status/history')
  expect(select).toHaveTextContent('7 days')
  expect(screen.getByText(/Requests: 22/)).toBeVisible()
  await user.click(select)
  await user.click(await screen.findByRole('option', { name: '3 days' }))
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(put).not.toHaveBeenCalled()
  get.mockResolvedValueOnce({
    data: {
      success: true,
      data: { as_of: 600001, retention_days: 3, entries: [] },
    },
  })
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Save',
    })
  )
  expect(put).toHaveBeenCalledWith('/api/channel-status/history/retention', {
    retention_days: 3,
    confirm: true,
  })
  expect(await screen.findByText(/Requests: 0/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Delete history' })).toBeDisabled()
  expect(remove).not.toHaveBeenCalled()
  expect(refresh).toHaveBeenCalledOnce()
})

it('defaults to all time and disables deletion when no probes match the cleanup range', async () => {
  const { user, remove } = await setup('Probe history')
  const range = await screen.findByRole('button', { name: /Cleanup range/ })
  expect(range).toHaveTextContent('All time')
  await user.click(range)
  await user.click(
    await screen.findByRole('option', { name: 'Older than 1 day' })
  )
  expect(screen.getByText(/Older than 1 day · Requests: 5/)).toBeVisible()
  expect(screen.getByText(/Requests: 2 · Failed: 1/)).toBeVisible()
  await user.click(range)
  await user.click(
    await screen.findByRole('option', { name: 'Older than 7 days' })
  )
  expect(screen.getByText(/Older than 7 days · Requests: 0/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Delete history' })).toBeDisabled()
  expect(remove).not.toHaveBeenCalled()
})

it.each([
  [0, '', 0, false, 22],
  [55, 'archived', 3, true, 1],
  [0, 'gpt-4o', 1, false, 2],
  [14, '', 1, false, 2],
] as const)(
  'confirms history cleanup for channel %i and model "%s" with independent reset',
  async (channel, model, age, reset, count) => {
    const { user, remove, refresh } = await setup('Probe history')
    if (channel) {
      await user.click(await screen.findByRole('button', { name: /^Channel/ }))
      await user.click(
        await screen.findByRole('option', { name: new RegExp(`#${channel}`) })
      )
    }
    if (model) {
      await user.click(await screen.findByRole('button', { name: /^Model/ }))
      await user.click(await screen.findByRole('option', { name: model }))
    }
    const ageLabel = age
      ? `Older than ${age} day${age === 1 ? '' : 's'}`
      : 'All time'
    const range = await screen.findByRole('button', { name: /Cleanup range/ })
    if (age) {
      await user.click(range)
      await user.click(await screen.findByRole('option', { name: ageLabel }))
    }
    const toggle = screen.getByRole('switch', { name: /Reset incident/ })
    expect(toggle).not.toBeChecked()
    if (reset) await user.click(toggle)
    const cleanup = screen.getByRole('button', { name: 'Delete history' })
    await user.click(cleanup)
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Cancel',
      })
    )
    expect(remove).not.toHaveBeenCalled()
    await user.click(cleanup)
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent(model || 'All models')
    expect(dialog).toHaveTextContent(channel ? `#${channel}` : 'All channels')
    expect(dialog).toHaveTextContent(ageLabel)
    expect(dialog).toHaveTextContent(`Requests: ${count}`)
    expect(dialog).toHaveTextContent('Real requests are preserved.')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(remove).toHaveBeenCalledWith('/api/channel-status/history', {
      data: {
        channel_id: channel,
        model,
        older_than_days: age,
        ...(age && { as_of: history.as_of }),
        reset_failures: reset,
        confirm: true,
      },
    })
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
  }
)

it.each([
  { success: false, message: 'Deletion rejected' },
  '<html>Unavailable</html>',
])(
  'preserves the cleanup selection without refreshing when deletion returns %j',
  async (data) => {
    const { user, remove, refresh } = await setup('Probe history')
    remove.mockResolvedValueOnce({ data })
    await user.click(await screen.findByRole('button', { name: /^Channel/ }))
    await user.click(await screen.findByRole('option', { name: '#55' }))
    const cleanup = screen.getByRole('button', { name: 'Delete history' })
    await user.click(cleanup)
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Delete',
      })
    )
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByRole('button', { name: /^Channel/ })).toHaveTextContent(
      '#55'
    )
    expect(screen.getByText(/Requests: 7 · Failed: 1/)).toBeVisible()
    expect(cleanup).toBeEnabled()
    expect(refresh).not.toHaveBeenCalled()
  }
)

it('requires a target and counts a shared channel/model only once for the daily estimate', async () => {
  const { user, put, post } = await setup()
  const save = screen.getByRole('button', { name: 'Save' })
  await user.click(screen.getByRole('switch', { name: 'Scheduled probes' }))
  expect(save).toBeDisabled()
  await user.click(screen.getByLabelText(/Probe targets/))
  expect(screen.queryByRole('option', { name: /other-model/ })).toBeNull()
  await user.click(await screen.findByRole('option', { name: /West/ }))
  await user.keyboard('{Escape}')
  await user.click(screen.getByLabelText(/West.*Test Model/))
  await user.click(await screen.findByRole('option', { name: 'gpt-4.1' }))
  expect(screen.getByText(/Estimated requests per day: 96/)).toBeVisible()
  await user.click(await screen.findByRole('switch', { name: /Skip probes/ }))
  await user.click(save)
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/channel-status/probes', {
      ...settings,
      enabled: true,
      smart: true,
      targets: [{ channel_id: 14, model: 'gpt-4.1' }],
    })
  )
  expect(post).not.toHaveBeenCalled()
})

it('requires confirmation for a single request and never enables the schedule', async () => {
  const { user, put, post, refresh } = await setup()
  const run = screen.getByRole('button', { name: 'Run now' })
  expect(run).toBeDisabled()
  await user.click(screen.getByLabelText('One-time probe'))
  await user.click(await screen.findByRole('option', { name: /West/ }))
  await user.click(screen.getByLabelText('Test Model'))
  await user.click(await screen.findByRole('option', { name: 'gpt-4.1' }))
  await user.click(run)
  expect(post).not.toHaveBeenCalled()
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Cancel',
    })
  )
  expect(post).not.toHaveBeenCalled()
  await user.click(run)
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Test',
    })
  )
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
  expect(post).toHaveBeenCalledWith(
    '/api/channel-status/probe',
    { channel_id: 14, model: 'gpt-4.1' },
    expect.anything()
  )
  expect(put).not.toHaveBeenCalled()
})
