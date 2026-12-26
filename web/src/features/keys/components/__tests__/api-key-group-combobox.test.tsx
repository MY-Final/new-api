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
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'

import type { ApiKeyGroupOption } from '../api-key-group-combobox'

let shouldReduceMotion = false
const reducedMotionMediaQuery = window.matchMedia('(prefers-reduced-motion)')
Object.defineProperty(reducedMotionMediaQuery, 'matches', {
  configurable: true,
  get: () => shouldReduceMotion,
})
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: () => reducedMotionMediaQuery,
})

function setReducedMotion(value: boolean) {
  shouldReduceMotion = value
  reducedMotionMediaQuery.dispatchEvent(new Event('change'))
}

const { useState } = await import('react')
const { createInstance } = await import('i18next')
const { I18nextProvider, initReactI18next } = await import('react-i18next')
const { ApiKeyGroupCombobox } = await import('../api-key-group-combobox')

const i18n = createInstance()
await i18n.use(initReactI18next).init({
  lng: 'en',
  resources: {
    en: {
      translation: {
        Auto: 'Auto',
        Ratio: 'Ratio',
        'Search...': 'Search...',
        'No group found.': 'No group found.',
        'Select a group': 'Select a group',
      },
    },
  },
})

type GroupOption = ApiKeyGroupOption

const options: GroupOption[] = [
  {
    value: 'auto',
    label: 'auto',
    desc: 'Global automatic routing',
    ratio: '自动',
  },
  { value: 'default', label: 'default', desc: 'User group', ratio: 1 },
  { value: 'vip', label: 'vip', desc: 'Priority group', ratio: 3 },
]

function Harness(props: { initialValue: string; options?: GroupOption[] }) {
  const [value, setValue] = useState(props.initialValue)

  return (
    <I18nextProvider i18n={i18n}>
      <ApiKeyGroupCombobox
        options={props.options ?? options}
        value={value}
        onValueChange={setValue}
      />
      <output data-testid='selected-group'>{value}</output>
    </I18nextProvider>
  )
}

function getTrigger(): HTMLButtonElement {
  return screen.getByRole('combobox')
}

function getCommandItem(label: string): HTMLElement {
  const item = [
    ...document.querySelectorAll<HTMLElement>('[data-slot="command-item"]'),
  ].find((candidate) => candidate.textContent?.includes(label))
  if (!item) {
    throw new Error(`Expected command item containing "${label}"`)
  }
  return item
}

