import { describe, expect, it } from 'vitest'

import type { LogOtherData } from '../../types'
import {
  estimatedCacheReadSavingsUSD,
  getTieredBillingSummary,
  logChargeQuota,
} from '../format'

describe('Request billing details', () => {
  it('keeps explicit zero subscription deductions separate from wallet charges', () => {
    expect(
      logChargeQuota(180, {
        billing_source: 'subscription',
        subscription_consumed: 0,
      })
    ).toBe(0)
    expect(
      logChargeQuota(180, {
        billing_source: 'subscription',
        subscription_consumed: 72,
      })
    ).toBe(72)
    expect(logChargeQuota(180, { billing_source: 'subscription' })).toBe(180)
    expect(
      logChargeQuota(180, {
        billing_source: 'wallet',
        subscription_consumed: 72,
      })
    ).toBe(180)
    expect(logChargeQuota(180, null)).toBe(180)
  })

  it('uses the recorded input and cache ratios, currency unit and effective group ratio', () => {
    const other = {
      cache_tokens: 50_000,
      model_ratio: 4,
      cache_ratio: 0.25,
      model_price: -1,
    }
    expect(estimatedCacheReadSavingsUSD(other, null, 0.5, 250_000)).toBeCloseTo(
      0.3
    )
    expect(
      estimatedCacheReadSavingsUSD(
        { ...other, cache_ratio: 0 },
        null,
        1,
        500_000
      )
    ).toBeCloseTo(0.4)
  })

  it('uses the exact matched token tier when legacy ratios differ', () => {
    const other: LogOtherData = {
      cache_tokens: 100_000,
      model_ratio: 999,
      billing_mode: 'tiered_expr',
      matched_tier: 'short',
      expr_b64: btoa(
        'len <= 32000 ? tier("short", p * 3 + cr * 0.3) : tier("long", p * 5 + cr * 0.5)'
      ),
    }
    const summary = getTieredBillingSummary(other)
    expect(
      estimatedCacheReadSavingsUSD(other, summary, 2, 500_000)
    ).toBeCloseTo(0.54)
    expect(estimatedCacheReadSavingsUSD(other, null, 2, 500_000)).toBeNull()
  })

  it('omits savings for non-token prices, unavailable counts, and uncertain adjustments', () => {
    const cases: LogOtherData[] = [
      { model_price: 0.1 },
      { billing_unit: 'request' },
      { cache_ratio: 1 },
      { cache_ratio: -1 },
      { cache_tokens: 0 },
      { cache_tokens: Infinity },
      { model_ratio: undefined },
      { image_cache_tokens: 20 },
      {
        usage_sources: {
          final: false,
          cache_tokens: 'unavailable',
          input_tokens: 'estimated',
          output_tokens: 'unavailable',
          reasoning_tokens: 'unavailable',
        },
      },
      { request_rules: [{ cond: 'fast', multiplier: 2, matched: true }] },
    ]
    for (const fields of cases) {
      const data = {
        cache_tokens: 100,
        model_ratio: 1,
        cache_ratio: 0.1,
        ...fields,
      }
      expect(estimatedCacheReadSavingsUSD(data, null, 1, 500_000)).toBeNull()
    }
  })
})
