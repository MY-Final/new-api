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
import { ImageIcon, Plus, Trash2 } from 'lucide-react'
import { useFieldArray, type Resolver } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import * as z from 'zod'

import { Button } from '@/components/ui/button'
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
import { Textarea } from '@/components/ui/textarea'
import {
  MAX_CONTACT_ENTRIES,
  MAX_CONTACT_LABEL_LENGTH,
  MAX_CONTACT_VALUE_LENGTH,
  isValidContactLink,
  serializeContactEntries,
  type ContactEntry,
} from '@/lib/contact-entries'

import {
  SettingsFormGrid,
  SettingsFormGridItem,
  SettingsForm,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useSettingsForm } from '../hooks/use-settings-form'
import { useUpdateOption } from '../hooks/use-update-option'
import {
  ContactQRCodeError,
  encodeContactQRCode,
} from '../utils/contact-qrcode'

export type ContactFormValues = {
  contact: {
    title: string
    description: string
    entries: ContactEntry[]
    qrcode: string
  }
}

type ContactSectionProps = {
  defaultValues: ContactFormValues
}

export function ContactSection({ defaultValues }: ContactSectionProps) {
  const { t } = useTranslation()
  const updateOption = useUpdateOption()

  const schema = z.object({
    contact: z.object({
      title: z.string().optional(),
      description: z.string().optional(),
      entries: z
        .array(
          z.object({
            label: z
              .string()
              .trim()
              .min(1, {
                error: () => t('Contact method name is required'),
              })
              .max(MAX_CONTACT_LABEL_LENGTH, {
                error: () =>
                  t('Contact method name cannot exceed 64 characters'),
              }),
            value: z
              .string()
              .trim()
              .max(MAX_CONTACT_VALUE_LENGTH, {
                error: () =>
                  t('Contact method value cannot exceed 500 characters'),
              }),
            url: z
              .string()
              .trim()
              .refine((value) => !value || isValidContactLink(value), {
                error: () =>
                  t('Provide a valid URL starting with http:// or https://'),
              }),
          })
        )
        .max(MAX_CONTACT_ENTRIES, {
          error: () => t('At most 10 contact methods are allowed'),
        }),
      qrcode: z.string().optional(),
    }),
  })

  const { form, handleSubmit, handleReset, isDirty, isSubmitting } =
    useSettingsForm<ContactFormValues>({
      resolver: zodResolver(schema) as Resolver<
        ContactFormValues,
        unknown,
        ContactFormValues
      >,
      defaultValues,
      onSubmit: async (data, changedFields) => {
        const entriesChanged = Object.keys(changedFields).some(
          (key) =>
            key === 'contact.entries' || key.startsWith('contact.entries.')
        )
        if (entriesChanged) {
          await updateOption.mutateAsync({
            key: 'contact.entries',
            value: serializeContactEntries(data.contact.entries),
          })
        }

        for (const [key, value] of Object.entries(changedFields)) {
          if (key === 'contact.entries' || key.startsWith('contact.entries.')) {
            continue
          }
          await updateOption.mutateAsync({
            key,
            value: typeof value === 'string' ? value : String(value ?? ''),
          })
        }
      },
    })

  const entries = useFieldArray({
    control: form.control,
    name: 'contact.entries',
  })

  const handleQRCodeFile = async (file: File | undefined) => {
    if (!file) return
    try {
      const dataURI = await encodeContactQRCode(file)
      form.setValue('contact.qrcode', dataURI, { shouldDirty: true })
      form.clearErrors('contact.qrcode')
    } catch (error) {
      let message = t('Failed to read the image file.')
      if (error instanceof ContactQRCodeError) {
        message =
          error.reason === 'too_large'
            ? t('Image exceeds the 512 KiB limit.')
            : t('Image must be a PNG or JPEG file.')
      }
      form.setError('contact.qrcode', { message })
    }
  }

  return (
    <SettingsSection title={t('Contact Information')}>
      <Form {...form}>
        <SettingsForm onSubmit={handleSubmit}>
          <SettingsPageFormActions
            onSave={handleSubmit}
            onReset={handleReset}
            isSaving={isSubmitting || updateOption.isPending}
            isResetDisabled={!isDirty}
          />
          <SettingsFormGrid>
            <FormField
              control={form.control}
              name='contact.title'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Contact title')}</FormLabel>
                  <FormControl>
                    <Input
                      placeholder={t('Contact Us')}
                      autoComplete='off'
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    {t('Leave empty to use the default text.')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='contact.description'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Contact description')}</FormLabel>
                  <FormControl>
                    <Textarea rows={2} autoComplete='off' {...field} />
                  </FormControl>
                  <FormDescription>
                    {t('Leave empty to use the default text.')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <SettingsFormGridItem span='full'>
              <div className='space-y-3'>
                <div className='space-y-1'>
                  <p className='text-sm font-medium'>{t('Contact methods')}</p>
                  <p className='text-muted-foreground text-sm'>
                    {t(
                      'Each row is one contact method, for example QQ, Telegram or email. A row with a link opens it in a new tab.'
                    )}
                  </p>
                </div>

                {entries.fields.length === 0 && (
                  <p className='text-muted-foreground rounded-lg border border-dashed px-3 py-6 text-center text-sm'>
                    {t(
                      'No contact methods yet. Add one to show it on the contact page.'
                    )}
                  </p>
                )}

                {entries.fields.map((field, index) => (
                  <div
                    key={field.id}
                    className='grid gap-3 rounded-lg border p-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_auto]'
                  >
                    <FormField
                      control={form.control}
                      name={`contact.entries.${index}.label`}
                      render={({ field: labelField }) => (
                        <FormItem>
                          <FormLabel>{t('Name')}</FormLabel>
                          <FormControl>
                            <Input
                              {...labelField}
                              placeholder={t('QQ')}
                              autoComplete='off'
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={`contact.entries.${index}.value`}
                      render={({ field: valueField }) => (
                        <FormItem>
                          <FormLabel>{t('Value')}</FormLabel>
                          <FormControl>
                            <Input
                              {...valueField}
                              placeholder={t('e.g., 123456789')}
                              autoComplete='off'
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={`contact.entries.${index}.url`}
                      render={({ field: urlField }) => (
                        <FormItem>
                          <FormLabel>{t('URL')}</FormLabel>
                          <FormControl>
                            <Input
                              {...urlField}
                              placeholder='https://example.com'
                              autoComplete='off'
                              inputMode='url'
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
                        aria-label={t('Remove contact method')}
                        onClick={() => entries.remove(index)}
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
                  disabled={entries.fields.length >= MAX_CONTACT_ENTRIES}
                  onClick={() =>
                    entries.append({ label: '', value: '', url: '' })
                  }
                >
                  <Plus className='size-4' aria-hidden='true' />
                  {t('Add method')}
                </Button>
              </div>
            </SettingsFormGridItem>
            <SettingsFormGridItem span='full'>
              <FormField
                control={form.control}
                name='contact.qrcode'
                render={({ field }) => (
                  <FormItem data-settings-form-span='full'>
                    <FormLabel>{t('QR code image')}</FormLabel>
                    <div className='flex flex-wrap items-center gap-3'>
                      {field.value ? (
                        <img
                          src={field.value}
                          alt={t('QR code image')}
                          className='bg-muted/30 size-16 rounded-md border object-contain p-1'
                        />
                      ) : (
                        <span className='bg-muted/30 text-muted-foreground flex size-16 items-center justify-center rounded-md border'>
                          <ImageIcon className='size-5' aria-hidden='true' />
                        </span>
                      )}
                      <Input
                        type='file'
                        accept='image/png,image/jpeg,.png,.jpg,.jpeg'
                        aria-label={t('QR code image')}
                        className='max-w-72'
                        onChange={(event) => {
                          void handleQRCodeFile(event.target.files?.[0])
                          event.target.value = ''
                        }}
                      />
                      {field.value ? (
                        <Button
                          type='button'
                          variant='ghost'
                          size='sm'
                          onClick={() => field.onChange('')}
                        >
                          {t('Remove')}
                        </Button>
                      ) : null}
                    </div>
                    <FormDescription>
                      {t(
                        'PNG or JPEG, up to 512 KiB. Leave empty to hide the QR code.'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </SettingsFormGridItem>
          </SettingsFormGrid>
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
