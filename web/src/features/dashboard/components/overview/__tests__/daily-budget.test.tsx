import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'

import { useSpendingBudgets } from '@/stores/spending-budget-store'
import {
  useSystemConfigStore,
  DEFAULT_CURRENCY_CONFIG,
} from '@/stores/system-config-store'

import { DailyBudget } from '../daily-budget'

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
})

afterEach(() => {
  cleanup()
  client.clear()
  useSpendingBudgets.setState(useSpendingBudgets.getInitialState(), true)
  useSystemConfigStore.setState(useSystemConfigStore.getInitialState(), true)
  localStorage.clear()
})

async function mountBudget(userId: number) {
  client.setQueryData(['status'], { SidebarModulesAdmin: '{}' })
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <DailyBudget userId={userId} spent={500000} />,
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

it('validates and saves a daily reminder in display currency and clears it on removal', async () => {
  useSystemConfigStore.getState().setConfig({
    currency: {
      ...DEFAULT_CURRENCY_CONFIG,
      quotaDisplayType: 'CNY',
      usdExchangeRate: 7,
    },
  })
  const user = userEvent.setup()
  await mountBudget(3)
  const button = await screen.findByRole('button', { name: 'Daily budget' })
  button.focus()
  await user.keyboard('{Enter}')
  const dialog = await screen.findByRole('dialog', { name: 'Daily budget' })
  const amount = within(dialog).getByRole('spinbutton', {
    name: /Daily budget/,
  })
  await user.type(amount, '0')
  await user.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(amount).toBeInvalid()
  await user.clear(amount)
  await user.type(amount, '7')
  await user.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Daily budget reached'
  )
  expect(
    screen.getByRole('progressbar', { name: 'Daily budget' })
  ).toHaveAttribute('aria-valuenow', '100')
  await user.click(button)
  expect(await screen.findByRole('spinbutton')).toHaveValue(7)
  await user.click(screen.getByRole('button', { name: 'Remove budget' }))
  await waitFor(() =>
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  )
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('keeps the saved budget private to the selected account in this browser', async () => {
  useSpendingBudgets.getState().setBudget(3, 1_000_000)
  const first = await mountBudget(3)
  expect(await screen.findByRole('progressbar')).toHaveAttribute(
    'aria-valuenow',
    '50'
  )
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  first.unmount()
  await mountBudget(4)
  expect(
    await screen.findByRole('button', { name: 'Daily budget' })
  ).toBeEnabled()
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
})
