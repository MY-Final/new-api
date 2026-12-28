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
import { render, screen, within } from '@testing-library/react'
import i18next from 'i18next'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'

import { DataTableView, useDataTable } from '@/components/data-table'
import { useSystemConfigStore } from '@/stores/system-config-store'

import type { UsageLog } from '../../data/schema'
import type { LogOtherData } from '../../types'
import { useCommonLogsColumns } from '../columns/common-logs-columns'
import { DetailsDialog } from '../dialogs/details-dialog'
import { TimingMetricsCell } from '../timing-metrics-cell'
import { UsageSourceNotice } from '../usage-source-notice'

const i18nKeys = {
  'Log Details': 'Log Details',
  Consume: 'Consume',
  'Billing Details': 'Billing Details',
  'Billing Mode': 'Billing Mode',
  'Per-token': 'Per-token',
  'Dynamic Pricing': 'Dynamic Pricing',
  'Matched Tier': 'Matched Tier',
  'Group Ratio': 'Group Ratio',
  'Total Cost': 'Total Cost',
  'Billing Preference': 'Billing Preference',
  'Wallet Only': 'Wallet Only',
  'Usage parameters': 'Usage parameters',
}

function makeLog(other: LogOtherData): UsageLog {
  return {
    id: 1,
    user_id: 1,
    created_at: 1,
    type: 2,
    content: '',
    username: 'user',
    token_name: 'token',
    model_name: 'wan2.5-i2v-preview',
    quota: 5000,
    prompt_tokens: 0,
    completion_tokens: 0,
    use_time: 0,
    is_stream: false,
    channel: 1,
    channel_name: '',
    token_id: 1,
    group: 'default',
    ip: '',
    other: JSON.stringify(other),
    request_id: 'req-1',
    upstream_request_id: '',
  }
}

function renderDetails(
  other: LogOtherData,
  promptTokens = 0,
  admin = false,
  type: UsageLog['type'] = 2,
  isStream = false
): QueryClient {
  useSystemConfigStore.getState().setConfig({
    currency: {
      displayInCurrency: true,
      quotaDisplayType: 'USD',
      quotaPerUnit: 500000,
      usdExchangeRate: 1,
      customCurrencySymbol: '¤',
      customCurrencyExchangeRate: 1,
    },
  })
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const freshAt = Date.now() + 60_000
  queryClient.setQueryData(['status'], {}, { updatedAt: freshAt })
  queryClient.setQueryData(
    ['pricing', undefined],
    { data: [], vendors: [] },
    { updatedAt: freshAt }
  )

  render(
    <QueryClientProvider client={queryClient}>
      <DetailsDialog
        log={{
          ...makeLog(other),
          type,
          prompt_tokens: promptTokens,
          is_stream: isStream,
        }}
        isAdmin={admin}
        isRoot={false}
        open
        onOpenChange={() => undefined}
      />
    </QueryClientProvider>
  )
  return queryClient
}

function rowValue(label: string): string | null {
  return screen.getByText(label).nextElementSibling?.textContent ?? null
}

test.each(['bar', 'dot'] as const)(
  'shows total, pre-relay and legacy FRT with the %s indicator',
  (indicator) => {
    render(
      <TimingMetricsCell
        isAdmin
        indicator={indicator}
        isStream
        useTimeSec={27}
        completionTokens={487}
        other={{
          frt: 20256,
          admin_info: {
            timing: {
              offsets_from: 'request_entry',
              relay_start_ms: 18208,
              elapsed_at_log_ms: 45113,
            },
          },
        }}
      />
    )
    expect(screen.getByText('Total time').parentElement).toHaveTextContent(
      '45.1s'
    )
    expect(screen.getByText('Pre-relay').parentElement).toHaveTextContent(
      '18.2s'
    )
    expect(screen.getByText('Relay FRT').parentElement).toHaveTextContent(
      '20.3s'
    )
  }
)

