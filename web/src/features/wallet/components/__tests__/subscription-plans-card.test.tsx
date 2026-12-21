import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { expect, test, vi } from 'vitest'

import type {
  PlanRecord,
  SelfSubscriptionData,
  UserSubscriptionRecord,
} from '@/features/subscriptions/types'
import en from '@/i18n/locales/en.json'
import { api } from '@/lib/api'
import { formatQuota } from '@/lib/format'

import { SubscriptionPlansCard } from '../subscription-plans-card'

const i18n = createInstance()
await i18n.use(initReactI18next).init({
  lng: 'en',
  resources: { en },
  interpolation: { escapeValue: false },
})

const plan: PlanRecord = {
  plan: {
    id: 3,
    title: 'Professional',
    price_amount: 5,
    currency: 'CNY',
    duration_unit: 'month',
    duration_value: 1,
    quota_reset_period: 'never',
    enabled: true,
    sort_order: 0,
    allow_balance_pay: true,
    allow_wallet_overflow: true,
    max_purchase_per_user: 0,
    total_amount: 1_000_000,
  },
}

const active: UserSubscriptionRecord = {
  subscription: {
    id: 42,
    user_id: 7,
    plan_id: 3,
    status: 'active',
    start_time: 1_700_000_000,
    end_time: 4_102_444_800,
    amount_total: 1_000_000,
    amount_used: 250_000,
  },
}

const expired: UserSubscriptionRecord = {
  subscription: {
    ...active.subscription,
    id: 43,
    end_time: 1_700_000_000,
  },
}

const empty: SelfSubscriptionData = {
  billing_preference: 'subscription_only',
  subscriptions: [],
  all_subscriptions: [],
}

async function renderPlans(
  options: {
    plans?: PlanRecord[]
    responses?: (SelfSubscriptionData | null)[]
    groups?: Record<string, { desc: string; ratio: number | string }>
  } = {}
) {
  const responses = [...(options.responses ?? [empty])]
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/subscription/plans') {
      return { data: { success: true, data: options.plans ?? [plan] } }
    }
    if (url === '/api/subscription/self') {
      const data = responses.length > 1 ? responses.shift() : responses[0]
      if (!data) return { data: { success: false, message: 'Unavailable' } }
      return { data: { success: true, data } }
    }
    if (url === '/api/user/self/groups') {
      return { data: { success: true, data: options.groups ?? {} } }
    }
    if (url === '/api/subscription/self/usage/stats') {
      return { data: { success: false, message: 'Unavailable' } }
    }
    if (url === '/api/subscription/self/usage') {
      return {
        data: { success: true, data: { page: 1, total: 0, items: [] } },
      }
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SubscriptionPlansCard topupInfo={null} userQuota={10_000_000} />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    </QueryClientProvider>
  )
}

test('shows all subscriptions in a separate responsive area without inner scrolling', async () => {
  const second = {
    subscription: { ...active.subscription, id: 44 },
  }
  await renderPlans({
    responses: [
      {
        billing_preference: 'subscription_first',
        subscriptions: [active, second],
        all_subscriptions: [active, second, expired],
      },
    ],
  })

  const area = await screen.findByRole('region', { name: 'My Subscriptions' })
  expect(
    within(area).getByText('Professional · Subscription #42')
  ).toBeVisible()
  expect(
    within(area).getByText('Professional · Subscription #44')
  ).toBeVisible()
  expect(
    within(area).getByText('Professional · Subscription #43')
  ).toBeVisible()
  expect(within(area).getByText('Expired')).toBeVisible()
  expect(area).not.toContainElement(screen.getByText('Subscription Plans'))
  expect(
    area.querySelector('[class*="overflow-y-auto"], [class*="max-h-"]')
  ).not.toBeInTheDocument()
  const cards = within(area).getAllByRole('article')
  expect(cards).toHaveLength(3)
  expect(cards[0].parentElement).toHaveClass('grid-cols-1', 'lg:grid-cols-2')
  expect(
    within(area).getByRole('button', { name: 'Usage Records' })
  ).toBeVisible()
})

