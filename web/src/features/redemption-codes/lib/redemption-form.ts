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
import type { TFunction } from 'i18next'
import { z } from 'zod'

import { parseQuotaFromDollars, quotaUnitsToEditableAmount } from '@/lib/format'

import {
  REDEMPTION_VALIDATION,
  getRedemptionFormErrorMessages,
} from '../constants'
import type { RedemptionFormData, Redemption } from '../types'

// ============================================================================
// Form Schema (use getRedemptionFormSchema(t) in components for i18n messages)
// ============================================================================

export function getRedemptionFormSchema(t: TFunction) {
  const msg = getRedemptionFormErrorMessages(t)
  return z
    .object({
      name: z
        .string()
        .min(REDEMPTION_VALIDATION.NAME_MIN_LENGTH, msg.NAME_LENGTH_INVALID)
        .max(REDEMPTION_VALIDATION.NAME_MAX_LENGTH, msg.NAME_LENGTH_INVALID),
      paid_quota_dollars: z
        .number()
        .min(0, t('Quota must not be negative'))
        .nullable()
        .optional(),
      bonus_quota_dollars: z
        .number()
        .min(0, t('Quota must not be negative'))
        .nullable()
        .optional(),
      type: z.enum(['paid', 'reward']),
      sequential: z.boolean(),
      expired_time: z.date().optional(),
      count: z
        .number()
        .min(REDEMPTION_VALIDATION.COUNT_MIN, msg.COUNT_INVALID)
        .max(REDEMPTION_VALIDATION.COUNT_MAX, msg.COUNT_INVALID)
        .nullable()
        .optional(),
    })
    .refine(
      (data) =>
        (data.paid_quota_dollars ?? 0) + (data.bonus_quota_dollars ?? 0) > 0,
      {
        message: t('Total quota must be positive'),
        path: ['bonus_quota_dollars'],
      }
    )
    .superRefine((data, ctx) => {
      if (data.sequential && [...data.name].length > 16) {
        ctx.addIssue({
          code: 'custom',
          path: ['name'],
          message: t(
            'Redemption code name must be at most 16 characters when auto-numbering'
          ),
        })
      }
    })
}

export type RedemptionFormValues = {
  name: string
  paid_quota_dollars?: number | null
  bonus_quota_dollars?: number | null
  type: 'paid' | 'reward'
  sequential: boolean
  expired_time?: Date
  count?: number | null
}

// ============================================================================
// Form Defaults
// ============================================================================

export const REDEMPTION_FORM_DEFAULT_VALUES: RedemptionFormValues = {
  name: '',
  paid_quota_dollars: 0,
  bonus_quota_dollars: 0,
  type: 'paid',
  sequential: false,
  expired_time: undefined,
  count: 1,
}

// ============================================================================
// Form Data Transformation
// ============================================================================

/**
 * Transform form data to API payload
 */
export function transformFormDataToPayload(
  data: RedemptionFormValues
): RedemptionFormData {
  const paidDollars = data.paid_quota_dollars ?? 0
  const bonusDollars = data.bonus_quota_dollars ?? 0
  return {
    name: data.name,
    paid_quota: parseQuotaFromDollars(paidDollars),
    bonus_quota: parseQuotaFromDollars(bonusDollars),
    quota: parseQuotaFromDollars(paidDollars + bonusDollars),
    type: data.type,
    sequential: data.sequential,
    expired_time: data.expired_time
      ? Math.floor(data.expired_time.getTime() / 1000)
      : 0,
    count: data.count || 1,
  }
}

/**
 * Transform redemption data to form defaults
 */
export function transformRedemptionToFormDefaults(
  redemption: Redemption
): RedemptionFormValues {
  const paidQuota =
    redemption.type === 'paid' ? (redemption.paid_quota ?? redemption.quota) : 0
  const bonusQuota =
    redemption.bonus_quota ??
    (redemption.type === 'paid' ? 0 : redemption.quota)
  return {
    name: redemption.name,
    paid_quota_dollars: quotaUnitsToEditableAmount(paidQuota),
    bonus_quota_dollars: quotaUnitsToEditableAmount(bonusQuota),
    type: redemption.type ?? 'reward',
    sequential: false,
    expired_time:
      redemption.expired_time > 0
        ? new Date(redemption.expired_time * 1000)
        : undefined,
    count: 1,
  }
}
