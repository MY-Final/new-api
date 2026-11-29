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
import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useMemo, useRef } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import * as z from 'zod'

import { JsonCodeEditor } from '@/components/json-code-editor'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

import {
  SettingsForm,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'
import { safeNumberFieldProps } from '../utils/numeric-field'
import {
  formatJsonForTextarea,
  normalizeJsonString,
  validateJsonString,
} from './utils'

const XAI_VIOLATION_FEE_DOC_URL =
  'https://docs.x.ai/docs/models#usage-guidelines-violation-fee'

const statusCodesPlaceholder = JSON.stringify([403], null, 2)
const errorKeywordsPlaceholder = JSON.stringify(
  ["I'm sorry, I can't help with that request."],
  null,
  2
)

/**
 * The schema uses a nested object so the dotted FormField `name` props line
 * up with react-hook-form's path semantics. Using flat keys like
 * `'grok.violation_deduction_enabled'` causes RHF to silently maintain two
 * parallel value trees and saves never see the user input.
 */
const grokSchema = z.object({
  grok: z.object({
    violation_deduction_enabled: z.boolean(),
    violation_deduction_amount: z.coerce.number().min(0),
    violation_status_codes: z.string().superRefine((value, ctx) => {
      const result = validateJsonString(value, {
        predicate: (parsed) =>
          Array.isArray(parsed) &&
          parsed.every(
            (item) => Number.isInteger(item) && item >= 100 && item <= 599
          ),
        predicateMessage: 'Expected a JSON array of HTTP status codes',
      })
      if (!result.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: result.message || 'Invalid JSON array',
        })
      }
    }),
    violation_error_keywords: z.string().superRefine((value, ctx) => {
      const result = validateJsonString(value, {
        predicate: (parsed) =>
          Array.isArray(parsed) &&
          parsed.every((item) => typeof item === 'string'),
        predicateMessage: 'Expected a JSON array of error keywords',
      })
      if (!result.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: result.message || 'Invalid JSON array',
        })
      }
    }),
  }),
})

type GrokFormInput = z.input<typeof grokSchema>
type GrokFormValues = z.output<typeof grokSchema>

type FlatGrokDefaults = {
  'grok.violation_deduction_enabled': boolean
  'grok.violation_deduction_amount': number
  'grok.violation_status_codes': string
  'grok.violation_error_keywords': string
}

const normalizeDefaults = (defaults: FlatGrokDefaults): FlatGrokDefaults => ({
  'grok.violation_deduction_enabled': defaults['grok.violation_deduction_enabled'],
  'grok.violation_deduction_amount': defaults['grok.violation_deduction_amount'],
  'grok.violation_status_codes': normalizeJsonString(
    defaults['grok.violation_status_codes'] || '[]'
  ),
  'grok.violation_error_keywords': normalizeJsonString(
    defaults['grok.violation_error_keywords'] || '[]'
  ),
})

const buildFormDefaults = (defaults: FlatGrokDefaults): GrokFormInput => ({
  grok: {
    violation_deduction_enabled: defaults['grok.violation_deduction_enabled'],
    violation_deduction_amount: defaults['grok.violation_deduction_amount'],
    violation_status_codes: formatJsonForTextarea(
      defaults['grok.violation_status_codes'] || '[]'
    ),
    violation_error_keywords: formatJsonForTextarea(
      defaults['grok.violation_error_keywords'] || '[]'
    ),
  },
})

const normalizeFormValues = (values: GrokFormValues): FlatGrokDefaults => ({
  'grok.violation_deduction_enabled': values.grok.violation_deduction_enabled,
  'grok.violation_deduction_amount': values.grok.violation_deduction_amount,
  'grok.violation_status_codes': normalizeJsonString(
    values.grok.violation_status_codes || '[]'
  ),
  'grok.violation_error_keywords': normalizeJsonString(
    values.grok.violation_error_keywords || '[]'
  ),
})

interface Props {
  defaultValues: FlatGrokDefaults
}