test('a queued gift keeps its title and is not counted as expired or a paid order', async () => {
  const queued = {
    subscription: {
      ...active.subscription,
      plan_title: 'Courtesy',
      id: 81,
      status: 'queued',
      source: 'admin',
    },
  }
  await renderPlans({
    plans: [
      {
        plan: {
          ...plan.plan,
          max_purchase_per_user: 1,
          renewal_policy: 'queue',
        },
      },
    ],
    responses: [
      {
        ...empty,
        subscriptions: [active],
        all_subscriptions: [active, queued],
        purchase_counts: {},
      },
    ],
  })
  const area = await screen.findByRole('region', { name: 'My Subscriptions' })
  expect(within(area).getByText('Courtesy · Subscription #81')).toBeVisible()
  expect(within(area).getByText('Pending activation')).toBeVisible()
  expect(within(area).getByText('Admin grant')).toBeVisible()
  expect(within(area).getByText('Estimated Start')).toBeVisible()
  expect(within(area).queryByText(/expired/i)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Subscribe Now' })).toBeEnabled()
})

test('counts multiple successful renewals even when only one subscription is active', async () => {
  await renderPlans({
    plans: [{ plan: { ...plan.plan, max_purchase_per_user: 2 } }],
    responses: [
      {
        ...empty,
        subscriptions: [active],
        all_subscriptions: [active],
        purchase_counts: { 3: 2 },
      },
    ],
  })
  expect(
    await screen.findByRole('button', { name: 'Limit Reached' })
  ).toBeDisabled()
})

test('does not replace a different active plan or ask for a restart when purchasing another plan', async () => {
  const user = userEvent.setup()
  await renderPlans({
    plans: [{ plan: { ...plan.plan, id: 8, renewal_policy: 'immediate' } }],
    responses: [
      { ...empty, subscriptions: [active], all_subscriptions: [active] },
    ],
  })
  await user.click(await screen.findByRole('button', { name: 'Subscribe Now' }))
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Pay with Balance' })).toBeEnabled()
})

test('shows a retry action on a failed query and retains previous results on refresh failure', async () => {
  const user = userEvent.setup()
  await renderPlans({
    responses: [
      null,
      { ...empty, subscriptions: [active], all_subscriptions: [active] },
      null,
    ],
  })
  await user.click(await screen.findByRole('button', { name: 'Retry' }))
  const area = await screen.findByRole('region', { name: 'My Subscriptions' })
  expect(within(area).getByText(/Use only the subscription/)).toBeVisible()
  await user.click(within(area).getByRole('button', { name: 'Refresh' }))
  expect(await screen.findByText('Failed to load subscriptions')).toBeVisible()
  expect(within(area).queryByText(/Use only the subscription/)).toBeNull()
  expect(
    within(area).getByText('Professional · Subscription #42')
  ).toBeVisible()
  expect(screen.queryByText('No Active')).not.toBeInTheDocument()
})

test.each(['subscription_first', 'subscription_only'] as const)(
  'explains the payment source after expiry in %s',
  async (preference) => {
    await renderPlans({
      plans: [],
      responses: [
        {
          ...empty,
          billing_preference: preference,
          wallet_after_expiry: true,
          all_subscriptions: [expired],
        },
      ],
    })

    const area = await screen.findByRole('region', { name: 'My Subscriptions' })
    expect(within(area).getByText('Subscription #43')).toBeVisible()
    expect(within(area).getByText('Expired')).toBeVisible()
    const rejected = within(area).queryByText(/Requests will be rejected/)
    if (preference === 'subscription_only') {
      expect(rejected).toBeVisible()
      expect(within(area).queryByText(/Your plans have expired/)).toBeNull()
    } else {
      expect(rejected).toBeNull()
      expect(
        within(area).getByText(/Your plans have expired/)
      ).toHaveTextContent(/wallet/)
      expect(within(area).getByRole('combobox')).toHaveTextContent(
        'Subscription First'
      )
    }
    expect(screen.getByText('No plans available')).toBeVisible()
    await userEvent.setup().click(within(area).getByRole('combobox'))
    const choice =
      preference === 'subscription_first'
        ? 'Subscription Only'
        : 'Subscription First'
    expect(screen.getByRole('option', { name: choice })).not.toHaveAttribute(
      'aria-disabled',
      'true'
    )
  }
)

test('protects the wallet while all active plans are out of quota', async () => {
  const exhausted = {
    subscription: {
      ...active.subscription,
      amount_used: active.subscription.amount_total,
    },
  }
  const limited = {
    subscription: {
      ...active.subscription,
      id: 47,
      quota_windows: [
        {
          quota_limit: 100,
          used: 100,
          remaining: 0,
          window_seconds: 3600,
          next_release_at: 4102444000,
          sort_order: 0,
        },
      ],
    },
  }
  await renderPlans({
    responses: [
      {
        billing_preference: 'subscription_first',
        subscriptions: [exhausted, limited],
        all_subscriptions: [expired, exhausted, limited],
      },
    ],
  })
  const area = await screen.findByRole('region', { name: 'My Subscriptions' })
  expect(
    within(area).getByText(/All active plans are out of quota/)
  ).toHaveTextContent(/wallet will not be charged/)
  expect(within(area).queryByText(/Your plans have expired/)).toBeNull()
})

test('lets a single subscription and its long name use the available width', async () => {
  const title = 'Professional subscription with a particularly long plan name'
  await renderPlans({
    plans: [{ plan: { ...plan.plan, title } }],
    responses: [
      {
        billing_preference: 'subscription_first',
        subscriptions: [active],
        all_subscriptions: [active],
      },
    ],
  })

  const area = await screen.findByRole('region', { name: 'My Subscriptions' })
  expect(within(area).getByText(`${title} · Subscription #42`)).toHaveClass(
    'break-words'
  )
  expect(within(area).getByRole('article').parentElement).not.toHaveClass(
    'lg:grid-cols-2'
  )
})

test('shows settled usage instead of in-flight reservations', async () => {
  const inFlight = {
    subscription: {
      ...active.subscription,
      amount_used: 200_000,
      amount_reserved: 700_000,
      amount_used_with_reserved: 900_000,
    },
  }
  await renderPlans({
    responses: [
      {
        billing_preference: 'subscription_first',
        subscriptions: [inFlight],
        all_subscriptions: [inFlight],
      },
    ],
  })

  const area = await screen.findByRole('region', { name: 'My Subscriptions' })
  expect(within(area).getByText(/Used 20%/)).toBeVisible()
  expect(within(area).queryByText(/Used 90%/)).not.toBeInTheDocument()
})

test('keeps billing preferences editable when no plans or subscriptions exist', async () => {
  const user = userEvent.setup()
  const preference = vi.spyOn(api, 'put').mockResolvedValue({
    data: { success: true, data: { billing_preference: 'wallet_only' } },
  })
  await renderPlans({ plans: [] })

  expect(await screen.findByText('No plans available')).toBeVisible()
  expect(screen.queryByRole('region', { name: 'My Subscriptions' })).toBeNull()
  expect(screen.getByText(/Requests will be rejected/)).toBeVisible()
  expect(screen.queryByText(/Use only the subscription/)).toBeNull()
  await user.click(screen.getByRole('combobox'))
  await user.click(screen.getByRole('option', { name: 'Wallet Only' }))
  await waitFor(() =>
    expect(preference).toHaveBeenCalledWith(
      '/api/subscription/self/preference',
      {
        billing_preference: 'wallet_only',
      }
    )
  )
  expect(
    screen.queryByText(/Requests will be rejected/)
  ).not.toBeInTheDocument()
})

test('shows the new subscription after a successful purchase', async () => {
  const user = userEvent.setup()
  vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: { renewed: false } },
  })
  await renderPlans({
    responses: [
      empty,
      {
        billing_preference: 'subscription_first',
        subscriptions: [active],
        all_subscriptions: [active],
      },
    ],
  })

  await user.click(await screen.findByRole('button', { name: 'Subscribe Now' }))
  const dialog = screen.getByRole('dialog', { name: 'Purchase Subscription' })
  await user.click(
    within(dialog).getByRole('button', { name: 'Pay with Balance' })
  )
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Pay with Balance',
    })
  )
  const area = await screen.findByRole('region', { name: 'My Subscriptions' })
  expect(
    within(area).getByText('Professional · Subscription #42')
  ).toBeVisible()
})

