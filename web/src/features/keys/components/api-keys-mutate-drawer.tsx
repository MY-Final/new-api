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
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, KeyRound, Minus, Plus, Settings2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useForm, useWatch, type SubmitErrorHandler } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { DateTimePicker } from '@/components/datetime-picker'
import { Dialog } from '@/components/dialog'
import { sideDrawerSwitchItemClassName } from '@/components/drawer-layout'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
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
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { RelatedPolicyLink } from '@/features/system-settings/request-policies/related-policy-link'
import { useStatus } from '@/hooks/use-status'
import { getUserModels } from '@/lib/api'
import { getCurrencyDisplay, getCurrencyLabel } from '@/lib/currency'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import {
  createApiKey,
  updateApiKey,
  getApiKey,
  getTokenAutoGroups,
} from '../api'
import { ERROR_MESSAGES, SUCCESS_MESSAGES } from '../constants'
import { useApiKeyGroupOptions } from '../hooks/use-api-key-group-options'
import {
  getApiKeyFormSchema,
  type ApiKeyFormValues,
  getApiKeyFormDefaultValues,
  transformFormDataToPayload,
  transformApiKeyToFormDefaults,
} from '../lib'
import type { ApiKey, CreatedApiKey } from '../types'
import { ApiKeyColorPicker } from './api-key-color-picker'
import { ApiKeyGroupCombobox } from './api-key-group-combobox'
import { useApiKeys } from './api-keys-provider'
import { AutoGroupOrderEditor } from './auto-group-order-editor'

type ApiKeyMutateDrawerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentRow?: ApiKey
}

