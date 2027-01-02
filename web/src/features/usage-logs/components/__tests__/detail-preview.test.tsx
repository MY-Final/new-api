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
  flexRender,
  getCoreRowModel,
  createTable,
  type TableOptions,
} from '@tanstack/react-table'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest'

import * as financeApi from '@/features/finance/api'
import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'
import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import * as logsApi from '../../api'
import type { UsageLog } from '../../data/schema'
import type { LogOtherData } from '../../types'
import { useCommonLogsColumns } from '../columns/common-logs-columns'
import { DetailsDialog } from '../dialogs/details-dialog'
import { RequestTrace } from '../request-trace'
import { UsageLogsProvider } from '../usage-logs-provider'

vi.mock('@lobehub/icons', () => ({}))
vi.hoisted(() => {
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  })
})
afterAll(() => vi.unstubAllGlobals())

function makeLog(other: LogOtherData, type = 2): UsageLog {
  return {
    id: 1,
    user_id: 1,
    created_at: 1,
    type,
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

function previewTable(options: TableOptions<UsageLog>) {
  return createTable({
    ...options,
    state: { columnOrder: [], grouping: [] },
    onStateChange: () => undefined,
    renderFallbackValue: null,
  })
}

function DetailPreview(props: {
  other: LogOtherData
  isAdmin: boolean
  type?: number
}) {
  const table = previewTable({
    data: [makeLog(props.other, props.type)],
    columns: useCommonLogsColumns(props.isAdmin, false),
    getCoreRowModel: getCoreRowModel(),
  })
  const cell = table
    .getRowModel()
    .rows[0].getAllCells()
    .find((item) => item.column.id === 'content')
  if (!cell) throw new Error('The log must have a content column')
  return flexRender(cell.column.columnDef.cell, cell.getContext())
}

function TokenPreview(props: { log: UsageLog }) {
  const table = previewTable({
    data: [props.log],
    columns: useCommonLogsColumns(true, false),
    getCoreRowModel: getCoreRowModel(),
  })
  const cell = table
    .getRowModel()
    .rows[0].getAllCells()
    .find((item) => item.column.id === 'prompt_tokens')
  if (!cell) throw new Error('The log must have a token column')
  return flexRender(cell.column.columnDef.cell, cell.getContext())
}

function TokenNamePreview(props: { log: UsageLog }) {
  const table = previewTable({
    data: [props.log],
    columns: useCommonLogsColumns(true, false),
    getCoreRowModel: getCoreRowModel(),
  })
  const cell = table
    .getRowModel()
    .rows[0].getAllCells()
    .find((item) => item.column.id === 'token_name')
  if (!cell) throw new Error('The log must have a token name column')
  return flexRender(cell.column.columnDef.cell, cell.getContext())
}

function RequestPreview(props: {
  other: LogOtherData
  column: 'endpoint' | 'user_agent'
}) {
  const table = previewTable({
    data: [makeLog(props.other)],
    columns: useCommonLogsColumns(true, false),
    getCoreRowModel: getCoreRowModel(),
  })
  const cell = table
    .getRowModel()
    .rows[0].getAllCells()
    .find((item) => item.column.id === props.column)
  if (!cell) throw new Error(`Missing log column: ${props.column}`)
  return flexRender(cell.column.columnDef.cell, cell.getContext())
}

function ReasoningEffortPreview(props: { other: LogOtherData }) {
  const table = previewTable({
    data: [makeLog(props.other)],
    columns: useCommonLogsColumns(true, false),
    getCoreRowModel: getCoreRowModel(),
  })
  const cell = table
    .getRowModel()
    .rows[0].getAllCells()
    .find((item) => item.column.id === 'reasoning_effort')
  if (!cell) throw new Error('The log must have a reasoning effort column')
  return flexRender(cell.column.columnDef.cell, cell.getContext())
}
const plugin = {
  key: 'incho',
  name: 'Incho',
  version: '1.0.1',
  author: { name: 'Plugin maintainer' },
}
const previousConfig = useSystemConfigStore.getState().config
let client: QueryClient
const i18n = createInstance()
beforeEach(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en },
    interpolation: { escapeValue: false },
  })
  useSystemConfigStore.getState().setConfig({
    currency: { ...DEFAULT_CURRENCY_CONFIG, quotaDisplayType: 'USD' },
  })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['status'], {}, { updatedAt: Date.now() + 60_000 })
  client.setQueryData(
    ['pricing', undefined],
    { data: [], vendors: [] },
    { updatedAt: Date.now() + 60_000 }
  )
})
afterEach(() => {
  client.clear()
  useSystemConfigStore.getState().setConfig(previousConfig)
})
function renderPreview(other: LogOtherData, isAdmin = true, type?: number) {
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <DetailPreview other={other} isAdmin={isAdmin} type={type} />
      </QueryClientProvider>
    </I18nextProvider>
  )
  return screen.getByRole('button', { name: /./ })
}