test('legacy logs keep relay FRT separate from entry-relative events and writes', () => {
  const other = { frt: 20256, first_response_ms: 38460, total_time_ms: 45113 }
  const props = {
    isAdmin: false,
    isStream: true,
    useTimeSec: 27,
    completionTokens: 487,
  }
  const view = render(<TimingMetricsCell {...props} other={other} />)
  expect(rowValue('Relay FRT')).toBe('20.3s')
  expect(screen.getByText('Duration').parentElement).toHaveTextContent('45.1s')
  expect(screen.queryByText('Pre-relay')).not.toBeInTheDocument()
  view.rerender(
    <TimingMetricsCell
      {...props}
      other={{ ...other, first_output_ms: 39100, relay_start_ms: 18208 }}
    />
  )
  expect(screen.queryByText('Pre-relay')).not.toBeInTheDocument()
  expect(rowValue('Relay FRT')).toBe('20.3s')
  expect(screen.queryByText('First token')).not.toBeInTheDocument()
  view.rerender(
    <TimingMetricsCell
      {...props}
      other={{
        ...other,
        ttft_ms: 21000,
        first_output_ms: 39100,
        timing: { offsets_from: 'request_entry', request_body_ms: 18100 },
      }}
    />
  )
  expect(rowValue('Relay FRT')).toBe('20.26s')
})

test.each([true, false])(
  'shows empty response cost only to admins (%s)',
  (admin) => {
    const client = renderDetails(
      {
        admin_info: {
          failed_usage: {
            input_tokens: 350903,
            cached_tokens: 350900,
            output_tokens: 25,
            reasoning_tokens: 24,
            total_tokens: 350928,
          },
          billing_detail: { original_quota: 70000, upstream_cost_quota: 7000 },
        },
      },
      0,
      admin,
      5
    )
    if (admin) {
      expect(rowValue('Input Tokens')).toBe('350,903')
      expect(rowValue('Cache Read')).toBe('350,900')
      expect(rowValue('Output Tokens')).toBe('25')
      expect(rowValue('Reasoning Tokens')).toBe('24')
      expect(rowValue('Estimated upstream cost')).toContain('0.014')
    } else {
      expect(screen.queryByText('Upstream usage')).not.toBeInTheDocument()
      expect(
        screen.queryByText('Estimated upstream cost')
      ).not.toBeInTheDocument()
    }
    client.clear()
  }
)

const measuredTiming = {
  first_output_ms: 11104.55,
  total_time_ms: 12250.85,
  relay_start_ms: 7084.87,
  admin_info: {
    timing: {
      offsets_from: 'request_entry',
      attempt: 1,
      request_body_ms: 6000,
      request_body_completed_ms: 7030,
      relay_start_ms: 7084.87,
      upstream_request_ms: 7158.02,
      first_response_ms: 8000,
      first_output_received_ms: 10030,
      first_output_written_ms: 11104.55,
    },
  },
}

test('excludes client upload from total and pre-relay timing', () => {
  const timing = {
    offsets_from: 'request_entry',
    attempt: 1,
    request_body_ms: 6000,
    request_body_completed_ms: 7000,
    relay_start_ms: 7050,
    upstream_request_ms: 7200,
    first_output_received_ms: 10200,
    response_completed_ms: 19250,
  }
  const view = render(
    <TimingMetricsCell
      isAdmin
      isStream
      useTimeSec={19}
      completionTokens={121}
      other={{ timing }}
    />
  )
  // Entry-relative response_completed_ms (19.25s) minus client upload (7s).
  expect(rowValue('Total time')).toBe('12.25s')
  expect(rowValue('Pre-relay')).toBe('50ms')
  view.rerender(
    <TimingMetricsCell
      isAdmin={false}
      isStream
      useTimeSec={19}
      completionTokens={121}
      other={{ total_time_ms: 12250, timing }}
    />
  )
  expect(rowValue('Duration')).toBe('12.25s')
})

