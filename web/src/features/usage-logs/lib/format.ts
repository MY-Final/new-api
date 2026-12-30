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
import type { StatusBadgeProps } from '@/components/status-badge'
import {
  BILLING_PRICING_VARS,
  normalizeTierLabel,
  parseTiersFromExpr,
  splitBillingExprAndRequestRules,
  type ParsedTier,
} from '@/features/pricing/lib/billing-expr'
import {
  getCachePriceLabels,
  getTierCachePricingMode,
} from '@/features/pricing/lib/cache-pricing'
import { formatNumber, formatQuotaPrecise, formatUseTime } from '@/lib/format'
import { translateServerText } from '@/lib/server-error-message'

import type { UsageLog } from '../data/schema'
import type { LogOtherData, RelayTiming, UsageSource } from '../types'
import { buildQuotaAuditOperation } from './quota-audit-operation'

export { normalizeTierLabel }

export function measuredTime(value?: number): number | undefined {
  return value != null && Number.isFinite(value) && value >= 0
    ? value
    : undefined
}

export function formatStageTime(ms: number, locale: string | undefined) {
  if (ms >= 60000) return formatUseTime(ms / 1000)
  if (ms >= 1000) return `${formatNumber(ms / 1000, locale)}s`
  if (ms > 0 && ms < 1) return '<1ms'
  return `${formatNumber(Math.round(ms), locale)}ms`
}

export function getLogTiming(other: LogOtherData | null | undefined) {
  const admin = other?.admin_info?.timing
  const timing = other?.timing
  const publicStages =
    timing?.offsets_from === 'request_entry' ? timing : undefined
  let stages = publicStages
  if (admin?.offsets_from === 'request_entry') {
    stages =
      publicStages && publicStages.attempt === admin.attempt
        ? { ...publicStages, ...admin }
        : admin
  }
  const bodyDone = measuredTime(stages?.request_body_completed_ms)
  // Only legacy logs need the read duration as an approximation. All raw
  // offsets stay on the entry clock for differences between stages.
  const boundary = bodyDone ?? measuredTime(stages?.request_body_ms) ?? 0
  const afterUpload = (offset?: number): number | undefined => {
    const ms = measuredTime(offset)
    return ms != null && ms >= boundary ? ms - boundary : undefined
  }
  const received = measuredTime(stages?.first_output_received_ms)
  // Older entry-relative logs measured write minus read duration. They lack
  // the instant the body was ready, so that number cannot recover receipt TTFT.
  const legacy = stages?.request_body_completed_ms == null
  const upstreamSSE = measuredTime(other?.upstream_sse_ms)
  let ttft = upstreamSSE
  if (ttft == null && !(legacy && stages?.request_body_ms != null)) {
    ttft = measuredTime(other?.ttft_ms)
  }
  if (
    ttft == null &&
    bodyDone != null &&
    received != null &&
    received >= bodyDone
  ) {
    ttft = received - bodyDone
  }
  // Gateway handling time starts once the client upload has finished. Raw
  // entry-relative milestones are adjusted here so historical logs are fixed
  // too; new logs already store total_time_ms on the upload-excluding clock.
  const entryCompleted =
    measuredTime(stages?.response_completed_ms) ??
    measuredTime(stages?.elapsed_at_log_ms)
  const total =
    entryCompleted == null
      ? measuredTime(other?.total_time_ms)
      : afterUpload(entryCompleted)
  return {
    stages,
    total,
    beforeRelay: afterUpload(stages?.relay_start_ms ?? other?.relay_start_ms),
    firstResponse: afterUpload(
      stages?.first_response_ms ?? other?.first_response_ms
    ),
    firstOutput: afterUpload(
      stages?.first_output_written_ms ?? other?.first_output_ms
    ),
    upstreamSSE,
    ttft,
    legacyFrt:
      legacy && !other?.ws && (stages?.attempt ?? 1) === 1
        ? measuredTime(other?.frt)
        : undefined,
  }
}

export function logDurationSeconds(
  seconds: number,
  other: LogOtherData | null
): number {
  const total = getLogTiming(other).total
  return total == null ? seconds : total / 1000
}

