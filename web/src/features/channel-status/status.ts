import { formatNumber } from '@/lib/format'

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

export const colors = {
  healthy: 'bg-emerald-600 dark:bg-emerald-500',
  fluctuating: 'bg-amber-500',
  unhealthy: 'bg-red-500',
  idle: 'bg-muted-foreground/25',
}
export type Health = keyof typeof colors
export function health(point: Counts): Health {
  if (!point.total) return 'idle'
  if (!point.failed) return 'healthy'
  return point.failed === point.total ? 'unhealthy' : 'fluctuating'
}

export function targetKey(target: Target) {
  if (target.channel_id) return `channel:${target.channel_id}`
  return JSON.stringify([target.model, target.group, target.channel_id])
}

export function targetHealth(target: Target): Health {
  const probe = target.last_probe
  if (target.channel_id && probe && probe.at >= target.recent.at) {
    return probe.ok ? 'healthy' : 'unhealthy'
  }
  return health(target.recent)
}

export function channelLabel(target: Target) {
  return [
    target.channel_name,
    target.channel_id != null && `#${target.channel_id}`,
  ]
    .filter(Boolean)
    .join(' ')
}

type Section = { name: string; category?: Category; targets: Target[] }

export function partitionTargets(
  targets: Target[],
  search: string,
  categoryId: string,
  status: Health | 'all',
  view: View
) {
  const term = search.trim().toLowerCase()
  const categories = new Map<string, { category: Category; count: number }>()
  const sections = new Map<string, Section>()
  const counts = { all: 0, healthy: 0, fluctuating: 0, unhealthy: 0, idle: 0 }
  let matches = 0
  for (const target of targets) {
    const list = target.categories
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
      const count = categories.get(category.id)?.count ?? 0
      categories.set(category.id, { category, count: count + Number(matched) })
    }
    if (!matched) continue
    matches++
    if (categoryId && !list.some((item) => item.id === categoryId)) continue
    const current = targetHealth(target)
    counts.all++
    counts[current]++
    if (status !== 'all' && status !== current) continue
    if (view === 'category' && list.length) {
      for (const category of list) {
        if (categoryId && category.id !== categoryId) continue
        const key = `category:${category.id}`
        const section = sections.get(key) ?? {
          name: category.name,
          category,
          targets: [] as Target[],
        }
        section.targets.push(target)
        sections.set(key, section)
      }
      continue
    }
    let name = ''
    if (view === 'model' || view === 'group') name = target[view]
    const section = sections.get(name) ?? { name, targets: [] as Target[] }
    section.targets.push(target)
    sections.set(name, section)
  }
  return {
    counts,
    matches,
    categories: [...categories.values()].sort(
      (a, b) => a.category.sort - b.category.sort
    ),
    sections: [...sections.entries()].sort(
      ([, a], [, b]) =>
        (a.category?.sort ?? Infinity) - (b.category?.sort ?? Infinity)
    ),
  }
}
