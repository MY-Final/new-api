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
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2 } from 'lucide-react'
import {
  type DragEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useFieldArray, useForm, useWatch } from 'react-hook-form'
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  CUSTOM_PAGE_HIGHLIGHT_PRESET_VALUES,
  isCustomPageIcon,
  MAX_CUSTOM_PAGE_NAME_LENGTH,
  MAX_CUSTOM_PAGES,
  parseCustomPagesOption,
  serializeCustomPages,
  type CustomPage,
} from '@/lib/custom-pages'
import { cn } from '@/lib/utils'

import { SettingsForm } from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'
import { CustomPageIconField } from './custom-page-icon-field'

// FormMessage translates the message key without interpolation, so validation
// copy carries the literal limits that MAX_* currently enforce.
const NAME_TOO_LONG_MESSAGE = `Name cannot exceed ${MAX_CUSTOM_PAGE_NAME_LENGTH} characters`

const customPagesSchema = z
  .object({
    pages: z.array(
      z.object({
        name: z
          .string()
          .trim()
          .min(1, 'Name is required')
          .max(MAX_CUSTOM_PAGE_NAME_LENGTH, NAME_TOO_LONG_MESSAGE),
        url: z
          .string()
          .trim()
          .min(1, 'URL is required')
          .refine(
            (value) => /^https?:\/\/\S+$/i.test(value.trim()),
            'URL must start with http:// or https://'
          ),
        icon: z
          .string()
          .refine(
            (value) => value === '' || isCustomPageIcon(value),
            'Unsupported page icon'
          )
          .optional(),
        adminOnly: z.boolean(),
        highlight: z.boolean(),
        highlightColor: z
          .string()
          .refine(
            (value) =>
              value === '' ||
              CUSTOM_PAGE_HIGHLIGHT_PRESET_VALUES.includes(value) ||
              /^#[0-9a-f]{6}$/i.test(value),
            'Unsupported highlight color'
          )
          .optional(),
        inWallet: z.boolean(),
      })
    ),
  })
  .superRefine((values, ctx) => {
    if (values.pages.length > MAX_CUSTOM_PAGES) {
      ctx.addIssue({
        code: 'custom',
        path: ['pages'],
        message: 'Too many custom pages',
      })
      return
    }
    const urls = new Set<string>()
    values.pages.forEach((page, index) => {
      const url = page.url.trim().toLowerCase()
      if (urls.has(url)) {
        ctx.addIssue({
          code: 'custom',
          path: ['pages', index, 'url'],
          message: 'Page URLs must be unique',
        })
      }
      urls.add(url)
    })
  })

type CustomPagesFormValues = z.infer<typeof customPagesSchema>

type CustomPagesSectionProps = {
  value: string
  initialSerialized: string
}

const isHexColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

const toFormValues = (pages: CustomPage[]): CustomPagesFormValues => ({
  pages: pages.map((page) => ({ ...page })),
})

