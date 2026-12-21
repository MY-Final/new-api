import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, onTestFinished } from 'vitest'

import { AnnouncementsSection } from '../content/announcements-section'

async function openAnnouncementForm() {
  const user = userEvent.setup()
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
    },
  })
  onTestFinished(() => client.clear())
  client.setQueryData(['status'], { console_images_enabled: false })
  client.setQueryData(
    ['announcement-targets', 'group'],
    [{ value: 'default', label: 'default' }]
  )
  client.setQueryData(
    ['announcement-targets', 'plan'],
    [{ value: '3', label: 'Pro' }]
  )
  render(
    <QueryClientProvider client={client}>
      <AnnouncementsSection enabled data='[]' />
    </QueryClientProvider>
  )
  await user.click(screen.getByRole('button', { name: 'Add Announcement' }))
  return user
}

it('opens full-width announcement menus without covering their triggers', async () => {
  const user = await openAnnouncementForm()
  for (const [label, choice] of [
    ['Audience', 'User Group'],
    ['User Group', 'default'],
    ['Audience', 'Subscription Plan'],
    ['Subscription Plan', 'Pro'],
    ['Type', 'Warning'],
  ]) {
    const trigger = screen.getByRole('combobox', { name: label })
    expect(trigger).toHaveClass('w-full')
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const option = await screen.findByRole('option', { name: choice })
    expect(option.closest('[data-slot=select-content]')).toHaveAttribute(
      'data-align-trigger',
      'false'
    )
    await user.click(option)
    expect(trigger).toHaveTextContent(choice)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  }
})

it('clears the previous target when changing the audience with the keyboard', async () => {
  const user = await openAnnouncementForm()
  const audience = screen.getByRole('combobox', { name: 'Audience' })
  await user.click(audience)
  await user.keyboard('{ArrowDown}{Enter}')
  const ids = screen.getByRole('textbox', { name: 'User IDs' })
  await user.type(ids, '12, 34')
  await user.click(audience)
  await user.keyboard('{ArrowDown}{Enter}')
  expect(
    screen.getByRole('combobox', { name: 'User Group' })
  ).toHaveTextContent('Select')
  await user.click(audience)
  await user.keyboard('{ArrowUp}{Enter}')
  expect(screen.getByRole('textbox', { name: 'User IDs' })).toHaveValue('')
})

it('keeps the full body when adding and editing an announcement over 500 characters', async () => {
  const user = await openAnnouncementForm()
  const body = `${'**公告** 🥚\n'.repeat(120)}End of announcement`
  await user.click(screen.getByRole('textbox', { name: 'Content' }))
  await user.paste(body)
  await user.click(screen.getByRole('button', { name: 'Add' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await user.click(screen.getByRole('button', { name: 'Edit' }))
  const editor = screen.getByRole('textbox', { name: 'Content' })
  expect(editor).toHaveValue(body)
  expect(screen.queryByText(/500 characters/)).toBeNull()
  await user.type(editor, '!')
  await user.click(screen.getByRole('button', { name: 'Update' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByText(/End of announcement!/)).toBeVisible()
})