export function formatTimingBreakdown(
  timing: RelayTiming | undefined,
  locale: string | undefined,
  t: (key: string) => string
) {
  if (timing?.attempt == null || timing.attempt < 1) return []
  const upload = measuredTime(timing.request_body_ms)
  const relay = measuredTime(timing.relay_start_ms)
  const bodyDone = measuredTime(timing.request_body_completed_ms)
  // Legacy logs lack the body completion instant; their upload duration is
  // the closest available boundary. Upload itself is not a stage of the total.
  const boundary = bodyDone ?? upload
  // Some URL-routed requests read the body after entering the relay.
  if (boundary == null || relay == null) return []

  const start = measuredTime(timing.upstream_request_ms)
  if (
    timing.attempt !== 1 ||
    start == null ||
    start < relay ||
    start < boundary
  ) {
    return []
  }

  const stages = [
    { label: t('Gateway'), value: formatStageTime(start - boundary, locale) },
  ]
  const received =
    measuredTime(timing.first_output_received_ms) ??
    measuredTime(timing.first_response_ms)
  if (received != null && received >= start) {
    stages.push({
      label: t('Upstream'),
      value: formatStageTime(received - start, locale),
    })
  }
  return stages
}

export function logChargeQuota(
  quota: number,
  other: LogOtherData | null
): number {
  if (other?.billing_source === 'subscription') {
    return other.subscription_consumed ?? quota
  }
  return quota
}

export function estimatedCacheReadSavingsUSD(
  other: LogOtherData,
  tier: TieredBillingSummary | null,
  groupRatio: number | undefined,
  quotaPerUnit: number
): number | null {
  const tokens = other.cache_tokens
  if (
    !tokens ||
    !Number.isSafeInteger(tokens) ||
    tokens < 0 ||
    !groupRatio ||
    groupRatio < 0
  ) {
    return null
  }
  if (
    other.usage_sources &&
    (!other.usage_sources.final ||
      other.usage_sources.cache_tokens !== 'upstream')
  ) {
    return null
  }
  if (
    other.billing_unit === 'request' ||
    other.fixed_price != null ||
    other.image ||
    other.image_cache_tokens ||
    other.audio ||
    other.usage_facts ||
    other.empty_failure
  ) {
    return null
  }
  if (other.request_rules?.some((rule) => rule.matched)) return null

  let difference: number
  if (other.billing_mode === 'tiered_expr') {
    const input = tier?.priceEntries.find(
      (entry) => entry.field === 'inputPrice'
    )?.price
    const cache = tier?.priceEntries.find(
      (entry) => entry.field === 'cacheReadPrice'
    )?.price
    if (input == null || cache == null) return null
    difference = (input - cache) / 1_000_000
  } else {
    if (
      other.billing_mode ||
      (other.model_price ?? -1) >= 0 ||
      !other.model_ratio ||
      other.model_ratio < 0
    ) {
      return null
    }
    if (
      other.cache_ratio == null ||
      other.cache_ratio < 0 ||
      quotaPerUnit <= 0
    ) {
      return null
    }
    difference = (other.model_ratio * (1 - other.cache_ratio)) / quotaPerUnit
  }
  const savings = tokens * difference * groupRatio
  return Number.isFinite(savings) && savings > 0 ? savings : null
}

export function formatUsageTokenCount(
  count: number,
  source: UsageSource | undefined,
  t: (key: string) => string
): string {
  if (source === 'unavailable') return t('Not reported')
  const formatted = formatNumber(count)
  return source === 'estimated' ? `≈ ${formatted}` : formatted
}

const PARAM_OVERRIDE_ACTION_MAP: Record<string, string> = {
  set: 'Set',
  delete: 'Delete',
  copy: 'Copy',
  move: 'Move',
  append: 'Append',
  prepend: 'Prepend',
  trim_prefix: 'Trim Prefix',
  trim_suffix: 'Trim Suffix',
  ensure_prefix: 'Ensure Prefix',
  ensure_suffix: 'Ensure Suffix',
  trim_space: 'Trim Space',
  to_lower: 'To Lower',
  to_upper: 'To Upper',
  replace: 'Replace',
  regex_replace: 'Regex Replace',
  set_header: 'Set Header',
  delete_header: 'Delete Header',
  copy_header: 'Copy Header',
  move_header: 'Move Header',
  pass_headers: 'Pass Headers',
  sync_fields: 'Sync Fields',
  return_error: 'Return Error',
}

/**
 * Get localized label for a param override action
 */
export function getParamOverrideActionLabel(
  action: string,
  t: (key: string) => string
): string {
  const key = PARAM_OVERRIDE_ACTION_MAP[action.toLowerCase()]
  return key ? t(key) : action
}

