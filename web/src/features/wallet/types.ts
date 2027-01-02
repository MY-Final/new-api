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
// Wallet Type Definitions
// ============================================================================

/**
 * Generic API response
 */
export interface ApiResponse<T = unknown> {
  success?: boolean
  message?: string
  data?: T
}

/**
 * Standard API response types
 */
export type TopupInfoResponse = ApiResponse<TopupInfo>
export type RedemptionResponse = ApiResponse<number>
export type AmountResponse = ApiResponse<string>
export type PaymentResponse = ApiResponse<Record<string, unknown>> & {
  url?: string
}
export type StripePaymentResponse = ApiResponse<{ pay_link: string }>
export type AffiliateCodeResponse = ApiResponse<string>
export type AffiliateTransferResponse = ApiResponse
export type CreemPaymentResponse = ApiResponse<{ checkout_url: string }>
export type WaffoPaymentResponse = ApiResponse<
  { payment_url?: string } | string
>
export type WaffoPancakePaymentResponse = ApiResponse<
  | {
      checkout_url?: string
      session_id?: string
      expires_at?: number | string
      order_id?: string
      // Self-service session token + expiry — surfaced by the backend so
      // future flows (refund / cancel from new-api's own UI) can use them
      // without re-issuing checkout. Not consumed by the current handler.
      token?: string
      token_expires_at?: number | string
    }
  | string
>

/**
 * Creem product configuration
 */
export interface CreemProduct {
  /** Product display name */
  name: string
  /** Creem product ID */
  productId: string
  /** Product price */
  price: number
  /** Quota amount to credit */
  quota: number
  /** Currency (USD or EUR) */
  currency: 'USD' | 'EUR'
}

/**
 * Creem payment request
 */
export interface CreemPaymentRequest {
  /** Creem product ID */
  product_id: string
  /** Payment method identifier */
  payment_method: 'creem'
}

/**
 * Payment method configuration
 */
export interface PaymentMethod {
  /** Display name of payment method */
  name: string
  /** Payment method type identifier */
  type: string
  /** Legacy optional color for UI display */
  color?: string
  /** Minimum topup amount for this payment method */
  min_topup?: number
  /** Optional react-icons component name or safe icon URL */
  icon?: string
}

/**
 * Waffo payment method configuration
 */
export interface WaffoPayMethod {
  /** Display name of payment method */
  name: string
  /** Optional icon path */
  icon?: string
  /** Waffo pay method type */
  payMethodType?: string
  /** Waffo pay method name */
  payMethodName?: string
}

/**
 * Topup configuration information
 */
export interface TopupInfo {
  /** Whether online topup is enabled */
  enable_online_topup: boolean
  /** Whether Stripe topup is enabled */
  enable_stripe_topup: boolean
  /** Available payment methods */
  pay_methods: PaymentMethod[]
  /** Minimum topup amount for online topup */
  min_topup: number
  /** Minimum topup amount for Stripe */
  stripe_min_topup: number
  /** Preset amount options */
  amount_options: number[]
  /** Discount rates by amount */
  discount: Record<number, number>
  /** Optional topup link for purchasing codes */
  topup_link?: string
  /** Whether Creem topup is enabled */
  enable_creem_topup?: boolean
  /** Available Creem products */
  creem_products?: CreemProduct[]
  /** Whether Waffo topup is enabled */
  enable_waffo_topup?: boolean
  /** Available Waffo payment methods */
  waffo_pay_methods?: WaffoPayMethod[]
  /** Minimum topup amount for Waffo */
  waffo_min_topup?: number
  /** Whether Waffo Pancake topup is enabled */
  enable_waffo_pancake_topup?: boolean
  /** Minimum topup amount for Waffo Pancake */
  waffo_pancake_min_topup?: number
  /** Whether redemption code usage is enabled */
  enable_redemption?: boolean
  /** Whether compliance confirmation has been completed */
  payment_compliance_confirmed?: boolean
  /** Current compliance terms version */
  payment_compliance_terms_version?: string
}

/**
 * Preset amount option with optional discount
 */
export interface PresetAmount {
  /** Preset amount value */
  value: number
  /** Optional discount rate (0-1) */
  discount?: number
}

/**
 * Redemption code request
 */
export interface RedemptionRequest {
  /** Redemption code key */
  key: string
}

/**
 * Payment request parameters
 */
export interface PaymentRequest {
  /** Topup amount */
  amount: number
  /** Payment method identifier */
  payment_method: string
}

/**
 * Waffo payment request parameters
 */
export interface WaffoPaymentRequest {
  /** Topup amount */
  amount: number
  /** Optional server-side Waffo payment method index */
  pay_method_index?: number
}

/**
 * Waffo Pancake payment request parameters
 */
export interface WaffoPancakePaymentRequest {
  /** Topup amount */
  amount: number
}

/**
 * Amount calculation request
 */
export interface AmountRequest {
  /** Topup amount to calculate */
  amount: number
}

/**
 * Affiliate quota transfer request
 */
export interface AffiliateTransferRequest {
  /** Quota amount to transfer */
  quota: number
}

/**
 * User wallet data
 */
