import { expect, it } from 'vitest'

import { defaultPolicy, policySchema } from '../lib/policy'
import { health } from '../status'

it.each([
  [98, 'healthy'],
  [97, 'warning'],
  [90, 'warning'],
  [89, 'fluctuating'],
  [70, 'fluctuating'],
  [69, 'unhealthy'],
] as const)('classifies %i%% as %s at default thresholds', (success, state) => {
  expect(health({ total: 100, failed: 100 - success }, defaultPolicy)).toBe(
    state
  )
})

it.each([
  { healthy: 101 },
  { critical: 0 },
  { warning: 70 },
  { warning: 90.1 },
  { min_samples: 0 },
  { min_samples: 10001 },
  { smart_min_samples: 5001 },
  { slow_ms: 0 },
  { critical_ms: 3000 },
  { critical_ms: 600001 },
  { ignored_errors: ['auth'] },
])('rejects invalid policy %j', (invalid) => {
  expect(policySchema.safeParse({ ...defaultPolicy, ...invalid }).success).toBe(
    false
  )
})
