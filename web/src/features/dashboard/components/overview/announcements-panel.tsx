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
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Megaphone,
  Pin,
} from 'lucide-react'
import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { RichContent } from '@/components/rich-content'
import { Button } from '@/components/ui/button'
import { IconBadge } from '@/components/ui/icon-badge'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useAnnouncements } from '@/features/dashboard/hooks/use-status-data'
import { getPreviewText } from '@/features/dashboard/lib'
import { getAnnouncementKey } from '@/features/dashboard/lib/announcements'
import type { AnnouncementItem } from '@/features/dashboard/types'
import { useStatus } from '@/hooks/use-status'
import { getAnnouncementColorClass } from '@/lib/colors'
import { formatDateTimeObject } from '@/lib/time'
import { cn } from '@/lib/utils'

import { PanelWrapper } from '../ui/panel-wrapper'
import { AnnouncementDetailModal } from './announcement-detail-dialog'

const DEFAULT_PREVIEW_COUNT = 3
const MAX_PREVIEW_COUNT = 20

const AnnouncementStatusDot = memo(function AnnouncementStatusDot(props: {
  type?: string
}) {
  return (
    <span
      className={cn(
        'inline-block size-2.5 shrink-0 rounded-full',
        getAnnouncementColorClass(props.type)
      )}
    />
  )
})

function isLongAnnouncement(content: string): boolean {
  return (
    content.length > 160 ||
    content.includes('|') ||
    content.split(/\r?\n/).length > 4
  )
}