test('shows upstream SSE latency separately from content TTFT', () => {
  render(
    <TimingMetricsCell
      isAdmin={false}
      isStream
      useTimeSec={19}
      completionTokens={121}
      other={{ upstream_sse_ms: 4500, ttft_ms: 18030 }}
    />
  )
  expect(rowValue('First token')).toBe('4.5s')
  expect(screen.queryByText('Upstream response')).not.toBeInTheDocument()
})

test('uses a standalone public TTFT without relabeling it as a first response', () => {
  render(
    <TimingMetricsCell
      isAdmin={false}
      isStream
      useTimeSec={8}
      completionTokens={79}
      other={{ first_response_ms: 11000, ttft_ms: 4000, total_time_ms: 12000 }}
    />
  )
  expect(rowValue('First token')).toBe('4.0s')
  expect(rowValue('Duration')).toBe('12.0s')
})

test.each([
  { name: 'initial event only', other: { first_response_ms: 9000 } },
  { name: 'entry-relative write only', other: { first_output_ms: 11000 } },
  { name: 'legacy sentinel', other: { frt: -1000 } },
  {
    name: 'realtime session greeting',
    other: { ws: true, frt: 500, first_response_ms: 800 },
  },
  {
    name: 'no output after reading a new request',
    other: {
      frt: 300,
      timing: {
        offsets_from: 'request_entry',
        request_body_completed_ms: 500,
        first_response_ms: 900,
      },
    },
  },
  {
    name: 'legacy upload duration has no end timestamp',
    other: {
      first_output_ms: 11000,
      timing: {
        offsets_from: 'request_entry',
        request_body_ms: 7000,
        first_output_received_ms: 10000,
      },
    },
  },
  {
    name: 'empty retry after an earlier event',
    other: {
      frt: 120,
      first_response_ms: 9000,
      timing: {
        offsets_from: 'request_entry',
        request_body_completed_ms: 7000,
        attempt: 2,
      },
    },
  },
  {
    name: 'arrival before body completion',
    other: {
      timing: {
        offsets_from: 'request_entry',
        request_body_completed_ms: 7000,
        first_output_received_ms: 6000,
      },
    },
  },
])('shows no invented first token for $name', ({ other }) => {
  render(
    <TimingMetricsCell
      isAdmin={false}
      isStream
      useTimeSec={4}
      completionTokens={0}
      other={other}
    />
  )
  expect(rowValue('First token')).toBe('N/A')
})

test('a zero TTFT survives retries and a delayed downstream write', () => {
  render(
    <TimingMetricsCell
      isAdmin={false}
      isStream
      useTimeSec={4}
      completionTokens={1}
      other={{
        ttft_ms: 0,
        frt: 500,
        timing: {
          ...measuredTiming.admin_info.timing,
          first_output_received_ms: 7030,
          attempt: 2,
        },
      }}
    />
  )
  expect(rowValue('First token')).toBe('0ms')
  expect(screen.queryByText('Gateway')).not.toBeInTheDocument()
})

function TimingColumns(props: { admin: boolean; other: LogOtherData }) {
  const columns = useCommonLogsColumns(props.admin, false).filter(
    (column) =>
      ('accessorKey' in column && column.accessorKey === 'use_time') ||
      column.id === 'timing_breakdown'
  )
  const { table } = useDataTable({
    columns,
    data: [{ ...makeLog(props.other), is_stream: true }],
    manualPagination: true,
  })
  return <DataTableView table={table} />
}

test('admin timing has two independent columns and self view only has the summary', () => {
  const view = render(<TimingColumns admin other={measuredTiming} />)
  expect(
    screen.getByRole('columnheader', { name: 'Timing breakdown' })
  ).toBeVisible()
  const cells = screen.getAllByRole('cell')
  expect(cells).toHaveLength(2)
  expect(cells[0]).toHaveTextContent(
    'First token3sTotal time12.25sPre-relay55ms'
  )
  expect(cells[1]).toHaveTextContent('Gateway128msUpstream2.87s')
  view.rerender(<TimingColumns admin={false} other={measuredTiming} />)
  expect(screen.getAllByRole('columnheader')).toHaveLength(1)
  expect(screen.getByRole('cell').textContent).toBe(
    'First token3sDuration12.25s'
  )
  expect(
    screen.queryByRole('button', { name: 'Explain timing stages' })
  ).not.toBeInTheDocument()
})

