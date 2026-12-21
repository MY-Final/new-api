export type ContextRule =
  | { mode: 'standard' }
  | { mode: 'custom'; threshold: number; prices: Record<string, number> }

export function parseContextPrice(expression: string) {
  const match =
    /^len\s*<=\s*(\d+)\s*\?\s*tier\("[^"\\\r\n]+",\s*([^()]+)\)\s*:\s*tier\("[^"\\\r\n]+",\s*([^()]+)\)$/.exec(
      expression.split('|||')[0].trim()
    )
  if (!match) return null
  let prices: Record<string, number> = {}
  for (const tier of match.slice(2)) {
    prices = {}
    for (const term of tier.split('+')) {
      const parts = /^(p|c|cr|cc|cc12h|cc1h)\s*\*\s*(\d+(?:\.\d+)?)$/.exec(
        term.trim()
      )
      if (!parts || Object.hasOwn(prices, parts[1])) return null
      prices[parts[1]] = Number(parts[2])
    }
    if (prices.p === undefined || prices.c === undefined) return null
  }
  return { threshold: Number(match[1]), prices }
}
