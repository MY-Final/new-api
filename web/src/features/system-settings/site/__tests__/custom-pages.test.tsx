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
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { api } from '@/lib/api'
import {
  parseCustomPagesOption,
  serializeCustomPages,
} from '@/lib/custom-pages'

import { CustomPagesSection } from '../custom-pages-section'

const i18n = createInstance()
await i18n.init({ lng: 'en', resources: { en } })

function renderSection(value: string, initialSerialized?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <CustomPagesSection
          value={value}
          initialSerialized={initialSerialized ?? serializeCustomPages([])}
        />
      </QueryClientProvider>
    </I18nextProvider>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
})

it('lists the configured pages and appends an empty row', async () => {
  const user = userEvent.setup()
  renderSection(
    JSON.stringify([
      {
        name: 'Status page',
        url: 'https://status.example.com',
        adminOnly: false,
      },
    ])
  )

  expect(screen.getByDisplayValue('Status page')).toBeInTheDocument()
  expect(
    screen.getByDisplayValue('https://status.example.com')
  ).toBeInTheDocument()
  expect(screen.getByText('Embedded pages')).toBeInTheDocument()
  expect(
    screen.getByText(
      'Menu names and URLs must be unique; admin-only page URLs are sent only to administrators.'
    )
  ).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Add page' }))

  const nameInputs = screen.getAllByLabelText('Menu name')
  expect(nameInputs).toHaveLength(2)
  expect(nameInputs[1]).toHaveValue('')
  expect(screen.getAllByRole('switch', { name: 'Admins only' })).toHaveLength(2)
  expect(
    screen.getAllByRole('switch', { name: 'Highlight in sidebar' })
  ).toHaveLength(2)
})

it('removes a page row and shows the empty hint when none are left', async () => {
  const user = userEvent.setup()
  renderSection(
    JSON.stringify([
      { name: 'Monitoring', url: 'https://mon.example.com', adminOnly: true },
    ])
  )

  await user.click(screen.getByRole('button', { name: 'Remove page' }))

  expect(
    screen.getByText('No custom pages yet. Add one to show it in the sidebar.')
  ).toBeInTheDocument()
  expect(screen.queryByLabelText('Menu name')).not.toBeInTheDocument()
})

it('offers additional solid and gradient highlights and saves the selected style', async () => {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = userEvent.setup()
  renderSection(
    JSON.stringify([
      { name: 'Status', url: 'https://status.example.com', highlight: true },
    ])
  )
  const selector = screen.getByRole('combobox', { name: 'Highlight color' })
  await user.click(selector)
  for (const name of [
    'Cyan',
    'Teal',
    'Emerald',
    'Lime',
    'Pink',
    'Rose',
    'Indigo',
    'Slate',
    'Sunset',
    'Ocean',
    'Aurora',
    'Rainbow',
  ]) {
    expect(await screen.findByRole('option', { name })).toBeInTheDocument()
  }
  await user.click(screen.getByRole('option', { name: 'Aurora' }))
  expect(selector).toHaveTextContent('Aurora')
  const form = screen.getByLabelText('Menu name').closest('form')
  if (!form) throw new Error('Custom pages form was not rendered')
  fireEvent.submit(form)
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/option/', {
      key: 'CustomPages',
      value: JSON.stringify([
        {
          name: 'Status',
          url: 'https://status.example.com',
          adminOnly: false,
          highlight: true,
          highlightColor: 'aurora',
          inWallet: false,
        },
      ]),
    })
  )
})

it('keeps a saved accent disabled until sidebar highlighting is enabled', async () => {
  const user = userEvent.setup()
  renderSection(
    JSON.stringify([
      {
        name: 'Status',
        url: 'https://status.example.com',
        highlight: false,
        highlightColor: 'cyan',
      },
    ])
  )
  const selector = screen.getByRole('combobox', { name: 'Highlight color' })
  expect(selector).toBeDisabled()
  await user.click(screen.getByRole('switch', { name: 'Highlight in sidebar' }))
  expect(selector).toBeEnabled()
  expect(selector).toHaveTextContent('Cyan')
})

