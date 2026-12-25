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

// ============================================================================
// Redemption Schema & Types
// ============================================================================

export const redemptionSchema = z.object({
  id: z.number(),
  user_id: z.number(),
  name: z.string(),
  key: z.string(),
  status: z.number(), // 1: enabled, 2: disabled, 3: used
  quota: z.number(),
  paid_quota: z.number().optional(),
  bonus_quota: z.number().optional(),
  created_time: z.number(),
  redeemed_time: z.number(),
  expired_time: z.number(), // 0 for never expires
  used_user_id: z.number(),
  used_username: z.string().optional(),
  type: z.enum(['paid', 'reward']).optional(),
})

export type Redemption = z.infer<typeof redemptionSchema>

// ============================================================================
// API Request/Response Types
// ============================================================================

export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  data?: T
}

export interface GetRedemptionsParams {
  p?: number
  page_size?: number
}

export interface GetRedemptionsResponse {
  success: boolean
  message?: string
  data?: {
    items: Redemption[]
    total: number
    page: number
    page_size: number
  }
}

export interface SearchRedemptionsParams {
  keyword?: string
  status?: string
  type?: 'paid' | 'reward'
  p?: number
  page_size?: number
}

export interface RedemptionSummaryParams {
  keyword?: string
  status?: string
  type?: 'paid' | 'reward'
}

// Counts and quota totals of the redemption codes matching the current list
// filters. `available` means still enabled and not expired.
export interface RedemptionSummary {
  total: number
  used: number
  available: number
  expired: number
  disabled: number
  refunded: number
  paid: number
  reward: number
  issued_quota: number
  redeemed_quota: number
  redeemed_paid_quota: number
  redeemed_bonus_quota: number
  available_quota: number
  available_paid_quota: number
  available_bonus_quota: number
  expired_quota: number
  disabled_quota: number
  refunded_quota: number
}

export interface RedemptionFormData {
  id?: number
  name: string
  sequential?: boolean
  quota: number
  paid_quota: number
  bonus_quota: number
  expired_time: number
  count?: number // Only for create
  status?: number // Only for status update
  type?: 'paid' | 'reward'
}

export interface BatchRedemptionOperationRequest {
  ids: number[]
  operation: 'update' | 'delete'
  name?: string
  quota?: number
  paid_quota?: number
  bonus_quota?: number
  status?: number
  type?: 'paid' | 'reward'
}

export interface BatchRedemptionOperationResult {
  operation: 'update' | 'delete'
  count: number
}

// ============================================================================
// Dialog Types
// ============================================================================

export type RedemptionsDialogType = 'create' | 'update' | 'delete' | 'view'
