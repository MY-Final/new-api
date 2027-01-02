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
import i18next from 'i18next'
import type { ChangeEvent } from 'react'
import type { Resolver } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import * as z from 'zod'

import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { formatQuota } from '@/lib/format'

import { FormDirtyIndicator } from '../components/form-dirty-indicator'
import { FormNavigationGuard } from '../components/form-navigation-guard'
import {
  SettingsControlGroup,
  SettingsForm,
  SettingsFormGrid,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useSettingsForm } from '../hooks/use-settings-form'
import { useUpdateOption } from '../hooks/use-update-option'

const quotaSchema = z.object({
  QuotaForNewUser: z.coerce.number().min(0),
  QuotaForInviter: z.coerce.number().min(0),
  QuotaForInvitee: z.coerce.number().min(0),
  AffiliateTopupRebateRate: z.coerce.number().int().min(0).max(10000),
  AffiliateRedemptionRebateRate: z.coerce.number().int().min(0).max(10000),
  AffiliateSignupMinRechargeQuota: z.coerce.number().int().min(0),
  AffiliateSignupFreezeHours: z.coerce.number().int().min(0).max(8760),
  TopUpLink: z.string().refine((value) => {
    const trimmed = value.trim()
    if (!trimmed) return true
    return /^https?:\/\//.test(trimmed)
  }, 'Provide a valid URL starting with http:// or https://'),
  quota_setting: z.object({
    enable_free_model_pre_consume: z.boolean(),
    trust_quota_usd: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.coerce
        .number({ error: () => i18next.t('Please enter a valid number') })
        .min(0, {
          error: () => i18next.t('Must be greater than or equal to 0'),
        })
    ),
    pre_consume_multiplier: z.coerce
      .number({ error: () => i18next.t('Please enter a valid number') })
      .positive({ error: () => i18next.t('Must be greater than 0') }),
  }),
})

type QuotaFormValues = z.infer<typeof quotaSchema>
type QuotaInputValue = number | ''

function formatQuotaInputValue(value: QuotaInputValue): string {
  return formatQuota(value === '' ? 0 : value)
}

function formatRebateRate(value: QuotaInputValue): string {
  return `${(value === '' ? 0 : value) / 100}%`
}

type QuotaSettingsSectionProps = {
  defaultValues: QuotaFormValues
  complianceConfirmed?: boolean
}

