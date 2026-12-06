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
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { useAuthStore } from '@/stores/auth-store'

import { CanvasHistory } from '..'

const mocks = vi.hoisted(() => ({
  clearHistory: vi.fn(),
  copyToClipboard: vi.fn(),
  discardLegacyHistory: vi.fn(),
  downloadImage: vi.fn(),
  getLegacyHistory: vi.fn(() => []),
  loadHistory: vi.fn(),
  markLegacyMigrationPromptShown: vi.fn(),
  migrateLegacyHistory: vi.fn(),
  removeHistoryEntries: vi.fn(),
  removeHistoryEntry: vi.fn(),
  restoreHistoryEntry: vi.fn(),
  shouldShowLegacyMigrationPrompt: vi.fn(() => false),
  subscribeHistoryChanges: vi.fn(() => () => undefined),
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}))

vi.mock('sonner', () => ({ toast: mocks.toast }))

vi.mock('@/lib/copy-to-clipboard', () => ({
  copyToClipboard: mocks.copyToClipboard,
}))

vi.mock('@/features/canvas/lib/history', () => ({
  clearHistory: mocks.clearHistory,
  discardLegacyHistory: mocks.discardLegacyHistory,
  downloadImage: mocks.downloadImage,
  getLegacyHistory: mocks.getLegacyHistory,
  loadHistory: mocks.loadHistory,
  markLegacyMigrationPromptShown: mocks.markLegacyMigrationPromptShown,
  migrateLegacyHistory: mocks.migrateLegacyHistory,
  removeHistoryEntries: mocks.removeHistoryEntries,
  removeHistoryEntry: mocks.removeHistoryEntry,
  restoreHistoryEntry: mocks.restoreHistoryEntry,
  shouldShowLegacyMigrationPrompt: mocks.shouldShowLegacyMigrationPrompt,
  subscribeHistoryChanges: mocks.subscribeHistoryChanges,
}))

const entry = {
  id: 'entry-1',
  image: 'data:image/png;base64,image',
  prompt: 'a blue house by the sea',
  model: 'image-model',
  group: 'default',
  size: '1024x1024',
  n: 1,
  createdAt: 1,
}

beforeEach(() => {
  useAuthStore.getState().auth.setUser({ id: 7, username: 'user', role: 1 })
  mocks.loadHistory.mockReset().mockResolvedValue([])
  mocks.clearHistory.mockReset().mockResolvedValue(undefined)
  mocks.copyToClipboard.mockReset().mockResolvedValue(true)
  mocks.downloadImage.mockReset().mockResolvedValue(true)
  mocks.removeHistoryEntries.mockReset().mockResolvedValue(undefined)
  mocks.removeHistoryEntry.mockReset().mockResolvedValue(undefined)
  mocks.restoreHistoryEntry.mockReset().mockResolvedValue({ success: true })
  mocks.toast.error.mockReset()
  mocks.toast.success.mockReset()
  mocks.toast.warning.mockReset()
})

afterEach(() => {
  useAuthStore.getState().auth.reset('idle')
})