test.each(['bar', 'dot'] as const)(
  'shows only first token and duration for personal logs with the %s indicator',
  (indicator) => {
    const props = {
      indicator,
      compact: indicator === 'dot',
      isStream: true,
      useTimeSec: 5,
      completionTokens: 79,
    }
    const other = {
      total_time_ms: measuredTiming.total_time_ms,
      timing: measuredTiming.admin_info.timing,
    }
    render(<TimingMetricsCell {...props} isAdmin={false} other={other} />)
    expect(rowValue('First token')).toBe('3s')
    expect(rowValue('Duration')).toBe('12.25s')
    expect(screen.getAllByRole('term')).toHaveLength(2)
  }
)

test('personal details omit raw milestones and timing diagnostics', () => {
  const client = renderDetails(
    {
      total_time_ms: measuredTiming.total_time_ms,
      timing: measuredTiming.admin_info.timing,
    },
    0,
    false,
    2,
    true
  )
  expect(rowValue('First token')).toBe('3s')
  expect(rowValue('Duration')).toBe('12.25s')
  for (const label of [
    'First response',
    'First output written',
    'Pre-relay',
    'Upload',
    'Gateway',
    'Upstream',
    'Request body read',
    'Relay duration',
  ]) {
    expect(screen.queryByText(label)).not.toBeInTheDocument()
  }
  client.clear()
})

test('disconnected streams use the same first SSE and upload-free clock in details', () => {
  const client = renderDetails(
    {
      upstream_sse_ms: 3531.503,
      ttft_ms: 14584.099,
      total_time_ms: 495851.73,
      first_response_ms: 481941.156,
      admin_info: {
        timing: {
          offsets_from: 'request_entry',
          attempt: 1,
          request_body_ms: 475878.842,
          request_body_completed_ms: 475885.221,
          relay_start_ms: 475895.868,
          upstream_request_ms: 476136.164,
          first_output_received_ms: 490469.32,
          elapsed_at_log_ms: 495851.73,
        },
      },
    },
    0,
    true,
    2,
    true
  )
  expect(rowValue('First token')).toBe('3.53s')
  expect(rowValue('First response')).toBe('6.06s')
  expect(rowValue('Total time')).toBe('19.97s')
  expect(rowValue('Pre-relay')).toBe('11ms')
  expect(rowValue('Gateway')).toBe('251ms')
  expect(rowValue('Upstream')).toBe('14.33s')
  expect(screen.queryByText('First output written')).not.toBeInTheDocument()
  client.clear()
})

test('a retry keeps zero SSE latency and omits milestones before body completion', () => {
  const client = renderDetails(
    {
      upstream_sse_ms: 0,
      ttft_ms: 250,
      timing: {
        offsets_from: 'request_entry',
        attempt: 2,
        request_body_ms: 4500,
        request_body_completed_ms: 5000,
        relay_start_ms: 100,
        first_response_ms: 4999,
        first_output_written_ms: 5300,
        response_completed_ms: 5500,
      },
    },
    0,
    true,
    2,
    true
  )
  expect(rowValue('First token')).toBe('0ms')
  expect(rowValue('First output written')).toBe('300ms')
  expect(rowValue('Total time')).toBe('500ms')
  expect(screen.queryByText('First response')).not.toBeInTheDocument()
  expect(screen.queryByText('Pre-relay')).not.toBeInTheDocument()
  client.clear()
})

