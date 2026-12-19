import { z } from 'zod'

export const exclusions = ['client', 'cancelled', 'policy'] as const
const percent = z.int().min(1).max(100)
const latency = z.int().min(1).max(600000)
export const policySchema = z
  .object({
    healthy: percent,
    warning: percent,
    critical: percent,
    min_samples: z.int().min(1).max(10000),
    slow_ms: latency,
    critical_ms: latency,
    ignored_errors: z.array(z.enum(exclusions)),
    smart_min_samples: z.int().min(1).max(5000),
    probe_idle: z.boolean(),
  })
  .refine((p) => p.healthy > p.warning && p.warning > p.critical, {
    path: ['warning'],
    message: 'order',
  })
  .refine((p) => p.slow_ms < p.critical_ms, {
    path: ['critical_ms'],
    message: 'order',
  })

export type Policy = z.infer<typeof policySchema>
export const defaultPolicy: Policy = {
  healthy: 98,
  warning: 90,
  critical: 70,
  min_samples: 1,
  slow_ms: 3000,
  critical_ms: 10000,
  ignored_errors: [...exclusions],
  smart_min_samples: 5,
  probe_idle: true,
}
