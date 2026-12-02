export type ContactEntry = {
  label: string
  value: string
  url: string
}

export const MAX_CONTACT_ENTRIES = 10
export const MAX_CONTACT_LABEL_LENGTH = 64
export const MAX_CONTACT_VALUE_LENGTH = 500

export function isValidContactLink(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value.trim())
}

function normalizeEntries(value: unknown): ContactEntry[] {
  if (!Array.isArray(value)) return []

  const entries: ContactEntry[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const candidate = item as {
      label?: unknown
      value?: unknown
      url?: unknown
    }
    const entry = {
      label: typeof candidate.label === 'string' ? candidate.label.trim() : '',
      value: typeof candidate.value === 'string' ? candidate.value.trim() : '',
      url: typeof candidate.url === 'string' ? candidate.url.trim() : '',
    }
    if (!entry.label && !entry.value && !entry.url) continue
    entries.push(entry)
  }
  return entries
}

/**
 * Parse the stored `contact.entries` option. `null` means the option was never
 * written, so the legacy single QQ group fields still describe the contact.
 */
export function parseContactEntriesOption(
  value: string | undefined
): ContactEntry[] | null {
  const trimmed = value?.trim()
  if (!trimmed || trimmed === 'null') return null
  try {
    return normalizeEntries(JSON.parse(trimmed))
  } catch {
    return null
  }
}

/** Resolve the contact methods saved in the options editor. */
export function contactEntriesForSettings(
  value: string | undefined,
  legacyNumber?: string,
  legacyURL?: string
): ContactEntry[] {
  const stored = parseContactEntriesOption(value)
  if (stored !== null) return stored

  const number = legacyNumber?.trim() ?? ''
  const url = legacyURL?.trim() ?? ''
  if (!number && !url) return []
  return [{ label: 'QQ', value: number, url }]
}

/** Resolve the contact methods published through `/api/status`. */
export function contactEntriesFromStatus(
  entries: ContactEntry[] | null | undefined,
  legacyNumber?: string,
  legacyURL?: string
): ContactEntry[] {
  if (entries !== null && entries !== undefined) {
    return normalizeEntries(entries)
  }

  const number = legacyNumber?.trim() ?? ''
  const url = legacyURL?.trim() ?? ''
  if (!number && !url) return []
  return [{ label: 'QQ', value: number, url }]
}

export function serializeContactEntries(entries: ContactEntry[]): string {
  return JSON.stringify(
    entries.map((entry) => ({
      label: entry.label.trim(),
      value: entry.value.trim(),
      url: entry.url.trim(),
    }))
  )
}
