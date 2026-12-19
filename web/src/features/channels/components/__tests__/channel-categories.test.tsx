import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { ModelCategoryConfig } from '@/features/model-categories'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { channelSchema } from '../../types'
import { ChannelCategoriesCell } from '../channel-categories-cell'
import { ChannelsProvider } from '../channels-provider'

const originalAuth = useAuthStore.getState().auth
const channel = channelSchema.parse({
  id: 7,
  name: 'Primary',
  type: 1,
  key: '',
  tag: 'production',
  models: 'chat-v2',
  status: 1,
  created_time: 1,
  test_time: 0,
  response_time: 0,
  balance_updated_time: 0,
})
const chat = {
  id: 'chat',
  name: 'Chat',
  models: [],
  patterns: ['chat-*'],
  sort: 1,
  enabled: true,
  visible: true,
  color: '',
  icon: '',
}
const config: ModelCategoryConfig = {
  revision: 'version-1',
  categories: [
    chat,
    { ...chat, id: 'code', name: 'Code', patterns: ['code-*'] },
  ],
  overrides: { 8: ['code'] },
}
let client: QueryClient

beforeEach(() => {
  client = new QueryClient()
  useAuthStore.setState({
    auth: {
      ...originalAuth,
      user: { id: 1, username: 'root', role: ROLE.SUPER_ADMIN },
    },
  })
})

afterEach(() => {
  cleanup()
  client.clear()
  useAuthStore.setState({ auth: originalAuth })
  vi.restoreAllMocks()
})

function renderCell(row = channel, data = config) {
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data } })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <ChannelsProvider>
        <ChannelCategoriesCell channel={row} />
      </ChannelsProvider>
    </QueryClientProvider>
  )
  return { user, get, put }
}

test('switching from auto to manual keeps matched categories and saves additional selections with the revision', async () => {
  const { user, put } = renderCell()
  expect(await screen.findByText('Chat')).toBeVisible()
  const edit = screen.getByRole('button', { name: /Model categories.*Auto/ })
  edit.focus()
  await user.keyboard('{Enter}')
  const auto = await screen.findByRole('checkbox', { name: /automatically/ })
  expect(auto).toBeChecked()
  expect(screen.getByRole('combobox')).toBeDisabled()
  await user.click(auto)
  await user.click(screen.getByRole('combobox'))
  await user.click(await screen.findByRole('option', { name: 'Code' }))
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(put).toHaveBeenCalledWith('/api/models/categories', {
    ...config,
    overrides: { 7: ['chat', 'code'], 8: ['code'] },
  })
})

test('restoring automatic matching removes an explicit empty override only for this channel', async () => {
  const { user, put } = renderCell(channel, {
    ...config,
    overrides: { 7: [], 8: ['code'] },
  })
  await user.click(await screen.findByRole('button', { name: /Manual/ }))
  expect(screen.queryByText('Chat')).toBeNull()
  await user.click(await screen.findByRole('checkbox'))
  expect(screen.getByText('Chat')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/models/categories', config)
  )
})

test('a rejected manual empty selection shows the server error and leaves the draft open', async () => {
  const error = vi.spyOn(toast, 'error')
  const { user, put } = renderCell({ ...channel, models: '' })
  put.mockResolvedValueOnce({
    data: { success: false, message: 'Revision changed' },
  })
  await user.click(await screen.findByRole('button', { name: /Auto/ }))
  await user.click(await screen.findByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(error).toHaveBeenCalledWith('Revision changed'))
  expect(put).toHaveBeenCalledWith('/api/models/categories', {
    ...config,
    overrides: { 7: [], 8: ['code'] },
  })
  expect(screen.getByRole('checkbox')).not.toBeChecked()
})

test('a read-only administrator sees multiple explicit categories without an editor', async () => {
  useAuthStore.setState({
    auth: {
      ...originalAuth,
      user: {
        id: 2,
        username: 'reader',
        role: ROLE.ADMIN,
        permissions: { admin_permissions: { channel: { read: true } } },
      },
    },
  })
  renderCell(channel, { ...config, overrides: { 7: ['chat', 'code'] } })
  expect(await screen.findByText('Manual')).toBeVisible()
  expect(screen.getByText('Chat')).toBeVisible()
  expect(screen.getByText('Code')).toBeVisible()
  expect(screen.queryByRole('button')).toBeNull()
})

test('aggregate tag rows do not request categories or expose channel actions', () => {
  const aggregate = { ...channel, children: [channel] }
  const { get } = renderCell(aggregate)
  expect(get).not.toHaveBeenCalled()
  expect(screen.queryByRole('button')).toBeNull()
})

test('a failed category request can be retried before editing', async () => {
  const request = vi
    .spyOn(api, 'get')
    .mockRejectedValueOnce(new Error('Offline'))
  const { user } = renderCell()
  expect(screen.getByLabelText('Loading...')).toBeInTheDocument()
  await user.click(await screen.findByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Chat')).toBeVisible()
  expect(request).toHaveBeenCalledWith('/api/models/categories')
})