describe('Group request history', () => {
  const samples = Array.from({ length: 12 }, (_, i) => ({
    at: 1700000000 + i,
    ok: i !== 8,
  }))
  const measured: GroupOption[] = [
    {
      ...options[1],
      health: { samples, ttft_ms: 1240 },
      catalog: {
        providers: new Map([['OpenAI', 'OpenAI']]),
        models: ['gpt-4o'],
      },
    },
    {
      ...options[2],
      health: { samples: samples.slice(4) },
      catalog: {
        providers: new Map([['Google', 'Gemini.Color']]),
        models: ['gemini-flash'],
      },
    },
    { value: 'empty', label: 'empty', healthLoaded: true },
    {
      value: 'fast',
      label: 'fast',
      health: { samples: samples.map((sample) => ({ ...sample, ok: true })) },
    },
  ]

  test('aligns partial history to the right and reveals individual outcomes without changing group', async () => {
    render(<Harness initialValue='default' options={measured} />)
    const trigger = getTrigger()
    expect(trigger).toHaveTextContent('91.67%')
    expect(trigger).toHaveTextContent('1.24s')
    const bar = within(trigger).getByRole('img', { name: /Last 12 requests/ })
    expect(bar.children).toHaveLength(20)
    const newest = vi.spyOn(bar.children[19], 'getBoundingClientRect')
    const earlier = vi.spyOn(bar.children[17], 'getBoundingClientRect')
    await userEvent.hover(bar.children[19])
    expect(await screen.findByText('4 succeeded · 1 failed')).toBeVisible()
    expect(newest).toHaveBeenCalled()
    expect(earlier).not.toHaveBeenCalled()
    await userEvent.hover(bar.children[17])
    expect(screen.getByText('2 succeeded · 0 failed')).toBeVisible()
    expect(earlier).toHaveBeenCalled()
    await userEvent.hover(bar.children[16])
    expect(screen.getByText('No data')).toBeVisible()
    await userEvent.click(bar.children[19])
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await userEvent.unhover(bar.children[19])
    fireEvent.click(trigger)
    expect(getCommandItem('vip')).toHaveTextContent('87.5%')
    expect(getCommandItem('vip')).toHaveTextContent('Last 8 requests')
    expect(getCommandItem('empty')).toHaveTextContent('No data')
    const segment = within(getCommandItem('vip')).getByRole('img', {
      name: /Last 8 requests/,
    }).children[19]
    fireEvent.click(segment)
    expect(screen.getByTestId('selected-group')).toHaveTextContent('default')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
  })

  test('ranks measured groups before sparse ones and searches supported models', async () => {
    render(<Harness initialValue='default' options={measured} />)
    fireEvent.click(getTrigger())
    const rank = screen.getByRole('button', { name: 'Sort by success rate' })
    fireEvent.click(rank)
    expect(rank).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('fast')
    fireEvent.input(screen.getByPlaceholderText('Search...'), {
      target: { value: 'Gemini-flash' },
    })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(screen.getByRole('option')).toHaveTextContent('vip')
    fireEvent.input(screen.getByPlaceholderText('Search...'), {
      target: { value: '' },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Google' }))
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(screen.getByRole('option')).toHaveTextContent('vip')
  })

  test('pins the auto group to the top even when sorting by success rate', () => {
    const withAuto: GroupOption[] = [
      ...measured,
      {
        value: 'auto',
        label: 'auto',
        desc: 'Automatic routing',
        ratio: '自动',
      },
    ]
    render(<Harness initialValue='default' options={withAuto} />)
    fireEvent.click(getTrigger())
    expect(screen.getAllByRole('option')[0]).toHaveTextContent(
      'Automatic routing'
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Sort by success rate' })
    )
    expect(screen.getAllByRole('option')[0]).toHaveTextContent(
      'Automatic routing'
    )
  })

  test('counts actual groups per vendor and keeps automatic routing in All', async () => {
    const auto = { ...options[0], catalog: measured[0].catalog }
    render(<Harness initialValue='auto' options={[auto, ...measured]} />)
    fireEvent.click(getTrigger())
    const all = screen.getByRole('button', { name: 'All categories' })
    const vendor = screen.getByRole('button', { name: 'OpenAI' })
    expect(all).toHaveTextContent('5')
    expect(vendor).toHaveTextContent('1')
    vendor.focus()
    await userEvent.keyboard('{Enter}')
    expect(vendor).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('option')).toHaveTextContent('default')
    expect(screen.getByTestId('selected-group')).toHaveTextContent('auto')
    await userEvent.click(all)
    expect(all).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('option')).toHaveLength(5)
  })

  test('orders category cards, counts mixed groups once and respects an empty manual assignment', async () => {
    const kimi = {
      id: 'k',
      name: 'Kimi',
      icon: 'Moonshot.Color',
      color: '#225566',
      sort: 1,
    }
    const glm = {
      id: 'z',
      name: 'GLM',
      icon: 'Zhipu.Color',
      color: '#123456',
      sort: 2,
    }
    render(
      <Harness
        initialValue='auto'
        options={[
          options[0],
          { ...measured[0], categories: [glm, kimi] },
          { ...measured[1], categories: [] },
          { ...measured[3], categories: [kimi] },
        ]}
      />
    )
    fireEvent.click(getTrigger())
    const cards = within(
      screen.getByRole('group', { name: 'Category' })
    ).getAllByRole('button')
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual([
      'All categories',
      'Kimi',
      'GLM',
    ])
    expect(cards[1]).toHaveTextContent('2')
    await userEvent.click(cards[2])
    expect(screen.getByRole('option')).toHaveTextContent('default')
    expect(screen.getByTestId('selected-group')).toHaveTextContent('auto')
    await userEvent.click(cards[0])
    fireEvent.input(screen.getByPlaceholderText('Search...'), {
      target: { value: 'Kimi' },
    })
    expect(screen.getAllByRole('option')).toHaveLength(2)
  })
})

