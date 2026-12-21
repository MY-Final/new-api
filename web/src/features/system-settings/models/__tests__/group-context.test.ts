import { expect, it } from 'vitest'

import {
  commonContextModels,
  parseContextPrice,
  savedContextRules,
  clearContextRules,
} from '../group-context'

it('reads the long tier including both cache write prices', () => {
  expect(
    parseContextPrice(
      'len <= 272000 ? tier("standard", p * 10 + c * 50) : tier("long_context", p * 20 + c * 75 + cr * 2 + cc * 25 + cc12h * 50)'
    )
  ).toEqual({
    threshold: 272000,
    prices: { p: 20, c: 75, cr: 2, cc: 25, cc12h: 50 },
  })
  expect(parseContextPrice('tier("standard", p * 10)')).toBeNull()
})
it('recognizes named ranges from the active Astra pricing', () => {
  expect(
    parseContextPrice(
      'len <= 272000 ? tier("0_272k", p * 10 + cr * 1 + cc * 12.5 + cc12h * 25 + c * 50) : tier("272k_plus", p * 20 + cr * 2 + cc * 25 + cc12h * 50 + c * 75)'
    )?.threshold
  ).toBe(272000)
})
it('lists all saved models after reopening and clears only selected overrides', () => {
  const rules = {
    MiniMax: { default: { mode: 'standard' } },
    astra: {
      codex: { mode: 'custom', threshold: 272000, prices: { p: 20, c: 75 } },
      default: { mode: 'standard' },
    },
  } as const
  expect(
    savedContextRules(structuredClone(rules)).map((row) => [
      row.name,
      row.group,
    ])
  ).toEqual([
    ['MiniMax', 'default'],
    ['astra', 'codex'],
    ['astra', 'default'],
  ])
  const next = clearContextRules(rules, 'astra', ['codex'])
  expect(next).toEqual({
    MiniMax: rules.MiniMax,
    astra: { default: rules.astra.default },
  })
  expect(clearContextRules(next, 'astra', ['default'])).toEqual({
    MiniMax: rules.MiniMax,
  })
  expect(rules.astra.codex.threshold).toBe(272000)
})
it('only offers supported models shared by all selected groups', () => {
  const names = ['MiniMax-M3', 'gpt-6-astra']
  expect(commonContextModels(names, [])).toEqual([])
  expect(commonContextModels(names, [['other', 'gpt-6-astra']])).toEqual([
    'gpt-6-astra',
  ])
  expect(commonContextModels(names, [names, ['MiniMax-M3']])).toEqual([
    'MiniMax-M3',
  ])
  expect(commonContextModels(names, [names, []])).toEqual([])
})