export function ApiKeysMutateDrawer({
  open,
  onOpenChange,
  currentRow,
}: ApiKeyMutateDrawerProps) {
  const { t } = useTranslation()
  const isUpdate = !!currentRow
  const currentRowId = currentRow?.id
  const { triggerRefresh, setOpen, setCreatedKeys } = useApiKeys()
  const { status, loading: statusLoading } = useStatus()
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [quotaOpen, setQuotaOpen] = useState(false)
  const accessPanel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (advancedOpen) {
      accessPanel.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [advancedOpen])
  const [initializedTarget, setInitializedTarget] = useState<string | null>(
    null
  )
  const defaultUseAutoGroup = status?.default_use_auto_group === true

  // Fetch models
  const { data: modelsData } = useQuery({
    queryKey: ['user-models'],
    queryFn: async () => requireServerSuccess(await getUserModels()),
    enabled: open,
    staleTime: 0,
  })

  const {
    options: groups,
    isFetched: groupsFetched,
    isFetching: groupsFetching,
  } = useApiKeyGroupOptions(open)

  const {
    data: apiKeyData,
    isFetched: apiKeyFetched,
    isFetching: apiKeyFetching,
  } = useQuery({
    queryKey: ['api-key', currentRowId],
    queryFn: async () =>
      requireServerSuccess(await getApiKey(currentRowId ?? 0)),
    enabled: open && isUpdate && currentRowId !== undefined,
    staleTime: 0,
  })

  const {
    data: autoGroupsData,
    isFetched: autoGroupsFetched,
    isFetching: autoGroupsFetching,
  } = useQuery({
    queryKey: ['token-auto-groups'],
    queryFn: async () => requireServerSuccess(await getTokenAutoGroups()),
    enabled: open,
    staleTime: 0,
  })

  const models = modelsData?.data || []
  const backendHasAuto = groups.some((g) => g.value === 'auto')
  const availableAutoGroupNames = useMemo(
    () => groups.filter((group) => group.value !== 'auto').map((g) => g.value),
    [groups]
  )
  const globalAutoGroups = useMemo(() => {
    const available = new Set(availableAutoGroupNames)
    return (autoGroupsData?.data?.groups || []).filter((group) =>
      available.has(group)
    )
  }, [autoGroupsData, availableAutoGroupNames])
  const globalAutoGroupOptions = useMemo(() => {
    const groupsByValue = new Map(groups.map((group) => [group.value, group]))
    return globalAutoGroups.flatMap((group) => {
      const option = groupsByValue.get(group)
      return option ? [option] : []
    })
  }, [globalAutoGroups, groups])
  const maxAutoGroups =
    Number.isInteger(autoGroupsData?.data?.max_count) &&
    Number(autoGroupsData?.data?.max_count) > 0
      ? Number(autoGroupsData?.data?.max_count)
      : 5
  const schema = useMemo(
    () => getApiKeyFormSchema(t, maxAutoGroups),
    [t, maxAutoGroups]
  )

  const form = useForm<ApiKeyFormValues>({
    resolver: zodResolver(schema),
    defaultValues: getApiKeyFormDefaultValues(defaultUseAutoGroup),
  })

  const formTarget =
    isUpdate && currentRow ? `update:${currentRow.id}` : 'create'
  const isFormInitialized = initializedTarget === formTarget

  // Keep the form inert until the matching API response has been applied.
  useEffect(() => {
    const target = open ? formTarget : null
    if (initializedTarget === target) return
    if (
      open &&
      (!groupsFetched ||
        groupsFetching ||
        !autoGroupsFetched ||
        autoGroupsFetching)
    ) {
      return
    }
    if (open && isUpdate) {
      if (
        !apiKeyFetched ||
        apiKeyFetching ||
        !apiKeyData?.success ||
        !apiKeyData.data
      ) {
        return
      }
      form.reset(
        transformApiKeyToFormDefaults(
          apiKeyData.data,
          availableAutoGroupNames,
          maxAutoGroups
        )
      )
    } else {
      if (open && statusLoading) return
      form.reset(
        getApiKeyFormDefaultValues(defaultUseAutoGroup && backendHasAuto)
      )
    }
    // oxlint-disable-next-line react/set-state-in-effect -- Readiness must follow the external form.reset, including when reopening a cached key.
    setInitializedTarget(target)
    setAdvancedOpen(false)
    setQuotaOpen(false)
  }, [
    open,
    isUpdate,
    formTarget,
    form,
    defaultUseAutoGroup,
    statusLoading,
    backendHasAuto,
    groupsFetched,
    groupsFetching,
    autoGroupsFetched,
    autoGroupsFetching,
    apiKeyData,
    apiKeyFetched,
    apiKeyFetching,
    availableAutoGroupNames,
    maxAutoGroups,
    initializedTarget,
  ])

  const [selectedGroup, autoGroupsMode, unlimitedQuota] = useWatch({
    control: form.control,
    name: ['group', 'auto_groups_mode', 'unlimited_quota'],
  })

  // Correct group after groups load: if the form value is not in available groups, fall back
  useEffect(() => {
    if (groups.length === 0) return
    const currentGroup = selectedGroup
    if (currentGroup && !groups.some((g) => g.value === currentGroup)) {
      const fallback =
        groups.find((g) => g.value === 'default')?.value ??
        groups[0]?.value ??
        ''
      form.setValue('group', fallback)
      if (currentGroup === 'auto') {
        form.setValue('auto_groups', [])
        form.setValue('auto_groups_mode', 'inherit')
        form.setValue('cross_group_retry', false)
      }
    }
  }, [groups, form, selectedGroup])

  const onSubmit = async (data: ApiKeyFormValues) => {
    setIsSubmitting(true)
    try {
      const basePayload = transformFormDataToPayload(data)

      if (isUpdate && currentRow) {
        const result = await updateApiKey({
          ...basePayload,
          id: currentRow.id,
        })
        if (result.success) {
          toast.success(t(SUCCESS_MESSAGES.API_KEY_UPDATED))
          onOpenChange(false)
          triggerRefresh()
        } else {
          handleServerError(result, t(ERROR_MESSAGES.UPDATE_FAILED))
        }
      } else {
        // Create mode - handle batch creation
        const count = data.tokenCount || 1
        let successCount = 0
        const created: CreatedApiKey[] = []

        for (let i = 0; i < count; i++) {
          const result = await createApiKey({
            ...basePayload,
            name:
              i === 0 && data.name
                ? data.name
                : `${data.name || 'default'}-${Math.random().toString(36).slice(2, 8)}`,
          })
          if (result.success) {
            successCount++
            if (result.data?.key) {
              created.push({
                name: result.data.name || data.name || '',
                key: result.data.key.startsWith('sk-')
                  ? result.data.key
                  : `sk-${result.data.key}`,
              })
            }
          } else {
            handleServerError(result, t(ERROR_MESSAGES.CREATE_FAILED))
            break
          }
        }

        if (successCount > 0) {
          toast.success(
            t('Successfully created {{count}} API Key(s)', {
              count: successCount,
            })
          )
          setCreatedKeys(created)
          setOpen('created')
          triggerRefresh()
        }
      }
    } catch (error) {
      handleServerError(error, t(ERROR_MESSAGES.UNEXPECTED))
    } finally {
      setIsSubmitting(false)
    }
  }

  const onInvalid: SubmitErrorHandler<ApiKeyFormValues> = (errors) => {
    if (
      errors.five_hours ||
      errors.day ||
      errors.week ||
      errors.max_concurrency ||
      errors.allow_user_quota_query
    ) {
      setQuotaOpen(true)
    }
    if (errors.model_limits || errors.allow_ips) {
      setAdvancedOpen(true)
    }
    toast.error(t('Please fix the highlighted fields before saving'))
  }

  const handleSetExpiry = (months: number, days: number, hours: number) => {
    if (months === 0 && days === 0 && hours === 0) {
      form.setValue('expired_time', null)
      return
    }

    const now = new Date()
    now.setMonth(now.getMonth() + months)
    now.setDate(now.getDate() + days)
    now.setHours(now.getHours() + hours)

    form.setValue('expired_time', now)
  }

  const { meta: currencyMeta } = getCurrencyDisplay()
  const currencyLabel = getCurrencyLabel()
  const tokensOnly = currencyMeta.kind === 'tokens'
  const quotaLabel = t('Quota ({{currency}})', { currency: currencyLabel })
  const submitLabel = isUpdate ? t('Save changes') : t('Create API Key')
  const quotaPlaceholder = tokensOnly
    ? t('Enter quota in tokens')
    : t('Enter quota in {{currency}}', { currency: currencyLabel })

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      contentHeight='100%'
      contentClassName='h-[600px] gap-0 overflow-y-hidden rounded-[20px] sm:w-[716px] sm:max-w-[calc(100%-2rem)] sm:pt-5'
      headerClassName='-mx-4 border-b px-4 pb-4 pe-12 sm:-mx-6 sm:px-6 sm:pe-12'
      titleClassName='flex items-center gap-2'
      title={
        <>
          <KeyRound className='size-5' aria-hidden='true' />
          {isUpdate ? t('Update API Key') : t('Create API Key')}
        </>
      }
      descriptionClassName='ps-7'
      description={
        isUpdate
          ? t('Update the API key by providing necessary info.')
          : t('Add a new API key by providing necessary info.')
      }
      bodyClassName='py-4'
      footerClassName='flex-row justify-end bg-transparent py-3 sm:py-4'
      footer={
        <>
          <Button variant='outline' onClick={() => onOpenChange(false)}>
            {t('Cancel')}
          </Button>
          <Button
            type='submit'
            form='api-key-form'
            disabled={!isFormInitialized || isSubmitting}
          >
            {isSubmitting ? t('Saving...') : submitLabel}
          </Button>
        </>
      }
    >
      <Form {...form}>
        <form
          id='api-key-form'
          noValidate
          onSubmit={(event) => form.handleSubmit(onSubmit, onInvalid)(event)}
          aria-busy={!isFormInitialized}
          inert={!isFormInitialized || isSubmitting ? true : undefined}
          className='flex min-w-0 flex-col gap-3'
        >
          <div
            className={cn(
              'grid items-start gap-3',
              !isUpdate &&
                'grid-cols-[minmax(0,1fr)_6rem] sm:grid-cols-[minmax(0,1fr)_9.25rem]'
            )}
          >
            <FormField
              control={form.control}
              name='name'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Name')}</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder={t('Enter a name')} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {!isUpdate && (
              <FormField
                control={form.control}
                name='tokenCount'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Quantity')}</FormLabel>
                    <InputGroup>
                      <InputGroupAddon align='inline-start'>
                        <InputGroupButton
                          size='icon-xs'
                          aria-label={t('Decrease')}
                          disabled={(field.value ?? 1) <= 1}
                          onClick={() => field.onChange((field.value ?? 1) - 1)}
                        >
                          <Minus aria-hidden='true' />
                        </InputGroupButton>
                      </InputGroupAddon>
                      <FormControl>
                        <InputGroupInput
                          {...field}
                          type='number'
                          min={1}
                          className='min-w-0 [appearance:textfield] px-0 text-center tabular-nums [&::-webkit-inner-spin-button]:appearance-none'
                          onChange={(event) =>
                            field.onChange(
                              Number.parseInt(event.target.value, 10) || 1
                            )
                          }
                        />
                      </FormControl>
                      <InputGroupAddon align='inline-end'>
                        <InputGroupButton
                          size='icon-xs'
                          aria-label={t('Increase')}
                          onClick={() => field.onChange((field.value ?? 1) + 1)}
                        >
                          <Plus aria-hidden='true' />
                        </InputGroupButton>
                      </InputGroupAddon>
                    </InputGroup>
                    <FormDescription className='sr-only'>
                      {t(
                        'Create multiple API keys at once (random suffix will be added to names)'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
          </div>

          <FormField
            control={form.control}
            name='group'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Group')}</FormLabel>
                <FormControl>
                  <ApiKeyGroupCombobox
                    options={groups}
                    value={field.value}
                    onValueChange={(group) => {
                      field.onChange(group)
                      if (group === 'auto') {
                        form.setValue('cross_group_retry', true, {
                          shouldDirty: true,
                        })
                        return
                      }
                      form.setValue('cross_group_retry', false, {
                        shouldDirty: true,
                      })
                    }}
                    placeholder={t('Select a group')}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          {selectedGroup === 'auto' && (
            <FormField
              control={form.control}
              name='auto_groups'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Auto group order')}</FormLabel>
                  <FormDescription>
                    {t('Choose and order the groups this API key will try.')}
                  </FormDescription>
                  <FormControl>
                    <AutoGroupOrderEditor
                      value={field.value}
                      mode={autoGroupsMode}
                      options={groups}
                      globalOptions={globalAutoGroupOptions}
                      maxCount={maxAutoGroups}
                      onChange={(value) => {
                        form.setValue('auto_groups_mode', value.mode, {
                          shouldDirty: true,
                          shouldValidate: false,
                        })
                        form.setValue(
                          'auto_groups',
                          value.groups.slice(0, maxAutoGroups),
                          {
                            shouldDirty: true,
                            shouldValidate: true,
                          }
                        )
                      }}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}

          {selectedGroup === 'auto' && (
            <FormField
              control={form.control}
              name='cross_group_retry'
              render={({ field }) => (
                <FormItem className={sideDrawerSwitchItemClassName()}>
                  <div className='flex flex-col gap-0.5'>
                    <FormLabel className='text-sm'>
                      {t('Cross-group retry')}
                    </FormLabel>
                    <FormDescription className='line-clamp-2 text-xs sm:line-clamp-none'>
                      {t(
                        'When enabled, if channels in the current group fail, it will try channels in the next group in order.'
                      )}
                      <RelatedPolicyLink section='routing' />
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch
                      checked={!!field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                </FormItem>
              )}
            />
          )}

          <Collapsible open={quotaOpen} onOpenChange={setQuotaOpen}>
            <div className='grid items-start gap-4 sm:grid-cols-2'>
              <FormField
                control={form.control}
                name='expired_time'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Expiration Time')}</FormLabel>
                    <div className='grid min-w-0 gap-2'>
                      <FormControl>
                        <DateTimePicker
                          value={field.value ?? undefined}
                          onChange={(date) => field.onChange(date ?? null)}
                          placeholder={t('Never expires')}
                          className='min-w-0 [&_input[type=time]]:w-24'
                        />
                      </FormControl>
                      <div className='flex flex-wrap gap-1'>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          className='px-2 text-xs sm:px-3 sm:text-sm'
                          onClick={() => handleSetExpiry(0, 0, 0)}
                        >
                          {t('Never')}
                        </Button>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          className='px-2 text-xs sm:px-3 sm:text-sm'
                          onClick={() => handleSetExpiry(1, 0, 0)}
                        >
                          {t('1 Month')}
                        </Button>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          className='px-2 text-xs sm:px-3 sm:text-sm'
                          onClick={() => handleSetExpiry(0, 1, 0)}
                        >
                          {t('1 Day')}
                        </Button>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          className='px-2 text-xs sm:px-3 sm:text-sm'
                          onClick={() => handleSetExpiry(0, 0, 1)}
                        >
                          {t('1 Hour')}
                        </Button>
                      </div>
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className='grid gap-2'>
                <FormField
                  control={form.control}
                  name='unlimited_quota'
                  render={({ field }) => (
                    <FormItem className='flex flex-row items-center justify-between'>
                      <FormLabel>{t('Unlimited Quota')}</FormLabel>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />
                {unlimitedQuota && (
                  <p className='text-muted-foreground text-xs'>
                    {t('Enable unlimited quota for this API key')}
                  </p>
                )}
                {!unlimitedQuota && (
                  <FormField
                    control={form.control}
                    name='remain_quota_dollars'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{quotaLabel}</FormLabel>
                        <FormControl>
                          <Input
                            {...field}
                            type='number'
                            step={tokensOnly ? 1 : 0.01}
                            placeholder={quotaPlaceholder}
                            onChange={(e) =>
                              field.onChange(
                                Number.parseFloat(e.target.value) || 0
                              )
                            }
                          />
                        </FormControl>
                        <FormDescription>
                          {tokensOnly
                            ? t('Enter the quota amount in tokens')
                            : t('Enter the quota amount in {{currency}}', {
                                currency: currencyLabel,
                              })}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}
                <CollapsibleTrigger
                  render={
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      className='justify-self-start'
                    />
                  }
                >
                  {t('Quota Settings')}
                  <ChevronDown
                    aria-hidden='true'
                    className={cn(
                      'transition-transform',
                      quotaOpen && 'rotate-180'
                    )}
                  />
                </CollapsibleTrigger>
              </div>
            </div>
            <CollapsibleContent>
              <div className='flex flex-col gap-4 pt-3'>
                <div className='grid gap-2'>
                  <div className='text-sm font-medium'>
                    {t('Rolling spending limits')} ({currencyLabel})
                  </div>
                  <div className='grid grid-cols-3 gap-2'>
                    {(['five_hours', 'day', 'week'] as const).map(
                      (window, index) => (
                        <FormField
                          key={window}
                          control={form.control}
                          name={window}
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>
                                {
                                  [t('5 hours'), t('24 hours'), t('7 days')][
                                    index
                                  ]
                                }
                              </FormLabel>
                              <FormControl>
                                <Input
                                  {...field}
                                  type='number'
                                  step='any'
                                  min={0}
                                  placeholder={t('Unlimited')}
                                  value={field.value ?? ''}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      )
                    )}
                  </div>
                </div>
                <div className='grid items-start gap-4 sm:grid-cols-2'>
                  <FormField
                    control={form.control}
                    name='max_concurrency'
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t('Concurrency Limit')}</FormLabel>
                        <FormControl>
                          <Input
                            {...field}
                            type='number'
                            min={0}
                            onChange={(e) =>
                              field.onChange(
                                Number.parseInt(e.target.value, 10) || 0
                              )
                            }
                          />
                        </FormControl>
                        <FormDescription>
                          {t(
                            'Maximum concurrent requests for this API key. 0 means no extra limit.'
                          )}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name='allow_user_quota_query'
                    render={({ field }) => (
                      <FormItem className={sideDrawerSwitchItemClassName()}>
                        <div className='flex flex-col gap-0.5'>
                          <FormLabel className='text-sm'>
                            {t('Allow querying user quota')}
                          </FormLabel>
                          <FormDescription className='text-xs'>
                            {t(
                              "When enabled, this API key can be used to check your account's remaining and used quota."
                            )}
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Switch
                            checked={field.value}
                            onCheckedChange={field.onChange}
                          />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
          <div className='grid items-start gap-4 sm:grid-cols-2'>
            <FormField
              control={form.control}
              name='note'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Note')}</FormLabel>
                  <FormControl>
                    <Textarea
                      {...field}
                      className='h-[68px] resize-none'
                      rows={2}
                      maxLength={200}
                      placeholder={t('Add an optional note')}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='color'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Color')}</FormLabel>
                  <FormControl>
                    <ApiKeyColorPicker
                      value={field.value}
                      onChange={field.onChange}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <Collapsible
            open={advancedOpen}
            onOpenChange={setAdvancedOpen}
            className='border-t pt-2'
          >
            <CollapsibleTrigger
              render={
                <Button
                  type='button'
                  variant='ghost'
                  className='h-auto w-full justify-start gap-2 px-0 text-start whitespace-normal'
                />
              }
            >
              <Settings2 aria-hidden='true' />
              {t('Advanced Settings')}
              <span className='text-muted-foreground hidden text-xs font-normal sm:inline'>
                {t('Set API key access restrictions')}
              </span>
              <ChevronDown
                aria-hidden='true'
                className={cn(
                  'ms-auto transition-transform',
                  advancedOpen && 'rotate-180'
                )}
              />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div
                ref={accessPanel}
                className='grid scroll-mb-4 items-start gap-4 pt-3 sm:grid-cols-2'
              >
                <FormField
                  control={form.control}
                  name='model_limits'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Model Limits')}</FormLabel>
                      <FormControl>
                        <MultiSelect
                          options={models.map((m) => ({
                            label: m,
                            value: m,
                          }))}
                          selected={field.value}
                          onChange={field.onChange}
                          placeholder={t('Select models (empty for allow all)')}
                        />
                      </FormControl>
                      <FormDescription>
                        {t('Limit which models can be used with this key')}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name='allow_ips'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('IP Whitelist (supports CIDR)')}</FormLabel>
                      <FormControl>
                        <Textarea
                          {...field}
                          className='min-h-20 resize-none'
                          placeholder={t(
                            'One IP per line (empty for no restriction)'
                          )}
                          rows={3}
                        />
                      </FormControl>
                      <FormDescription>
                        {t(
                          'Do not over-trust this feature. IP may be spoofed. Please use with nginx, CDN and other gateways.'
                        )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </CollapsibleContent>
          </Collapsible>
        </form>
      </Form>
    </Dialog>
  )
}