/**
 * Parse a param override audit line into action and content
 */
export function parseAuditLine(
  line: string
): { action: string; content: string } | null {
  if (typeof line !== 'string') return null
  const firstSpace = line.indexOf(' ')
  if (firstSpace <= 0) return { action: line, content: line }
  return {
    action: line.slice(0, firstSpace),
    content: line.slice(firstSpace + 1),
  }
}

/**
 * Check if the log is a violation fee log
 */
export function isViolationFeeLog(other: LogOtherData | null): boolean {
  if (!other) return false
  return (
    other.violation_fee === true ||
    Boolean(other.violation_fee_code) ||
    Boolean(other.violation_fee_marker)
  )
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function hasLegacySearchSurcharge(
  enabled: boolean | undefined,
  count: number | undefined,
  price: number | undefined
): boolean {
  return (
    enabled === true &&
    isPositiveFiniteNumber(count) &&
    isPositiveFiniteNumber(price)
  )
}

/**
 * Check whether a consume log includes an actual tool-call surcharge.
 * Structured surcharge items cover current logs, while the legacy fields keep
 * historical Web Search, File Search, and Image Generation logs visible.
 */
export function hasToolSurcharge(other: LogOtherData | null): boolean {
  if (!other) return false

  const hasStructuredSurcharge =
    Array.isArray(other.tool_surcharges) &&
    other.tool_surcharges.some(
      (item) =>
        typeof item?.name === 'string' &&
        item.name.trim() !== '' &&
        isPositiveFiniteNumber(item.count) &&
        isPositiveFiniteNumber(item.price)
    )
  if (hasStructuredSurcharge) return true

  if (
    hasLegacySearchSurcharge(
      other.web_search,
      other.web_search_call_count,
      other.web_search_price
    )
  ) {
    return true
  }

  if (
    hasLegacySearchSurcharge(
      other.file_search,
      other.file_search_call_count,
      other.file_search_price
    )
  ) {
    return true
  }

  return (
    other.image_generation_call === true &&
    isPositiveFiniteNumber(other.image_generation_call_price)
  )
}

/**
 * Parse the 'other' field from JSON string to object
 */
export function parseLogOther(other: string): LogOtherData | null {
  if (!other) return null
  try {
    return JSON.parse(other) as LogOtherData
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('Failed to parse log other field:', error)
    return null
  }
}

export function getReasoningEffortVariant(
  effort: string | undefined
): StatusBadgeProps['variant'] {
  switch (effort?.trim().toLowerCase()) {
    case 'max':
    case 'xhigh':
    case 'high':
      return 'orange'
    case 'medium':
      return 'yellow'
    case 'low':
    case 'minimal':
      return 'green'
    case 'none':
    default:
      return 'grey'
  }
}

/**
 * Get time color based on duration (in seconds)
 */
export function getTimeColor(
  seconds: number
): 'success' | 'warning' | 'danger' {
  if (seconds <= 20) return 'success'
  if (seconds <= 60) return 'warning'
  return 'danger'
}

/**
 * Get first-response-token color based on latency (in seconds)
 */
export function getFirstResponseTimeColor(
  seconds: number
): 'success' | 'warning' | 'danger' {
  if (seconds <= 10) return 'success'
  if (seconds <= 20) return 'warning'
  return 'danger'
}

/**
 * Get throughput color based on generated tokens per second
 */
export function getThroughputColor(
  tokensPerSecond: number
): 'success' | 'warning' | 'danger' {
  if (tokensPerSecond >= 20) return 'success'
  if (tokensPerSecond >= 10) return 'warning'
  return 'danger'
}

/**
 * Get response color using throughput only when enough output tokens exist.
 */
export function getResponseTimeColor(
  seconds: number,
  completionTokens: number
): 'success' | 'warning' | 'danger' {
  if (completionTokens < 100 || seconds <= 0) return getTimeColor(seconds)
  return getThroughputColor(completionTokens / seconds)
}

/**
 * Format model name with mapping indicator
 */
export function formatModelName(log: UsageLog): {
  name: string
  isMapped: boolean
  actualModel?: string
  responseModel?: LogOtherData['response_model']
} {
  const other = parseLogOther(log.other)
  const isMapped = !!(
    other?.is_model_mapped &&
    other?.upstream_model_name &&
    other.upstream_model_name !== ''
  )

  return {
    name: log.model_name,
    isMapped,
    actualModel: isMapped ? other.upstream_model_name : undefined,
    responseModel: other?.response_model,
  }
}

/**
 * Decode a base64-encoded billing expression. Safely returns an empty string
 * when the input is missing or malformed (e.g. legacy logs without expr_b64).
 */
export function decodeBillingExprB64(exprB64: string | undefined): string {
  if (!exprB64) return ''
  try {
    const binaryString =
      typeof window !== 'undefined'
        ? window.atob(exprB64)
        : Buffer.from(exprB64, 'base64').toString('binary')
    const bytes = new Uint8Array(binaryString.length)

    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i)
    }

    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder().decode(bytes)
    }

    return decodeURIComponent(
      Array.prototype.map
        .call(bytes, (byte: number) => `%${byte.toString(16).padStart(2, '0')}`)
        .join('')
    )
  } catch {
    return ''
  }
}

