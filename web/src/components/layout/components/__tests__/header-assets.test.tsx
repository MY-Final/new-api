import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { HeaderAssets } from '../header-assets'

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, ...props }: ComponentProps<'a'> & { to: string }) => (
    <a href={to} {...props} />
  ),
}))

const plan = {
  id: 1,
  plan_id: 7,
  status: 'active',
  amount_total: 100,
  amount_used: 32,
  end_time: 4102444800,
}
let client: QueryClient

function mount(status = {}, subscriptions = [plan]) {
  const user = { id: 5, username: 'example', role: 1, quota: 500000 }
  useAuthStore.getState().auth.setUser(user)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['status'], status)
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    const responses: Record<string, unknown> = {
      '/api/user/self': user,
      '/api/subscription/self': {
        subscriptions: subscriptions.map((subscription) => ({ subscription })),
        all_subscriptions: subscriptions.map((subscription) => ({
          subscription,
        })),
      },
      '/api/subscription/plans': [{ plan: { id: 7, title: 'Pro' } }],
    }
    return { data: { success: true, data: responses[url] } }
  })
  return render(
    <QueryClientProvider client={client}>
      <HeaderAssets />
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  client.clear()
  useAuthStore.getState().auth.setUser(null)
  localStorage.clear()
  vi.restoreAllMocks()
})

it.each([
  { HeaderNavModules: '{"assets":false}' },
  { SidebarModulesAdmin: '{"personal":{"topup":false}}' },
])('hides assets when disabled by %j', (status) => {
  mount(status)
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

it('opens with the keyboard and hides remaining quota and progress in privacy mode', async () => {
  const user = userEvent.setup()
  mount()
  await screen.findByText('68%')
  const trigger = screen.getByRole('button', { name: 'My assets' })
  trigger.focus()
  await user.keyboard('{Enter}')
  await screen.findByText('Pro')
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '68')
  await user.click(screen.getByRole('button', { name: 'Hide' }))
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  expect(screen.queryByText('68%')).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
})

it('counts only active plans and omits wallet actions in subscription-only mode', async () => {
  mount({ HeaderNavModules: '{"assetBalance":false}' }, [
    plan,
    { ...plan, id: 2 },
    { ...plan, id: 3, end_time: 1 },
    { ...plan, id: 4, status: 'queued' },
  ])
  await screen.findByText('×2')
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'My assets' }))
  await screen.findByRole('link', { name: 'Subscription Plans' })
  expect(await screen.findByText('Pending activation')).toBeVisible()
  expect(screen.queryByRole('link', { name: 'Wallet' })).not.toBeInTheDocument()
})
