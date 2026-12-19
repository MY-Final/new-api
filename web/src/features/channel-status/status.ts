import { formatNumber } from '@/lib/format'

import type { Policy } from './lib/policy'
import type { Bucket, Category, Target, View } from './types'

type Counts = Pick<Bucket, 'total' | 'failed'>

export function totals(series: Bucket[]): Counts {
  let total = 0,
    failed = 0
  for (const point of series) {
    total += point.total
    failed += point.failed
  }
  return { total, failed }
}

export function rate(point: Counts, locale: string | undefined) {
  if (!point.total) return '—'
  return `${formatNumber(((point.total - point.failed) * 100) / point.total, locale)}%`
}

export const tones = {
  healthy: 'text-emerald-700 dark:text-emerald-400',
  warning: 'text-yellow-800 dark:text-yellow-400',
  fluctuating: 'text-orange-700 dark:text-orange-400',
  insufficient: 'text-muted-foreground',
  unhealthy: 'text-red-700 dark:text-red-400',
  idle: 'text-muted-foreground',
}

export const colors = {
  healthy: 'bg-emerald-600 dark:bg-emerald-500',
  warning: 'bg-yellow-400',
  fluctuating: 'bg-orange-500',
  insufficient: 'bg-muted-foreground/60',
  unhealthy: 'bg-red-500',
  idle: 'bg-muted-foreground/25',
}
export type Health = keyof typeof colors

// Five observations have discrete outcomes: 5, 4, 3, or fewer successes.
// The availability badge and the period totals retain the configured rules.
export const requestBlockRules = {
  healthy: 100,
  warning: 80,
  critical: 60,
  min_samples: 1,
}

export function health(
  point: Counts,
  policy: typeof requestBlockRules
): Health {
  if (!point.total) return 'idle'
  if (point.total < policy.min_samples) return 'insufficient'
  const success = (point.total - point.failed) * 100
  if (success >= point.total * policy.healthy) return 'healthy'
  if (success >= point.total * policy.warning) return 'warning'
  if (success >= point.total * policy.critical) return 'fluctuating'
  return 'unhealthy'
}

export function targetKey(target: Target) {
  if (target.channel_id) return `channel:${target.channel_id}`
  return JSON.stringify([target.model, target.group, target.channel_id])
}

export function targetHealth(target: Target, policy: Policy): Health {
  const probe = target.last_probe
  if (target.channel_id && probe && probe.at >= target.recent.at) {
    return probe.ok ? 'healthy' : 'unhealthy'
  }
  return health(target.recent, policy)
}

export function groupHealth(rows: Target[], policy: Policy): Health {
  return health(totals(rows.map((row) => row.recent)), policy)
}

export function channelLabel(target: Target) {
  return [
    target.channel_name,
    target.channel_id != null && `#${target.channel_id}`,
  ]
    .filter(Boolean)
    .join(' ')
}

export function partitionTargets(
  targets: Target[],
  search: string,
  categoryId: string,
  status: Health | 'all',
  view: View,
  policy: Policy,
  hideEmpty = false,
  includeProbes = false
) {
  const term = search.trim().toLowerCase()
  const categories = new Map<
    string,
    { category: Category; keys: Set<string> }
  >()
  const matches = new Set<string>()
  const sections = new Map<string, Map<string, Target[]>>()
  const counts = {
    all: 0,
    healthy: 0,
    warning: 0,
    fluctuating: 0,
    unhealthy: 0,
    insufficient: 0,
    idle: 0,
  }
  for (const target of targets) {
    if (
      hideEmpty &&
      !target.requests.some((bucket) => bucket.total) &&
      !(includeProbes && target.probes.some((bucket) => bucket.total))
    ) {
      continue
    }
    const list = target.categories
    const countKey = view === 'group' ? target.group : targetKey(target)
    const matched =
      !term ||
      [
        target.model,
        target.group,
        channelLabel(target),
        ...(target.models ?? []),
        ...(target.groups ?? []),
      ].some((value) => value.toLowerCase().includes(term)) ||
      list.some((item) => item.name.toLowerCase().includes(term))
    for (const category of list) {
      const entry = categories.get(category.id) ?? {
        category,
        keys: new Set<string>(),
      }
      if (matched) entry.keys.add(countKey)
      categories.set(category.id, entry)
    }
    if (!matched) continue
    matches.add(countKey)
    if (categoryId && !list.some((item) => item.id === categoryId)) continue
    const name = view === 'model' ? target.model : ''
    const cards = sections.get(name) ?? new Map<string, Target[]>()
    const key = view === 'channel' ? targetKey(target) : target.group
    const rows = cards.get(key) ?? []
    rows.push(target)
    cards.set(key, rows)
    sections.set(name, cards)
  }
  for (const [name, cards] of sections) {
    for (const [key, rows] of cards) {
      const current =
        view === 'group'
          ? groupHealth(rows, policy)
          : targetHealth(rows[0], policy)
      counts.all++
      counts[current]++
      if (status !== 'all' && status !== current) cards.delete(key)
    }
    if (!cards.size) sections.delete(name)
  }
  if (view === 'group') {
    const cards = sections.get('') ?? new Map<string, Target[]>()
    sections.clear()
    // Sort on the most represented category, keeping mixed groups intact.
    const ranked = Array.from(cards, ([key, rows]) => {
      const weights = new Map<string, { category: Category; count: number }>()
      for (const row of rows) {
        for (const category of row.categories) {
          const weight = weights.get(category.id) ?? { category, count: 0 }
          weight.count++
          weights.set(category.id, weight)
        }
      }
      const primary = [...weights.values()]
        .sort((a, b) => b.count - a.count || a.category.sort - b.category.sort)
        .find(
          ({ category }) => !categoryId || category.id === categoryId
        )?.category
      return { key, rows, primary }
    })
    ranked.sort(
      (a, b) =>
        (a.primary?.sort ?? Infinity) - (b.primary?.sort ?? Infinity) ||
        (a.primary?.id ?? '').localeCompare(b.primary?.id ?? '') ||
        b.rows.length - a.rows.length
    )
    for (const { key, rows, primary } of ranked) {
      const imageGroup =
        !categoryId &&
        rows.every(
          (row) =>
            row.categories.some((category) => category.id === 'image') ||
            /(?:^|[-_/.])(?:image|imagen|dall-e|flux|stable-diffusion|midjourney)(?:[-_/.]|$)/i.test(
              row.model
            )
        )
      const id = imageGroup ? 'image' : (primary?.id ?? '')
      const groupCards = sections.get(id) ?? new Map<string, Target[]>()
      groupCards.set(key, rows)
      sections.set(id, groupCards)
    }
  }
  return {
    counts,
    matches: matches.size,
    categories: [...categories.values()]
      .map(({ category, keys }) => ({ category, count: keys.size }))
      .sort((a, b) => a.category.sort - b.category.sort),
    sections: Array.from(sections, ([key, cards]) => ({
      key,
      cards,
      category: view === 'group' ? categories.get(key)?.category : undefined,
    })),
  }
}