function renderTokenPreview(overrides: Partial<UsageLog> = {}) {
  const log = {
    ...makeLog({}),
    prompt_tokens: 1200,
    completion_tokens: 800,
    ...overrides,
  }
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <TokenPreview log={log} />
      </QueryClientProvider>
    </I18nextProvider>
  )
}

test('token preview distinguishes estimates and unavailable cache usage after cancellation', () => {
  renderTokenPreview({
    prompt_tokens: 1000,
    completion_tokens: 0,
    other: JSON.stringify({
      usage_sources: {
        input_tokens: 'estimated',
        output_tokens: 'unavailable',
        cache_tokens: 'unavailable',
        reasoning_tokens: 'unavailable',
        final: false,
      },
    }),
  })
  expect(screen.getByText('≈ 1,000')).toBeVisible()
  expect(screen.getByText('Not reported')).toBeVisible()
  expect(screen.getByText('Includes estimates')).toBeVisible()
  expect(screen.getByText('Final usage not received')).toBeVisible()
  expect(screen.getByText('Cache usage not reported')).toBeVisible()
})

function renderTokenNamePreview(overrides: Partial<UsageLog> = {}) {
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <UsageLogsProvider>
          <TokenNamePreview log={{ ...makeLog({}), ...overrides }} />
        </UsageLogsProvider>
      </QueryClientProvider>
    </I18nextProvider>
  )
}

test('common log rows expose the inbound endpoint', () => {
  render(
    <I18nextProvider i18n={i18n}>
      <RequestPreview
        column='endpoint'
        other={{ request_path: '/v1/responses' }}
      />
    </I18nextProvider>
  )

  expect(screen.getByText('/v1/responses')).toBeVisible()
})

test('common logs show the client agent or a dash for older entries', () => {
  render(
    <I18nextProvider i18n={i18n}>
      <RequestPreview column='user_agent' other={{ user_agent: 'SDK/1.0' }} />
      <RequestPreview
        column='user_agent'
        other={{ user_agent: 'codex_cli_rs/0.98.0 (Windows)' }}
      />
      <RequestPreview column='user_agent' other={{}} />
    </I18nextProvider>
  )
  expect(screen.getByText('SDK/1.0')).toBeVisible()
  expect(screen.getByText('Codex 0.98.0')).toBeVisible()
  expect(screen.getByText('—')).toBeVisible()
})