describe('CanvasHistory', () => {
  test('shows loading, then the empty state after history loads', async () => {
    render(<CanvasHistory />)

    expect(screen.getByText('Loading drawing records...')).toBeInTheDocument()
    expect(
      await screen.findByText('No drawing records yet.')
    ).toBeInTheDocument()
  })

  test('shows a retry action after loading fails', async () => {
    mocks.loadHistory.mockRejectedValueOnce(new Error('blocked'))
    render(<CanvasHistory />)

    expect(
      await screen.findByText(
        'Unable to load drawing records. Please try again.'
      )
    ).toBeInTheDocument()
    mocks.loadHistory.mockResolvedValueOnce([])
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(
      await screen.findByText('No drawing records yet.')
    ).toBeInTheDocument()
    expect(mocks.loadHistory).toHaveBeenCalledTimes(2)
  })

  test('opens a keyboard-accessible preview and copies the prompt', async () => {
    mocks.loadHistory.mockResolvedValueOnce([entry])
    render(<CanvasHistory />)

    const previewButton = await screen.findByRole('button', {
      name: 'Preview a blue house by the sea',
    })
    const user = userEvent.setup()
    previewButton.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close' }))

    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }))
    await waitFor(() =>
      expect(mocks.copyToClipboard).toHaveBeenCalledWith(entry.prompt)
    )
  })

  test('requires confirmation before clearing records', async () => {
    mocks.loadHistory.mockResolvedValueOnce([entry])
    render(<CanvasHistory />)

    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(
      within(dialog).getByText('Clear drawing records?')
    ).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(mocks.clearHistory).toHaveBeenCalledWith(7))
  })

  test('requires confirmation before deleting a record and offers undo', async () => {
    mocks.loadHistory.mockResolvedValueOnce([entry])
    render(<CanvasHistory />)

    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    expect(mocks.removeHistoryEntry).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('alertdialog')
    expect(
      within(dialog).getByText('Delete drawing record?')
    ).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() =>
      expect(mocks.removeHistoryEntry).toHaveBeenCalledWith(7, entry.id)
    )
    expect(screen.queryByAltText(entry.prompt)).not.toBeInTheDocument()

    const [, options] = mocks.toast.success.mock.calls[0]
    options.action.onClick()
    await waitFor(() =>
      expect(mocks.restoreHistoryEntry).toHaveBeenCalledWith(7, entry)
    )
  })

  test('cancels the delete confirmation without removing the record', async () => {
    mocks.loadHistory.mockResolvedValueOnce([entry])
    render(<CanvasHistory />)

    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    )
    expect(mocks.removeHistoryEntry).not.toHaveBeenCalled()
    expect(screen.getByAltText(entry.prompt)).toBeInTheDocument()
  })

  test('selects individual records for batch deletion', async () => {
    mocks.loadHistory.mockResolvedValueOnce([entry])
    render(<CanvasHistory />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select' }))
    fireEvent.click(
      screen.getByRole('checkbox', { name: `Select ${entry.prompt}` })
    )
    expect(screen.getByText('Selected 1 item(s)')).toBeInTheDocument()
  })

  test('explains local retention and downloads selected records', async () => {
    const secondEntry = { ...entry, id: 'entry-2', prompt: 'a red boat' }
    mocks.loadHistory.mockResolvedValueOnce([entry, secondEntry])
    render(<CanvasHistory />)

    expect(
      await screen.findByText(
        'Records are stored in this browser, up to 50 per account. Clearing browser data or running low on storage may remove them. Download images you want to keep.'
      )
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(
      screen.getByRole('checkbox', { name: `Select ${entry.prompt}` })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Download selected' }))
    await waitFor(() =>
      expect(mocks.downloadImage).toHaveBeenCalledWith(
        entry.image,
        `canvas-${entry.id}.png`
      )
    )
    expect(mocks.downloadImage).toHaveBeenCalledTimes(1)
  })

  test('stops a batch download and reports a failed image', async () => {
    const secondEntry = { ...entry, id: 'entry-2', prompt: 'a red boat' }
    mocks.loadHistory.mockResolvedValueOnce([entry, secondEntry])
    mocks.downloadImage.mockResolvedValueOnce(false)
    render(<CanvasHistory />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Download selected' }))

    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        'Download failed. Try opening the original image.'
      )
    )
    expect(mocks.downloadImage).toHaveBeenCalledTimes(1)
    expect(
      screen.getByRole('button', { name: 'Download selected' })
    ).toBeEnabled()
  })

  test('selects all records and deletes them in one batch', async () => {
    const secondEntry = { ...entry, id: 'entry-2', prompt: 'a red boat' }
    mocks.loadHistory.mockResolvedValueOnce([entry, secondEntry])
    render(<CanvasHistory />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    expect(screen.getByText('Selected 2 item(s)')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(
      within(dialog).getByText('Delete selected drawing records?')
    ).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

    await waitFor(() =>
      expect(mocks.removeHistoryEntries).toHaveBeenCalledWith(7, [
        entry.id,
        secondEntry.id,
      ])
    )
    expect(screen.queryByAltText(entry.prompt)).not.toBeInTheDocument()
    expect(screen.queryByAltText(secondEntry.prompt)).not.toBeInTheDocument()
  })

  test('keeps the record grid inside a vertical scroll container', async () => {
    mocks.loadHistory.mockResolvedValueOnce([entry])
    render(<CanvasHistory />)
    await screen.findByText(entry.prompt)

    const scrollContainer = screen.getByTestId('canvas-history-scroll')
    expect(scrollContainer.className).toContain('overflow-y-auto')
    expect(scrollContainer.className).toContain('flex-1')
    expect(scrollContainer.className).toContain('min-h-0')
  })

  test('searches prompts, models, groups, and sizes case-insensitively', async () => {
    const secondEntry = {
      ...entry,
      id: 'entry-2',
      prompt: 'a red boat',
      model: 'gpt-image-2.6-flare',
      group: 'codex-pro',
      size: '4096x4096',
    }
    mocks.loadHistory.mockResolvedValueOnce([entry, secondEntry])
    render(<CanvasHistory />)

    const search = await screen.findByRole('searchbox', {
      name: 'Search drawing records',
    })
    const searches = [
      ['blue house', entry.prompt, secondEntry.prompt],
      ['gpt-image-2.6', secondEntry.prompt, entry.prompt],
      ['codex-pro', secondEntry.prompt, entry.prompt],
      ['4096', secondEntry.prompt, entry.prompt],
    ]
    for (const [query, visiblePrompt, hiddenPrompt] of searches) {
      fireEvent.change(search, { target: { value: query.toUpperCase() } })
      expect(screen.getByAltText(visiblePrompt)).toBeVisible()
      expect(screen.queryByAltText(hiddenPrompt)).not.toBeInTheDocument()
      expect(screen.getByText('Showing 1 of 2 records')).toBeVisible()
    }
  })

  test('clears an unmatched search and restores all records', async () => {
    mocks.loadHistory.mockResolvedValueOnce([entry])
    render(<CanvasHistory />)

    const search = await screen.findByRole('searchbox', {
      name: 'Search drawing records',
    })
    fireEvent.change(search, { target: { value: 'not-found' } })
    expect(await screen.findByText('No matching results')).toBeVisible()
    expect(screen.queryByAltText(entry.prompt)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))

    expect(search).toHaveValue('')
    expect(screen.getByAltText(entry.prompt)).toBeVisible()
  })

  test('selects and deletes only the filtered search results', async () => {
    const secondEntry = { ...entry, id: 'entry-2', prompt: 'a red boat' }
    mocks.loadHistory.mockResolvedValueOnce([entry, secondEntry])
    render(<CanvasHistory />)

    const search = await screen.findByRole('searchbox', {
      name: 'Search drawing records',
    })
    fireEvent.change(search, { target: { value: 'red boat' } })
    fireEvent.click(screen.getByRole('button', { name: 'Select' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    expect(screen.getByText('Selected 1 item(s)')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

    await waitFor(() =>
      expect(mocks.removeHistoryEntries).toHaveBeenCalledWith(7, [
        secondEntry.id,
      ])
    )
    expect(screen.getByText('No matching results')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByAltText(entry.prompt)).toBeVisible()
  })

  test('drops hidden selections when the search changes', async () => {
    const secondEntry = { ...entry, id: 'entry-2', prompt: 'a red boat' }
    mocks.loadHistory.mockResolvedValueOnce([entry, secondEntry])
    render(<CanvasHistory />)

    fireEvent.click(await screen.findByRole('button', { name: 'Select' }))
    fireEvent.click(
      screen.getByRole('checkbox', { name: `Select ${entry.prompt}` })
    )
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Search drawing records' }),
      { target: { value: 'red boat' } }
    )

    expect(screen.getByText('Selected 0 item(s)')).toBeVisible()
    expect(
      screen.getByRole('checkbox', { name: 'Select all' })
    ).not.toBeChecked()
  })

  test('labels temporary image links clearly', async () => {
    mocks.loadHistory.mockResolvedValueOnce([{ ...entry, temporary: true }])
    render(<CanvasHistory />)

    expect(
      await screen.findByText('Temporary image link may expire.')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Open original' })
    ).toBeInTheDocument()
  })
})