/**
 * Resolve which parsed tier corresponds to the matched_tier label in a log
 * entry. Missing or unknown labels do not fall back to another tier because
 * that would display guessed unit prices.
 */
export function resolveMatchedTier(
  tiers: ParsedTier[],
  matchedLabel: string | undefined
): ParsedTier | null {
  if (tiers.length === 0) return null
  if (!matchedLabel) return null
  const found = tiers.find((tier) => {
    const l1 = normalizeTierLabel(tier.label)
    const l2 = normalizeTierLabel(matchedLabel)
    return l1 === l2 && l1 !== ''
  })
  return found || null
}

/**
 * Tiered pricing summary derived from an `other` log payload using the
 * billing-expression library. Returns null when the entry is not a tiered
 * billing log or the expression failed to parse.
 */
export interface TieredBillingSummary {
  tiers: ParsedTier[]
  tier: ParsedTier
  priceEntries: Array<{
    field: string
    shortLabel: string
    price: number
    unit?: 'request' | 'image'
  }>
}

/**
 * Whether the request payload reports any cache-related token usage. Used to
 * suppress cache pricing rows from the tiered breakdown when the request did
 * not exercise the cache path.
 */
export function hasAnyCacheTokens(
  other: LogOtherData | null | undefined
): boolean {
  if (!other) return false
  return (
    (other.cache_tokens || 0) > 0 ||
    (other.image_cache_tokens || 0) > 0 ||
    (other.cache_creation_tokens || 0) > 0 ||
    (other.cache_creation_tokens_5m || 0) > 0 ||
    (other.cache_creation_tokens_1h || 0) > 0 ||
    (other.cache_creation_tokens_12h || 0) > 0
  )
}

/**
 * Split a log's input tokens into the partition used by the log views.
 *
 * OpenAI-compatible usage reports prompt_tokens as the total input including
 * cached tokens, while Anthropic reports input_tokens excluding cache reads and
 * writes. `input_tokens_total` (written by the backend) normalizes the total, so
 * it is only derived here for older logs. `missed` is the input not served from
 * the prompt cache, i.e. total minus cache reads.
 */
export function getInputTokenBreakdown(
  promptTokens: number,
  other: LogOtherData | null | undefined
): { missed: number; cacheRead: number; cacheWrite: number } {
  const cacheRead = other?.cache_tokens || 0
  const cacheWrite5m = other?.cache_creation_tokens_5m || 0
  const cacheWrite1h = other?.cache_creation_tokens_1h || 0
  const cacheWrite =
    cacheWrite5m + cacheWrite1h > 0
      ? cacheWrite5m + cacheWrite1h
      : other?.cache_creation_tokens || 0

  let total = other?.input_tokens_total || 0
  if (total <= 0) {
    const isClaude =
      other?.usage_semantic === 'anthropic' || other?.claude === true
    total = isClaude ? promptTokens + cacheRead + cacheWrite : promptTokens
  }

  const missed = Math.max(total - cacheRead, 0)
  return { missed, cacheRead, cacheWrite }
}