test('opening a trace loads only related attempts in retry order', async () => {
  const failed = {
    ...makeLog({ admin_info: { use_channel: ['1'] }, status_code: 429 }, 5),
    content: 'rate limited',
  }
  const success = {
    ...makeLog({ admin_info: { use_channel: ['1', '2'] } }),
    id: 2,
    channel: 2,
    channel_name: 'backup',
  }
  const fetch = vi.spyOn(logsApi, 'getAllLogs').mockResolvedValue({
    success: true,
    data: {
      items: [
        success,
        failed,
        { ...failed, id: 3, user_id: 10, content: 'unrelated' },
      ],
      total: 3,
      page: 1,
      page_size: 100,
    },
  })
  try {
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <RequestTrace log={failed} showNames />
        </QueryClientProvider>
      </I18nextProvider>
    )
    expect(fetch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Retry Chain' }))
    const error = await screen.findByText('rate limited')
    expect(
      error.compareDocumentPosition(screen.getByText(/backup/)) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(screen.queryByText('unrelated')).not.toBeInTheDocument()
    expect(fetch).toHaveBeenCalledWith(
      expect.objectContaining({ request_id: 'req-1' })
    )
  } finally {
    fetch.mockRestore()
  }
})

test('common log rows expose the request reasoning effort', () => {
  render(
    <I18nextProvider i18n={i18n}>
      <ReasoningEffortPreview other={{ reasoning_effort: 'xhigh' }} />
    </I18nextProvider>
  )

  expect(screen.getByText('xhigh')).toBeVisible()
})

test('token column labels input and output counts', () => {
  renderTokenPreview()

  const tokenLine = screen.getByText('Input').parentElement?.parentElement
  expect(tokenLine).toHaveTextContent(/Input\s*1,200/)
  expect(tokenLine).toHaveTextContent(/Output\s*800/)
  expect(
    document.querySelector('[data-slot="token-composition-bar"]')
  ).toBeNull()
})

test('token column shows the cache breakdown below the totals', () => {
  renderTokenPreview({
    prompt_tokens: 154167,
    completion_tokens: 215,
    other: JSON.stringify({
      input_tokens_total: 154167,
      cache_tokens: 150656,
      cache_creation_tokens: 100,
    }),
  })

  expect(screen.getByText('Input')).toHaveClass('text-muted-foreground/70')
  expect(screen.getByText('154,167')).toHaveClass('font-semibold')
  expect(screen.getByText('Output')).toHaveClass('text-muted-foreground/70')
  expect(screen.getByText('215')).toHaveClass('font-semibold')

  const breakdown = screen.getByText('Hit').parentElement?.parentElement
  expect(breakdown).toHaveTextContent('150,656')
  expect(breakdown).toHaveTextContent('Miss')
  expect(breakdown).toHaveTextContent('3,511')
  expect(breakdown).toHaveTextContent('Write')
  expect(breakdown).toHaveTextContent('100')

  const bar = document.querySelector('[data-slot="token-composition-bar"]')
  expect(bar).not.toBeNull()
  expect(
    within(bar as HTMLElement).getByRole('progressbar', {
      name: 'Cache Hit Rate',
    })
  ).toHaveAttribute('aria-valuetext', '97.7%')
  expect(within(bar as HTMLElement).getByText('97.7%')).toBeVisible()
})

test('token column keeps the group label line box tall enough for underscore descenders', () => {
  renderTokenNamePreview({
    token_name: 'gpt_pro_0.25',
    group: 'gpt_pro_0.25分组',
  })

  // The group badge sits inside `truncate` (overflow:hidden). A content span
  // pinned to `leading-none` is exactly 1em tall, so the underscore glyph below
  // the baseline is clipped and the name renders with spaces instead. The badge
  // must not reach into that span with an arbitrary-variant line-height
  // override; `text-xs` on the caller already keeps the row compact.
  const groupLabel = screen.getByText('gpt_pro_0.25分组')
  expect(groupLabel).toHaveClass('leading-normal')
  expect(groupLabel.parentElement).not.toHaveClass('[&>span]:leading-none')
})

test('channel test details distinguish a quote from a balance deduction', async () => {
  fireEvent.click(renderPreview({ model_price: 0.6, is_channel_test: true }))
  expect(
    await screen.findByText(
      'Channel test estimate. No account balance was deducted.'
    )
  ).toBeVisible()
})

test('keeps log details open when the parent refreshes with unchanged data', async () => {
  const other = { model_price: 0.25 }
  useSystemConfigStore.getState().setConfig({
    currency: { ...DEFAULT_CURRENCY_CONFIG, quotaDisplayType: 'USD' },
  })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </I18nextProvider>
  )
  const { rerender } = render(<DetailPreview other={other} isAdmin />, {
    wrapper,
  })
  fireEvent.click(screen.getByRole('button', { name: 'Per-call · $0.25' }))
  expect(await screen.findByRole('dialog')).toBeVisible()
  rerender(<DetailPreview other={other} isAdmin />)
  expect(screen.getByRole('dialog')).toBeVisible()
})

