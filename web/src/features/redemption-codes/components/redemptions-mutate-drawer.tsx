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
import { Save, X } from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { DateTimePicker } from '@/components/datetime-picker'
import {
  SideDrawerSection,
  sideDrawerContentClassName,
  sideDrawerFooterClassName,
  sideDrawerFormClassName,
  sideDrawerHeaderClassName,
} from '@/components/drawer-layout'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  formatQuotaWithCurrency,
  getCurrencyDisplay,
  getCurrencyLabel,
} from '@/lib/currency'
import {
  formatQuota,
  getEditableQuotaStep,
  parseQuotaFromDollars,
} from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { addTimeToDate } from '@/lib/time'

import {
  createRedemption,
  updateRedemption,
  renameRedemption,
  getRedemption,
} from '../api'
import { REDEMPTION_STATUS, SUCCESS_MESSAGES } from '../constants'
import {
  getRedemptionFormSchema,
  type RedemptionFormValues,
  REDEMPTION_FORM_DEFAULT_VALUES,
  transformFormDataToPayload,
  transformRedemptionToFormDefaults,
} from '../lib'
import {
  createTemplateId,
  loadRedemptionCreateTemplates,
  saveRedemptionCreateTemplates,
  type RedemptionCreateTemplate,
} from '../lib/create-templates'
import type { Redemption } from '../types'
import {
  RedemptionsExportDialog,
  type RedemptionExportData,
} from './redemptions-export-dialog'
import { useRedemptions } from './redemptions-provider'

type RedemptionsMutateDrawerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentRow?: Redemption
}

