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
// ============================================================================
// Home Page Types
// ============================================================================

/**
 * Response from home page content API
 */
export interface HomePageContentResponse {
  success: boolean
  message?: string
  data?: string
}

/**
 * Home page content result from hook
 */
export interface HomePageContentResult {
  content: string
  isLoaded: boolean
  isUrl: boolean
}

export interface FreeGroupRechargeTier {
  min_recharge_quota: number
  daily_limit: number
  daily_token_limit?: number
}

export interface FreeGroupNextTier {
  min_recharge_quota: number
  daily_limit: number
  daily_token_limit?: number
  remaining_quota: number
}

export interface FreeGroupUsage {
  enabled: boolean
  group: string
  daily_limit: number
  used: number
  remaining: number
  daily_token_limit?: number
  tokens_used?: number
  tokens_remaining?: number
  recharge_window_days?: number
  subscriber_daily_limit?: number
  subscriber_daily_token_limit?: number
  recharge_tiers?: FreeGroupRechargeTier[]
  user?: {
    limit: number
    used: number
    remaining: number
    token_limit?: number
    tokens_used?: number
    tokens_remaining?: number
    locked?: boolean
    paid_recharge_quota?: number
    has_active_subscription?: boolean
    next_tier?: FreeGroupNextTier
  }
}

export interface FreeGroupUsageState {
  usage?: FreeGroupUsage
  isLoading: boolean
  isError: boolean
}

export interface FreeGroupUsageResponse {
  success: boolean
  message?: string
  data?: FreeGroupUsage
}

export interface FreeGroupScheduleDay {
  date: string
  group: string
  source: 'default' | 'weekly' | 'date'
  enabled: boolean
  daily_limit: number
  user_limit: number
}

export interface FreeGroupScheduleData {
  today: string
  tomorrow: string
  enabled: boolean
  default_group: string
  today_group: string
  tomorrow_group: string
  days: FreeGroupScheduleDay[]
}

export interface FreeGroupScheduleResponse {
  success: boolean
  message?: string
  data?: FreeGroupScheduleData
}
