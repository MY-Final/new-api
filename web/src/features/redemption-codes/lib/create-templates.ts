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
export interface RedemptionCreateTemplate {
  id: string
  type: 'paid' | 'reward'
  paid: number
  bonus: number
  expiryDays: number | null
}

const STORAGE_KEY = 'redemption-create-templates'
const MAX_TEMPLATES = 8

function isTemplate(value: unknown): value is RedemptionCreateTemplate {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    (item.type === 'paid' || item.type === 'reward') &&
    typeof item.paid === 'number' &&
    typeof item.bonus === 'number' &&
    (item.expiryDays === null || typeof item.expiryDays === 'number')
  )
}

export function loadRedemptionCreateTemplates(): RedemptionCreateTemplate[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isTemplate).slice(-MAX_TEMPLATES)
  } catch {
    return []
  }
}

export function saveRedemptionCreateTemplates(
  templates: RedemptionCreateTemplate[]
): RedemptionCreateTemplate[] {
  const next = templates.slice(-MAX_TEMPLATES)
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* Storage may be unavailable. */
  }
  return next
}

export function createTemplateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}
