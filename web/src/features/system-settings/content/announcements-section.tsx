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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Pin, Plus, Trash2, Save } from 'lucide-react'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
} from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import * as z from 'zod'

import { StaticDataTable } from '@/components/data-table/static/static-data-table'
import { StaticRowActions } from '@/components/data-table/static/static-row-actions'
import { DateTimePicker } from '@/components/datetime-picker'
import { Dialog } from '@/components/dialog'
import { StatusBadge } from '@/components/status-badge'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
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
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { sortAnnouncements } from '@/features/dashboard/lib/announcements'
import { getAdminPlans } from '@/features/subscriptions/api'
import { getGroups } from '@/features/users/api'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { getCurrencyLabel } from '@/lib/currency'
import dayjs from '@/lib/dayjs'
import {
  formatNumber,
  parseQuotaFromDollars,
  quotaUnitsToDollars,
  formatTimestampRelative,
} from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { SettingsSwitchField } from '../components/settings-form-layout'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'
import { nextReminder, type Reminder } from '../lib/announcement-reminders'
import {
  appendConsoleImages,
  consoleImageFilesFromClipboard,
} from '../lib/console-images'
import { AnnouncementImagesField } from './announcement-images-field'
import { AnnouncementReminders } from './announcement-reminders'

type Announcement = {
  reminders?: Reminder[]
  id: number
  audience?: string
  target?: string
  content: string
  publishDate: string
  type: 'default' | 'ongoing' | 'success' | 'warning' | 'error'
  extra?: string
  pinned: boolean
  images: number[]
}

type AnnouncementsSectionProps = {
  enabled: boolean
  previewCount: number
  data: string
}

const announcementSchema = z.object({
  audience: z.string(),
  target: z.string(),
  content: z.string().min(1, 'This field is required'),
  publishDate: z.string().min(1, 'Publish date is required'),
  type: z.enum(['default', 'ongoing', 'success', 'warning', 'error']),
  extra: z
    .string()
    .max(100, 'Extra must be less than 100 characters')
    .optional(),
  pinned: z.boolean(),
  images: z.array(z.number()).max(9, 'Up to 9 images are allowed'),
})

type AnnouncementFormValues = z.infer<typeof announcementSchema>

const ANNOUNCEMENT_FORM_ID = 'announcement-form'

const typeOptions = [
  {
    value: 'default',
    label: 'Default',
    color: 'bg-gray-500',
    badgeVariant: 'neutral' as const,
  },
  {
    value: 'ongoing',
    label: 'In Progress',
    color: 'bg-blue-500',
    badgeVariant: 'info' as const,
  },
  {
    value: 'success',
    label: 'Success',
    color: 'bg-green-500',
    badgeVariant: 'success' as const,
  },
  {
    value: 'warning',
    label: 'Warning',
    color: 'bg-orange-500',
    badgeVariant: 'warning' as const,
  },
  {
    value: 'error',
    label: 'Error',
    color: 'bg-red-500',
    badgeVariant: 'danger' as const,
  },
]

