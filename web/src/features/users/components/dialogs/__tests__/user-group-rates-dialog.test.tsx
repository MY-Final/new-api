import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'

import { groupPolicyDefaults } from '../../../lib/user-form'
import { UsersMutateDrawer } from '../../users-mutate-drawer'
import { UsersProvider } from '../../users-provider'
import { UserGroupRatesDialog } from '../user-group-rates-dialog'

const groups = {
  data: ['default', 'vip', 'team', 'staff', 'edu', 'other', 'auto'],
  default_group_rates: { default: 1 },
}

it('opens only the rates dialog for an existing user and resets a single group', async () => {
  const user = userEvent.setup()
  const client = new QueryClient()
  const saved = {
    id: 5,
    username: 'alice',
    display_name: 'Alice',
    group: 'default',
    role: 1,
    status: 1,
    quota: 1,
    used_quota: 0,
    request_count: 0,
    group_rates: { vip: 0.25, default: 0.4 },
    group_limits: { vip: { rpm: 5, daily_quota: 100 } },
  }
  client.setQueryData(['user-group-policy', saved.id], {
    saved,
    groups,
    initial: groupPolicyDefaults(saved),
  })
  render(
    <QueryClientProvider client={client}>
      <UserGroupRatesDialog
        user={saved}
        onSaved={() => {}}
        onClose={() => {}}
      />
    </QueryClientProvider>
  )
  const dialog = within(
    screen.getByRole('dialog', { name: /User Exclusive Ratio.*alice/ })
  )
  expect(dialog.queryByLabelText('Username')).not.toBeInTheDocument()
  expect(
    dialog.queryByRole('spinbutton', { name: /^auto ·/ })
  ).not.toBeInTheDocument()
  expect(dialog.getByLabelText('vip · User Exclusive Ratio')).toHaveValue(0.25)
  await user.click(dialog.getByRole('button', { name: 'Reset vip' }))
  expect(dialog.getByLabelText('vip · User Exclusive Ratio')).toHaveValue(null)
  expect(dialog.getByLabelText('vip · RPM')).toHaveValue(null)
  expect(dialog.getByLabelText('default · User Exclusive Ratio')).toHaveValue(
    0.4
  )
})

it('keeps new user details and applied overrides when the next edit is cancelled', async () => {
  const user = userEvent.setup()
  const client = new QueryClient()
  client.setQueryData(['admin-permission-catalog'], {
    resources: [],
    roles: [],
  })
  client.setQueryData(['user-group-policy', undefined], { groups, initial: {} })
  render(
    <QueryClientProvider client={client}>
      <UsersProvider>
        <UsersMutateDrawer open onOpenChange={() => {}} />
      </UsersProvider>
    </QueryClientProvider>
  )
  const username = await screen.findByLabelText('Username')
  await user.type(username, 'alice')
  const shortcut = screen.getByRole('button', { name: /User Exclusive Ratio/ })
  const name = 'vip · User Exclusive Ratio'
  expect(screen.queryByLabelText(name)).not.toBeInTheDocument()
  await user.click(shortcut)
  await user.type(await screen.findByLabelText(name), '0.3')
  await user.type(screen.getByRole('searchbox'), 'other')
  expect(screen.queryByLabelText(name)).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Apply' }))
  expect(username).toHaveValue('alice')
  client.setQueryData(['user-group-policy', undefined], { groups, initial: {} })
  await user.click(shortcut)
  expect(await screen.findByLabelText(name)).toHaveValue(0.3)
  await user.clear(screen.getByLabelText(name))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  client.setQueryData(['user-group-policy', undefined], { groups, initial: {} })
  await user.click(shortcut)
  expect(await screen.findByLabelText(name)).toHaveValue(0.3)
})
