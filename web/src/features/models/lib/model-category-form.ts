import type { TFunction } from 'i18next'
import { z } from 'zod'

export function categorySchema(t: TFunction) {
  return z.object({
    name: z.string().trim().min(1, t('Name is required')),
    icon: z.string().trim(),
    color: z
      .string()
      .trim()
      .regex(/^#[\da-f]{6}$/i, t('Enter a hex color such as #2563EB')),
    sort: z.number({ error: t('Enter an integer') }).int(t('Enter an integer')),
    enabled: z.boolean(),
    visible: z.boolean(),
    patterns: z.string(),
    models: z
      .array(z.string().trim())
      .refine(
        (values) => values.every((model) => !model.includes('*')),
        t('Use the patterns field for wildcards')
      ),
  })
}