function parseAnnouncements(data: string): Announcement[] {
  try {
    const parsed: unknown = JSON.parse(data || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.map((item, index) => ({
      ...item,
      id: item.id || index + 1,
      pinned: item.pinned === true,
      images: Array.isArray(item.images)
        ? item.images.filter(
            (value: unknown): value is number =>
              typeof value === 'number' && value > 0
          )
        : [],
    }))
  } catch {
    return []
  }
}

export function AnnouncementsSection({
  enabled,
  previewCount,
  data,
}: AnnouncementsSectionProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const client = useQueryClient()
  const [stats, setStats] = useState<number>()
  const [reminding, setReminding] = useState<Announcement>()
  const [now, setNow] = useState(() => dayjs().unix())
  useEffect(() => {
    const timer = setInterval(() => setNow(dayjs().unix()), 5000)
    return () => clearInterval(timer)
  }, [])
  const updateOption = useUpdateOption()
  const { status } = useStatus()
  const savedAnnouncements = useMemo(() => parseAnnouncements(data), [data])
  const [draft, setDraft] = useState<Announcement[] | null>(null)
  const announcements = draft ?? savedAnnouncements
  const hasChanges = draft !== null
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [showDialog, setShowDialog] = useState(false)
  const [uploadingImages, setUploadingImages] = useState(false)
  const imageUploadPending = useRef(false)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [editingAnnouncement, setEditingAnnouncement] =
    useState<Announcement | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<'single' | 'batch'>('single')

  const form = useForm<AnnouncementFormValues>({
    resolver: zodResolver(announcementSchema),
    defaultValues: {
      content: '',
      publishDate: '',
      type: 'default',
      extra: '',
      pinned: false,
      audience: 'all',
      target: '',
      images: [],
    },
  })

  const audience = useWatch({ control: form.control, name: 'audience' })
  const labels: Record<string, string> = {
    all: t('All users'),
    users: t('User IDs'),
    group: t('User Group'),
    plan: t('Subscription Plan'),
    balance: t('Balance below'),
  }
  const audienceItems = Object.entries(labels).map(([value, label]) => ({
    value,
    label,
  }))
  const typeItems = typeOptions.map((option) => ({
    value: option.value,
    label: (
      <span className='flex items-center gap-2'>
        <span className={`size-3 rounded-full ${option.color}`} />
        {t(option.label)}
      </span>
    ),
  }))
  const choices = useQuery({
    queryKey: ['announcement-targets', audience],
    enabled: showDialog && (audience === 'group' || audience === 'plan'),
    queryFn: async () => {
      if (audience === 'group') {
        return (requireServerSuccess(await getGroups()).data ?? []).map(
          (group) => ({ value: group, label: group })
        )
      }
      return (requireServerSuccess(await getAdminPlans()).data ?? []).map(
        ({ plan }) => ({ value: String(plan.id), label: plan.title })
      )
    },
  })

  const handleSavePreviewCount = async (input: HTMLInputElement) => {
    const count = Number(input.value)
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > 20 ||
      String(count) !== input.value.trim()
    ) {
      toast.error(t('Announcements preview count must be between 1 and 20'))
      input.value = String(previewCount)
      return
    }
    if (count === previewCount) return
    try {
      await updateOption.mutateAsync({
        key: 'console_setting.announcements_preview_count',
        value: count,
      })
    } catch (error) {
      input.value = String(previewCount)
      handleServerError(error, t('Failed to update setting'))
    }
  }

  const handleToggleEnabled = async (checked: boolean) => {
    try {
      await updateOption.mutateAsync({
        key: 'console_setting.announcements_enabled',
        value: checked,
      })
      toast.success(t('Setting saved'))
    } catch (error) {
      handleServerError(error, t('Failed to update setting'))
    }
  }

  const handleAdd = () => {
    setEditingAnnouncement(null)
    form.reset({
      content: '',
      publishDate: new Date().toISOString(),
      type: 'default',
      extra: '',
      pinned: false,
      audience: 'all',
      target: '',
      images: [],
    })
    setShowDialog(true)
  }

  const handleEdit = (announcement: Announcement) => {
    setEditingAnnouncement(announcement)
    form.reset({
      content: announcement.content,
      publishDate: announcement.publishDate,
      type: announcement.type,
      extra: announcement.extra || '',
      pinned: announcement.pinned,
      audience: announcement.audience ?? 'all',
      target:
        announcement.audience === 'balance'
          ? String(quotaUnitsToDollars(Number(announcement.target)))
          : (announcement.target ?? ''),
      images: announcement.images ?? [],
    })
    setShowDialog(true)
  }

  const handleDelete = (announcement: Announcement) => {
    setEditingAnnouncement(announcement)
    setDeleteTarget('single')
    setShowDeleteDialog(true)
  }

  const handleBatchDelete = () => {
    if (selectedIds.length === 0) {
      toast.error(t('Please select items to delete'))
      return
    }
    setDeleteTarget('batch')
    setShowDeleteDialog(true)
  }

  const confirmDelete = () => {
    if (deleteTarget === 'single' && editingAnnouncement) {
      setDraft(
        announcements.filter((item) => item.id !== editingAnnouncement.id)
      )
      toast.success(t('Announcement deleted. Click "Save Settings" to apply.'))
    } else if (deleteTarget === 'batch') {
      setDraft(announcements.filter((item) => !selectedIds.includes(item.id)))
      setSelectedIds([])
      toast.success(
        t('{{count}} announcements deleted. Click "Save Settings" to apply.', {
          count: selectedIds.length,
        })
      )
    }
    setShowDeleteDialog(false)
    setEditingAnnouncement(null)
  }

  const handleSubmitForm = (input: AnnouncementFormValues) => {
    const values = { ...input, target: input.target.trim() }
    if (input.audience === 'balance') {
      values.target = String(parseQuotaFromDollars(Number(input.target)))
    }
    if (
      (values.audience !== 'all' && !values.target) ||
      (values.audience === 'balance' && Number(values.target) <= 0) ||
      (values.audience === 'users' &&
        !/^\d+(?:\s*,\s*\d+)*$/.test(values.target))
    ) {
      form.setError('target', { message: t('Invalid parameters') })
      return
    }
    if (values.audience === 'all') values.target = ''
    if (imageUploadPending.current) return
    if (editingAnnouncement) {
      if (
        editingAnnouncement.reminders?.some(
          (plan) => plan.start <= dayjs(values.publishDate).unix()
        )
      ) {
        form.setError('publishDate', { message: t('Invalid reminder time') })
        return
      }
      setDraft(
        announcements.map((item) =>
          item.id === editingAnnouncement.id ? { ...item, ...values } : item
        )
      )
      toast.success(t('Announcement updated. Click "Save Settings" to apply.'))
    } else {
      const newId = Math.max(...announcements.map((item) => item.id), 0) + 1
      setDraft([...announcements, { id: newId, ...values }])
      toast.success(t('Announcement added. Click "Save Settings" to apply.'))
    }
    setShowDialog(false)
  }

  const handleImageUpload = async (files: File[]) => {
    if (imageUploadPending.current || files.length === 0) return
    imageUploadPending.current = true
    setUploadingImages(true)
    try {
      const images = await appendConsoleImages(
        form.getValues('images') ?? [],
        files
      )
      form.setValue('images', images, {
        shouldDirty: true,
        shouldValidate: true,
      })
    } catch (error) {
      handleServerError(error, t('Failed to upload image'))
    } finally {
      imageUploadPending.current = false
      setUploadingImages(false)
    }
  }

  const handlePaste = (event: ClipboardEvent<HTMLFormElement>) => {
    const files = consoleImageFilesFromClipboard(event.clipboardData)
    if (files.length === 0 || status?.console_images_enabled !== true) return
    event.preventDefault()
    void handleImageUpload(files)
  }

  const handleSaveAll = async (items: Announcement[]) => {
    try {
      await updateOption.mutateAsync({
        key: 'console_setting.announcements',
        value: JSON.stringify(items),
      })
      void client.invalidateQueries({ queryKey: ['announcements'] })
      void client.invalidateQueries({ queryKey: ['readers'] })
      setNow(dayjs().unix())
      setReminding(undefined)
      setDraft((current) => (current === announcements ? null : current))
      toast.success(t('Announcements saved successfully'))
    } catch (error) {
      handleServerError(error, t('Failed to save announcements'))
    }
  }

  const toggleSelectAll = (checked: boolean) => {
    setSelectedIds(checked ? announcements.map((item) => item.id) : [])
  }

  const toggleSelectOne = (id: number, checked: boolean) => {
    setSelectedIds((prev) =>
      checked ? [...prev, id] : prev.filter((item) => item !== id)
    )
  }

  const sortedAnnouncements = useMemo(() => {
    return sortAnnouncements(announcements)
  }, [announcements])

  return (
    <SettingsSection title={t('Announcements')}>
      <div className='space-y-4'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex flex-wrap items-center gap-2'>
            <Button onClick={handleAdd} size='sm'>
              <Plus className='mr-2 h-4 w-4' />
              {t('Add Announcement')}
            </Button>
            <Button
              onClick={handleBatchDelete}
              size='sm'
              variant='destructive'
              disabled={selectedIds.length === 0}
            >
              <Trash2 className='mr-2 h-4 w-4' />
              {t('Delete (')}
              {selectedIds.length})
            </Button>
            <Button
              onClick={() => handleSaveAll(announcements)}
              size='sm'
              variant='secondary'
              disabled={!hasChanges || updateOption.isPending}
            >
              <Save className='mr-2 h-4 w-4' />
              {updateOption.isPending ? t('Saving...') : t('Save Settings')}
            </Button>
          </div>
          <div className='flex flex-wrap items-center gap-4'>
            <div className='flex items-center gap-2'>
              <Label
                htmlFor='announcements-preview-count'
                className='text-sm font-medium whitespace-nowrap'
              >
                {t('Overview default count')}
              </Label>
              <Input
                id='announcements-preview-count'
                type='number'
                min={1}
                max={20}
                defaultValue={previewCount}
                onBlur={(event) =>
                  void handleSavePreviewCount(event.currentTarget)
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.currentTarget.blur()
                  }
                }}
                disabled={updateOption.isPending}
                className='h-8 w-20'
              />
            </div>
            <SettingsSwitchField
              checked={enabled}
              onCheckedChange={handleToggleEnabled}
              label={t('Enabled')}
              className='py-0'
            />
          </div>
        </div>

        <StaticDataTable
          data={sortedAnnouncements}
          getRowKey={(announcement) => announcement.id}
          emptyContent={t(
            'No announcements yet. Click "Add Announcement" to create one.'
          )}
          columns={[
            {
              id: 'select',
              header: (
                <Checkbox
                  checked={
                    selectedIds.length === announcements.length &&
                    announcements.length > 0
                  }
                  onCheckedChange={toggleSelectAll}
                />
              ),
              className: 'w-12',
              cell: (announcement) => (
                <Checkbox
                  checked={selectedIds.includes(announcement.id)}
                  onCheckedChange={(checked) =>
                    toggleSelectOne(announcement.id, checked as boolean)
                  }
                />
              ),
            },
            {
              id: 'content',
              header: t('Content'),
              cellClassName: 'max-w-xs truncate',
              cell: (announcement) => announcement.content,
            },
            {
              id: 'publish-date',
              header: t('Publish Date'),
              cell: (announcement) => (
                <div className='flex flex-col gap-1'>
                  <span className='text-sm font-medium'>
                    {dayjs(announcement.publishDate).unix() > now
                      ? t('Pending activation')
                      : formatTimestampRelative(
                          new Date(announcement.publishDate).getTime(),
                          'milliseconds',
                          locale
                        )}
                  </span>
                  <span className='text-muted-foreground text-xs'>
                    {dayjs(announcement.publishDate).format(
                      'YYYY-MM-DD HH:mm:ss'
                    )}
                  </span>
                </div>
              ),
            },
            {
              id: 'type',
              header: t('Type'),
              cell: (announcement) => {
                const type = typeOptions.find(
                  (opt) => opt.value === announcement.type
                )
                return (
                  <StatusBadge
                    label={t(type?.label ?? 'Default')}
                    variant={type?.badgeVariant ?? 'neutral'}
                    copyable={false}
                  />
                )
              },
            },
            {
              id: 'audience',
              header: t('Audience'),
              cell: (item) => labels[item.audience ?? 'all'],
            },
            {
              id: 'readers',
              header: t('Read status'),
              cell: (item) => (
                <Button
                  size='sm'
                  variant='outline'
                  disabled={hasChanges}
                  onClick={() => setStats(item.id)}
                >
                  {t('Read status')}
                </Button>
              ),
            },
            {
              id: 'reminders',
              header: t('Next reminder'),
              cell: (item) => {
                const next = item.reminders
                  ?.map((plan) => nextReminder(plan, now))
                  .filter(Boolean)
                  .sort((left, right) => left - right)[0]
                return (
                  <div className='flex flex-col items-start gap-1'>
                    <Button
                      size='sm'
                      variant='outline'
                      disabled={hasChanges || updateOption.isPending}
                      onClick={() => {
                        setNow(dayjs().unix())
                        setReminding(item)
                      }}
                    >
                      {t('Remind again')}
                    </Button>
                    {next ? (
                      <span className='text-muted-foreground text-xs'>
                        {dayjs.unix(next).format('YYYY-MM-DD HH:mm:ss')}
                      </span>
                    ) : null}
                  </div>
                )
              },
            },
            {
              id: 'extra',
              header: t('Extra'),
              cellClassName: 'text-muted-foreground max-w-xs truncate',
              cell: (announcement) => announcement.extra || '-',
            },
            {
              id: 'pinned',
              header: t('Pinned'),
              cell: (announcement) =>
                announcement.pinned ? (
                  <StatusBadge
                    label={t('Pinned')}
                    variant='warning'
                    icon={Pin}
                    copyable={false}
                  />
                ) : (
                  '-'
                ),
            },
            {
              id: 'actions',
              header: t('Actions'),
              cell: (announcement) => (
                <StaticRowActions
                  editLabel={t('Edit')}
                  deleteLabel={t('Delete')}
                  menuLabel={t('Open menu')}
                  onEdit={() => handleEdit(announcement)}
                  onDelete={() => handleDelete(announcement)}
                />
              ),
            },
          ]}
        />
      </div>

      {stats != null && (
        <Readers id={stats} onClose={() => setStats(undefined)} />
      )}
      <Dialog
        open={showDialog}
        onOpenChange={(open) => {
          if (!imageUploadPending.current) setShowDialog(open)
        }}
        showCloseButton={!uploadingImages}
        title={
          editingAnnouncement ? t('Edit Announcement') : t('Add Announcement')
        }
        description={t(
          'Create or update system announcements for the dashboard'
        )}
        contentClassName='max-w-2xl'
        contentHeight='auto'
        bodyClassName='space-y-4'
        footer={
          <>
            <Button
              type='button'
              variant='outline'
              disabled={uploadingImages}
              onClick={() => setShowDialog(false)}
            >
              {t('Cancel')}
            </Button>
            <Button
              type='submit'
              form={ANNOUNCEMENT_FORM_ID}
              disabled={uploadingImages}
            >
              {editingAnnouncement ? t('Update') : t('Add')}
            </Button>
          </>
        }
      >
        <Form {...form}>
          <form
            id={ANNOUNCEMENT_FORM_ID}
            onSubmit={(event) =>
              void form.handleSubmit(handleSubmitForm)(event)
            }
            onPaste={handlePaste}
            className='space-y-4'
          >
            <FormField
              control={form.control}
              name='content'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Content')}</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder={t(
                        'Enter announcement content (supports Markdown/HTML)'
                      )}
                      rows={4}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='publishDate'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Publish Date')}</FormLabel>
                  <FormControl>
                    <DateTimePicker
                      value={field.value ? new Date(field.value) : undefined}
                      onChange={(date) =>
                        field.onChange(date ? date.toISOString() : '')
                      }
                      placeholder={t('Select publish date')}
                    />
                  </FormControl>
                  <FormDescription>
                    {t('Select a future time to schedule publication.')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div
              className={
                audience === 'all'
                  ? undefined
                  : 'grid items-start gap-3 sm:grid-cols-2'
              }
            >
              <FormField
                control={form.control}
                name='audience'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Audience')}</FormLabel>
                    <Select
                      items={audienceItems}
                      value={field.value}
                      onValueChange={(value) => {
                        if (value === null || value === field.value) return
                        field.onChange(value)
                        form.setValue('target', '')
                        form.clearErrors('target')
                      }}
                    >
                      <FormControl>
                        <SelectTrigger className='w-full'>
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent alignItemWithTrigger={false}>
                        <SelectGroup>
                          {audienceItems.map(({ value, label }) => (
                            <SelectItem key={value} value={value}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </FormItem>
                )}
              />
              {audience !== 'all' && (
                <FormField
                  control={form.control}
                  name='target'
                  render={({ field }) => (
                    <FormItem className='min-w-0'>
                      <FormLabel>
                        {labels[audience]}{' '}
                        {audience === 'balance' && getCurrencyLabel()}
                      </FormLabel>
                      {audience === 'group' || audience === 'plan' ? (
                        <Select
                          items={choices.data ?? []}
                          value={field.value || null}
                          onValueChange={field.onChange}
                        >
                          <FormControl>
                            <SelectTrigger className='w-full min-w-0'>
                              <SelectValue
                                className='truncate'
                                placeholder={t('Select')}
                              />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent alignItemWithTrigger={false}>
                            <SelectGroup>
                              {choices.data?.map((item) => (
                                <SelectItem key={item.value} value={item.value}>
                                  {item.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      ) : (
                        <FormControl>
                          <Input
                            {...field}
                            placeholder={
                              audience === 'users' ? '12, 34, 56' : '0'
                            }
                            type={audience === 'users' ? 'text' : 'number'}
                            step='any'
                          />
                        </FormControl>
                      )}
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </div>
            <FormField
              control={form.control}
              name='type'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Type')}</FormLabel>
                  <Select
                    items={typeItems}
                    onValueChange={field.onChange}
                    value={field.value}
                  >
                    <FormControl>
                      <SelectTrigger className='w-full'>
                        <SelectValue
                          placeholder={t('Select announcement type')}
                        />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent alignItemWithTrigger={false}>
                      <SelectGroup>
                        {typeItems.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='extra'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Extra Notes (Optional)')}</FormLabel>
                  <FormControl>
                    <Input
                      placeholder={t('Additional information')}
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Optional supplementary information (max 100 characters)'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='images'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Images')}</FormLabel>
                  <FormControl>
                    <AnnouncementImagesField
                      value={field.value}
                      onChange={field.onChange}
                      onUpload={handleImageUpload}
                      disabled={uploadingImages}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='pinned'
              render={({ field }) => (
                <FormItem className='flex items-start gap-3 rounded-lg border p-3'>
                  <FormControl>
                    <Checkbox
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                  <div className='space-y-1'>
                    <FormLabel>{t('Pin announcement')}</FormLabel>
                    <FormDescription>
                      {t('Pinned announcements appear first')}
                    </FormDescription>
                  </div>
                </FormItem>
              )}
            />
          </form>
        </Form>
      </Dialog>

      {reminding && (
        <AnnouncementReminders
          now={now}
          published={reminding.publishDate}
          plans={reminding.reminders ?? []}
          pending={updateOption.isPending}
          close={() => setReminding(undefined)}
          save={(reminders) =>
            void handleSaveAll(
              (JSON.parse(data) as Announcement[]).map((item, index) =>
                savedAnnouncements[index].id === reminding.id
                  ? { ...item, reminders }
                  : item
              )
            )
          }
        />
      )}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Are you sure?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget === 'single'
                ? t('This announcement will be removed from the list.')
                : t('{{count}} announcements will be removed from the list.', {
                    count: selectedIds.length,
                  })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction variant='destructive' onClick={confirmDelete}>
              {t('Delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  )
}

type ReaderStats = {
  rounds?: { at: number }[]
  total: number
  read: number
  items: { id: number; username: string; read_at: number }[]
}
function Readers({ id, onClose }: { id: number; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [filter, setFilter] = useState('read')
  const [page, setPage] = useState(1)
  const [at, setAt] = useState<number>()
  const { data, isError } = useQuery({
    queryKey: ['readers', id, filter, page, at],
    queryFn: async () =>
      requireServerSuccess(
        (
          await api.get<{ success: boolean; data: ReaderStats }>(
            '/api/option/announcement_readers',
            { params: { id, filter, p: page, size: 20, at } }
          )
        ).data
      ).data,
  })
  const read = data?.read ?? 0
  const rounds = (data?.rounds ?? []).map((round) => ({
    value: round.at,
    label: dayjs.unix(round.at).format('YYYY-MM-DD HH:mm:ss'),
  }))
  const unread = (data?.total ?? 0) - read
  const count = filter === 'read' ? read : unread
  return (
    <Dialog
      open
      title={t('Read status')}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      contentHeight='auto'
      footer={
        <>
          <Button
            variant='outline'
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            {t('Previous')}
          </Button>
          <Button
            disabled={page * 20 >= count}
            onClick={() => setPage(page + 1)}
          >
            {t('Next')}
          </Button>
        </>
      }
    >
      {rounds.length > 1 && (
        <Select
          items={rounds}
          value={at ?? rounds[0].value}
          onValueChange={(value) => {
            if (value) {
              setAt(value)
              setPage(1)
            }
          }}
        >
          <SelectTrigger aria-label={t('Read status')} className='mb-3 w-full'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            <SelectGroup>
              {rounds.map((round) => (
                <SelectItem key={round.value} value={round.value}>
                  {round.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
      <div className='mb-3 flex gap-2'>
        {['read', 'unread'].map((key) => (
          <Button
            key={key}
            variant={filter === key ? 'default' : 'outline'}
            size='sm'
            onClick={() => {
              setPage(1)
              setFilter(key)
            }}
          >
            {key === 'read' ? t('Read') : t('Unread')}{' '}
            {formatNumber(key === 'read' ? read : unread, locale)}
          </Button>
        ))}
      </div>
      {isError && t('Failed to load')}
      {data && !data.items.length && t('No results')}
      {data?.items.map((user) => (
        <div
          key={user.id}
          className='flex items-center justify-between gap-3 border-b py-2 text-sm'
        >
          <span>
            {user.username} · #{user.id}
          </span>
          <span className='text-muted-foreground'>
            {user.read_at
              ? dayjs.unix(user.read_at).format('YYYY-MM-DD HH:mm:ss')
              : t('Unread')}
          </span>
        </div>
      ))}
    </Dialog>
  )
}