test('refreshes subscription details and opens usage records', async () => {
  const user = userEvent.setup()
  await renderPlans({
    responses: [
      {
        billing_preference: 'subscription_first',
        subscriptions: [active],
        all_subscriptions: [active],
      },
      {
        billing_preference: 'subscription_first',
        subscriptions: [active],
        all_subscriptions: [active, expired],
      },
    ],
  })

  const area = await screen.findByRole('region', { name: 'My Subscriptions' })
  await user.click(within(area).getByRole('button', { name: 'Refresh' }))
  expect(
    await within(area).findByText('Professional · Subscription #43')
  ).toBeVisible()
  await user.click(within(area).getByRole('button', { name: 'Usage Records' }))
  expect(
    await screen.findByRole('dialog', { name: 'Subscription Usage' })
  ).toBeVisible()
})

test('shows current wallet balance alongside subscription plans', async () => {
  await renderPlans()

  const plansSection = await screen.findByRole('region', {
    name: 'Subscription Plans',
  })
  expect(within(plansSection).getByText('Current Balance:')).toBeVisible()
  expect(within(plansSection).getByText(formatQuota(10_000_000))).toBeVisible()
})

test('shows wallet vs plan multiplier comparison for route groups', async () => {
  await renderPlans({
    plans: [
      {
        plan: {
          ...plan.plan,
          route_groups: ['kunrouter'],
          route_group_ratios: { kunrouter: 0.18 },
        },
      },
    ],
    groups: {
      kunrouter: { desc: 'kunrouter', ratio: 0.2 },
    },
  })

  const plansSection = await screen.findByRole('region', {
    name: 'Subscription Plans',
  })
  expect(within(plansSection).getByText('Wallet Multiplier')).toBeVisible()
  expect(within(plansSection).getByText('Plan Multiplier')).toBeVisible()
  expect(within(plansSection).getByText('kunrouter')).toBeVisible()
  expect(within(plansSection).getByText('0.2×')).toBeVisible()
  expect(within(plansSection).getByText('0.18×')).toBeVisible()
})