export function getTieredBillingSummary(
  other: LogOtherData | null,
  modelName?: string
): TieredBillingSummary | null {
  if (!other || other.billing_mode !== 'tiered_expr') return null
  const exprStr = decodeBillingExprB64(other.expr_b64)
  if (!exprStr) return null
  const tiers = parseTiersFromExpr(
    splitBillingExprAndRequestRules(exprStr).billingExpr
  )
  const tier = resolveMatchedTier(tiers, other.matched_tier)
  if (
    other.billing_unit === 'request' &&
    typeof other.fixed_price === 'number' &&
    Number.isFinite(other.fixed_price) &&
    other.fixed_price >= 0
  ) {
    const fixedPrice = other.fixed_price
    const actualTier = tiers.find(
      (entry) =>
        normalizeTierLabel(entry.label) ===
          normalizeTierLabel(other.matched_tier) &&
        entry.billingUnit === 'request' &&
        entry.fixedPrice === fixedPrice
    ) ?? {
      label: other.matched_tier || '',
      conditions: [],
      billingUnit: 'request' as const,
      fixedPrice,
    }
    return {
      tiers,
      tier: actualTier,
      priceEntries: [
        {
          field: 'fixedPrice',
          shortLabel:
            other.image_count !== undefined ? 'Per image' : 'Per-call',
          price: fixedPrice,
          unit: other.image_count !== undefined ? 'image' : 'request',
        },
      ],
    }
  }
  if (!tier) return null
  if (tier.billingUnit === 'request' && typeof tier.fixedPrice === 'number') {
    return {
      tiers,
      tier,
      priceEntries: [
        {
          field: 'fixedPrice',
          shortLabel: tier.imageCount ? 'Per image' : 'Per-call',
          price: tier.fixedPrice,
          unit: tier.imageCount ? 'image' : 'request',
        },
      ],
    }
  }

  const cacheTokensPresent = hasAnyCacheTokens(other)
  const cacheMode = getTierCachePricingMode(tiers, modelName)

  const priceEntries: TieredBillingSummary['priceEntries'] = []
  for (const v of BILLING_PRICING_VARS) {
    if (!v.field) continue
    if (v.group === 'cache' && !cacheTokensPresent) continue
    const raw = tier[v.field as keyof ParsedTier]
    const price = Number(raw)
    if (Number.isFinite(price) && price >= 0) {
      priceEntries.push({
        field: v.field,
        shortLabel: getCachePriceLabels(v, cacheMode).shortLabel,
        price,
      })
    }
  }
  return { tiers, tier, priceEntries }
}

/**
 * Calculate duration and return formatted result with color variant
 * @param submitTime - Submit timestamp
 * @param finishTime - Finish timestamp
 * @param unit - Unit of the timestamps ('seconds' or 'milliseconds')
 */
export function formatDuration(
  submitTime?: number,
  finishTime?: number,
  unit: 'seconds' | 'milliseconds' = 'milliseconds'
): { durationSec: number; variant: StatusBadgeProps['variant'] } | null {
  if (!submitTime || !finishTime) return null

  const durationSec =
    unit === 'milliseconds'
      ? (finishTime - submitTime) / 1000
      : finishTime - submitTime

  return { durationSec, variant: durationSec > 60 ? 'red' : 'green' }
}

/**
 * Maps a language-independent audit/login operation `action` to an i18n
 * template string (the template itself is the i18n key, with {{placeholders}}).
 *
 * The backend stores only `action` + structured `params` in `other.op`; the UI
 * renders localized content at display time so audit/login logs are fully
 * translatable instead of being frozen to whatever language was written to DB.
 */