export function AnnouncementsPanel() {
  const { t } = useTranslation()
  const {
    items: list,
    loading,
    readKeys: readAnnouncementKeys,
    markRead,
  } = useAnnouncements()
  const { status } = useStatus()
  const configuredPreviewCount = Number(
    status?.announcements_preview_count ?? DEFAULT_PREVIEW_COUNT
  )
  const previewCount =
    Number.isInteger(configuredPreviewCount) &&
    configuredPreviewCount >= 1 &&
    configuredPreviewCount <= MAX_PREVIEW_COUNT
      ? configuredPreviewCount
      : DEFAULT_PREVIEW_COUNT
  const secondaryPreviewLimit = Math.max(previewCount - 1, 0)
  const [selectedAnnouncement, setSelectedAnnouncement] =
    useState<AnnouncementItem | null>(null)
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [primaryExpanded, setPrimaryExpanded] = useState(false)
  const [showAllSecondary, setShowAllSecondary] = useState(false)

  if (!list.length) return null

  const primary = list[0]
  const secondary = list.slice(1)
  const visibleSecondary = showAllSecondary
    ? secondary
    : secondary.slice(0, secondaryPreviewLimit)
  const unreadCount = list.filter(
    (item) => !readAnnouncementKeys.includes(getAnnouncementKey(item))
  ).length
  const primaryRead = primary
    ? readAnnouncementKeys.includes(getAnnouncementKey(primary))
    : true
  const primaryLong = primary ? isLongAnnouncement(primary.content) : false

  const handleAnnouncementClick = (item: AnnouncementItem) => {
    markRead([getAnnouncementKey(item)])
    setSelectedAnnouncement(item)
    setIsDialogOpen(true)
  }

  return (
    <PanelWrapper
      title={
        <span className='flex items-center gap-2'>
          <IconBadge tone='warning' size='sm'>
            <Megaphone />
          </IconBadge>
          {t('Announcements')}
        </span>
      }
      headerActions={
        list.length > 0 ? (
          <div className='flex items-center gap-2'>
            {unreadCount > 0 && (
              <span className='text-muted-foreground text-xs'>
                {t('{{count}} unread', { count: unreadCount })}
              </span>
            )}
            {secondary.length > secondaryPreviewLimit && (
              <Button
                type='button'
                variant='ghost'
                size='sm'
                className='h-7 px-2 text-xs'
                aria-expanded={showAllSecondary}
                onClick={() => setShowAllSecondary((expanded) => !expanded)}
              >
                {showAllSecondary
                  ? t('Collapse')
                  : `${t('View all')} (${list.length})`}
              </Button>
            )}
          </div>
        ) : undefined
      }
      loading={loading}
      height='h-24'
      className='rounded-xl shadow-none'
      contentClassName='p-0 sm:p-0'
    >
      {primary && (
        <>
          <article className='px-4 py-4 sm:px-5'>
            <div className='text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs'>
              <AnnouncementStatusDot type={primary.type} />
              {primary.pinned && (
                <span className='text-warning inline-flex items-center gap-1 font-medium'>
                  <Pin className='size-3.5' aria-hidden='true' />
                  {t('Pinned')}
                </span>
              )}
              {!primaryRead && (
                <span className='text-primary inline-flex items-center gap-1 font-medium'>
                  <span
                    className='bg-primary inline-block size-1.5 rounded-full'
                    aria-hidden='true'
                  />
                  {t('Unread')}
                </span>
              )}
              {primary.publishDate && (
                <time>
                  {formatDateTimeObject(new Date(primary.publishDate))}
                </time>
              )}
            </div>

            <div
              className={cn(
                'relative mt-2',
                primaryLong && !primaryExpanded && 'max-h-56 overflow-hidden'
              )}
            >
              <RichContent
                breaks
                content={primary.content}
                className='text-sm'
              />
              {primaryLong && !primaryExpanded && (
                <div
                  className='from-card pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t to-transparent'
                  aria-hidden='true'
                />
              )}
            </div>

            <div className='mt-3 flex flex-wrap items-center gap-2'>
              {primaryLong && (
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  aria-expanded={primaryExpanded}
                  onClick={() => setPrimaryExpanded((expanded) => !expanded)}
                >
                  {primaryExpanded ? (
                    <ChevronUp data-icon='inline-start' />
                  ) : (
                    <ChevronDown data-icon='inline-start' />
                  )}
                  {primaryExpanded ? t('Show less') : t('Show more')}
                </Button>
              )}
              <Button
                type='button'
                variant='ghost'
                size='sm'
                onClick={() => handleAnnouncementClick(primary)}
              >
                {t('View details')}
                <ChevronRight data-icon='inline-end' />
              </Button>
            </div>
          </article>

          {visibleSecondary.length > 0 && (
            <ScrollArea
              className={cn(
                'border-t',
                showAllSecondary &&
                  '[&_[data-slot=scroll-area-viewport]]:max-h-72'
              )}
            >
              <div>
                {visibleSecondary.map((item, index) => {
                  const key = item.id ?? `announcement-${index + 1}`
                  const read = readAnnouncementKeys.includes(
                    getAnnouncementKey(item)
                  )
                  return (
                    <button
                      key={key}
                      type='button'
                      onClick={() => handleAnnouncementClick(item)}
                      className='group hover:bg-muted/40 flex w-full items-center gap-3 border-b px-4 py-3 text-left transition-colors last:border-b-0 sm:px-5'
                    >
                      <AnnouncementStatusDot type={item.type} />
                      {item.pinned && (
                        <Pin
                          className='text-warning size-3.5 shrink-0'
                          aria-label={t('Pinned')}
                        />
                      )}
                      {!read && (
                        <span className='bg-primary inline-block size-1.5 shrink-0 rounded-full'>
                          <span className='sr-only'>{t('Unread')}</span>
                        </span>
                      )}
                      <span
                        className={cn(
                          'min-w-0 flex-1 truncate text-sm',
                          !read && 'font-medium'
                        )}
                      >
                        {getPreviewText(item.content, 100)}
                      </span>
                      {item.publishDate && (
                        <time className='text-muted-foreground/60 hidden shrink-0 text-xs sm:inline'>
                          {formatDateTimeObject(new Date(item.publishDate))}
                        </time>
                      )}
                      <ChevronRight
                        className='text-muted-foreground/40 size-4 shrink-0 transition-transform group-hover:translate-x-0.5'
                        aria-hidden='true'
                      />
                    </button>
                  )
                })}
              </div>
            </ScrollArea>
          )}
        </>
      )}

      <AnnouncementDetailModal
        open={isDialogOpen}
        onOpenChange={setIsDialogOpen}
        announcement={selectedAnnouncement}
      />
    </PanelWrapper>
  )
}