test('admin stream details show milestones relative to body completion', () => {
  const client = renderDetails(measuredTiming, 0, true, 2, true)
  expect(rowValue('First token')).toBe('3s')
  expect(rowValue('First response')).toBe('970ms')
  expect(rowValue('First output written')).toBe('4.07s')
  expect(rowValue('Request body read')).toBe('6.0s')
  expect(rowValue('Gateway')).toBe('128ms')
  expect(rowValue('Upstream')).toBe('2.87s')
  expect(screen.queryByText('Upload')).not.toBeInTheDocument()
  expect(
    screen.getByText(
      'First token measures the time from reading the complete request body to receiving the first meaningful upstream output. Upload and downstream delivery are excluded.'
    )
  ).toBeInTheDocument()
  expect(
    screen.getByText(
      'Total time excludes client upload time. Gateway measures handling after the complete request body is read. Upstream ends at the first output or response.'
    )
  ).toBeInTheDocument()
  expect(rowValue('Pre-relay')).toBe('55ms')
  client.clear()
})

test('admin details show the first output breakdown', () => {
  const client = renderDetails(measuredTiming, 0, true)
  expect(screen.queryByText('First token')).not.toBeInTheDocument()
  expect(rowValue('Request body read')).toBe('6.0s')
  expect(rowValue('Gateway')).toBe('128ms')
  expect(rowValue('Upstream')).toBe('2.87s')
  expect(screen.queryByText('Upload')).not.toBeInTheDocument()
  expect(rowValue('Total time')).toBe('12.25s')
  expect(rowValue('Pre-relay')).toBe('55ms')
  expect(screen.queryByText('Channel selection')).not.toBeInTheDocument()
  client.clear()
})

test('an upstream retry does not attribute earlier attempts to gateway time', () => {
  render(
    <TimingColumns
      admin
      other={{
        admin_info: {
          timing: {
            ...measuredTiming.admin_info.timing,
            attempt: 2,
            request_body_ms: 0,
          },
        },
      }}
    />
  )
  expect(screen.queryByText('Upload')).not.toBeInTheDocument()
  expect(screen.queryByText('Gateway')).not.toBeInTheDocument()
  expect(screen.queryByText('Upstream')).not.toBeInTheDocument()
})

test('admin details fall back to the first response when no output was written', () => {
  const client = renderDetails(
    {
      admin_info: {
        timing: {
          offsets_from: 'request_entry',
          attempt: 1,
          relay_start_ms: 23,
          request_body_ms: 12,
          upstream_request_ms: 30,
          first_response_ms: 115,
          response_completed_ms: 250,
        },
      },
    },
    0,
    true
  )
  expect(screen.queryByText('Upload')).not.toBeInTheDocument()
  expect(rowValue('Gateway')).toBe('18ms')
  expect(rowValue('Upstream')).toBe('85ms')
  client.clear()
})

test('shows measured stages and prefers completion over the log timestamp', () => {
  const queryClient = renderDetails(
    {
      admin_info: {
        timing: {
          offsets_from: 'request_entry',
          relay_start_ms: 18208,
          response_completed_ms: 45113,
          elapsed_at_log_ms: 49240,
          request_body_ms: 18010,
          request_body_bytes: 4000000,
          request_body_wire_bytes: 800000,
          request_body_json_ms: 7,
          channel_select_ms: 0,
          token_estimate_text_bytes: 3000000,
          token_estimate_cached_bytes: 2700000,
          upstream_wait_ms: 12340,
        },
      },
    },
    0,
    true
  )
  expect(rowValue('Total time')).toBe('27.1s')
  expect(rowValue('Pre-relay')).toBe('198ms')
  expect(rowValue('Request body read')).toBe('18.0s')
  expect(rowValue('JSON validation')).toBe('7 ms')
  expect(rowValue('Channel selection')).toBe('0 ms')
  expect(rowValue('Local token count cache')).toBe('2.7 MB / 3 MB')
  expect(rowValue('Request body')).toBe('4 MB')
  expect(rowValue('Upload size')).toBe('800 KB')
  expect(rowValue('Upstream wait')).toBe('12.3s')
  queryClient.clear()
})