export function QuotaSettingsSection({
  defaultValues,
  complianceConfirmed = true,
}: QuotaSettingsSectionProps) {
  const { t } = useTranslation()
  const updateOption = useUpdateOption()
  const handleNumberChange =
    (onChange: (value: QuotaInputValue) => void) =>
    (event: ChangeEvent<HTMLInputElement>) => {
      const value = event.currentTarget.valueAsNumber
      onChange(Number.isNaN(value) ? '' : value)
    }

  const { form, handleSubmit, isDirty, isSubmitting } =
    useSettingsForm<QuotaFormValues>({
      resolver: zodResolver(quotaSchema) as Resolver<
        QuotaFormValues,
        unknown,
        QuotaFormValues
      >,
      defaultValues,
      onSubmit: async (_data, changedFields) => {
        for (const [key, value] of Object.entries(changedFields)) {
          await updateOption.mutateAsync({
            key,
            value: value as string | number | boolean,
          })
        }
      },
    })

  return (
    <SettingsSection title={t('Quota Settings')}>
      <FormNavigationGuard when={isDirty} />

      <Form {...form}>
        <SettingsForm onSubmit={handleSubmit}>
          <SettingsPageFormActions
            onSave={handleSubmit}
            isSaving={updateOption.isPending || isSubmitting}
          />
          <FormDirtyIndicator isDirty={isDirty} />

          <SettingsControlGroup className='space-y-4 p-4'>
            <div className='space-y-0.5'>
              <h4 className='text-sm font-medium'>
                {t('Basic Quota & Top-Up')}
              </h4>
              <p className='text-muted-foreground text-xs'>
                {t('Initial quota for new users and external top-up entry.')}
              </p>
            </div>
            <SettingsFormGrid>
              <FormField
                control={form.control}
                name='QuotaForNewUser'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('New User Quota')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        value={field.value ?? ''}
                        onChange={handleNumberChange(field.onChange)}
                        name={field.name}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Initial quota given to new users ({{formattedQuota}})',
                        {
                          formattedQuota: formatQuotaInputValue(field.value),
                        }
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name='TopUpLink'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Top-Up Link')}</FormLabel>
                    <FormControl>
                      <Input
                        type='url'
                        placeholder={t('https://example.com/topup')}
                        {...field}
                      />
                    </FormControl>
                    <FormDescription>
                      {t('External link for users to purchase quota')}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </SettingsFormGrid>
          </SettingsControlGroup>

          <SettingsControlGroup className='space-y-4 p-4'>
            <div className='space-y-0.5'>
              <h4 className='text-sm font-medium'>{t('Pre-Consumption')}</h4>
              <p className='text-muted-foreground text-xs'>
                {t('Control quota reservation before requests settle.')}
              </p>
            </div>
            <SettingsFormGrid>
              <FormField
                control={form.control}
                name='quota_setting.trust_quota_usd'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      {t('Wallet pre-consume bypass threshold (USD)')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        step='any'
                        value={field.value ?? ''}
                        onChange={field.onChange}
                        name={field.name}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Skip pre-consumption when the wallet balance and limited API key balance both exceed this amount. Set to 0 to always pre-consume. Subscriptions and asynchronous tasks always reserve quota.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name='quota_setting.pre_consume_multiplier'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Input pre-consume multiplier')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={0}
                        step='any'
                        value={field.value ?? ''}
                        onChange={field.onChange}
                        name={field.name}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Reserve the estimated input cost multiplied by this value, without estimating output tokens. Defaults to 1; positive decimals such as 0.5 and 1.5 are supported. Final charges use actual usage. Per-request and task prices are unaffected.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </SettingsFormGrid>
            <div className='border-t pt-2'>
              <FormField
                control={form.control}
                name='quota_setting.enable_free_model_pre_consume'
                render={({ field }) => (
                  <SettingsSwitchItem className='py-1'>
                    <SettingsSwitchContent>
                      <FormLabel>{t('Pre-Consume for Free Models')}</FormLabel>
                      <FormDescription>
                        {t(
                          'When enabled, zero-cost models also pre-consume quota before final settlement.'
                        )}
                      </FormDescription>
                    </SettingsSwitchContent>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        disabled={updateOption.isPending}
                      />
                    </FormControl>
                  </SettingsSwitchItem>
                )}
              />
            </div>
          </SettingsControlGroup>

          <SettingsControlGroup className='space-y-4 p-4'>
            <div className='space-y-0.5'>
              <h4 className='text-sm font-medium'>
                {t('Invitation Rewards & Rebates')}
              </h4>
              <p className='text-muted-foreground text-xs'>
                {t(
                  'Configure signup rewards, unlock conditions, and recharge commissions.'
                )}
              </p>
            </div>

            {!complianceConfirmed ? (
              <Alert variant='destructive'>
                <AlertDescription>
                  {t(
                    'Non-zero invitation rewards require compliance confirmation in Payment Gateway settings.'
                  )}
                </AlertDescription>
              </Alert>
            ) : null}

            <SettingsFormGrid>
              <FormField
                control={form.control}
                name='QuotaForInviter'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Inviter Reward')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        value={field.value ?? ''}
                        onChange={handleNumberChange(field.onChange)}
                        name={field.name}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Quota given to users who invite others ({{formattedQuota}})',
                        {
                          formattedQuota: formatQuotaInputValue(field.value),
                        }
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name='QuotaForInvitee'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Invitee Reward')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        value={field.value ?? ''}
                        onChange={handleNumberChange(field.onChange)}
                        name={field.name}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormDescription>
                      {t('Quota given to invited users ({{formattedQuota}})', {
                        formattedQuota: formatQuotaInputValue(field.value),
                      })}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name='AffiliateSignupMinRechargeQuota'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Inviter Reward Min Recharge')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min='0'
                        step='1'
                        value={field.value ?? ''}
                        onChange={handleNumberChange(field.onChange)}
                        name={field.name}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Cumulative paid recharge required from an invitee before unlocking the inviter signup reward ({{formattedQuota}}; 0 disables threshold)',
                        {
                          formattedQuota: formatQuotaInputValue(field.value),
                        }
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name='AffiliateSignupFreezeHours'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      {t('Inviter Reward Freeze Period (Hours)')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min='0'
                        max='8760'
                        step='1'
                        value={field.value ?? ''}
                        onChange={handleNumberChange(field.onChange)}
                        name={field.name}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormDescription>
                      {t(
                        'Hours after invitee registration before the inviter signup reward can unlock (0 releases immediately when recharge threshold is met)'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </SettingsFormGrid>

            <div className='border-t pt-4'>
              <SettingsFormGrid>
                <FormField
                  control={form.control}
                  name='AffiliateTopupRebateRate'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Top-up Rebate Rate')}</FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min='0'
                          max='10000'
                          step='1'
                          value={field.value ?? ''}
                          onChange={handleNumberChange(field.onChange)}
                          name={field.name}
                          onBlur={field.onBlur}
                          ref={field.ref}
                        />
                      </FormControl>
                      <FormDescription>
                        {t(
                          'Commission for direct top-ups ({{rate}}; 1000 = 10%)',
                          {
                            rate: formatRebateRate(field.value),
                          }
                        )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='AffiliateRedemptionRebateRate'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Redemption Rebate Rate')}</FormLabel>
                      <FormControl>
                        <Input
                          type='number'
                          min='0'
                          max='10000'
                          step='1'
                          value={field.value ?? ''}
                          onChange={handleNumberChange(field.onChange)}
                          name={field.name}
                          onBlur={field.onBlur}
                          ref={field.ref}
                        />
                      </FormControl>
                      <FormDescription>
                        {t(
                          'Commission for paid redemption codes ({{rate}}; 1000 = 10%)',
                          { rate: formatRebateRate(field.value) }
                        )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </SettingsFormGrid>
            </div>
          </SettingsControlGroup>
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