describe('API key group combobox Auto effect', () => {
  test('wraps long group names and descriptions in both the selection and options', () => {
    const groupName = 'kuncode-专属分组-完整名称-abcdefghijklmnopqrstuvwxyz'
    const description = '专属分组的完整说明，长名称和说明都应直接可读'
    render(
      <Harness
        initialValue={groupName}
        options={[
          { value: groupName, label: groupName, desc: description, ratio: 1 },
        ]}
      />
    )

    const trigger = getTrigger()
    expect(trigger).toHaveClass('h-auto', 'whitespace-normal')
    for (const text of [groupName, description]) {
      const label = within(trigger).getByText(text)
      expect(label).not.toHaveClass('truncate')
      expect(label).toHaveClass('whitespace-normal', '[overflow-wrap:anywhere]')
    }

    fireEvent.click(trigger)
    const option = getCommandItem(groupName)
    for (const text of [groupName, description]) {
      const label = within(option).getByText(text)
      expect(label).not.toHaveClass('truncate')
      expect(label).toHaveClass('whitespace-normal', '[overflow-wrap:anywhere]')
    }
    expect(within(option).getByText('1x')).toBeInTheDocument()
    fireEvent.click(option)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  test('uses the compact table capsules in the selected group and dropdown options', () => {
    setReducedMotion(false)
    render(<Harness initialValue='auto' />)

    const trigger = getTrigger()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveAttribute('data-auto-group-effect', 'trigger')
    expect(trigger).not.toHaveClass('bg-linear-to-r', 'overflow-hidden')
    expect(trigger).toHaveClass('overflow-visible')

    const triggerFlowBorder = trigger.querySelector<HTMLElement>(
      '[data-auto-group-flow-border]'
    )
    expect(triggerFlowBorder).toHaveAttribute('aria-hidden', 'true')
    expect(triggerFlowBorder).toHaveClass(
      'pointer-events-none',
      'auto-group-flow-border'
    )

    const triggerRatio = within(trigger)
      .getByText('Auto')
      .closest('[data-slot="badge"]')
    expect(triggerRatio).toHaveTextContent('Auto')
    expect(triggerRatio).not.toHaveTextContent('Ratio')
    expect(triggerRatio).not.toHaveTextContent('x')
    expect(trigger).not.toHaveTextContent('自动')
    expect(triggerRatio).toHaveClass(
      'relative',
      'overflow-visible',
      'rounded-md',
      'h-5',
      'min-w-12'
    )
    expect(
      triggerRatio?.querySelector('[data-auto-group-flow-border]')
    ).toHaveClass('auto-group-flow-border-subtle')

    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    const autoOption = getCommandItem('Global automatic routing')
    expect(autoOption).toHaveAttribute('data-auto-group-effect', 'option')
    expect(autoOption).toHaveAttribute('aria-selected', 'true')
    expect(autoOption).not.toHaveClass('bg-linear-to-r')
    expect(autoOption).toHaveClass('overflow-visible')
    expect(
      autoOption.querySelector('[data-auto-group-flow-border]')
    ).toBeInTheDocument()
    const optionRatio = within(autoOption)
      .getByText('Auto')
      .closest('[data-slot="badge"]')
    expect(optionRatio).toHaveTextContent('Auto')
    expect(optionRatio).not.toHaveTextContent('Ratio')
    expect(
      optionRatio?.querySelector('[data-auto-group-flow-border]')
    ).toHaveClass('auto-group-flow-border-subtle')

    const defaultOption = getCommandItem('User group')
    expect(defaultOption).not.toHaveAttribute('data-auto-group-effect')
    expect(defaultOption.querySelector('[data-auto-group-flow-border]')).toBe(
      null
    )
    const defaultRatio = within(defaultOption)
      .getByText('1x')
      .closest('[data-slot="badge"]')
    expect(defaultRatio).toHaveClass(
      'h-5',
      'min-w-12',
      'rounded-full',
      'tabular-nums',
      'border-muted-foreground/30'
    )
    expect(defaultRatio).not.toHaveTextContent('Ratio')
    expect(
      defaultOption.querySelector('[data-auto-group-effect="ratio"]')
    ).toBe(null)
  })

  test('shows the original ratio struck through in the selected group when a subscription discount applies', () => {
    render(
      <Harness
        initialValue='kiro-cc'
        options={[
          {
            value: 'kiro-cc',
            label: 'kiro-cc',
            desc: 'Claude Code',
            ratio: 0.154,
            originalRatio: 0.308,
          },
        ]}
      />
    )

    const trigger = getTrigger()
    expect(within(trigger).getByText('0.308x')).toHaveClass('line-through')
    expect(within(trigger).getByText('0.154x')).toHaveClass('font-semibold')
  })

  test('keeps search and selection behavior while leaving normal groups unstyled', async () => {
    setReducedMotion(false)
    const { container } = render(<Harness initialValue='auto' />)

    const trigger = getTrigger()
    fireEvent.click(trigger)

    fireEvent.input(screen.getByPlaceholderText('Search...'), {
      target: { value: 'vip' },
    })

    const visibleOptions = [
      ...document.querySelectorAll<HTMLElement>('[data-slot="command-item"]'),
    ]
    expect(
      visibleOptions.some((option) =>
        option.textContent?.includes('Global automatic routing')
      )
    ).toBe(false)
    const vipOption = getCommandItem('Priority group')
    fireEvent.click(vipOption)

    expect(within(container).getByTestId('selected-group')).toHaveTextContent(
      'vip'
    )
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).not.toHaveAttribute('data-auto-group-effect')
    expect(trigger.querySelector('[data-auto-group-flow-border]')).toBe(null)
  })

  test('preserves the static Auto treatment but omits moving layers for reduced motion', async () => {
    setReducedMotion(true)
    render(<Harness initialValue='auto' />)

    const trigger = getTrigger()
    expect(trigger).toHaveAttribute('data-auto-group-effect', 'trigger')
    expect(trigger.querySelector('[data-auto-group-flow-border]')).toBe(null)
    expect(within(trigger).getByText('Auto')).toBeInTheDocument()

    fireEvent.click(trigger)
    const autoOption = getCommandItem('Global automatic routing')
    expect(autoOption).toHaveAttribute('data-auto-group-effect', 'option')
    expect(autoOption.querySelector('[data-auto-group-flow-border]')).toBe(null)
    expect(within(autoOption).getByText('Auto')).toBeInTheDocument()
    setReducedMotion(false)
  })
})