test.each([
  {
    name: 'fixed expression zero price',
    other: {
      billing_mode: 'tiered_expr',
      billing_unit: 'request' as const,
      fixed_price: 0,
      matched_tier: 'free',
      expr_b64: btoa('tier("free", fixed(0))'),
    },
    expected: 'free · Per-call $0/request',
  },
  {
    name: 'fixed expression trace outside the display grammar',
    other: {
      billing_mode: 'tiered_expr',
      billing_unit: 'request' as const,
      fixed_price: 0.01,
      matched_tier: 'priority',
      expr_b64: btoa(
        'param("fast") == true ? tier("priority", fixed(0.01)) : tier("tokens", p * 2)'
      ),
    },
    expected: 'priority · Per-call $0.01/request',
  },
  {
    name: 'parsed token expression',
    other: {
      billing_mode: 'tiered_expr',
      matched_tier: 'standard',
      expr_b64: btoa('tier("standard", p * 2 + c * 10)'),
    },
    expected: 'standard · $2 / $10/M',
  },
  {
    name: 'per-call',
    other: { model_price: 0.25 },
    expected: 'Per-call · $0.25',
  },
  {
    name: 'standard',
    other: { model_ratio: 1, completion_ratio: 2 },
    expected: 'Standard · $2 / $4/M',
  },
  {
    name: 'zero price fallback',
    other: { model_price: 0, group_ratio: 1 },
    expected: 'Group Ratio 1x',
  },
  { name: 'missing price fallback', other: {}, expected: '—' },
])('$name stays visible without a plugin counter', ({ other, expected }) => {
  const preview = renderPreview({
    ...other,
    admin_info: { task_plugin: plugin },
  })
  expect(preview.textContent).toBe(expected)
})

test.each([
  {
    tier: 'standard',
    billingUnit: 'token' as const,
    fixedPrice: undefined,
    expected: 'Dynamic Pricing · standard',
  },
  {
    tier: 'long_context',
    billingUnit: 'token' as const,
    fixedPrice: undefined,
    expected: 'Dynamic Pricing · long_context',
  },
  {
    tier: 'free_small_output',
    billingUnit: 'request' as const,
    fixedPrice: 0,
    expected: 'free_small_output · Per-call $0/request',
  },
])(
  'nested expression preserves the recorded $tier settlement in the list',
  ({ tier, billingUnit, fixedPrice, expected }) => {
    const expression = `len <= 272000
      ? (c > 5
        ? tier("standard", p * 2 + c * 10 + cr * 0.1 + cc * 2.5)
        : tier("free_small_output", fixed(0)))
      : (c > 5
        ? tier("long_context", p * 5 + c * 22.5 + cr * 0.5)
        : tier("free_small_output", fixed(0)))`
    const preview = renderPreview({
      billing_mode: 'tiered_expr',
      billing_unit: billingUnit,
      fixed_price: fixedPrice,
      matched_tier: tier,
      expr_b64: btoa(expression),
    })
    expect(preview.textContent).toBe(expected)
  }
)

test.each([
  { name: 'missing expression', expr: undefined },
  { name: 'invalid encoded expression', expr: '%' },
  {
    name: 'tier absent from the parsed expression',
    expr: btoa('tier("different", p * 99 + c * 99)'),
  },
])(
  'token pricing with $name preserves the saved tier without guessing prices',
  ({ expr }) => {
    const preview = renderPreview({
      billing_mode: 'tiered_expr',
      matched_tier: 'recorded',
      expr_b64: expr,
    })
    expect(preview.textContent).toBe('Dynamic Pricing · recorded')
  }
)

test.each([false, true])(
  'dynamic pricing without a saved tier uses a localized neutral fallback for task=%s',
  async (isTask) => {
    i18n.addResourceBundle('zh', 'translation', zh.translation)
    const preview = renderPreview({
      is_task: isTask,
      billing_mode: 'tiered_expr',
      expr_b64: btoa(
        isTask
          ? 'tier("base", u("clips") * 0.25)'
          : 'tier("base", p * 2 + c * 10)'
      ),
    })
    expect(preview.textContent).toBe(
      'Dynamic Pricing · Special billing expression'
    )
    await act(() => i18n.changeLanguage('zh'))
    expect(
      screen.getByRole('button', { name: '动态计费 · 特殊计费表达式' })
    ).toBeVisible()
  }
)

test('top-up content_parts render in the viewer language', async () => {
  i18n.addResourceBundle('zh', 'translation', {
    'Online top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}':
      '在线充值成功，充值额度：{{quota}}，支付金额：{{amount}}',
  })
  await i18n.changeLanguage('zh')
  const preview = renderPreview(
    {
      content_parts: [
        {
          key: 'Online top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}',
          params: { quota: '$10.000000', amount: '10.00' },
        },
      ],
    },
    false,
    1
  )
  expect(preview.textContent).toBe(
    '在线充值成功，充值额度：$10.000000，支付金额：10.00'
  )
})

