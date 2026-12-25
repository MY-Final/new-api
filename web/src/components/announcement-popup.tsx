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
import { Megaphone } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { AnnouncementImages } from '@/components/announcement-images'
import { Dialog } from '@/components/dialog'
import { RichContent } from '@/components/rich-content'
import { Button } from '@/components/ui/button'
import { IconBadge } from '@/components/ui/icon-badge'
import { useAnnouncements } from '@/features/dashboard/hooks/use-status-data'
import { getAnnouncementKey } from '@/features/dashboard/lib/announcements'
import { formatDateTimeObject } from '@/lib/time'
import { cn } from '@/lib/utils'

const TYPE_LABEL_KEYS: Record<string, string> = {
  default: 'Default',
  ongoing: 'In Progress',
  success: 'Success',
  warning: 'Warning',
  error: 'Error',
}

const TYPE_CHIP_CLASS: Record<string, string> = {
  default: 'bg-muted text-muted-foreground',
  ongoing: 'bg-info/10 text-info',
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/10 text-warning',
  error: 'bg-destructive/10 text-destructive',
}

export function AnnouncementPopup() {
  const { t } = useTranslation()
  const { items, loading, readKeys, markRead } = useAnnouncements()
  const newest = items.reduce<(typeof items)[number] | undefined>(
    (latest, item) =>
      !latest ||
      Date.parse(item.publishDate ?? '') > Date.parse(latest.publishDate ?? '')
        ? item
        : latest,
    undefined
  )
  const active = loading
    ? undefined
    : items
        .filter(
          (item) =>
            (item === newest || item.reminder_at) &&
            !readKeys.includes(getAnnouncementKey(item))
        )
        .sort(
          (left, right) =>
            (right.reminder_at || Date.parse(right.publishDate ?? '') / 1000) -
            (left.reminder_at || Date.parse(left.publishDate ?? '') / 1000)
        )[0]
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && active) markRead([getAnnouncementKey(active)])
  }

  const type = active?.type ?? 'default'

  return (
    <Dialog
      open={!!active}
      onOpenChange={handleOpenChange}
      contentClassName='sm:max-w-5xl'
      headerClassName='from-info/10 rounded-xl bg-gradient-to-r to-transparent p-3'
      title={
        <span className='flex items-center gap-2.5'>
          <IconBadge tone='info' size='title'>
            <Megaphone />
          </IconBadge>
          {t('System Announcements')}
        </span>
      }
      description={t('Latest platform updates and notices')}
      footer={
        <Button size='sm' onClick={() => handleOpenChange(false)}>
          {t('Got it')}
        </Button>
      }
    >
      {active ? (
        <div className='space-y-3'>
          <div className='flex flex-wrap items-center gap-2 text-xs'>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 font-medium',
                TYPE_CHIP_CLASS[type] ?? TYPE_CHIP_CLASS.default
              )}
            >
              {t(TYPE_LABEL_KEYS[type] ?? 'Default')}
            </span>
            {active.publishDate && (
              <span className='text-muted-foreground'>
                {t('Published:')}{' '}
                {formatDateTimeObject(new Date(active.publishDate))}
              </span>
            )}
          </div>
          {active.content && (
            <div className='bg-muted/20 rounded-xl border p-4'>
              <RichContent breaks content={active.content} />
            </div>
          )}
          <AnnouncementImages images={active.images} />
          {active.extra && (
            <RichContent
              breaks
              content={active.extra}
              className='text-muted-foreground text-sm'
            />
          )}
        </div>
      ) : null}
    </Dialog>
  )
}