const AUDIT_TEMPLATES: Record<string, string> = {
  'token.create': 'API token creation',
  'token.update': 'API token configuration update',
  'token.status_update': 'API token status update',
  'token.delete': 'API token deletion',
  'token.delete_batch': 'API token batch deletion',
  'token.key_view': 'API token key access',
  'token.key_view_batch': 'API token batch key access',
  'access_token.generate': 'Created an access token',
  'access_token.revoke': 'Revoked an access token',
  'access_token.rename': 'Renamed an access token',
  'access_token.update': 'Changed access token permissions',
  'user.2fa_setup': 'Started two-factor authentication setup',
  'user.2fa_enable': 'Enabled two-factor authentication',
  'user.2fa_disable_self': 'Disabled two-factor authentication',
  'user.2fa_backup_codes': 'Regenerated two-factor backup codes',
  'user.security_verify': 'Completed security verification',
  'user.password_change': 'Account password change',
  'user.binding_start': 'Account binding request',
  'user.binding_bind': 'Account binding',
  'user.binding_unbind': 'Account unlinking',
  'user.email_binding_resend': 'Email confirmation code resend',

  login: 'Logged in successfully via {{method}}',
  // User management
  'user.create': 'Created user {{username}} (role {{role}})',
  'user.update': 'Updated user {{username}} (ID: {{id}})',
  'user.delete': 'Deleted user {{username}} (ID: {{id}})',
  'user.account_delete': 'Account deletion',
  'user.manage': 'Performed {{action}} on user {{username}} (ID: {{id}})',
  'user.quota_add': 'Increased user quota by {{quota}}',
  'user.quota_subtract': 'Decreased user quota by {{quota}}',
  'user.quota_override': 'Overrode user quota from {{from}} to {{to}}',
  'user.topup_redeem': 'Redeemed a redemption code for {{quota}}',
  'user.binding_clear': 'Cleared {{bindingType}} binding for user {{username}}',
  'user.2fa_disable': 'Force-disabled two-factor authentication for the user',
  'user.passkey_register': 'Registered a passkey',
  'user.passkey_delete': 'Deleted a passkey',
  'user.topup_complete': 'Completed top-up order for the user',
  'user.reset_passkey': 'Reset the user passkey',
  'user.oauth_unbind': 'Removed an OAuth binding for the user',
  // System settings
  'option.update': 'Updated system setting {{key}}',
  'option.passkey_domains':
    'Updated Passkey domains: removed {{domains}}; affected {{known}}; unknown {{unknown}}',
  'option.passkey_domains_confirmed':
    'Confirmed removal of Passkey domains: {{domains}}; affected {{known}}; unknown {{unknown}}',
  'option.passkey_domains_blocked':
    'Passkey domain change blocked: {{domains}}; affected {{known}}; unknown {{unknown}}',
  'option.passkey_domains_failed': 'Passkey domain update failed',
  'option.payment_compliance': 'Confirmed payment compliance',
  'option.reset_ratio': 'Reset model ratios',
  'option.clear_affinity_cache': 'Cleared channel affinity cache',
  // Custom OAuth
  'custom_oauth.create': 'Created a custom OAuth provider',
  'custom_oauth.update': 'Updated a custom OAuth provider',
  'custom_oauth.delete': 'Deleted a custom OAuth provider',
  // Performance / cache
  'performance.clear_disk_cache': 'Cleared disk cache',
  'performance.gc': 'Triggered garbage collection',
  'performance.clear_logs': 'Cleared log files',
  // Channel
  'channel.create': 'Created channel {{name}} (type {{type}}, count {{count}})',
  'channel.update': 'Updated channel {{name}} (ID: {{id}})',
  'channel.status_update': 'Updated channel status (ID: {{id}})',
  'channel.status_update_batch':
    'Batch updated channel status ({{count}}/{{total}} changed)',
  'channel.delete': 'Deleted channel {{name}} (ID: {{id}})',
  'channel.delete_batch': 'Batch deleted {{count}} channels',
  'channel.delete_disabled': 'Deleted all disabled channels ({{count}})',
  'channel.key_view': 'Viewed channel key {{name}} (ID: {{id}})',
  'channel.tag_disable': 'Disabled channels with tag {{tag}}',
  'channel.tag_enable': 'Enabled channels with tag {{tag}}',
  'channel.tag_edit': 'Edited channels with tag {{tag}}',
  'channel.tag_batch_set': 'Batch set tag for {{count}} channels',
  'channel.copy':
    'Copied channel (source ID: {{sourceId}}) to {{name}} (new ID: {{id}})',
  'channel.multi_key_manage':
    'Multi-key management {{action}} on channel (ID: {{id}})',
  'channel.upstream_apply':
    'Applied upstream model changes to channel (ID: {{id}})',
  'channel.upstream_apply_all':
    'Applied upstream model changes to {{count}} channels',
  // Redemption codes
  'redemption.create':
    'Created {{count}} redemption codes named {{name}} ({{quota}} each)',
  'redemption.update': 'Updated a redemption code',
  'redemption.delete': 'Deleted a redemption code',
  'redemption.delete_invalid': 'Deleted invalid redemption codes',
  // Prefill groups
  'prefill_group.create': 'Created a prefill group',
  'prefill_group.update': 'Updated a prefill group',
  'prefill_group.delete': 'Deleted a prefill group',
  // Vendors
  'vendor.create': 'Created a vendor',
  'vendor.update': 'Updated a vendor',
  'vendor.delete': 'Deleted a vendor',
  // Model metadata
  'model.create': 'Created a model',
  'model.update': 'Updated a model',
  'model.delete': 'Deleted a model',
  'model.sync_upstream': 'Synced upstream models',
  // Deployments
  'deployment.create': 'Created a deployment',
  'deployment.update': 'Updated a deployment',
  'deployment.delete': 'Deleted a deployment',
  // Subscriptions
  'subscription.plan_create': 'Created a subscription plan',
  'subscription.plan_update': 'Updated a subscription plan',
  'subscription.bind': 'Bound a subscription',
  'subscription.user_quota_reset':
    'Administrator reset the quota of subscription plan {{plan_title}} (ID: {{plan_id}})',
  // Logs
  'log.clear': 'Cleared historical logs',
  'log.cleanup_start': 'Log cleanup task started.',
  // Generic middleware fallback
  generic: '{{method}} {{route}}',
}

