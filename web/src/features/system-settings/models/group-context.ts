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
export type ContextRules = Record<string, Record<string, ContextRule>>
export function savedContextRules(rules: ContextRules) {
  return Object.entries(rules).flatMap(([name, entries]) =>
    Object.entries(entries).map(([group, rule]) => ({ name, group, rule }))
  )
}
export function clearContextRules(
  rules: ContextRules,
  name: string,
  groups: string[]
) {
  const next = { ...rules }
  const entries = { ...rules[name] }
  for (const group of groups) delete entries[group]
  if (Object.keys(entries).length) next[name] = entries
  else delete next[name]
  return next
}
export function commonContextModels(names: string[], groups: string[][]) {
  if (!groups.length) return []
  const enabled = groups.map((group) => new Set(group))
  return names.filter((name) => enabled.every((group) => group.has(name)))
}