export interface UserWalletData {
  /** User ID */
  id: number
  /** Username */
  username: string
  /** Current quota balance */
  quota: number
  /** Balance from non-paid rewards */
  bonus_quota?: number
  /** Balance from paid top-ups and paid codes */
  paid_quota?: number
  /** Total used quota */
  used_quota: number
  /** Quota consumed from wallet balance */
  wallet_used_quota?: number
  /** Quota consumed from subscriptions */
  subscription_used_quota?: number
  /** Total request count */
  request_count: number
  /** Requests billed to wallet balance */
  wallet_request_count?: number
  /** Requests billed to subscriptions */
  subscription_request_count?: number
  /** Affiliate quota (pending rewards) */
  aff_quota: number
  /** Frozen affiliate quota awaiting unlock conditions */
  aff_frozen_quota?: number
  /** Total affiliate quota earned (historical) */
  aff_history_quota: number
  /** Total affiliate quota reversed */
  aff_reversed_quota: number
  /** Number of successful affiliate invites */
  aff_count: number
  /** Minimum cumulative paid recharge quota to unlock signup reward */
  affiliate_signup_min_recharge_quota?: number
  /** Freeze duration in hours for signup reward */
  affiliate_signup_freeze_hours?: number
  /** Current top-up rebate rate in basis points */
  affiliate_topup_rebate_rate: number
  /** Current paid redemption-code rebate rate in basis points */
  affiliate_redemption_rebate_rate: number
  /** User group */
  group: string
}

/**
 * Topup record status
 */
export type TopupStatus =
  | 'success'
  | 'pending'
  | 'expired'
  | 'failed'
  | 'refunded'

/**
 * User billing history record. Direct top-ups and redeemed codes share this
 * response shape so the wallet can display one chronological history.
 */
export type BillingRecordType = 'topup' | 'redemption' | 'manual_credit'

export interface BillingHistoryFilters {
  page: number
  pageSize: number
  keyword: string
  recordType?: BillingRecordType
  userId?: number
  startTime?: Date
  endTime?: Date
}

export interface BillingRecord {
  id: number
  record_type: BillingRecordType
  username?: string
  reason?: string
  paid_quota?: number
  bonus_quota?: number
  user_id: number
  amount: number
  money: number
  trade_no: string
  payment_method: string
  payment_provider?: string
  create_time: number
  complete_time?: number
  status: TopupStatus | 'used' | 'reversed'
  reverse_reason?: string
  reversed_at?: number
  source?: 'topup' | 'subscription'
  credit_quota?: number
  credited_quota?: number
  refunded_at?: number
  refund_reason?: string
  redemption_id?: number
  redemption_name?: string
  redemption_key?: string
  redemption_type?: 'paid' | 'reward'
  redemption_quota?: number
  redemption_paid_quota?: number
  redemption_bonus_quota?: number
  redeemed_time?: number
}

/**
 * Topup billing record
 */
export interface TopupRecord {
  /** Record ID */
  id: number
  /** User ID */
  user_id: number
  /** Price units at checkout, including fractional purchases. */
  amount: number
  /** Exact credit on orders created with a quota snapshot. */
  credit_quota?: number
  /** Payment amount (actual money paid) */
  money: number
  /** Trade/order number */
  trade_no: string
  /** Payment method type */
  payment_method: string
  /** Creation timestamp */
  create_time: number
  /** Completion timestamp */
  complete_time?: number
  /** Payment status */
  status: TopupStatus
  source?: 'topup' | 'subscription'
  credited_quota?: number
  refunded_at?: number
  refund_reason?: string
}

/**
 * Billing history response
 */
export interface BillingHistoryResponse {
  items: BillingRecord[]
  total: number
}

export type AffiliateRebateSource =
  | 'signup'
  | 'topup'
  | 'redemption'
  | 'manual_credit'

export interface AffiliateRebate {
  id: number
  inviter_id: number
  invitee_id: number
  inviter_username?: string
  invitee_username?: string
  source_type: AffiliateRebateSource
  source_id: string
  source_key: string
  base_quota: number
  rate: number
  rebate_quota: number
  reversed_quota: number
  transferred_quota: number
  debt_offset_quota: number
  min_recharge_quota?: number
  unlock_at?: number
  invitee_recharge_quota?: number
  status: 'frozen' | 'settled' | 'reversed'
  created_at: number
  settled_at: number
  reversed_at: number
  reverse_reason?: string
}

export interface AffiliateRebatesResponse {
  items: AffiliateRebate[]
  total: number
}

export interface AffiliateInvitee {
  id: number
  username: string
  email: string
  created_at: number
  rebate_quota: number
  frozen_quota?: number
  reversed_quota: number
  recharge_quota?: number
  min_recharge_quota?: number
  unlock_at?: number
}

export interface AffiliateInviteesResponse {
  items: AffiliateInvitee[]
  total: number
}

export interface AffiliateRebateReverseRequest {
  rebate_id: number
  reason?: string
}

/**
 * Complete order request (admin only)
 */
export interface CompleteOrderRequest {
  trade_no: string
}

export interface TopupRefundRequest {
  trade_no: string
  reason?: string
}

export interface TopupRefundResponse {
  trade_no: string
  status: string
  already_refunded: boolean
}