/**
 * Render a log's `other.content_parts`, which the backend stores as English
 * source keys plus params so the text follows the viewer's language. Returns
 * null for logs written before structured content, letting callers fall back
 * to the raw `content` field.
 */
export function renderLogContent(
  other: LogOtherData | null | undefined,
  t: (key: string, opts?: Record<string, unknown>) => string
): string | null {
  const parts = other?.content_parts
  if (!Array.isArray(parts) || parts.length === 0) return null
  return parts.map((part) => t(part.key, part.params)).join(', ')
}

/**
 * The token name to show for a log. A log written without a token, such as a
 * channel test, carries a name the gateway stored as an English source key.
 */
export function logTokenName(
  log: Pick<UsageLog, 'token_id' | 'token_name'>,
  t: (key: string, opts?: Record<string, unknown>) => string
): string {
  return log.token_id === 0
    ? translateServerText(t, log.token_name)
    : log.token_name
}

/**
 * Render the localized content of an operation log from its structured
 * `other.op` descriptor. Returns null when the log has no recognized action,
 * letting callers fall back to the raw `content` field.
 */
export function renderAuditContent(
  other: LogOtherData | null | undefined,
  t: (key: string, opts?: Record<string, unknown>) => string
): string | null {
  const op = other?.op
  if (!op?.action) return null
  if (
    op.action === 'finance.manual_credit' ||
    op.action === 'finance.manual_credit_reverse' ||
    op.action === 'finance.penalty' ||
    op.action === 'finance.penalty_reverse'
  ) {
    let content: string
    if (op.action === 'finance.manual_credit_reverse') {
      content = t('Reversed manual credit MC-{{id}} ({{amount}})', {
        id: op.params?.reversal_of_id,
        amount: formatQuotaPrecise(Number(op.params?.quota ?? 0)),
      })
    } else if (op.action === 'finance.manual_credit') {
      content = t(
        'Manually credited wallet: paid {{paid}}, promotional {{bonus}}',
        {
          paid: formatQuotaPrecise(Number(op.params?.paid_delta ?? 0)),
          bonus: formatQuotaPrecise(Number(op.params?.bonus_delta ?? 0)),
        }
      )
    } else {
      content = t(
        op.action === 'finance.penalty'
          ? 'Wallet penalty: {{quota}}'
          : 'Wallet penalty reversed: {{quota}}',
        { quota: formatQuotaPrecise(Number(op.params?.quota ?? 0)) }
      )
    }
    const reason =
      typeof op.params?.reason === 'string' ? op.params.reason.trim() : ''
    return reason ? `${content} · ${t('Reason')}: ${reason}` : content
  }
  if (
    op.action === 'redemption.delete_batch' ||
    (op.action === 'redemption.delete' &&
      other?.audit_info?.route === '/api/redemption/batch')
  ) {
    if (other?.audit_info?.success === false) {
      return t('Failed to batch delete redemption codes')
    }
    const count = op.params?.count
    if (
      typeof count === 'number' &&
      Number.isSafeInteger(count) &&
      count >= 0
    ) {
      return t('Batch deleted {{count}} redemption codes', { count })
    }
    return t('Batch deleted redemption codes (count not recorded)')
  }
  const template = AUDIT_TEMPLATES[op.action]
  if (!template) return null
  const quotaOperation = buildQuotaAuditOperation(
    op.action,
    op.params ?? {},
    other?.audit_info?.success !== false,
    t
  )
  if (quotaOperation) {
    return `${quotaOperation.summary} · ${quotaOperation.description}`
  }
  const params = { ...op.params }
  return t(template, params)
}
