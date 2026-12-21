import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { useAuthStore } from '@/stores/auth-store'

import { OverviewDashboard } from '../overview-dashboard'

const disabled = {
  api_info_enabled: false,
  announcements_enabled: false,
  faq_enabled: false,
  uptime_kuma_enabled: false,
  quick_connect_enabled: false,
  quick_actions_enabled: false,
  setup_guide_enabled: false,
  usage_summary_enabled: false,
  spending_overview_enabled: false,
  free_quota_panel_enabled: false,
  service_activity_enabled: false,
}
let client: QueryClient

beforeEach(() => {
  localStorage.clear()
  useAuthStore.getState().auth.setUser({
    id: 12,
    username: 'reader',
    role: 1,
    sidebar_modules: JSON.stringify({ personal: { topup: false } }),
  })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

afterEach(() => {
  cleanup()
  client.clear()
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  localStorage.clear()
})

async function mountOverview(options: Record<string, unknown>) {
  client.setQueryData(['status'], { ...disabled, ...options })
  const router = createRouter({
    routeTree: createRootRoute({ component: OverviewDashboard }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  await screen.findByRole('heading', { name: 'Overview' })
}

it('guides users to navigation when every panel is disabled and limits the settings link to site owners', async () => {
  await mountOverview({})
  expect(screen.getByText('No overview panels to display')).toBeVisible()
  expect(
    screen.getByText('Choose a feature from the navigation menu.')
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Console modules' })
  ).not.toBeInTheDocument()
  act(() => {
    useAuthStore
      .getState()
      .auth.setUser({ id: 23, username: 'operator', role: 100 })
  })
  expect(
    await screen.findByRole('button', { name: 'Console modules' })
  ).toHaveAttribute('href', '/system-settings/content/console-modules')
})

it('hides inactive sections and updates the independent shortcuts when the server changes settings', async () => {
  await mountOverview({ quick_connect_enabled: true })
  expect(screen.getByRole('button', { name: 'Quick connect' })).toHaveAttribute(
    'href',
    '/keys?action=connect'
  )
  expect(
    screen.queryByRole('navigation', { name: 'Quick actions' })
  ).not.toBeInTheDocument()
  for (const name of [
    'Personal spending',
    'Free quota',
    'Group health',
    'Failed requests',
    'Usage at a glance',
  ]) {
    expect(screen.queryByRole('region', { name })).not.toBeInTheDocument()
  }
  act(() => {
    client.setQueryData(['status'], {
      ...disabled,
      quick_actions_enabled: true,
    })
  })
  const actions = await screen.findByRole('navigation', {
    name: 'Quick actions',
  })
  expect(
    screen.queryByRole('button', { name: 'Quick connect' })
  ).not.toBeInTheDocument()
  expect(
    within(actions).getByRole('button', { name: 'API Keys' })
  ).toBeVisible()
  expect(
    within(actions).queryByRole('button', { name: 'Top-up' })
  ).not.toBeInTheDocument()
  expect(
    within(actions).queryByRole('button', { name: 'Channels' })
  ).not.toBeInTheDocument()
})

it('honors disabled key, log and pricing entries even with the overview features enabled', async () => {
  await mountOverview({
    quick_connect_enabled: true,
    quick_actions_enabled: true,
    setup_guide_enabled: true,
    service_activity_enabled: true,
    SidebarModulesAdmin: JSON.stringify({
      console: { token: false, log: false },
    }),
    HeaderNavModules: JSON.stringify({ pricing: false }),
  })
  const actions = screen.getByRole('navigation', { name: 'Quick actions' })
  expect(
    within(actions).getByRole('button', { name: 'Playground' })
  ).toBeVisible()
  for (const name of [
    'API Keys',
    'Usage Logs',
    'Quick connect',
    'Pricing',
    'Show setup guide',
  ]) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  }
  expect(
    screen.queryByRole('region', { name: 'Group health' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('region', { name: 'Failed requests' })
  ).not.toBeInTheDocument()
})

it('keeps empty content out of the overview until an announcement is available', async () => {
  client.setQueryData(['announcements', 12], [])
  await mountOverview({
    api_info_enabled: true,
    faq_enabled: true,
    announcements_enabled: true,
    api_info: [],
    faq: [],
  })
  expect(
    screen.queryByText('No announcements at this time')
  ).not.toBeInTheDocument()
  expect(screen.queryByText('No FAQ entries available')).not.toBeInTheDocument()
  expect(screen.queryByText('API Info')).not.toBeInTheDocument()
  act(() => {
    client.setQueryData(
      ['announcements', 12],
      [{ id: 17, content: 'New models available' }]
    )
  })
  await waitFor(() =>
    expect(screen.getByText('New models available')).toBeVisible()
  )
})