test('omits invalid or non-entry timing offsets in log details', () => {
  const queryClient = renderDetails(
    {
      admin_info: {
        timing: {
          offsets_from: 'request_start',
          relay_start_ms: 10,
          elapsed_at_log_ms: 1050,
        },
      },
    },
    0,
    true
  )
  expect(screen.queryByText('Total time')).not.toBeInTheDocument()
  expect(screen.queryByText('Pre-relay')).not.toBeInTheDocument()
  queryClient.clear()
})

test('shows the recorded request and response models in log details', () => {
  const queryClient = renderDetails({
    response_model: {
      requested_model: 'requested-model',
      upstream_model: 'mapped-model',
      returned_model: 'unexpected-model',
    },
  })
  expect(screen.getByText('Response model: unexpected-model')).toBeVisible()
  expect(rowValue('Request Model')).toBe('requested-model')
  expect(rowValue('Upstream Model')).toBe('mapped-model')
  expect(screen.getByText('unexpected-model')).toBeVisible()
  queryClient.clear()
})

test('splits OpenAI cache writes into 30-minute and 12-hour rows with their prices', () => {
  const queryClient = renderDetails(
    {
      model_ratio: 5,
      completion_ratio: 4,
      group_ratio: 1,
      cache_tokens: 2000,
      cache_ratio: 0.1,
      cache_creation_tokens: 1500,
      cache_creation_ratio: 1.25,
      cache_creation_tokens_12h: 1000,
      cache_creation_ratio_12h: 2.5,
    },
    4000
  )
  expect(screen.getByText('500').previousElementSibling).toHaveTextContent(
    'Cache Write (30m)'
  )
  expect(screen.getByText('1,000').previousElementSibling).toHaveTextContent(
    'Cache Write (12h)'
  )
  expect(screen.queryByText('Cache Write')).toBeNull()
  expect(screen.getByText('$12.5/M').previousElementSibling).toHaveTextContent(
    'Cache Write (30m)'
  )
  expect(screen.getByText('$25/M').previousElementSibling).toHaveTextContent(
    'Cache Write (12h)'
  )
  queryClient.clear()
})

test('keeps one cache write row and no cache prices for OpenAI logs without 12-hour writes', () => {
  const queryClient = renderDetails(
    {
      model_ratio: 5,
      completion_ratio: 4,
      group_ratio: 1,
      cache_tokens: 2000,
      cache_ratio: 0.1,
      cache_creation_tokens: 1500,
      cache_creation_ratio: 1.25,
    },
    4000
  )
  expect(rowValue('Cache Write')).toBe('1,500')
  expect(screen.queryByText('Cache Write (30m)')).toBeNull()
  expect(screen.queryByText('Cache Creation (30m)')).toBeNull()
  expect(screen.queryByText('Cache Creation')).toBeNull()
  queryClient.clear()
})

test('shows matching GPT cache duration labels in billing details and the tier table', () => {
  const queryClient = renderDetails(
    {
      billing_mode: 'tiered_expr',
      expr_b64: btoa(
        'tier("base", p * 4 + c * 20 + cr * 0.4 + cc * 5 + cc12h * 10)'
      ),
      matched_tier: 'base',
      cache_tokens: 1418,
      cache_creation_tokens: 2133,
      billing_tokens: { p: 3, c: 972, cr: 1418, cc: 2133, cc12h: 0 },
      group_ratio: 1,
    },
    3554
  )
  expect(
    screen.getByRole('columnheader', { name: 'Cache Write (30m)' })
  ).toBeVisible()
  expect(
    screen.getByRole('columnheader', { name: 'Cache Write (12h)' })
  ).toBeVisible()
  expect(screen.getByText('$5/M').previousElementSibling).toHaveTextContent(
    'Cache Write (30m)'
  )
  expect(screen.getByText('$10/M').previousElementSibling).toHaveTextContent(
    'Cache Write (12h)'
  )
  const billable = within(
    screen.getByRole('group', { name: 'Billable token breakdown' })
  )
  expect(
    billable.getByText('Cache Write (30m)').nextElementSibling
  ).toHaveTextContent('2,133')
  expect(billable.queryByText('Cache Write')).not.toBeInTheDocument()
  queryClient.clear()
})

