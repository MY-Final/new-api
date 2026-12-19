import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'

import type {
  ModelCategory,
  ModelCategoryConfig,
} from '@/features/model-categories'
import { api } from '@/lib/api'

import { ModelCategoriesDialog } from '../components/dialogs/model-categories-dialog'

const path = '/api/models/categories'
const category: ModelCategory = {
  id: 'one',
  name: 'Vision',
  enabled: true,
  visible: true,
  color: '#123456',
  icon: 'OpenAI',
  sort: 2,
  patterns: ['*vision*'],
  models: ['image'],
}

function setup(config: ModelCategoryConfig) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: { success: true, data: url === path ? config : [{ id: 'alpha' }] },
  }))
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  render(
    <QueryClientProvider client={client}>
      <ModelCategoriesDialog onClose={vi.fn()} />
    </QueryClientProvider>
  )
  return { user: userEvent.setup(), put }
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('creates a category from an empty list with patterns, selected and typed models', async () => {
  const { user, put } = setup({
    revision: 'initial',
    categories: [],
    overrides: {},
  })
  expect(await screen.findByText('No model categories')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Add category' }))
  await user.type(screen.getByLabelText('Name'), ' Chat ')
  await user.type(
    screen.getByLabelText('Model patterns'),
    'GPT-*{Enter}*flash*'
  )
  await user.click(screen.getByLabelText('Exact model names'))
  await user.click(await screen.findByRole('option', { name: 'alpha' }))
  await user.type(screen.getByLabelText('Exact model names'), 'custom{Enter}')
  await user.click(
    screen.getByRole('switch', { name: 'Show in API key group selector' })
  )
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(path, {
      revision: 'initial',
      overrides: {},
      categories: [
        {
          id: expect.stringMatching(/^[a-z0-9-]+$/),
          name: 'Chat',
          patterns: ['GPT-*', '*flash*'],
          models: ['alpha', 'custom'],
          icon: '',
          color: '#2563EB',
          sort: 0,
          enabled: true,
          visible: false,
        },
      ],
    })
  )
})

it('rejects invalid colors and keeps the original ID, revision and overrides when editing', async () => {
  const config = {
    revision: 'r1',
    categories: [category],
    overrides: { 7: ['one'] },
  }
  const { user, put } = setup(config)
  await user.click(await screen.findByRole('button', { name: 'Edit' }))
  const color = screen.getByLabelText('Color')
  await user.clear(color)
  await user.type(color, 'red')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(
    await screen.findByText('Enter a hex color such as #2563EB')
  ).toBeVisible()
  expect(put).not.toHaveBeenCalled()
  await user.clear(color)
  await user.type(color, '#abcdef')
  await user.click(screen.getByRole('switch', { name: 'Enabled' }))
  await user.clear(screen.getByLabelText('Sort order'))
  await user.type(screen.getByLabelText('Sort order'), '9')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(path, {
      ...config,
      categories: [{ ...category, enabled: false, color: '#abcdef', sort: 9 }],
    })
  )
})

it('orders categories by sort and removes only the confirmed ID from overrides, retaining explicit empty lists', async () => {
  const other = { ...category, id: 'two', name: 'Text', sort: 1 }
  const { user, put } = setup({
    revision: 'r1',
    categories: [category, other],
    overrides: { 7: ['one', 'two'], 8: ['two'], 9: [] },
  })
  const rows = await screen.findAllByRole('listitem')
  expect(rows[0]).toHaveTextContent('Text')
  await user.click(within(rows[0]).getByRole('button', { name: 'Delete' }))
  expect(put).not.toHaveBeenCalled()
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Delete',
    })
  )
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(path, {
      revision: 'r1',
      categories: [category],
      overrides: { 7: ['one'], 8: [], 9: [] },
    })
  )
})

it('preserves the draft after a failed save and blocks retry over a refreshed revision', async () => {
  vi.spyOn(toast, 'error')
  const config = { revision: 'r1', categories: [category], overrides: {} }
  const { user, put } = setup(config)
  await user.click(await screen.findByRole('button', { name: 'Edit' }))
  await user.type(screen.getByLabelText('Name'), ' draft')
  put.mockResolvedValueOnce({ data: { success: false, message: 'Conflict' } })
  vi.mocked(api.get).mockResolvedValue({
    data: { success: true, data: { ...config, revision: 'r2' } },
  })
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Conflict'))
  expect(screen.getByLabelText('Name')).toHaveValue('Vision draft')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      'Categories changed. Cancel and reopen the editor.'
    )
  )
  expect(put).toHaveBeenCalledTimes(1)
})
