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

import { isValidInviteCode } from '@/features/auth/lib/invite-code'
import { accountPasswordSchema } from '@/lib/password-policy'

export type ReservedUsernameMatchMode = 'exact' | 'contains'

export const RESERVED_USERNAMES = new Set([
  'root',
  'admin',
  'administrator',
  'system',
  'sysadmin',
  'superuser',
  'superadmin',
  'moderator',
  'staff',
  'support',
  'official',
  'guest',
  'anonymous',
  'api',
  'bot',
  'owner',
  'operator',
  'manager',
  'security',
  'postmaster',
  'webmaster',
  'hostmaster',
  'noreply',
  'no-reply',
])

export function isReservedUsername(
  username: string,
  rules?: readonly string[],
  mode: ReservedUsernameMatchMode = 'exact'
): boolean {
  const normalized = username.trim().toLowerCase()
  if (!normalized) return false
  if (rules !== undefined) {
    if (rules.length === 0) return false
    if (mode === 'contains') {
      return rules.some((rule) => {
        const keyword = rule.trim().toLowerCase()
        return keyword.length > 0 && normalized.includes(keyword)
      })
    }
    return rules.some((rule) => rule.trim().toLowerCase() === normalized)
  }
  if (mode === 'contains') {
    for (const rule of RESERVED_USERNAMES) {
      if (normalized.includes(rule)) return true
    }
    return false
  }
  return RESERVED_USERNAMES.has(normalized)
}

// ============================================================================
// Form Schemas
// ============================================================================

export const loginFormSchema = z.object({
  username: z.string().min(1, 'Please enter your username or email'),
  password: z.string().min(1, 'Please enter your password'),
})

export function createRegisterFormSchema(
  reservedUsernames?: readonly string[],
  matchMode: ReservedUsernameMatchMode = 'exact'
) {
  return z
    .object({
      username: z
        .string()
        .trim()
        .min(1, 'Please enter your username')
        .refine(
          (value) => !isReservedUsername(value, reservedUsernames, matchMode),
          'This username is reserved and cannot be used'
        ),
      email: z.string().optional(),
      password: accountPasswordSchema,
      confirmPassword: z.string().min(1, 'Please confirm your password'),
      affiliateCode: z
        .string()
        .trim()
        .max(32, 'Referral code must be at most 32 characters'),
      inviteCode: z
        .string()
        .trim()
        .max(64, 'Invitation code must be at most 64 characters')
        .refine(
          (value) => value === '' || isValidInviteCode(value),
          'Invitation code must be 3–64 lowercase letters, numbers, hyphens, or underscores'
        ),
    })
    .refine((data) => data.password === data.confirmPassword, {
      message: "Passwords don't match.",
      path: ['confirmPassword'],
    })
}

export const registerFormSchema = createRegisterFormSchema()

export const forgotPasswordFormSchema = z.object({
  email: z.string().email({
    message: 'Please enter a valid email address',
  }),
})

export const otpFormSchema = z.object({
  otp: z.string().min(1, 'Please enter a code.'),
})

// ============================================================================
// Validation Constants
// ============================================================================

export const PASSWORD_MIN_LENGTH = 8
export const OTP_LENGTH = 6
export const BACKUP_CODE_LENGTH = 9 // XXXX-XXXX format
export const BACKUP_CODE_REGEX = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/i
export const OTP_REGEX = /^\d{6}$/

// ============================================================================
// Countdown Constants
// ============================================================================

export const EMAIL_VERIFICATION_COUNTDOWN = 30 // seconds
export const PASSWORD_RESET_COUNTDOWN = 30 // seconds

// ============================================================================
// OAuth Constants
// ============================================================================

export const OAUTH_POPUP_CALLBACK_MESSAGE = 'oauth:popup:callback'
export const OAUTH_POPUP_RESULT_MESSAGE = 'oauth:popup:result'
export const TELEGRAM_BIND_RESULT_MESSAGE = 'telegram:binding:result'
