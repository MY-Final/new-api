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

async function setup() {
  const user = userEvent.setup()
  const refresh = vi.fn()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: settings } })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: { ok: true, ttft_ms: 550 } },
  })
  render(
    <QueryClientProvider client={client}>
      <ProbeControls
        targets={[target, { ...target, group: 'vip', model: 'other-model' }]}
        onRefresh={refresh}
      />
    </QueryClientProvider>
  )
  expect(get).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Probe settings' }))
  await screen.findByRole('switch', { name: 'Scheduled probes' })
  return { user, put, post, refresh }
}

afterEach(() => vi.restoreAllMocks())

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
