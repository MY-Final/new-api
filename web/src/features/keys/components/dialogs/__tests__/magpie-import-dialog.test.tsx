import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MagpieImportDialog } from '../magpie-import-dialog'

const { useApiAddresses } = vi.hoisted(() => ({
  useApiAddresses: vi.fn(),
}))

vi.mock('../../../hooks/use-api-addresses', () => ({ useApiAddresses }))

let queryClient: QueryClient

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  for (const address of [window.location.origin, 'https://relay.example']) {
    queryClient.setQueryData(['user-models-magpie', address, 'sk-test-only'], [
      'gpt-5.4',
      'claude-sonnet-4-6',
    ])
  }
  useApiAddresses.mockReturnValue({
    addresses: [{ url: 'https://relay.example', route: 'Default' }],
    loading: false,
  })
})

afterEach(() => {
  queryClient.clear()
  vi.restoreAllMocks()
})

function renderDialog() {
  const onOpenChange = vi.fn()
  render(
    <QueryClientProvider client={queryClient}>
      <MagpieImportDialog
        open
        onOpenChange={onOpenChange}
        apiKeyName='Production'
        tokenKey='sk-test-only'
      />
    </QueryClientProvider>
  )
  return onOpenChange
}

describe('Magpie import dialog', () => {
  it('fills in the API key and previews the provider before opening Magpie', async () => {
    const user = userEvent.setup()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const onOpenChange = renderDialog()
    const modelInput = screen.getByRole('combobox', {
      name: 'Select models or add custom ones',
    })

    expect(screen.getByLabelText('Name')).toHaveValue('Production')
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Work' },
    })
    expect(screen.getByRole('combobox', { name: 'API Address' })).toHaveValue(
      `Current domain · ${window.location.origin}`
    )
    await user.click(screen.getByRole('combobox', { name: 'API Address' }))
    await user.click(
      await screen.findByRole('option', {
        name: 'Default · https://relay.example',
      })
    )
    await user.click(modelInput)
    await user.click(await screen.findByRole('option', { name: 'gpt-5.4' }))
    await user.click(modelInput)
    await user.click(
      await screen.findByRole('option', { name: 'claude-sonnet-4-6' })
    )
    await user.keyboard('{Escape}')
    fireEvent.click(screen.getByRole('button', { name: 'Open Magpie' }))

    expect(open).toHaveBeenCalledTimes(1)
    const url = new URL(String(open.mock.calls[0][0]))
    expect(url.protocol).toBe('magpie:')
    expect(url.searchParams.get('name')).toBe('Work')
    expect(url.searchParams.get('chat')).toBe('https://relay.example/v1')
    expect(url.searchParams.get('models')).toBe('gpt-5.4,claude-sonnet-4-6')
    expect(url.searchParams.get('key')).toBe('sk-test-only')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('defaults to the current domain and still imports without selected models', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    renderDialog()

    expect(screen.getByRole('combobox', { name: 'API Address' })).toHaveValue(
      `Current domain · ${window.location.origin}`
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open Magpie' }))

    const url = new URL(String(open.mock.calls[0][0]))
    expect(url.searchParams.get('chat')).toBe(`${window.location.origin}/v1`)
    expect(url.searchParams.has('models')).toBe(false)
  })

  it('does not open Magpie while API addresses are loading', () => {
    useApiAddresses.mockReturnValue({ addresses: [], loading: true })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    renderDialog()

    expect(screen.getByRole('button', { name: 'Open Magpie' })).toBeDisabled()
    expect(open).not.toHaveBeenCalled()
  })

  it('reloads key-specific models after switching the API address', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: [{ id: 'alternate-model' }],
        })
      )
    )
    queryClient.removeQueries({
      queryKey: ['user-models-magpie', 'https://relay.example', 'sk-test-only'],
    })
    renderDialog()

    await user.click(screen.getByRole('combobox', { name: 'API Address' }))
    await user.click(
      await screen.findByRole('option', {
        name: 'Default · https://relay.example',
      })
    )
    await user.click(
      screen.getByRole('combobox', { name: 'Select models or add custom ones' })
    )

    expect(
      await screen.findByRole('option', { name: 'alternate-model' })
    ).toBeVisible()
    expect(
      screen.queryByRole('option', { name: 'gpt-5.4' })
    ).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://relay.example/v1/models'),
      expect.objectContaining({
        headers: { Authorization: 'Bearer sk-test-only' },
      })
    )
  })
})
