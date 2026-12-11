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
/**
 * Administrator-configured embedded pages (系统设置 → 自定义页面).
 *
 * The backend owns validation; this module only normalizes the API payload and
 * derives the console link for each entry, so the sidebar and the embed page
 * always resolve the same slug.
 */
export const CUSTOM_PAGE_HIGHLIGHT_COLORS = [
  '',
  'blue',
  'green',
  'purple',
  'orange',
  'red',
  'cyan',
  'teal',
  'emerald',
  'lime',
  'pink',
  'rose',
  'indigo',
  'slate',
  'sunset',
  'ocean',
  'aurora',
  'rainbow',
] as const
export const CUSTOM_PAGE_HIGHLIGHT_PRESET_VALUES =
  CUSTOM_PAGE_HIGHLIGHT_COLORS as readonly string[]

/** A preset name or a custom `#rrggbb` color. */
export type CustomPageHighlightColor = string

export const CUSTOM_PAGE_ICONS = [
  'pages',
  'link',
  'globe',
  'book',
  'chart',
  'server',
  'terminal',
  'cloud',
  'database',
  'activity',
  'users',
  'shopping',
] as const

export type CustomPageIcon = (typeof CUSTOM_PAGE_ICONS)[number]

export const MAX_CUSTOM_PAGES = 50

export function isCustomPageIcon(value: string): boolean {
  return (CUSTOM_PAGE_ICONS as readonly string[]).includes(value)
}

export function isCustomPageHexColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value)
}

export function isCustomPageHighlightColor(value: string): boolean {
  return (
    value === '' ||
    CUSTOM_PAGE_HIGHLIGHT_PRESET_VALUES.includes(value) ||
    isCustomPageHexColor(value)
  )
}

export type CustomPage = {
  name: string
  url: string
  /** Sidebar icon; empty keeps the default pages icon. */
  icon?: CustomPageIcon
  adminOnly: boolean
  /** Renders the sidebar entry with the highlighted style (the shop uses it). */
  highlight: boolean
  /** Sidebar accent used when `highlight` is on; empty keeps the default. */
  highlightColor?: CustomPageHighlightColor
  /** Embeds the page beside the wallet instead of adding a sidebar entry. */
  inWallet: boolean
}

export type CustomPageLink = CustomPage & {
  /** Identifier used in the console URL, derived from the name. */
  slug: string
  /** Console path that embeds this page. */
  href: string
}

const MAX_SLUG_LENGTH = 40

// FNV-1a over the name's code points. Chinese page names slugify to nothing, so
// they fall back to a hash of the name instead of their position: the same page
// keeps the same link for admins and users, and after pages are reordered.
function stableNameHash(name: string): string {
  let hash = 0x811c9dc5
  for (const char of name) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

export function customPageSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
  return slug || `page-${stableNameHash(name.trim())}`
}

export function normalizeCustomPages(value: unknown): CustomPage[] {
  if (!Array.isArray(value)) return []

  const pages: CustomPage[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue
    const candidate = entry as Partial<Record<keyof CustomPage, unknown>>
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : ''
    const url = typeof candidate.url === 'string' ? candidate.url.trim() : ''
    if (!name || !url) continue
    const color = candidate.highlightColor
    const highlightColor =
      typeof color === 'string' &&
      color !== '' &&
      isCustomPageHighlightColor(color)
        ? color.toLowerCase()
        : undefined
    const icon =
      typeof candidate.icon === 'string' && isCustomPageIcon(candidate.icon)
        ? (candidate.icon as CustomPageIcon)
        : undefined
    pages.push({
      name,
      url,
      ...(icon ? { icon } : {}),
      adminOnly: candidate.adminOnly === true,
      highlight: candidate.highlight === true,
      ...(highlightColor ? { highlightColor } : {}),
      inWallet: candidate.inWallet === true,
    })
  }
  return pages
}

export function buildCustomPageLinks(pages: CustomPage[]): CustomPageLink[] {
  const usedSlugs = new Set<string>()
  return pages.map((page) => {
    const base = customPageSlug(page.name)
    const hashed = `${base}-${stableNameHash(page.name.trim())}`
    let slug = usedSlugs.has(base) ? hashed : base
    let suffix = 2
    while (usedSlugs.has(slug)) {
      slug = `${hashed}-${suffix}`
      suffix += 1
    }
    usedSlugs.add(slug)
    return { ...page, slug, href: `/embed/${slug}` }
  })
}

/** Parses the stored option value; the settings form starts from this list. */
export function parseCustomPagesOption(raw: string): CustomPage[] {
  if (!raw.trim()) return []
  try {
    return normalizeCustomPages(JSON.parse(raw))
  } catch {
    return []
  }
}

/** Serializes the settings form back into the option value. */
export function serializeCustomPages(pages: CustomPage[]): string {
  return JSON.stringify(
    pages.map((page) => ({
      ...page,
      ...(page.highlightColor ? { highlightColor: page.highlightColor } : {}),
    }))
  )
}

export const MAX_CUSTOM_PAGE_NAME_LENGTH = 30