test('quota saturation remains first and only billing adds to the counter', () => {
  const preview = renderPreview({
    model_price: 0.25,
    admin_info: {
      task_plugin: plugin,
      quota_saturation: {
        op: 'round',
        kind: 'overflow',
        original: 3e9,
        clamped: 2147483647,
      },
    },
  })
  expect(preview.textContent).toBe('Quota clamped+1')
})

test.each([true, false])(
  'plugin information in the opened dialog respects admin=%s',
  async (isAdmin) => {
    const preview = renderPreview(
      { model_price: 0.25, admin_info: { task_plugin: plugin } },
      isAdmin
    )
    expect(preview.textContent).toBe('Per-call · $0.25')
    fireEvent.click(preview)
    const dialog = within(await screen.findByRole('dialog'))
    if (isAdmin) {
      expect(dialog.getByText('Incho')).toBeVisible()
      expect(dialog.getByText('1.0.1')).toBeVisible()
      expect(dialog.getByText('Plugin maintainer')).toBeVisible()
    } else {
      expect(dialog.queryByText('Incho')).not.toBeInTheDocument()
      expect(dialog.queryByText('Plugin maintainer')).not.toBeInTheDocument()
    }
  }
)

test.each([
  {
    expression: 'tier("music", u("clips") * 0.25)',
    tier: 'music',
    expected: 'music · clips $0.25/unit',
  },
  {
    expression:
      'u("mode") == "pro" ? tier("pro", u("seconds") * 0.8) : tier("std", u("seconds") * 0.4)',
    tier: 'pro',
    expected: 'pro · seconds $0.8/second',
  },
  {
    expression: 'tier("tokens", u("tokens") * 9.8 / 1000000)',
    tier: 'tokens',
    expected: 'tokens · tokens $9.8/1M token',
  },
  {
    expression: 'tier("free", u("clips") * 0)',
    tier: 'free',
    expected: 'free · clips $0/unit',
  },
  {
    expression: 'tier("mixed", 0.1 + u("clips") * 0.25 + u("units") * 0.14)',
    tier: 'mixed',
    expected:
      'mixed · clips $0.25/unit · units $0.14/credit · Additional charge $0.1/request',
  },
])(
  'task expression $tier shows its recorded unit price',
  ({ expression, tier, expected }) => {
    client.setQueryData(['pricing', undefined], {
      data: [
        {
          model_name: 'wan2.5-i2v-preview',
          billing_expr: 'tier("current", u("clips") * 99)',
          billing_usage_schema: {
            clips: { type: 'number', unit: 'count' },
            seconds: { type: 'number', unit: 'second' },
            tokens: { type: 'number', unit: 'token' },
            units: { type: 'number', unit: 'credit' },
            mode: { enum: ['pro', 'std'] },
          },
        },
      ],
      vendors: [],
    })
    const preview = renderPreview({
      is_task: true,
      billing_mode: 'tiered_expr',
      expr_b64: Buffer.from(expression).toString('base64'),
      matched_tier: tier,
      model_price: 0,
      admin_info: { task_plugin: plugin },
    })
    expect(preview.textContent).toBe(expected)
  }
)

test('task log prices use localized unit labels from pricing metadata', async () => {
  client.setQueryData(['pricing', undefined], {
    data: [
      {
        model_name: 'wan2.5-i2v-preview',
        billing_usage_schema: {
          images: {
            type: 'number',
            unit: 'count',
            unitLabel: { en: 'image', zh: '张' },
          },
        },
      },
    ],
    vendors: [],
  })
  const preview = renderPreview({
    is_task: true,
    billing_mode: 'tiered_expr',
    expr_b64: btoa('tier("images", u("images") * 0.25)'),
    matched_tier: 'images',
  })
  expect(preview).toHaveTextContent('images · images $0.25/image')
  await act(() => i18n.changeLanguage('zh-CN'))
  expect(
    screen.getByRole('button', { name: /images · images/ })
  ).toHaveTextContent('images · images $0.25/张')
})