test('shows explicitly free cache writes as zero in the tier table', () => {
  const queryClient = renderDetails(
    {
      billing_mode: 'tiered_expr',
      expr_b64: btoa('tier("base", p * 4 + c * 20 + cc * 0 + cc12h * 0)'),
      matched_tier: 'base',
      cache_creation_tokens: 100,
    },
    200
  )
  const table = within(screen.getByRole('table'))
  expect(
    table.getByRole('columnheader', { name: 'Cache Write (30m)' })
  ).toBeVisible()
  expect(
    table.getByRole('columnheader', { name: 'Cache Write (12h)' })
  ).toBeVisible()
  expect(table.getAllByRole('cell').slice(-2)).toEqual([
    expect.objectContaining({ textContent: '$0.0000' }),
    expect.objectContaining({ textContent: '$0.0000' }),
  ])
  queryClient.clear()
})

describe('usage facts billing details', () => {
  const queryClients: QueryClient[] = []

  test('shows estimated input and unknown output and cache to ordinary users after cancellation', () => {
    queryClients.push(
      renderDetails(
        {
          usage_sources: {
            input_tokens: 'estimated',
            output_tokens: 'unavailable',
            cache_tokens: 'unavailable',
            reasoning_tokens: 'unavailable',
            final: false,
          },
          stream_status: {
            end_reason: 'client_gone',
            end_error: 'context canceled',
          },
        },
        1000
      )
    )
    expect(rowValue('Input Tokens')).toBe('≈ 1,000')
    expect(rowValue('Output Tokens')).toBe('Not reported')
    expect(rowValue('Cache Hit')).toBe('Not reported')
    expect(rowValue('Reasoning Tokens')).toBe('Not reported')
    expect(screen.getByText('Includes estimates')).toBeVisible()
    expect(screen.getByText('Final usage not received')).toBeVisible()
    expect(screen.getByText('Total Cost')).toBeVisible()
  })

  test('keeps an upstream-confirmed zero cache count visible after cancellation', () => {
    queryClients.push(
      renderDetails(
        {
          cache_tokens: 0,
          usage_sources: {
            input_tokens: 'upstream',
            output_tokens: 'upstream',
            cache_tokens: 'upstream',
            reasoning_tokens: 'unavailable',
            final: false,
          },
        },
        1000
      )
    )
    expect(rowValue('Input Tokens')).toBe('1,000')
    expect(rowValue('Cache Hit')).toBe('0')
    expect(screen.queryByText('Upstream usage')).toBeNull()
    expect(screen.getByText('Final usage not received')).toBeVisible()
    expect(screen.queryByText('Includes estimates')).toBeNull()
  })

  test.each([false, true])(
    'hides notices and extra spacing for final upstream usage (detailed: %s)',
    (detailed) => {
      const { container } = render(
        <UsageSourceNotice
          sources={{
            input_tokens: 'upstream',
            output_tokens: 'upstream',
            cache_tokens: 'upstream',
            reasoning_tokens: 'upstream',
            final: true,
          }}
          detailed={detailed}
        />
      )

      expect(container).toBeEmptyDOMElement()
    }
  )

  test('shows the settled image count and a per-image price', () => {
    const queryClient = renderDetails({
      billing_mode: 'tiered_expr',
      expr_b64: btoa('tier("image", fixed(0.04)) * image_count'),
      billing_unit: 'request',
      fixed_price: 0.04,
      image_count: 2,
      matched_tier: 'image',
    })
    expect(
      screen.getByText('Billable image count').parentElement
    ).toHaveTextContent('2')
    expect(screen.getAllByText(/\/image/).length).toBeGreaterThan(0)
    queryClient.clear()
  })
  test('shows actual billable image and cache tokens while retaining the aggregate cache count', () => {
    queryClients.push(
      renderDetails(
        {
          billing_mode: 'tiered_expr',
          expr_b64: btoa(
            'tier("standard", p * 5 + cr * 1.25 + img * 8 + img_cr * 2 + c * 30)'
          ),
          matched_tier: 'standard',
          cache_tokens: 300,
          image_cache_tokens: 200,
          billing_tokens: { p: 300, cr: 100, img: 400, img_cr: 200, c: 100 },
        },
        1000
      )
    )
    const billable = within(
      screen.getByRole('group', { name: 'Billable token breakdown' })
    )
    expect(
      billable.getByText('Image Cache').nextElementSibling
    ).toHaveTextContent('200')
    expect(
      billable.getByText('Cache Read').nextElementSibling
    ).toHaveTextContent('100')
    expect(billable.getByText('Image In').nextElementSibling).toHaveTextContent(
      '400'
    )
    expect(
      screen.getByText('Input Tokens').nextElementSibling
    ).toHaveTextContent('1,000')
    expect(screen.getByText('Cache Hit').nextElementSibling).toHaveTextContent(
      '300'
    )
  })

  test('separates the total input from the cache-miss input', () => {
    queryClients.push(renderDetails({ cache_tokens: 300 }, 1000))

    expect(
      screen.getByText('Input Tokens').nextElementSibling
    ).toHaveTextContent('1,000')
    expect(screen.getByText('Cache Miss').nextElementSibling).toHaveTextContent(
      '700'
    )
    expect(
      screen.getByRole('progressbar', { name: 'Cache Hit Rate' })
    ).toHaveAttribute('aria-valuetext', '30%')
  })

  beforeAll(() => {
    i18next.addResourceBundle('en', 'translation', i18nKeys)
  })

  afterEach(() => {
    for (const queryClient of queryClients) {
      queryClient.clear()
    }
    queryClients.length = 0
  })

  test('renders one raw-key row per usage fact before total cost', () => {
    const expression = 'tier("720P", u("seconds") * 5)'
    queryClients.push(
      renderDetails({
        group_ratio: 1,
        billing_mode: 'tiered_expr',
        expr_b64: Buffer.from(expression, 'utf8').toString('base64'),
        matched_tier: '720P',
        usage_facts: {
          resolution: '720P',
          seconds: 5,
        },
      })
    )

    expect(screen.getByText('Usage parameters')).toBeInTheDocument()
    expect(rowValue('resolution')).toBe('720P')
    expect(rowValue('seconds')).toBe('5')
    expect(rowValue('Billing Mode')).toBe('Dynamic Pricing')
    expect(rowValue('Matched Tier')).toBe('720P')

    const usageHeader = screen.getByText('Usage parameters')
    const totalCost = screen.getByText('Total Cost')
    expect(
      usageHeader.compareDocumentPosition(totalCost) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  test('shows the recorded billing preference in billing details', () => {
    queryClients.push(renderDetails({ billing_preference: 'wallet_only' }))

    expect(screen.getByText('Billing Preference')).toBeInTheDocument()
    expect(rowValue('Billing Preference')).toBe('Wallet Only')
  })

  test('does not render a billing preference row when it is absent', () => {
    queryClients.push(renderDetails({}))

    expect(screen.queryByText('Billing Preference')).toBeNull()
  })

  test('does not render usage parameter rows when usage_facts is absent', () => {
    queryClients.push(
      renderDetails({
        group_ratio: 1,
      })
    )

    expect(screen.queryByText('Usage parameters')).toBeNull()
    expect(screen.queryByText('resolution')).toBeNull()
    expect(screen.queryByText('seconds')).toBeNull()
    expect(screen.getByText('Total Cost')).toBeInTheDocument()
  })

  test('does not render usage parameter rows when usage_facts is empty', () => {
    queryClients.push(
      renderDetails({
        group_ratio: 1,
        usage_facts: {},
      })
    )

    expect(screen.queryByText('Usage parameters')).toBeNull()
    expect(screen.queryByText('resolution')).toBeNull()
    expect(screen.queryByText('seconds')).toBeNull()
    expect(screen.getByText('Total Cost')).toBeInTheDocument()
  })
})