export function GrokSettingsCard(props: Props) {
  const { t } = useTranslation()
  const updateOption = useUpdateOption()

  const normalizedDefaults = useMemo(
    () => normalizeDefaults(props.defaultValues),
    [props.defaultValues]
  )

  const formDefaults = useMemo(
    () => buildFormDefaults(normalizedDefaults),
    [normalizedDefaults]
  )

  const form = useForm<GrokFormInput, unknown, GrokFormValues>({
    resolver: zodResolver(grokSchema),
    defaultValues: formDefaults,
  })

  const baselineRef = useRef<FlatGrokDefaults>(normalizedDefaults)
  const baselineSerializedRef = useRef<string>(
    JSON.stringify(normalizedDefaults)
  )

  useEffect(() => {
    const serialized = JSON.stringify(normalizedDefaults)
    if (serialized === baselineSerializedRef.current) return
    baselineRef.current = normalizedDefaults
    baselineSerializedRef.current = serialized
    form.reset(buildFormDefaults(normalizedDefaults))
  }, [normalizedDefaults, form])

  const onSubmit = async (values: GrokFormValues) => {
    const normalized = normalizeFormValues(values)
    const changedKeys = (
      Object.keys(normalized) as Array<keyof FlatGrokDefaults>
    ).filter((key) => normalized[key] !== baselineRef.current[key])

    if (changedKeys.length === 0) {
      toast.info(t('No changes to save'))
      return
    }

    for (const key of changedKeys) {
      await updateOption.mutateAsync({
        key,
        value: normalized[key],
      })
    }

    baselineRef.current = normalized
    baselineSerializedRef.current = JSON.stringify(normalized)
    form.reset(buildFormDefaults(normalized))
  }

  const enabled = form.watch('grok.violation_deduction_enabled')

  return (
    <SettingsSection title={t('Grok Settings')}>
      <Form {...form}>
        <SettingsForm onSubmit={form.handleSubmit(onSubmit)}>
          <SettingsPageFormActions
            onSave={form.handleSubmit(onSubmit)}
            isSaving={updateOption.isPending}
          />
          <FormField
            control={form.control}
            name='grok.violation_deduction_enabled'
            render={({ field }) => (
              <SettingsSwitchItem>
                <SettingsSwitchContent>
                  <FormLabel>{t('Enable violation deduction')}</FormLabel>
                  <FormDescription>
                    {t(
                      'When enabled, violation requests will incur additional charges.'
                    )}{' '}
                    <a
                      href={XAI_VIOLATION_FEE_DOC_URL}
                      target='_blank'
                      rel='noreferrer'
                      className='underline'
                    >
                      {t('Official documentation')}
                    </a>
                  </FormDescription>
                </SettingsSwitchContent>
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </SettingsSwitchItem>
            )}
          />

          <FormField
            control={form.control}
            name='grok.violation_deduction_amount'
            render={({ field }) => (
              <FormItem className='max-w-xs'>
                <FormLabel>{t('Violation deduction amount')}</FormLabel>
                <FormControl>
                  <Input
                    type='number'
                    step={0.01}
                    min={0}
                    {...safeNumberFieldProps(field)}
                    disabled={!enabled}
                  />
                </FormControl>
                <FormDescription>
                  {t(
                    'Base amount. Actual deduction = base amount × system group rate.'
                  )}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name='grok.violation_status_codes'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Violation HTTP status codes')}</FormLabel>
                <FormControl>
                  <JsonCodeEditor
                    value={field.value}
                    onChange={field.onChange}
                    name={field.name}
                    onBlur={field.onBlur}
                    textareaRef={field.ref}
                    placeholder={statusCodesPlaceholder}
                    heightClassName='h-28 min-h-28 max-h-28'
                    aria-invalid={Boolean(
                      form.formState.errors.grok?.violation_status_codes
                    )}
                  />
                </FormControl>
                <FormDescription>
                  {t(
                    'JSON array of HTTP status codes that trigger violation deduction and skip retry (e.g. [403]).'
                  )}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name='grok.violation_error_keywords'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Violation error keywords')}</FormLabel>
                <FormControl>
                  <JsonCodeEditor
                    value={field.value}
                    onChange={field.onChange}
                    name={field.name}
                    onBlur={field.onBlur}
                    textareaRef={field.ref}
                    placeholder={errorKeywordsPlaceholder}
                    heightClassName='h-28 min-h-28 max-h-28'
                    aria-invalid={Boolean(
                      form.formState.errors.grok?.violation_error_keywords
                    )}
                  />
                </FormControl>
                <FormDescription>
                  {t(
                    'JSON array of additional error message or error code substrings that trigger violation deduction.'
                  )}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