export function CustomPagesSection({
  value,
  initialSerialized,
}: CustomPagesSectionProps) {
  const { t } = useTranslation()
  const updateOption = useUpdateOption()
  const formDefaults = useMemo(
    () => toFormValues(parseCustomPagesOption(value)),
    [value]
  )

  const form = useForm<CustomPagesFormValues>({
    resolver: zodResolver(customPagesSchema),
    defaultValues: formDefaults,
  })

  useEffect(() => {
    form.reset(formDefaults)
  }, [formDefaults, form])

  const pages = useFieldArray({ control: form.control, name: 'pages' })
  const watchedPages = useWatch({ control: form.control, name: 'pages' })
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)
  const draggingIndexRef = useRef<number | null>(null)
  const handleRefs = useRef(new Map<string, HTMLDivElement>())

  const canDrag = pages.fields.length > 1 && !updateOption.isPending

  const resetDragState = () => {
    draggingIndexRef.current = null
    setDraggingIndex(null)
    setDragOverIndex(null)
  }

  const handleDragStart = (event: DragEvent<HTMLDivElement>, index: number) => {
    if (!canDrag) {
      event.preventDefault()
      return
    }
    draggingIndexRef.current = index
    setDraggingIndex(index)
    setDragOverIndex(index)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
    if (typeof event.dataTransfer.setDragImage === 'function') {
      const current = form.getValues(`pages.${index}`)
      const label =
        current?.name?.trim() || current?.url?.trim() || t('Custom Pages')
      const preview = document.createElement('div')
      preview.className =
        'bg-popover text-popover-foreground pointer-events-none fixed -top-[9999px] -left-[9999px] max-w-72 truncate rounded-lg border px-3 py-2 text-sm font-medium shadow-md'
      preview.textContent = label
      document.body.append(preview)
      event.dataTransfer.setDragImage(preview, 20, 18)
      requestAnimationFrame(() => preview.remove())
    }
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>, index: number) => {
    if (draggingIndexRef.current === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (dragOverIndex !== index) {
      setDragOverIndex(index)
    }
  }

  const handleDragLeave = (event: DragEvent<HTMLDivElement>, index: number) => {
    if (draggingIndexRef.current === null) return
    const nextTarget = event.relatedTarget as Node | null
    if (nextTarget && event.currentTarget.contains(nextTarget)) return
    if (dragOverIndex === index) {
      setDragOverIndex(null)
    }
  }

  const handleDrop = (
    event: DragEvent<HTMLDivElement>,
    targetIndex: number
  ) => {
    event.preventDefault()
    const fromIndex =
      draggingIndexRef.current ??
      Number.parseInt(event.dataTransfer.getData('text/plain'), 10)
    resetDragState()
    if (
      !Number.isInteger(fromIndex) ||
      fromIndex < 0 ||
      fromIndex >= pages.fields.length ||
      fromIndex === targetIndex
    ) {
      return
    }
    pages.move(fromIndex, targetIndex)
  }

  const handleDragKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    index: number,
    fieldId: string
  ) => {
    if (!canDrag) return
    if (event.key === 'ArrowUp' && index > 0) {
      event.preventDefault()
      pages.move(index, index - 1)
      requestAnimationFrame(() => handleRefs.current.get(fieldId)?.focus())
    } else if (event.key === 'ArrowDown' && index < pages.fields.length - 1) {
      event.preventDefault()
      pages.move(index, index + 1)
      requestAnimationFrame(() => handleRefs.current.get(fieldId)?.focus())
    }
  }

  const onSubmit = async (values: CustomPagesFormValues) => {
    const serialized = serializeCustomPages(
      values.pages.map((page) => {
        const icon = page.icon?.trim()
        const highlightColor = page.highlightColor?.trim()
        return {
          name: page.name.trim(),
          url: page.url.trim(),
          ...(icon ? { icon } : {}),
          adminOnly: page.adminOnly,
          highlight: page.highlight,
          ...(highlightColor
            ? { highlightColor: highlightColor.toLowerCase() }
            : {}),
          inWallet: page.inWallet,
        }
      })
    )
    if (serialized === initialSerialized) return

    await updateOption.mutateAsync({ key: 'CustomPages', value: serialized })
  }

  const colorOptions = [
    { value: '', label: t('Default'), swatch: 'bg-amber-400' },
    { value: 'blue', label: t('Blue'), swatch: 'bg-blue-500' },
    { value: 'green', label: t('Green'), swatch: 'bg-green-500' },
    { value: 'purple', label: t('Purple'), swatch: 'bg-purple-500' },
    { value: 'orange', label: t('Orange'), swatch: 'bg-orange-500' },
    { value: 'red', label: t('Red'), swatch: 'bg-red-500' },
    { value: 'cyan', label: t('Cyan'), swatch: 'bg-cyan-500' },
    { value: 'teal', label: t('Teal'), swatch: 'bg-teal-500' },
    { value: 'emerald', label: t('Emerald'), swatch: 'bg-emerald-500' },
    { value: 'lime', label: t('Lime'), swatch: 'bg-lime-500' },
    { value: 'pink', label: t('Pink'), swatch: 'bg-pink-500' },
    { value: 'rose', label: t('Rose'), swatch: 'bg-rose-500' },
    { value: 'indigo', label: t('Indigo'), swatch: 'bg-indigo-500' },
    { value: 'slate', label: t('Slate'), swatch: 'bg-slate-500' },
    {
      value: 'sunset',
      label: t('Sunset'),
      swatch: 'bg-linear-to-r from-orange-400 to-pink-500',
    },
    {
      value: 'ocean',
      label: t('Ocean'),
      swatch: 'bg-linear-to-r from-cyan-400 to-blue-500',
    },
    {
      value: 'aurora',
      label: t('Aurora'),
      swatch: 'bg-linear-to-r from-emerald-400 via-cyan-400 to-violet-500',
    },
    {
      value: 'rainbow',
      label: t('Rainbow'),
      swatch: 'bg-linear-to-r from-rose-400 via-amber-300 to-sky-500',
    },
  ]

  return (
    <SettingsSection title={t('Custom Pages')}>
      <Form {...form}>
        <SettingsForm onSubmit={form.handleSubmit(onSubmit)}>
          <SettingsPageFormActions
            onSave={form.handleSubmit(onSubmit)}
            onReset={() => form.reset(toFormValues([]))}
            isSaving={updateOption.isPending}
            resetLabel='Clear all pages'
            saveLabel='Save custom pages'
          />

          <div className='min-w-0 space-y-3'>
            <div className='space-y-1'>
              <p className='text-sm font-medium'>{t('Embedded pages')}</p>
              <p className='text-muted-foreground text-sm'>
                {t(
                  'Each entry adds a sidebar menu item that opens the URL inside the console. Pages that refuse to be embedded can be opened in a new tab.'
                )}
              </p>
              <p className='text-muted-foreground text-sm'>
                {t('Pages shown in the wallet are removed from the sidebar.')}
              </p>
            </div>

            {pages.fields.length === 0 && (
              <p className='text-muted-foreground rounded-lg border border-dashed px-3 py-6 text-center text-sm'>
                {t('No custom pages yet. Add one to show it in the sidebar.')}
              </p>
            )}

            {pages.fields.length > 0 && (
              <div className='min-w-0 space-y-3 py-1'>
                {pages.fields.map((field, index) => {
                  const isDragging = draggingIndex === index
                  let dropPosition: 'before' | 'after' | undefined
                  if (
                    draggingIndex !== null &&
                    dragOverIndex === index &&
                    draggingIndex !== index
                  ) {
                    dropPosition = draggingIndex > index ? 'before' : 'after'
                  }

                  const isHighlightDisabled =
                    !watchedPages?.[index]?.highlight || updateOption.isPending

                  return (
                    <div
                      key={field.id}
                      data-custom-page-item=''
                      data-dragging={isDragging ? 'true' : undefined}
                      data-drop-position={dropPosition}
                      onDragOver={(event) => handleDragOver(event, index)}
                      onDragLeave={(event) => handleDragLeave(event, index)}
                      onDrop={(event) => handleDrop(event, index)}
                      className={cn(
                        'bg-card relative flex min-w-0 gap-2 rounded-lg border p-3 transition-colors',
                        isDragging &&
                          'border-primary/50 border-dashed opacity-40',
                        dropPosition && 'border-primary/40'
                      )}
                    >
                      {dropPosition && (
                        <div
                          aria-hidden='true'
                          className={cn(
                            'bg-primary pointer-events-none absolute inset-x-3 h-0.5 rounded-full',
                            dropPosition === 'before'
                              ? '-top-[7px]'
                              : '-bottom-[7px]'
                          )}
                        />
                      )}
                      <div
                        ref={(node) => {
                          if (node) {
                            handleRefs.current.set(field.id, node)
                          } else {
                            handleRefs.current.delete(field.id)
                          }
                        }}
                        role='button'
                        tabIndex={canDrag ? 0 : -1}
                        draggable={canDrag}
                        aria-disabled={!canDrag}
                        aria-label={t('Drag to reorder')}
                        title={t('Drag to reorder')}
                        onDragStart={(event) => handleDragStart(event, index)}
                        onDragEnd={resetDragState}
                        onKeyDown={(event) =>
                          handleDragKeyDown(event, index, field.id)
                        }
                        className={cn(
                          'text-muted-foreground focus-visible:ring-ring flex shrink-0 items-center justify-center rounded-md px-1 transition-colors select-none focus-visible:ring-2 focus-visible:outline-none',
                          canDrag
                            ? 'hover:bg-muted hover:text-foreground cursor-grab active:cursor-grabbing'
                            : 'cursor-not-allowed opacity-40'
                        )}
                      >
                        <GripVertical className='size-4' aria-hidden='true' />
                      </div>
                      <div className='min-w-0 flex-1 space-y-3'>
                        <div className='grid min-w-0 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto_auto] md:items-start'>
                          <FormField
                            control={form.control}
                            name={`pages.${index}.name`}
                            render={({ field: nameField }) => (
                              <FormItem className='min-w-0'>
                                <FormLabel>{t('Menu name')}</FormLabel>
                                <FormControl>
                                  <Input
                                    {...nameField}
                                    placeholder={t('Status page')}
                                    autoComplete='off'
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={form.control}
                            name={`pages.${index}.url`}
                            render={({ field: urlField }) => (
                              <FormItem className='min-w-0'>
                                <FormLabel>{t('URL')}</FormLabel>
                                <FormControl>
                                  <Input
                                    {...urlField}
                                    placeholder='https://status.example.com'
                                    autoComplete='off'
                                    inputMode='url'
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={form.control}
                            name={`pages.${index}.icon`}
                            render={({ field: iconField }) => (
                              <FormItem className='min-w-0'>
                                <FormLabel>{t('Menu icon')}</FormLabel>
                                <FormControl>
                                  <CustomPageIconField
                                    value={iconField.value}
                                    disabled={updateOption.isPending}
                                    onBlur={iconField.onBlur}
                                    onChange={iconField.onChange}
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <div className='flex items-center gap-1 md:pt-5.5'>
                            <Button
                              type='button'
                              variant='ghost'
                              size='icon'
                              aria-label={t('Move up')}
                              disabled={index === 0 || updateOption.isPending}
                              onClick={() => pages.move(index, index - 1)}
                            >
                              <ArrowUp className='size-4' aria-hidden='true' />
                            </Button>
                            <Button
                              type='button'
                              variant='ghost'
                              size='icon'
                              aria-label={t('Move down')}
                              disabled={
                                index === pages.fields.length - 1 ||
                                updateOption.isPending
                              }
                              onClick={() => pages.move(index, index + 1)}
                            >
                              <ArrowDown
                                className='size-4'
                                aria-hidden='true'
                              />
                            </Button>
                            <Button
                              type='button'
                              variant='ghost'
                              size='icon'
                              aria-label={t('Remove page')}
                              onClick={() => pages.remove(index)}
                            >
                              <Trash2 className='size-4' aria-hidden='true' />
                            </Button>
                          </div>
                        </div>

                        <div className='border-border/50 flex flex-wrap items-end gap-x-5 gap-y-3 border-t pt-2.5'>
                          <FormField
                            control={form.control}
                            name={`pages.${index}.adminOnly`}
                            render={({ field: adminField }) => (
                              <FormItem>
                                <FormLabel>{t('Admins only')}</FormLabel>
                                <div className='flex h-8 items-center'>
                                  <FormControl>
                                    <Switch
                                      checked={adminField.value}
                                      onCheckedChange={adminField.onChange}
                                    />
                                  </FormControl>
                                </div>
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={form.control}
                            name={`pages.${index}.highlight`}
                            render={({ field: highlightField }) => (
                              <FormItem>
                                <FormLabel>
                                  {t('Highlight in sidebar')}
                                </FormLabel>
                                <div className='flex h-8 items-center'>
                                  <FormControl>
                                    <Switch
                                      checked={highlightField.value}
                                      onCheckedChange={highlightField.onChange}
                                    />
                                  </FormControl>
                                </div>
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={form.control}
                            name={`pages.${index}.inWallet`}
                            render={({ field: walletField }) => (
                              <FormItem>
                                <FormLabel>{t('Show in wallet')}</FormLabel>
                                <div className='flex h-8 items-center'>
                                  <FormControl>
                                    <Switch
                                      checked={walletField.value}
                                      onCheckedChange={(checked) => {
                                        walletField.onChange(checked)
                                        // The wallet has one shop panel; enabling this
                                        // page turns the flag off for the others.
                                        if (checked) {
                                          pages.fields.forEach(
                                            (_, otherIndex) => {
                                              if (otherIndex !== index) {
                                                form.setValue(
                                                  `pages.${otherIndex}.inWallet`,
                                                  false
                                                )
                                              }
                                            }
                                          )
                                        }
                                      }}
                                    />
                                  </FormControl>
                                </div>
                              </FormItem>
                            )}
                          />
                          <FormField
                            control={form.control}
                            name={`pages.${index}.highlightColor`}
                            render={({ field: colorField }) => (
                              <FormItem className='min-w-0'>
                                <FormLabel>{t('Highlight color')}</FormLabel>
                                <div className='flex flex-wrap items-center gap-2'>
                                  <Select
                                    items={colorOptions}
                                    name={colorField.name}
                                    value={colorField.value ?? ''}
                                    onValueChange={colorField.onChange}
                                    disabled={isHighlightDisabled}
                                  >
                                    <FormControl>
                                      <SelectTrigger
                                        ref={colorField.ref}
                                        onBlur={colorField.onBlur}
                                        className='w-40'
                                      >
                                        <SelectValue>
                                          {(value) => {
                                            const selected = colorOptions.find(
                                              (option) => option.value === value
                                            )
                                            if (
                                              !selected &&
                                              isHexColor(value)
                                            ) {
                                              return (
                                                <span className='flex items-center gap-2'>
                                                  <span
                                                    aria-hidden='true'
                                                    className='size-3 shrink-0 rounded-full'
                                                    style={{
                                                      backgroundColor: value,
                                                    }}
                                                  />
                                                  {value}
                                                </span>
                                              )
                                            }
                                            const fallback =
                                              selected ?? colorOptions[0]
                                            return (
                                              <span className='flex items-center gap-2'>
                                                <span
                                                  aria-hidden='true'
                                                  className={`size-3 shrink-0 rounded-full ${fallback.swatch}`}
                                                />
                                                {fallback.label}
                                              </span>
                                            )
                                          }}
                                        </SelectValue>
                                      </SelectTrigger>
                                    </FormControl>
                                    <SelectContent alignItemWithTrigger={false}>
                                      <SelectGroup>
                                        {isHexColor(colorField.value) &&
                                          !colorOptions.some(
                                            (option) =>
                                              option.value === colorField.value
                                          ) && (
                                            <SelectItem
                                              value={colorField.value ?? ''}
                                            >
                                              <span className='flex items-center gap-2'>
                                                <span
                                                  aria-hidden='true'
                                                  className='size-3 shrink-0 rounded-full'
                                                  style={{
                                                    backgroundColor:
                                                      colorField.value,
                                                  }}
                                                />
                                                {colorField.value}
                                              </span>
                                            </SelectItem>
                                          )}
                                        {colorOptions.map((option) => (
                                          <SelectItem
                                            key={option.value}
                                            value={option.value}
                                          >
                                            <span className='flex items-center gap-2'>
                                              <span
                                                aria-hidden='true'
                                                className={`size-3 shrink-0 rounded-full ${option.swatch}`}
                                              />
                                              {option.label}
                                            </span>
                                          </SelectItem>
                                        ))}
                                      </SelectGroup>
                                    </SelectContent>
                                  </Select>
                                  <input
                                    type='color'
                                    aria-label={t('Custom color')}
                                    className='h-8 w-9 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5'
                                    value={
                                      isHexColor(colorField.value)
                                        ? colorField.value
                                        : '#3b82f6'
                                    }
                                    disabled={isHighlightDisabled}
                                    onChange={(event) =>
                                      colorField.onChange(event.target.value)
                                    }
                                  />
                                  <Input
                                    aria-label={t('Custom color')}
                                    placeholder='#RRGGBB'
                                    maxLength={7}
                                    className='w-28 font-mono'
                                    value={colorField.value ?? ''}
                                    disabled={isHighlightDisabled}
                                    onChange={(event) =>
                                      colorField.onChange(
                                        event.target.value.trim()
                                      )
                                    }
                                  />
                                </div>
                              </FormItem>
                            )}
                          />
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            <div className='flex flex-wrap items-center gap-3'>
              <Button
                type='button'
                variant='outline'
                size='sm'
                disabled={pages.fields.length >= MAX_CUSTOM_PAGES}
                onClick={() =>
                  pages.append({
                    name: '',
                    url: '',
                    icon: '',
                    adminOnly: false,
                    highlight: false,
                    inWallet: false,
                  })
                }
              >
                <Plus className='size-4' aria-hidden='true' />
                {t('Add page')}
              </Button>
              <span className='text-muted-foreground text-sm'>
                {t('You can add up to {{max}} pages.', {
                  max: MAX_CUSTOM_PAGES,
                })}
              </span>
            </div>
            <FormDescription>
              {t(
                'Menu names and URLs must be unique; admin-only page URLs are sent only to administrators.'
              )}
            </FormDescription>
          </div>
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
