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
import { z } from 'zod'

import {
  type PermissionCatalog,
  type AdminPermissionMatrix,
  normalizeAdminPermissions,
} from '@/lib/admin-permissions'
import { parseQuotaFromDollars, quotaUnitsToDollars } from '@/lib/format'
import { ROLE } from '@/lib/roles'

import { DEFAULT_GROUP } from '../constants'
import type { UserFormData, User } from '../types'

// ============================================================================
// Form Schema
// ============================================================================

export const userFormSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1, 'Username is required')
    .max(20, 'Username cannot exceed 20 characters'),
  display_name: z.string().optional(),
  password: z.string().optional(),
  role: z.number().optional(),
  quota_dollars: z.number().min(0).optional(),
  group: z.string().optional(),
  group_limits: z
    .record(z.string(), z.object({ rpm: z.string(), daily: z.string() }))
    .optional(),
  group_rates: z.record(z.string(), z.string()).optional(),
  max_concurrency: z.number().int().min(0),
  remark: z.string().optional(),
  admin_permissions: z
    .record(z.string(), z.record(z.string(), z.boolean()))
    .optional(),
})

export type UserFormValues = z.infer<typeof userFormSchema>

// ============================================================================
// Form Defaults
// ============================================================================

export const USER_FORM_DEFAULT_VALUES: UserFormValues = {
  username: '',
  display_name: '',
  password: '',
  role: 1, // Default to common user
  quota_dollars: 0,
  group: DEFAULT_GROUP,
  group_rates: {},
  group_limits: {},
  max_concurrency: 0,
  remark: '',
  // Filled against the backend catalog at render time; see UsersMutateDrawer.
  admin_permissions: {},
}

// ============================================================================
// Form Data Transformation
// ============================================================================

export type GroupPolicyValues = Pick<
  UserFormValues,
  'group_rates' | 'group_limits'
>
export type GroupPolicyChanges = Pick<
  UserFormData,
  'group_rates' | 'group_limits'
>

export function groupPolicyDefaults(
  user: Pick<User, 'group_rates' | 'group_limits'>
) {
  return {
    group_limits: Object.fromEntries(
      Object.entries(user.group_limits ?? {}).map(([name, limit]) => [
        name,
        {
          rpm: limit.rpm ? String(limit.rpm) : '',
          daily: limit.daily_quota
            ? String(quotaUnitsToDollars(limit.daily_quota))
            : '',
        },
      ])
    ),
    group_rates: Object.fromEntries(
      Object.entries(user.group_rates ?? {}).map(([group, rate]) => [
        group,
        String(rate),
      ])
    ),
  }
}

export function groupPolicyChanges(
  data: GroupPolicyValues,
  savedRates: Record<string, number>,
  savedLimits: NonNullable<User['group_limits']>
): GroupPolicyChanges {
  const payload: GroupPolicyChanges = {}
  const changes = Object.entries(data.group_rates ?? {})
    .map(
      ([group, value]) => [group, value === '' ? null : Number(value)] as const
    )
    .filter(([group, rate]) => rate !== (savedRates[group] ?? null))
  if (changes.length) payload.group_rates = Object.fromEntries(changes)

  const limits = Object.entries(data.group_limits ?? {})
    .map(
      ([group, limit]) =>
        [
          group,
          {
            rpm: Number(limit.rpm),
            daily_quota: parseQuotaFromDollars(Number(limit.daily)),
          },
        ] as const
    )
    .filter(
      ([group, limit]) =>
        limit.rpm !== (savedLimits[group]?.rpm ?? 0) ||
        limit.daily_quota !== (savedLimits[group]?.daily_quota ?? 0)
    )
  if (limits.length) payload.group_limits = Object.fromEntries(limits)

  return payload
}

/**
 * Transform form data to API payload
 */
export function transformFormDataToPayload(
  data: UserFormValues,
  userId?: number,
  catalog?: PermissionCatalog,
  savedRates: Record<string, number> = {},
  savedLimits: User['group_limits'] = {}
): UserFormData & { id?: number } {
  const payload: UserFormData & { id?: number } = {
    username: data.username,
    display_name: data.display_name || data.username,
    password: data.password || undefined,
    max_concurrency: data.max_concurrency,
  }

  const role = userId === undefined ? data.role || 1 : (data.role ?? 0)

  Object.assign(payload, groupPolicyChanges(data, savedRates, savedLimits))

  // Only send the permission matrix when the target is an admin and the catalog
  // is available; without the catalog we cannot build a full matrix, so we omit
  // the field (the backend then leaves existing permissions untouched).
  if (role >= ROLE.ADMIN && catalog) {
    payload.admin_permissions = normalizeAdminPermissions(
      data.admin_permissions as AdminPermissionMatrix | undefined,
      catalog
    )
  }

  // For create: only send required fields
  if (userId === undefined) {
    payload.role = role
  } else {
    // For update: quota is adjusted atomically via /api/user/manage, not sent here
    payload.group = data.group
    payload.remark = data.remark || undefined
    payload.id = userId
  }

  return payload
}

/**
 * Transform user data to form defaults. The admin permission matrix is passed
 * through as-is (the backend already returns a full matrix); it is filled against
 * the catalog at render time in UsersMutateDrawer.
 */
export function transformUserToFormDefaults(user: User): UserFormValues {
  return {
    username: user.username,
    display_name: user.display_name,
    password: '',
    role: user.role,
    quota_dollars: quotaUnitsToDollars(user.quota),
    group: user.group || DEFAULT_GROUP,
    ...groupPolicyDefaults(user),
    max_concurrency: Number(user.max_concurrency || 0),
    remark: user.remark || '',
    admin_permissions: user.admin_permissions ?? {},
  }
}