it('saves when only the page icon changes and closes the icon popover on selection', async () => {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = userEvent.setup()
  const raw = JSON.stringify([
    {
      name: 'Shop',
      url: 'https://shop.example.com',
      adminOnly: false,
      highlight: true,
      highlightColor: 'blue',
      inWallet: false,
    },
  ])
  renderSection(raw, serializeCustomPages(parseCustomPagesOption(raw)))

  const iconButton = screen.getByRole('button', { name: 'Menu icon' })
  await user.click(iconButton)

  const searchInput = await screen.findByPlaceholderText('Search icons...')
  await user.type(searchInput, 'store')
  const storeOption = await screen.findByRole('option', { name: 'store' })
  await user.click(storeOption)

  expect(iconButton).toHaveTextContent('store')
  await waitFor(() =>
    expect(
      screen.queryByPlaceholderText('Search icons...')
    ).not.toBeInTheDocument()
  )

  const form = screen.getByLabelText('Menu name').closest('form')
  if (!form) throw new Error('Custom pages form was not rendered')
  fireEvent.submit(form)

  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/option/', {
      key: 'CustomPages',
      value: JSON.stringify([
        {
          name: 'Shop',
          url: 'https://shop.example.com',
          icon: 'store',
          adminOnly: false,
          highlight: true,
          highlightColor: 'blue',
          inWallet: false,
        },
      ]),
    })
  )
})

