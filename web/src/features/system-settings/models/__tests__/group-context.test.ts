import { expect, it } from 'vitest'

import { parseContextPrice } from '../group-context'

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
