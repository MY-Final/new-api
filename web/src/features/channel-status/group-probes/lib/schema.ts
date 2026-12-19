import { z } from 'zod'

const target = z.object({ group: z.string().min(1), model: z.string().min(1) })
export const intervals = [5, 10, 15, 30, 60]
export const settingsSchema = z.object({
  enabled: z.boolean(),
  smart: z.boolean(),
  notify: z.boolean(),
  sync: z.boolean(),
  interval_minutes: z.number().refine((value) => intervals.includes(value)),
  daily_limit: z.number().int().min(1).max(10000),
  retries: z.number().int().min(0).max(1),
  failure_threshold: z.number().int().min(1).max(10),
  targets: target
    .array()
    .max(10)
    .refine(
      (items) => new Set(items.map((item) => item.group)).size === items.length
    ),
})
const result = z.object({ ok: z.boolean(), ttft_ms: z.number() })
export const sampleSchema = target.extend({
  ...result.shape,
  at: z.number(),
  attempts: result
    .extend({
      channel_id: z.number().optional(),
      model: z.string().optional(),
      ttft_ms: z.number().default(0),
      error: z.string().optional(),
    })
    .array()
    .nullable()
    .transform((items) => items ?? []),
})
export const dashboardSchema = z.object({
  settings: settingsSchema,
  used: z.number(),
  next: z.number(),
  options: target
    .extend({
      visible: z.boolean(),
      failures: z.number(),
      recent: z.object({ total: z.number(), failed: z.number() }).optional(),
      channels: z
        .object({
          id: z.number(),
          name: z.string(),
          mapped: z.string(),
          reason: z.string(),
        })
        .array(),
    })
    .array(),
  history: sampleSchema
    .array()
    .nullable()
    .transform((items) => items ?? []),
})
export type Dashboard = z.infer<typeof dashboardSchema>
export type Settings = z.infer<typeof settingsSchema>
export type Target = z.infer<typeof target>
export type Sample = z.infer<typeof sampleSchema>
export const pairKey = (item: Target) =>
  JSON.stringify([item.group, item.model])