export function RedemptionsMutateDrawer({
  open,
  onOpenChange,
  currentRow,
}: RedemptionsMutateDrawerProps) {
  const { t } = useTranslation()
  const isUpdate = !!currentRow
  const redemptionId = currentRow?.id
  const isLocked =
    currentRow?.status === REDEMPTION_STATUS.USED ||
    currentRow?.status === REDEMPTION_STATUS.REFUNDED
  const { triggerRefresh } = useRedemptions()
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [createdCodes, setCreatedCodes] = useState<RedemptionExportData | null>(
    null
  )
  const [templates, setTemplates] = useState<RedemptionCreateTemplate[]>(() =>
    loadRedemptionCreateTemplates()
  )
  const [redemptionLoadState, setRedemptionLoadState] = useState<
    'idle' | 'loading' | 'ready' | 'error'
  >('idle')
  const [loadedRedemption, setLoadedRedemption] = useState<Redemption | null>(
    null
  )

  const form = useForm<RedemptionFormValues>({
    resolver: zodResolver(getRedemptionFormSchema(t)),
    defaultValues: REDEMPTION_FORM_DEFAULT_VALUES,
  })

  // Load existing data when updating
  useEffect(() => {
    if (!open) {
      form.reset(REDEMPTION_FORM_DEFAULT_VALUES)
      setRedemptionLoadState('idle')
      setLoadedRedemption(null)
      return
    }

    if (!isUpdate || redemptionId === undefined) {
      form.reset(REDEMPTION_FORM_DEFAULT_VALUES)
      setRedemptionLoadState('ready')
      setLoadedRedemption(null)
      return
    }

    let ignoreResult = false

    form.reset(REDEMPTION_FORM_DEFAULT_VALUES)
    setRedemptionLoadState('loading')
    setLoadedRedemption(null)

    void getRedemption(redemptionId)
      .then((result) => {
        if (ignoreResult) return

        if (
          !result.success ||
          !result.data ||
          result.data.id !== redemptionId
        ) {
          setRedemptionLoadState('error')
          // A failed business response still carries the server reason (for
          // example a code that is no longer available); only fall back to the
          // generic text when the payload has none.
          handleServerError(result, t('Failed to load'))
          return
        }

        form.reset(transformRedemptionToFormDefaults(result.data))
        setLoadedRedemption(result.data)
        setRedemptionLoadState('ready')
      })
      .catch((error: unknown) => {
        if (ignoreResult) return

        setRedemptionLoadState('error')
        handleServerError(error)
      })

    return () => {
      ignoreResult = true
    }
  }, [open, isUpdate, redemptionId, form, t])

  const isUpdateReady =
    !isUpdate ||
    (redemptionLoadState === 'ready' && loadedRedemption?.id === redemptionId)
  const isLoadingRedemption = redemptionLoadState === 'loading'

  const onSubmit = async (data: RedemptionFormValues) => {
    if (isUpdate && (!currentRow || !loadedRedemption || !isUpdateReady)) {
      return
    }

    setIsSubmitting(true)
    try {
      const basePayload = transformFormDataToPayload(data)

      if (isUpdate && currentRow && loadedRedemption) {
        if (isLocked) {
          const result = await renameRedemption(currentRow.id, data.name)
          if (result.success) {
            toast.success(t(SUCCESS_MESSAGES.REDEMPTION_UPDATED))
            onOpenChange(false)
            triggerRefresh()
          }
          return
        }
        const paidQuota =
          loadedRedemption.paid_quota ??
          (loadedRedemption.type === 'paid' ? loadedRedemption.quota : 0)
        const bonusQuota =
          loadedRedemption.bonus_quota ??
          (loadedRedemption.type === 'paid' ? 0 : loadedRedemption.quota)
        if (!form.getFieldState('paid_quota_dollars').isDirty) {
          basePayload.paid_quota = paidQuota
        }
        if (!form.getFieldState('bonus_quota_dollars').isDirty) {
          basePayload.bonus_quota = bonusQuota
        }
        basePayload.quota = basePayload.paid_quota + basePayload.bonus_quota
        const result = await updateRedemption({
          ...basePayload,
          id: currentRow.id,
        })
        if (result.success) {
          toast.success(t(SUCCESS_MESSAGES.REDEMPTION_UPDATED))
          onOpenChange(false)
          triggerRefresh()
        }
      } else {
        // Create mode
        const result = await createRedemption(basePayload)
        if (result.success) {
          const count = result.data?.length || 0
          toast.success(
            count > 1
              ? t('Successfully created {{count}} redemption codes', {
                  count,
                })
              : t(SUCCESS_MESSAGES.REDEMPTION_CREATED)
          )
          onOpenChange(false)
          triggerRefresh()
          // Offer the created codes for export, mirroring the batch flow.
          if (result.data?.length) {
            setCreatedCodes({
              keys: result.data,
              name: basePayload.name,
              quota: formatQuotaWithCurrency(
                basePayload.paid_quota + basePayload.bonus_quota,
                { abbreviate: false }
              ),
            })
          }
        }
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (!isUpdate) {
      const name = form.getValues('name')
      if (!name?.trim()) {
        const quota = parseQuotaFromDollars(
          (form.getValues('paid_quota_dollars') ?? 0) +
            (form.getValues('bonus_quota_dollars') ?? 0)
        )
        form.setValue('name', formatQuota(quota), { shouldValidate: true })
      }
    }

    void form.handleSubmit(onSubmit)(event)
  }

  const handleSetExpiry = (months: number, days: number, hours: number) => {
    const newDate = addTimeToDate(months, days, hours)
    form.setValue('expired_time', newDate ?? undefined)
  }

  const handleApplyTemplate = (template: RedemptionCreateTemplate) => {
    form.setValue('type', template.type, { shouldValidate: true })
    form.setValue('paid_quota_dollars', template.paid, {
      shouldValidate: true,
    })
    form.setValue('bonus_quota_dollars', template.bonus, {
      shouldValidate: true,
    })
    form.setValue(
      'expired_time',
      template.expiryDays
        ? new Date(Date.now() + template.expiryDays * 86400000)
        : undefined
    )
  }

  const handleSaveTemplate = () => {
    const values = form.getValues()
    const expiryDays = values.expired_time
      ? Math.max(
          1,
          Math.ceil((values.expired_time.getTime() - Date.now()) / 86400000)
        )
      : null
    const template: RedemptionCreateTemplate = {
      id: createTemplateId(),
      type: values.type,
      paid: values.paid_quota_dollars ?? 0,
      bonus: values.bonus_quota_dollars ?? 0,
      expiryDays,
    }
    setTemplates((current) => {
      const deduped = current.filter(
        (item) =>
          !(
            item.type === template.type &&
            item.paid === template.paid &&
            item.bonus === template.bonus &&
            item.expiryDays === template.expiryDays
          )
      )
      return saveRedemptionCreateTemplates([...deduped, template])
    })
    toast.success(t('Template saved'))
  }

  const handleRemoveTemplate = (id: string) => {
    setTemplates((current) =>
      saveRedemptionCreateTemplates(current.filter((item) => item.id !== id))
    )
  }

  const { meta: currencyMeta } = getCurrencyDisplay()
  const currencyLabel = getCurrencyLabel()
  const tokensOnly = currencyMeta.kind === 'tokens'
  const quotaStep = getEditableQuotaStep()
  const paidQuotaLabel = t('Paid quota ({{currency}})', {
    currency: currencyLabel,
  })
  const bonusQuotaLabel = t('Bonus quota ({{currency}})', {
    currency: currencyLabel,
  })
  const quotaPlaceholder = tokensOnly
    ? t('Enter quota in tokens')
    : t('Enter quota in {{currency}}', { currency: currencyLabel })
  // oxlint-disable-next-line react/incompatible-library
  const paidQuota = form.watch('paid_quota_dollars') || 0
  const bonusQuota = form.watch('bonus_quota_dollars') || 0
  const selectedType = form.watch('type')
  let submitButtonLabel = t('Save changes')
  if (isLoadingRedemption) {
    submitButtonLabel = t('Loading...')
  } else if (isSubmitting) {
    submitButtonLabel = t('Saving...')
  }

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          className={sideDrawerContentClassName('sm:max-w-[600px]')}
        >
          <SheetHeader className={sideDrawerHeaderClassName()}>
            <SheetTitle>
              {isUpdate
                ? t('Update Redemption Code')
                : t('Create Redemption Code')}
            </SheetTitle>
            <SheetDescription>
              {isUpdate
                ? t('Update the redemption code by providing necessary info.')
                : t(
                    'Add new redemption code(s) by providing necessary info.'
                  )}{' '}
              {t('Click save when you&apos;re done.')}
            </SheetDescription>
          </SheetHeader>
          <Form {...form}>
            <form
              id='redemption-form'
              onSubmit={handleSubmit}
              className={sideDrawerFormClassName()}
              aria-busy={isLoadingRedemption}
            >
              <fieldset
                disabled={!isUpdateReady || isSubmitting}
                className='contents'
              >
                <SideDrawerSection>
                  {isLocked && (
                    <p className='bg-muted/40 text-muted-foreground rounded-md border px-3 py-2 text-sm'>
                      {t(
                        'Used or refunded redemption codes can only be renamed.'
                      )}
                    </p>
                  )}
                  {!isUpdate && (
                    <div className='space-y-2'>
                      <div className='flex items-center justify-between gap-2'>
                        <FormLabel>{t('Quick templates')}</FormLabel>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          onClick={handleSaveTemplate}
                        >
                          <Save className='h-3.5 w-3.5' />
                          {t('Save current')}
                        </Button>
                      </div>
                      {templates.length > 0 ? (
                        <div className='flex flex-wrap gap-2'>
                          {templates.map((template) => {
                            const quotaLabel = formatQuota(
                              parseQuotaFromDollars(
                                template.paid + template.bonus
                              )
                            )
                            let label = `${t(template.type === 'paid' ? 'Paid' : 'Reward')} ${quotaLabel}`
                            if (template.expiryDays) {
                              label += ` · ${t('{{count}} days', { count: template.expiryDays })}`
                            }
                            return (
                              <div
                                key={template.id}
                                className='bg-background inline-flex items-center rounded-md border'
                              >
                                <Button
                                  type='button'
                                  variant='ghost'
                                  size='sm'
                                  className='h-7 rounded-r-none px-2 text-xs'
                                  onClick={() => handleApplyTemplate(template)}
                                >
                                  {label}
                                </Button>
                                <Button
                                  type='button'
                                  variant='ghost'
                                  size='icon-sm'
                                  className='text-muted-foreground size-7 rounded-l-none'
                                  aria-label={t('Delete template')}
                                  onClick={() =>
                                    handleRemoveTemplate(template.id)
                                  }
                                >
                                  <X className='h-3 w-3' />
                                </Button>
                              </div>
                            )
                          })}
                        </div>
                      ) : (
                        <p className='text-muted-foreground text-xs'>
                          {t(
                            'Save common quota, type and expiry combinations for quick reuse.'
                          )}
                        </p>
                      )}
                    </div>
                  )}

                  <FormField
                    control={form.control}
                    name='name'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Name')}</FormLabel>
                        <FormControl>
                          <Input {...field} placeholder={t('Enter a name')} />
                        </FormControl>
                        <FormDescription>
                          {t('Name for this redemption code (1-20 characters)')}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {!isUpdate && (
                    <FormField
                      control={form.control}
                      name='sequential'
                      render={({ field }) => (
                        <FormItem className='flex flex-row items-center gap-2 space-y-0'>
                          <FormControl>
                            <Checkbox
                              checked={field.value}
                              onCheckedChange={(checked) =>
                                field.onChange(checked === true)
                              }
                            />
                          </FormControl>
                          <FormLabel className='font-normal'>
                            {t('Auto-number names (-001, -002...)')}
                          </FormLabel>
                        </FormItem>
                      )}
                    />
                  )}

                  <div className='grid gap-4 sm:grid-cols-2'>
                    <FormField
                      control={form.control}
                      name='paid_quota_dollars'
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{paidQuotaLabel}</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              value={field.value ?? ''}
                              type='number'
                              min='0'
                              step={quotaStep}
                              disabled={selectedType === 'reward' || isLocked}
                              placeholder={quotaPlaceholder}
                              onChange={(e) => {
                                const raw = e.target.value
                                if (raw === '') {
                                  field.onChange(null)
                                  return
                                }
                                const parsed = Number.parseFloat(raw)
                                if (!Number.isNaN(parsed)) {
                                  field.onChange(parsed)
                                }
                              }}
                            />
                          </FormControl>
                          <FormDescription>
                            {t('Paid portion of the code balance')}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name='bonus_quota_dollars'
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{bonusQuotaLabel}</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              value={field.value ?? ''}
                              type='number'
                              min='0'
                              step={quotaStep}
                              disabled={isLocked}
                              placeholder={quotaPlaceholder}
                              onChange={(e) => {
                                const raw = e.target.value
                                if (raw === '') {
                                  field.onChange(null)
                                  return
                                }
                                const parsed = Number.parseFloat(raw)
                                if (!Number.isNaN(parsed)) {
                                  field.onChange(parsed)
                                }
                              }}
                            />
                          </FormControl>
                          <FormDescription>
                            {t('Bonus portion of the code balance')}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <FormDescription>
                    {t('Total quota')}:{' '}
                    {formatQuota(parseQuotaFromDollars(paidQuota + bonusQuota))}
                  </FormDescription>

                  <FormField
                    control={form.control}
                    name='type'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Redemption Code Type')}</FormLabel>
                        <Select
                          items={[
                            { value: 'paid', label: t('Paid code') },
                            { value: 'reward', label: t('Reward code') },
                          ]}
                          value={field.value}
                          disabled={isLocked}
                          onValueChange={(value) => {
                            const nextType =
                              value === 'paid' ? 'paid' : 'reward'
                            if (nextType === 'reward') {
                              form.setValue(
                                'bonus_quota_dollars',
                                paidQuota + bonusQuota,
                                { shouldValidate: true }
                              )
                              form.setValue('paid_quota_dollars', 0, {
                                shouldValidate: true,
                              })
                            }
                            field.onChange(nextType)
                          }}
                        >
                          <FormControl>
                            <SelectTrigger className='w-full'>
                              <SelectValue className='min-w-0 truncate'>
                                {field.value === 'paid'
                                  ? t('Paid code')
                                  : t('Reward code')}
                              </SelectValue>
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectGroup>
                              <SelectItem value='paid'>
                                {t('Paid code')}
                              </SelectItem>
                              <SelectItem value='reward'>
                                {t('Reward code')}
                              </SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                        <FormDescription>
                          {t(
                            'Only paid codes generate referral rebates; reward and raffle codes do not.'
                          )}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name='expired_time'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Expiration Time')}</FormLabel>
                        <div className='flex flex-col gap-2'>
                          <FormControl>
                            <DateTimePicker
                              value={field.value ?? undefined}
                              onChange={(date) =>
                                field.onChange(date ?? undefined)
                              }
                              placeholder={t('Never expires')}
                              disabled={isLocked}
                            />
                          </FormControl>
                          <div className='grid grid-cols-4 gap-1.5 sm:flex sm:gap-2'>
                            <Button
                              type='button'
                              variant='outline'
                              size='sm'
                              disabled={isLocked}
                              onClick={() => handleSetExpiry(0, 0, 0)}
                            >
                              {t('Never')}
                            </Button>
                            <Button
                              type='button'
                              variant='outline'
                              size='sm'
                              disabled={isLocked}
                              onClick={() => handleSetExpiry(1, 0, 0)}
                            >
                              {t('1M')}
                            </Button>
                            <Button
                              type='button'
                              variant='outline'
                              size='sm'
                              disabled={isLocked}
                              onClick={() => handleSetExpiry(0, 7, 0)}
                            >
                              {t('1W')}
                            </Button>
                            <Button
                              type='button'
                              variant='outline'
                              size='sm'
                              disabled={isLocked}
                              onClick={() => handleSetExpiry(0, 1, 0)}
                            >
                              {t('1 Day')}
                            </Button>
                          </div>
                        </div>
                        <FormDescription>
                          {t('Leave empty for never expires')}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {!isUpdate && (
                    <FormField
                      control={form.control}
                      name='count'
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('Quantity')}</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              value={field.value ?? ''}
                              type='number'
                              min='1'
                              max='100'
                              placeholder={t('Number of codes to create')}
                              onChange={(e) => {
                                const raw = e.target.value
                                if (raw === '') {
                                  field.onChange(null)
                                  return
                                }
                                const parsed = Number.parseInt(raw, 10)
                                if (!Number.isNaN(parsed)) {
                                  field.onChange(parsed)
                                }
                              }}
                            />
                          </FormControl>
                          <FormDescription>
                            {t(
                              'Create multiple redemption codes at once (1-100)'
                            )}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  )}
                </SideDrawerSection>
              </fieldset>
            </form>
          </Form>
          <SheetFooter className={sideDrawerFooterClassName()}>
            <SheetClose render={<Button variant='outline' />}>
              {t('Close')}
            </SheetClose>
            <Button
              form='redemption-form'
              type='submit'
              disabled={isSubmitting || !isUpdateReady}
            >
              {submitButtonLabel}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      {createdCodes && (
        <RedemptionsExportDialog
          data={createdCodes}
          onClose={() => setCreatedCodes(null)}
        />
      )}
    </>
  )
}
