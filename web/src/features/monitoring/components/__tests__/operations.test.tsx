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
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, test } from 'vitest'

import type { LogAnalysisData } from '../../types'
import { AlertRules } from '../alert-rules'
import { rateSeries, useAlertRules } from '../operations'
import { OperationsDashboard } from '../operations-overview'

afterEach(() => {
  cleanup()
  localStorage.removeItem('monitoring:thresholds')
})

test('throughput includes quiet periods and uses only the selected seconds for partial buckets', () => {
  expect(
    rateSeries(
      [
        { ts: 10, consume: 3, error: 1, tokens: 16 },
        { ts: 30, consume: 1, error: 0, switches: 0, switch_samples: 1 },
      ],
      16,
      31,
      10
    )
  ).toEqual([
    { ts: 16, qps: 1, tps: 4, switches: null },
    { ts: 20, qps: 0, tps: 0, switches: null },
    { ts: 30, qps: 0.5, tps: 0, switches: 0 },
  ])
})

function Dashboard() {
  const [minutes, setMinutes] = useState(1)
  const { rules, save } = useAlertRules()
  const data: LogAnalysisData = {
    summary: {
      consume_count: 99,
      error_count: 2,
      quota: 0,
      tokens: 80,
      success_rate: 99 / 101,
    },
    realtime: {
      minutes,
      consume_count: 0,
      error_count: 0,
      quota: 0,
      tokens: 0,
      active_users: 0,
      success_rate: 0,
      rpm: 0,
      tpm: 0,
    },
    bucket_seconds: 60,
    trend: [],
    error_codes: [],
    error_models: [],
    error_channels: [],
    channels: [],
    top_error_users: [],
    top_error_tokens: [],
    error_logs_truncated: false,
    operations: {
      duration: null,
      ttft: null,
      output_tps: null,
      client_errors: 1,
      upstream_errors: 1,
      upstream_limited: 0,
      sample_count: 99,
      realtime_end: 3600,
      realtime_bucket: minutes,
      realtime_trend: [],
    },
  }
  return (
    <>
      <AlertRules rules={rules} save={save} />
      <OperationsDashboard
        data={data}
        target={{
          start: new Date(1000),
          end: new Date(3600000),
          group: 'beta',
          channel: 42,
        }}
        rules={rules}
        onWindowChange={setMinutes}
        errorLogsDisabled={false}
      />
    </>
  )
}

function renderDashboard() {
  const root = createRootRoute()
  const route = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: Dashboard,
  })
  const logs = createRoute({
    getParentRoute: () => root,
    path: '/usage-logs/$section',
    validateSearch: (value: Record<string, unknown>) => value,
  })
  const router = createRouter({
    routeTree: root.addChildren([route, logs]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

test('SLA excludes local client errors, links preserve filters and the live window can change', async () => {
  const user = userEvent.setup()
  renderDashboard()
  expect(await screen.findByText('99.000%')).toBeVisible()
  expect(screen.getAllByText('Standby').length).toBeGreaterThan(0)
  for (const link of screen.getAllByRole('button', { name: 'View logs' })) {
    const query = new URL(link.getAttribute('href') ?? '', location.origin)
      .searchParams
    expect(query.get('group')).toBe('beta')
    expect(query.get('channel')).toBe('"42"')
  }
  const window = screen.getByRole('group', { name: 'Realtime window' })
  await user.click(within(window).getByRole('button', { name: '5m' }))
  expect(within(window).getByRole('button', { name: '5m' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
})

test('saving a stricter threshold shows the SLA alert across visits', async () => {
  const user = userEvent.setup()
  const view = renderDashboard()
  await user.click(await screen.findByRole('button', { name: 'Alert rules' }))
  const field = screen.getByRole('spinbutton', { name: /SLA/ })
  await user.clear(field)
  await user.type(field, '99.9')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('SLA')
  view.unmount()
  renderDashboard()
  expect(await screen.findByRole('alert')).toHaveTextContent('SLA')
})