test('task log prices select the executing provider’s schema', async () => {
  client.setQueryData(['pricing', undefined], {
    data: [
      {
        model_name: 'wan2.5-i2v-preview',
        billing_usage_schema: { seconds: { type: 'number', unit: 'second' } },
        billing_plugin_variants: [
          {
            plugin_key: 'beta',
            plugin_name: 'Beta',
            billing_expr: 'tier("images", u("images") * 0.25)',
            billing_usage_schema: {
              images: {
                type: 'number',
                unit: 'count',
                unitLabel: { en: 'image' },
              },
            },
          },
        ],
      },
    ],
    vendors: [],
  })
  const preview = renderPreview({
    is_task: true,
    billing_mode: 'tiered_expr',
    expr_b64: btoa('tier("images", u("images") * 0.25)'),
    matched_tier: 'images',
    admin_info: {
      task_price_source: 'plugin',
      task_price_model: 'image-alias',
      task_plugin: { key: 'beta', name: 'Beta', version: '1.0.0' },
    },
  })
  expect(preview).toHaveTextContent('images · images $0.25/image')
  fireEvent.click(preview)
  expect(await screen.findByText('Beta · image-alias')).toBeVisible()
})

test('keeps the original unit in preview and details after a provider loses its channel', async () => {
  client.setQueryData(['pricing', undefined], {
    data: [
      {
        model_name: 'wan2.5-i2v-preview',
        billing_usage_schema: { images: { type: 'number', unit: 'second' } },
        billing_plugin_usage_schemas: {
          beta: {
            images: {
              type: 'number',
              unit: 'count',
              unitLabel: { en: 'image' },
            },
          },
        },
      },
    ],
    vendors: [],
  })
  const preview = renderPreview({
    is_task: true,
    billing_mode: 'tiered_expr',
    expr_b64: btoa('tier("images", u("images") * 0.25)'),
    matched_tier: 'images',
    admin_info: {
      task_plugin: { key: 'beta', name: 'Beta', version: '1.0.0' },
    },
  })
  expect(preview).toHaveTextContent('images · images $0.25/image')
  fireEvent.click(preview)
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveTextContent(/0\.25\s*\/\s*image/)
})

test.each(['missing schema', 'unsupported expression', 'unknown tier'])(
  'task pricing with %s preserves the saved tier without guessing prices',
  (scenario) => {
    if (scenario !== 'missing schema') {
      client.setQueryData(['pricing', undefined], {
        data: [
          {
            model_name: 'wan2.5-i2v-preview',
            billing_usage_schema: { clips: { type: 'number', unit: 'count' } },
          },
        ],
        vendors: [],
      })
    }
    const expression =
      scenario === 'unsupported expression'
        ? 'tier("music", max(u("clips"), 1) * 0.25)'
        : 'tier("music", u("clips") * 0.25)'
    const preview = renderPreview({
      is_task: true,
      billing_mode: 'tiered_expr',
      expr_b64: Buffer.from(expression).toString('base64'),
      matched_tier: scenario === 'unknown tier' ? 'old' : 'music',
    })
    expect(preview.textContent).toBe(
      `Dynamic Pricing · ${scenario === 'unknown tier' ? 'old' : 'music'}`
    )
  }
)

test('request refunds show their own label instead of async task refund', () => {
  renderPreview(
    { refund_kind: 'request', original_request_id: 'req-original' },
    true,
    6
  )
  expect(screen.getByText('Request refund')).toBeInTheDocument()
  expect(screen.queryByText('Async task refund')).not.toBeInTheDocument()
})

test('explains a wallet charge after expiry in personal log details', async () => {
  const log = makeLog({
    billing_source: 'wallet',
    billing_fallback_reason: 'subscription_expired',
  })
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <DetailsDialog
          log={log}
          isAdmin={false}
          isRoot={false}
          open
          onOpenChange={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>
  )
  expect(await screen.findByText('Wallet (subscription expired)')).toBeVisible()
})

test('only admins can open a request refund from consumption log details', async () => {
  const lookup = vi
    .spyOn(financeApi, 'getRequestBillings')
    .mockResolvedValue([])
  const log = makeLog({})
  const { rerender } = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <DetailsDialog
          log={log}
          isAdmin={false}
          isRoot={false}
          open
          onOpenChange={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>
  )
  expect(
    screen.queryByRole('button', { name: 'Refund request' })
  ).not.toBeInTheDocument()
  rerender(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <DetailsDialog
          log={log}
          isAdmin
          isRoot
          open
          onOpenChange={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Refund request' }))
  expect(
    await screen.findByRole('dialog', { name: 'Refund request' })
  ).toBeInTheDocument()
  expect(lookup).toHaveBeenCalledWith('req-1')
})
