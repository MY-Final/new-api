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
import { Plus, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useFieldArray, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import * as z from 'zod'

import { DatePicker } from '@/components/date-picker'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import dayjs from '@/lib/dayjs'
import { formatCompactTokens, formatNumber, formatQuota } from '@/lib/format'

import {
  SettingsControlGroup,
  SettingsForm,
  SettingsFormGrid,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'
import { safeJsonParse } from '../utils/json-parser'
import { safeNumberFieldProps } from '../utils/numeric-field'

const MAX_SCHEDULE_DAYS = 366
const MAX_RECHARGE_TIERS = 20
const MAX_DAILY_TOKENS = 1_000_000_000_000

const schema = z
  .object({
    enabled: z.boolean(),
    group: z.string().trim(),
    daily_limit: z.number().int().min(0).max(1_000_000_000),
    user_limit: z.number().int().min(0).max(1_000_000_000),
    daily_token_limit: z.number().int().min(0).max(MAX_DAILY_TOKENS),
    user_token_limit: z.number().int().min(0).max(MAX_DAILY_TOKENS),
    recharge_window_days: z.number().int().min(0).max(3650),
    subscriber_daily_limit: z.number().int().min(0).max(1_000_000_000),
    subscriber_daily_token_limit: z.number().int().min(0).max(MAX_DAILY_TOKENS),
    recharge_tiers: z
      .array(
        z.object({
          min_recharge_quota: z.number().int().min(0),
          daily_limit: z.number().int().min(0).max(1_000_000_000),
          daily_token_limit: z.number().int().min(0).max(MAX_DAILY_TOKENS),
        })
      )
      .max(MAX_RECHARGE_TIERS),
    weekly: z
      .array(
        z.object({
          weekday: z.number().int().min(0).max(6),
          group: z.string().trim(),
        })
      )
      .max(7),
    schedule: z
      .array(
        z.object({
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          group: z.string().trim().min(1, 'Choose an existing group'),
        })
      )
      .max(MAX_SCHEDULE_DAYS),
  })
  .refine(
    (value) => !value.enabled || (value.group !== '' && value.group !== 'auto'),
    {
      path: ['group'],
      message: 'Choose an existing group',
    }
  )
  .refine(
    (value) =>
      !value.enabled || value.daily_limit > 0 || value.daily_token_limit > 0,
    {
      path: ['daily_limit'],
      message: 'Set a daily site call limit or daily site token limit',
    }
  )

type FreeGroupValues = z.infer<typeof schema>

export function FreeGroupSection(props: {
  setting: string
  used: number
  tokensUsed?: number
  groupRatio: string
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const updateOption = useUpdateOption()
  const groups = useMemo(() => {
    const parsed = z
      .record(z.string(), z.number())
      .safeParse(safeJsonParse(props.groupRatio, { fallback: {} }))
    return parsed.success
      ? Object.keys(parsed.data).filter((group) => group !== 'auto')
      : []
  }, [props.groupRatio])
  const weekdayNames = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(locale, { weekday: 'long' })
    return Array.from({ length: 7 }, (_, weekday) =>
      formatter.format(new Date(2026, 10, 1 + weekday))
    )
  }, [locale])
  const defaults = useMemo<FreeGroupValues>(() => {
    let base: FreeGroupValues = {
      enabled: false,
      group: '',
      daily_limit: 10000,
      user_limit: 0,
      daily_token_limit: 0,
      user_token_limit: 0,
      recharge_window_days: 0,
      subscriber_daily_limit: 0,
      subscriber_daily_token_limit: 0,
      recharge_tiers: [],
      weekly: [],
      schedule: [],
    }
    try {
      const raw = JSON.parse(props.setting)
      const parsed = schema.safeParse({
        ...raw,
        daily_token_limit:
          typeof raw.daily_token_limit === 'number' ? raw.daily_token_limit : 0,
        user_token_limit:
          typeof raw.user_token_limit === 'number' ? raw.user_token_limit : 0,
        recharge_window_days:
          typeof raw.recharge_window_days === 'number'
            ? raw.recharge_window_days
            : 0,
        subscriber_daily_limit:
          typeof raw.subscriber_daily_limit === 'number'
            ? raw.subscriber_daily_limit
            : 0,
        subscriber_daily_token_limit:
          typeof raw.subscriber_daily_token_limit === 'number'
            ? raw.subscriber_daily_token_limit
            : 0,
        recharge_tiers: Array.isArray(raw.recharge_tiers)
          ? raw.recharge_tiers.map(
              (tier: {
                min_recharge_quota?: number
                daily_limit?: number
                daily_token_limit?: number
              }) => ({
                min_recharge_quota: tier.min_recharge_quota ?? 0,
                daily_limit: tier.daily_limit ?? 0,
                daily_token_limit: tier.daily_token_limit ?? 0,
              })
            )
          : [],
        weekly: Array.isArray(raw.weekly) ? raw.weekly : [],
        schedule: Array.isArray(raw.schedule) ? raw.schedule : [],
      })
      if (parsed.success) base = parsed.data
    } catch {
      // Invalid settings are surfaced by the backend when saving.
    }
    return {
      ...base,
      recharge_tiers: [...base.recharge_tiers].sort(
        (left, right) => left.min_recharge_quota - right.min_recharge_quota
      ),
      weekly: Array.from({ length: 7 }, (_, weekday) => ({
        weekday,
        group:
          base.weekly.find((slot) => slot.weekday === weekday)?.group ?? '',
      })),
      schedule: [...base.schedule].sort((left, right) =>
        left.date.localeCompare(right.date)
      ),
    }
  }, [props.setting])
  const defaultLimitMode: 'calls' | 'tokens' =
    defaults.daily_limit === 0 && defaults.daily_token_limit > 0
      ? 'tokens'
      : 'calls'
  const [limitMode, setLimitMode] = useState<'calls' | 'tokens'>(
    defaultLimitMode
  )
  const form = useForm<FreeGroupValues>({
    resolver: zodResolver(schema),
    defaultValues: defaults,
  })
  const tierFields = useFieldArray({
    control: form.control,
    name: 'recharge_tiers',
  })
  const scheduleFields = useFieldArray({
    control: form.control,
    name: 'schedule',
  })
  useEffect(() => {
    form.reset(defaults)
    setLimitMode(defaultLimitMode)
  }, [defaults, defaultLimitMode, form])

  const handleLimitModeChange = (nextMode: string) => {
    if (nextMode !== 'calls' && nextMode !== 'tokens') return
    setLimitMode(nextMode)
    if (nextMode === 'tokens' && form.getValues('daily_token_limit') <= 0) {
      form.setValue('daily_token_limit', 100_000_000, { shouldValidate: true })
    }
    if (nextMode === 'calls' && form.getValues('daily_limit') <= 0) {
      form.setValue('daily_limit', 10000, { shouldValidate: true })
    }
  }

  const groupOptions = [
    { value: '', label: t('Default group') },
    ...groups.map((group) => ({ value: group, label: group })),
  ]

  const onSubmit = async (values: FreeGroupValues) => {
    if (values.enabled && !groups.includes(values.group)) {
      form.setError('group', { message: 'Choose an existing group' })
      return
    }
    let invalid = false
    values.weekly.forEach((slot, index) => {
      if (slot.group && !groups.includes(slot.group)) {
        form.setError(`weekly.${index}.group`, {
          message: 'Choose an existing group',
        })
        invalid = true
      }
    })
    const dates = new Set<string>()
    values.schedule.forEach((slot, index) => {
      if (!groups.includes(slot.group)) {
        form.setError(`schedule.${index}.group`, {
          message: 'Choose an existing group',
        })
        invalid = true
      }
      if (dates.has(slot.date)) {
        form.setError(`schedule.${index}.date`, {
          message: 'This date already has an override',
        })
        invalid = true
      }
      dates.add(slot.date)
    })
    const isTokenMode = limitMode === 'tokens'
    if (values.enabled && !isTokenMode && values.daily_limit <= 0) {
      form.setError('daily_limit', {
        message: t('Set a daily site call limit or daily site token limit'),
      })
      invalid = true
    }
    if (values.enabled && isTokenMode && values.daily_token_limit <= 0) {
      form.setError('daily_token_limit', {
        message: t('Set a daily site call limit or daily site token limit'),
      })
      invalid = true
    }
    const tierThresholds = new Set<number>()
    values.recharge_tiers.forEach((tier, index) => {
      if (tierThresholds.has(tier.min_recharge_quota)) {
        form.setError(`recharge_tiers.${index}.min_recharge_quota`, {
          message: t('This recharge threshold already exists'),
        })
        invalid = true
      }
      tierThresholds.add(tier.min_recharge_quota)
    })
    if (invalid) return

    const rechargeTiers = [...values.recharge_tiers]
      .sort((left, right) => left.min_recharge_quota - right.min_recharge_quota)
      .map((tier) =>
        isTokenMode
          ? {
              min_recharge_quota: tier.min_recharge_quota,
              daily_limit: 0,
              ...(tier.daily_token_limit > 0
                ? { daily_token_limit: tier.daily_token_limit }
                : {}),
            }
          : {
              min_recharge_quota: tier.min_recharge_quota,
              daily_limit: tier.daily_limit,
            }
      )
    const weekly = values.weekly.filter((slot) => slot.group)
    const schedule = [...values.schedule].sort((left, right) =>
      left.date.localeCompare(right.date)
    )
    await updateOption.mutateAsync({
      key: 'FreeGroupSetting',
      value: JSON.stringify({
        enabled: values.enabled,
        group: values.group,
        daily_limit: isTokenMode ? 0 : values.daily_limit,
        user_limit: isTokenMode ? 0 : values.user_limit,
        ...(isTokenMode && values.daily_token_limit > 0
          ? { daily_token_limit: values.daily_token_limit }
          : {}),
        ...(isTokenMode && values.user_token_limit > 0
          ? { user_token_limit: values.user_token_limit }
          : {}),
        ...(values.recharge_window_days > 0
          ? { recharge_window_days: values.recharge_window_days }
          : {}),
        ...(!isTokenMode && values.subscriber_daily_limit > 0
          ? { subscriber_daily_limit: values.subscriber_daily_limit }
          : {}),
        ...(isTokenMode && values.subscriber_daily_token_limit > 0
          ? { subscriber_daily_token_limit: values.subscriber_daily_token_limit }
          : {}),
        ...(rechargeTiers.length > 0 ? { recharge_tiers: rechargeTiers } : {}),
        ...(weekly.length > 0 ? { weekly } : {}),
        ...(schedule.length > 0 ? { schedule } : {}),
      }),
    })
  }

  return (
    <SettingsSection title={t('Free group')}>
      <Form {...form}>
        <SettingsForm onSubmit={form.handleSubmit(onSubmit)}>
          <SettingsPageFormActions
            onSave={form.handleSubmit(onSubmit)}
            isSaving={updateOption.isPending}
            saveLabel='Save free group settings'
          />
          <FormField
            control={form.control}
            name='enabled'
            render={({ field }) => (
              <SettingsSwitchItem>
                <SettingsSwitchContent>
                  <FormLabel>{t('Enable free group')}</FormLabel>
                  <FormDescription>
                    {t(
                      'Calls in this group share the daily site limit and do not charge users.'
                    )}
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
          <SettingsFormGrid className='items-start'>
            <FormField
              control={form.control}
              name='group'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Group Name')}</FormLabel>
                  <FormControl>
                    <Combobox
                      className='h-8 w-full'
                      options={groups.map((group) => ({
                        value: group,
                        label: group,
                      }))}
                      value={field.value}
                      onValueChange={(value) => {
                        if (value !== null) field.onChange(value)
                      }}
                      onBlur={field.onBlur}
                      ref={field.ref}
                      placeholder={
                        groups.length === 0
                          ? t('No group found.')
                          : t('Select a group')
                      }
                      disabled={groups.length === 0}
                    />
                  </FormControl>
                  <FormDescription>
                    {t('Choose an existing group')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormItem>
              <FormLabel>{t('Limit mode')}</FormLabel>
              <Tabs value={limitMode} onValueChange={handleLimitModeChange}>
                <TabsList>
                  <TabsTrigger value='calls'>{t('By calls')}</TabsTrigger>
                  <TabsTrigger value='tokens'>{t('By tokens')}</TabsTrigger>
                </TabsList>
              </Tabs>
              <FormDescription>
                {t(
                  'Choose whether daily quotas are counted by request count or total tokens.'
                )}
              </FormDescription>
            </FormItem>

            {limitMode === 'calls' ? (
              <>
                <FormField
                  control={form.control}
                  name='daily_limit'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Daily site limit')}</FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min={1}
                          max={1000000000}
                          {...safeNumberFieldProps(field)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name='user_limit'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Daily limit per user')}</FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min={0}
                          max={1000000000}
                          {...safeNumberFieldProps(field)}
                        />
                      </FormControl>
                      <FormDescription>
                        {tierFields.fields.length > 0
                          ? t(
                              'Overridden by recharge tiers below when tiers are configured.'
                            )
                          : t('Set to 0 for no per-user limit.')}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </>
            ) : (
              <>
                <FormField
                  control={form.control}
                  name='daily_token_limit'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Daily site token limit')}</FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min={1}
                          max={MAX_DAILY_TOKENS}
                          {...safeNumberFieldProps(field)}
                        />
                      </FormControl>
                      <FormDescription>
                        {field.value > 0
                          ? t('≈ {{tokens}} tokens/day (prompt + completion)', {
                              tokens: formatCompactTokens(field.value, locale),
                            })
                          : t(
                              'Set to 0 for no site token cap (e.g. 100000000 = 100M tokens/day).'
                            )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name='user_token_limit'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Daily token limit per user')}</FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min={0}
                          max={MAX_DAILY_TOKENS}
                          {...safeNumberFieldProps(field)}
                        />
                      </FormControl>
                      <FormDescription>
                        {tierFields.fields.length > 0
                          ? t(
                              'Overridden by recharge tiers below when tiers are configured.'
                            )
                          : field.value > 0
                            ? t('≈ {{tokens}} tokens/day per user', {
                                tokens: formatCompactTokens(
                                  field.value,
                                  locale
                                ),
                              })
                            : t('Set to 0 for no per-user token limit.')}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </>
            )}
          </SettingsFormGrid>

          <SettingsControlGroup className='space-y-4 p-4'>
            <div className='space-y-0.5'>
              <h4 className='text-sm font-medium'>
                {t('Recharge Tiers & Subscriber Allowance')}
              </h4>
              <p className='text-muted-foreground text-xs'>
                {t(
                  'Grant tiered daily calls and/or token budgets based on cumulative paid recharge. When tiers are configured, users below the lowest tier are locked unless a 0-threshold tier is added.'
                )}
              </p>
            </div>
            <SettingsFormGrid className='items-start'>
              <FormField
                control={form.control}
                name='recharge_window_days'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Recharge counting window (days)')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        max={3650}
                        {...safeNumberFieldProps(field)}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        '0 counts all-time cumulative paid recharge; set e.g. 30 to count only the last 30 days.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {limitMode === 'calls' ? (
                <FormField
                  control={form.control}
                  name='subscriber_daily_limit'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        {t('Active subscriber daily limit')}
                      </FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min={0}
                          max={1000000000}
                          {...safeNumberFieldProps(field)}
                        />
                      </FormControl>
                      <FormDescription>
                        {t(
                          'Daily free calls guaranteed for users with an active subscription (takes the higher of this value and the matched recharge tier; 0 disables).'
                        )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : (
                <FormField
                  control={form.control}
                  name='subscriber_daily_token_limit'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        {t('Active subscriber daily token limit')}
                      </FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min={0}
                          max={MAX_DAILY_TOKENS}
                          {...safeNumberFieldProps(field)}
                        />
                      </FormControl>
                      <FormDescription>
                        {field.value > 0
                          ? t(
                              '≈ {{tokens}} tokens/day for active subscribers',
                              {
                                tokens: formatCompactTokens(
                                  field.value,
                                  locale
                                ),
                              }
                            )
                          : t(
                              'Daily free tokens guaranteed for active subscribers (takes the higher with matched tier; 0 disables).'
                            )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </SettingsFormGrid>

            <div className='space-y-3 border-t pt-3'>
              {tierFields.fields.length === 0 && (
                <p className='text-muted-foreground rounded-lg border border-dashed px-3 py-5 text-center text-sm'>
                  {t(
                    'No recharge tiers configured. All users share the flat per-user daily limit above.'
                  )}
                </p>
              )}
              {tierFields.fields.map((field, index) => (
                <div
                  key={field.id}
                  className='bg-background/60 grid gap-3 rounded-lg border p-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]'
                >
                  <FormField
                    control={form.control}
                    name={`recharge_tiers.${index}.min_recharge_quota`}
                    render={({ field: minField }) => (
                      <FormItem>
                        <FormLabel>
                          {t('Min paid recharge (quota)')}
                        </FormLabel>
                        <FormControl>
                          <Input
                            type='number'
                            min={0}
                            {...safeNumberFieldProps(minField)}
                          />
                        </FormControl>
                        <FormDescription>
                          {t('Equivalent to {{formattedQuota}}', {
                            formattedQuota: formatQuota(
                              Number.isFinite(minField.value)
                                ? minField.value
                                : 0
                            ),
                          })}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  {limitMode === 'calls' ? (
                    <FormField
                      control={form.control}
                      name={`recharge_tiers.${index}.daily_limit`}
                      render={({ field: limitField }) => (
                        <FormItem>
                          <FormLabel>{t('Daily calls limit')}</FormLabel>
                          <FormControl>
                            <Input
                              type='number'
                              min={0}
                              max={1000000000}
                              {...safeNumberFieldProps(limitField)}
                            />
                          </FormControl>
                          <FormDescription>
                            {t('Set to 0 to lock access at this tier.')}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  ) : (
                    <FormField
                      control={form.control}
                      name={`recharge_tiers.${index}.daily_token_limit`}
                      render={({ field: tokenField }) => (
                        <FormItem>
                          <FormLabel>{t('Daily tokens limit')}</FormLabel>
                          <FormControl>
                            <Input
                              type='number'
                              min={0}
                              max={MAX_DAILY_TOKENS}
                              {...safeNumberFieldProps(tokenField)}
                            />
                          </FormControl>
                          <FormDescription>
                            {tokenField.value > 0
                              ? t('≈ {{tokens}} tokens/day', {
                                  tokens: formatCompactTokens(
                                    tokenField.value,
                                    locale
                                  ),
                                })
                              : t('Set to 0 to lock access at this tier.')}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  )}
                  <div className='flex items-start pt-6'>
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon'
                      aria-label={t('Remove recharge tier')}
                      onClick={() => tierFields.remove(index)}
                    >
                      <Trash2 className='size-4' aria-hidden='true' />
                    </Button>
                  </div>
                </div>
              ))}
              <Button
                type='button'
                variant='outline'
                size='sm'
                disabled={tierFields.fields.length >= MAX_RECHARGE_TIERS}
                onClick={() => {
                  const current = form.getValues('recharge_tiers')
                  const maxQuota = current.reduce(
                    (maxVal, item) => Math.max(maxVal, item.min_recharge_quota),
                    0
                  )
                  tierFields.append({
                    min_recharge_quota:
                      current.length === 0 ? 5_000_000 : maxQuota + 5_000_000,
                    daily_limit:
                      limitMode === 'calls'
                        ? current.length === 0
                          ? 20
                          : 50
                        : 0,
                    daily_token_limit:
                      limitMode === 'tokens'
                        ? current.length === 0
                          ? 10_000_000
                          : 50_000_000
                        : 0,
                  })
                }}
              >
                <Plus className='size-4' aria-hidden='true' />
                {t('Add recharge tier')}
              </Button>
            </div>
          </SettingsControlGroup>

          <div className='grid gap-3'>
            <div>
              <h4 className='text-sm font-medium'>{t('Weekly schedule')}</h4>
              <p className='text-muted-foreground text-xs'>
                {t('Leave a weekday on the default group.')}
              </p>
            </div>
            <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
              {weekdayNames.map((weekdayName, weekday) => (
                <FormField
                  key={weekdayName}
                  control={form.control}
                  name={`weekly.${weekday}.group`}
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{weekdayName}</FormLabel>
                      <FormControl>
                        <Combobox
                          className='h-8 w-full'
                          options={groupOptions}
                          value={field.value}
                          onValueChange={(value) => {
                            if (value !== null) field.onChange(value)
                          }}
                          onBlur={field.onBlur}
                          ref={field.ref}
                          placeholder={t('Default group')}
                          disabled={groups.length === 0}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ))}
            </div>
          </div>

          <div className='grid gap-3'>
            <div>
              <h4 className='text-sm font-medium'>{t('Date overrides')}</h4>
              <p className='text-muted-foreground text-xs'>
                {t('A date override wins over the weekly schedule.')}
              </p>
            </div>
            {scheduleFields.fields.length === 0 && (
              <p className='text-muted-foreground rounded-lg border border-dashed px-3 py-6 text-center text-sm'>
                {t('No date overrides yet.')}
              </p>
            )}
            {scheduleFields.fields.map((field, index) => (
              <div
                key={field.id}
                className='grid gap-3 rounded-lg border p-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]'
              >
                <FormField
                  control={form.control}
                  name={`schedule.${index}.date`}
                  render={({ field: dateField }) => (
                    <FormItem>
                      <FormLabel>{t('Date')}</FormLabel>
                      <FormControl>
                        <DatePicker
                          selected={
                            dateField.value
                              ? dayjs(dateField.value).toDate()
                              : undefined
                          }
                          onSelect={(date) => {
                            if (date) {
                              dateField.onChange(
                                dayjs(date).format('YYYY-MM-DD')
                              )
                            }
                          }}
                          disabled={(date) => date < new Date('1900-01-01')}
                          placeholder={t('Pick a date')}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`schedule.${index}.group`}
                  render={({ field: groupField }) => (
                    <FormItem>
                      <FormLabel>{t('Group Name')}</FormLabel>
                      <FormControl>
                        <Combobox
                          className='h-8 w-full'
                          options={groups.map((group) => ({
                            value: group,
                            label: group,
                          }))}
                          value={groupField.value}
                          onValueChange={(value) => {
                            if (value !== null) groupField.onChange(value)
                          }}
                          onBlur={groupField.onBlur}
                          ref={groupField.ref}
                          placeholder={
                            groups.length === 0
                              ? t('No group found.')
                              : t('Select a group')
                          }
                          disabled={groups.length === 0}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <div className='flex items-end'>
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon'
                    aria-label={t('Remove override')}
                    onClick={() => scheduleFields.remove(index)}
                  >
                    <Trash2 className='size-4' aria-hidden='true' />
                  </Button>
                </div>
              </div>
            ))}
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={scheduleFields.fields.length >= MAX_SCHEDULE_DAYS}
              onClick={() =>
                scheduleFields.append({
                  date: dayjs().format('YYYY-MM-DD'),
                  group: form.getValues('group') || groups[0] || '',
                })
              }
            >
              <Plus className='size-4' aria-hidden='true' />
              {t('Add date override')}
            </Button>
          </div>

          <p className='text-muted-foreground text-sm'>
            {t('Used today: {{used}}', {
              used: formatNumber(props.used, locale),
            })}{' '}
            {defaults.daily_limit > 0 && (
              <>
                {t('Remaining today: {{remaining}}', {
                  remaining: formatNumber(
                    Math.max(0, defaults.daily_limit - props.used),
                    locale
                  ),
                })}{' '}
              </>
            )}
            {defaults.daily_token_limit > 0 && (
              <>
                {t('Tokens today: {{used}} / {{limit}}', {
                  used: formatCompactTokens(props.tokensUsed ?? 0, locale),
                  limit: formatCompactTokens(
                    defaults.daily_token_limit,
                    locale
                  ),
                })}{' '}
              </>
            )}
            {t('The daily limit resets at midnight UTC+8.')}
          </p>
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
