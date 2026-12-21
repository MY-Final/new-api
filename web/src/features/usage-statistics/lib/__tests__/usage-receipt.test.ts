import { expect, it } from 'vitest'

import { receiptGroups } from '../usage-receipt'

it('keeps shared models, free usage and refunds in their own groups', () => {
  const result = receiptGroups(
    { '': { shared: -5 }, alpha: { shared: 7, free: 0 }, beta: { shared: 2 } },
    'groups',
    'models'
  )
  expect(result.map((group) => [group.name, group.quota])).toEqual([
    ['alpha', 7],
    ['beta', 2],
    ['', -5],
  ])
  expect(result[0].models).toEqual([
    { name: 'shared', quota: 7 },
    { name: 'free', quota: 0 },
  ])
})
it('preserves net totals when combining overflow rows', () => {
  const entries = Object.fromEntries(
    Array.from({ length: 10 }, (_, index) => [String(index), index])
  )
  const result = receiptGroups(
    {
      ...Object.fromEntries(
        Object.keys(entries).map((name) => [name, { model: 1 }])
      ),
      main: entries,
    },
    'groups',
    'models'
  )
  expect(result[0].models.at(-1)).toEqual({ name: 'models', quota: 3 })
  expect(result.at(-1)).toEqual({ name: 'groups', models: [], quota: 4 })
  expect(result.reduce((sum, item) => sum + item.quota, 0)).toBe(55)
})