it('reorders pages via drag and drop and saves in the new order', async () => {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const raw = JSON.stringify([
    {
      name: 'First',
      url: 'https://first.example.com',
      icon: 'store',
      adminOnly: false,
      highlight: false,
      inWallet: false,
    },
    {
      name: 'Second',
      url: 'https://second.example.com',
      icon: 'globe',
      adminOnly: false,
      highlight: false,
      inWallet: false,
    },
    {
      name: 'Third',
      url: 'https://third.example.com',
      icon: 'activity',
      adminOnly: false,
      highlight: false,
      inWallet: false,
    },
  ])
  renderSection(raw, serializeCustomPages(parseCustomPagesOption(raw)))

  const handles = screen.getAllByRole('button', { name: 'Drag to reorder' })
  expect(handles).toHaveLength(3)

  const cards = screen
    .getAllByLabelText('Menu name')
    .map((input) => input.closest('[data-custom-page-item]'))
  expect(cards.every(Boolean)).toBe(true)

  const dataTransfer = {
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
    data: {} as Record<string, string>,
    setData(type: string, value: string) {
      this.data[type] = value
    },
    getData(type: string) {
      return this.data[type] ?? ''
    },
  }

  fireEvent.dragStart(handles[0], { dataTransfer })
  fireEvent.dragOver(cards[2] as Element, { dataTransfer })
  expect(cards[2]).toHaveAttribute('data-drop-position', 'after')
  fireEvent.drop(cards[2] as Element, { dataTransfer })
  fireEvent.dragEnd(handles[0], { dataTransfer })

  const namesAfterDrop = screen
    .getAllByLabelText('Menu name')
    .map((input) => (input as HTMLInputElement).value)
  expect(namesAfterDrop).toEqual(['Second', 'Third', 'First'])

  // Dragging upward moves the item before the target and dropping on itself is a no-op.
  const handlesAfterFirstDrop = screen.getAllByRole('button', {
    name: 'Drag to reorder',
  })
  const cardsAfterFirstDrop = screen
    .getAllByLabelText('Menu name')
    .map((input) => input.closest('[data-custom-page-item]'))
  fireEvent.dragStart(handlesAfterFirstDrop[1], { dataTransfer })
  fireEvent.dragOver(cardsAfterFirstDrop[1] as Element, { dataTransfer })
  expect(cardsAfterFirstDrop[1]).not.toHaveAttribute('data-drop-position')
  fireEvent.drop(cardsAfterFirstDrop[1] as Element, { dataTransfer })
  fireEvent.dragEnd(handlesAfterFirstDrop[1], { dataTransfer })
  expect(
    screen
      .getAllByLabelText('Menu name')
      .map((input) => (input as HTMLInputElement).value)
  ).toEqual(['Second', 'Third', 'First'])

  fireEvent.dragStart(handlesAfterFirstDrop[2], { dataTransfer })
  fireEvent.dragOver(cardsAfterFirstDrop[0] as Element, { dataTransfer })
  expect(cardsAfterFirstDrop[0]).toHaveAttribute('data-drop-position', 'before')
  fireEvent.drop(cardsAfterFirstDrop[0] as Element, { dataTransfer })
  fireEvent.dragEnd(handlesAfterFirstDrop[2], { dataTransfer })

  expect(
    screen
      .getAllByLabelText('Menu name')
      .map((input) => (input as HTMLInputElement).value)
  ).toEqual(['First', 'Second', 'Third'])

  // Drag First to the end again and verify the saved payload reflects the new order.
  const handlesFinal = screen.getAllByRole('button', {
    name: 'Drag to reorder',
  })
  const cardsFinal = screen
    .getAllByLabelText('Menu name')
    .map((input) => input.closest('[data-custom-page-item]'))
  fireEvent.dragStart(handlesFinal[0], { dataTransfer })
  fireEvent.dragOver(cardsFinal[2] as Element, { dataTransfer })
  fireEvent.drop(cardsFinal[2] as Element, { dataTransfer })
  fireEvent.dragEnd(handlesFinal[0], { dataTransfer })

  const form = screen.getAllByLabelText('Menu name')[0]?.closest('form')
  if (!form) throw new Error('Custom pages form was not rendered')
  fireEvent.submit(form)

  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/option/', {
      key: 'CustomPages',
      value: JSON.stringify([
        {
          name: 'Second',
          url: 'https://second.example.com',
          icon: 'globe',
          adminOnly: false,
          highlight: false,
          inWallet: false,
        },
        {
          name: 'Third',
          url: 'https://third.example.com',
          icon: 'activity',
          adminOnly: false,
          highlight: false,
          inWallet: false,
        },
        {
          name: 'First',
          url: 'https://first.example.com',
          icon: 'store',
          adminOnly: false,
          highlight: false,
          inWallet: false,
        },
      ]),
    })
  )
})

it('supports keyboard reordering on drag handles and disables dragging for a single page', async () => {
  const user = userEvent.setup()
  renderSection(
    JSON.stringify([
      { name: 'Only', url: 'https://only.example.com', adminOnly: false },
    ])
  )
  const singleHandle = screen.getByRole('button', { name: 'Drag to reorder' })
  expect(singleHandle).toHaveAttribute('aria-disabled', 'true')
  expect(singleHandle).toHaveAttribute('draggable', 'false')

  cleanup()
  renderSection(
    JSON.stringify([
      { name: 'Alpha', url: 'https://alpha.example.com', adminOnly: false },
      { name: 'Beta', url: 'https://beta.example.com', adminOnly: false },
    ])
  )

  const handles = screen.getAllByRole('button', { name: 'Drag to reorder' })
  handles[0].focus()
  await user.keyboard('{ArrowDown}')

  expect(
    screen
      .getAllByLabelText('Menu name')
      .map((input) => (input as HTMLInputElement).value)
  ).toEqual(['Beta', 'Alpha'])

  screen.getAllByRole('button', { name: 'Drag to reorder' })[1].focus()
  await user.keyboard('{ArrowUp}')

  expect(
    screen
      .getAllByLabelText('Menu name')
      .map((input) => (input as HTMLInputElement).value)
  ).toEqual(['Alpha', 'Beta'])
})
