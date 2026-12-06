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
import { useNavigate } from '@tanstack/react-router'
import {
  Download,
  ExternalLink,
  History,
  ListChecks,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/empty-state'
import { ImagePreviewDialog } from '@/components/image-preview-dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group'
import {
  HISTORY_MAX_ENTRIES,
  STORAGE_KEYS,
  getCanvasStorageKey,
} from '@/features/canvas/constants'
import {
  clearHistory,
  discardLegacyHistory,
  downloadImage,
  getLegacyHistory,
  loadHistory,
  markLegacyMigrationPromptShown,
  migrateLegacyHistory,
  removeHistoryEntries,
  removeHistoryEntry,
  restoreHistoryEntry,
  shouldShowLegacyMigrationPrompt,
  subscribeHistoryChanges,
  type CanvasHistoryEntry,
} from '@/features/canvas/lib/history'
import { formatDateTimeStr } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

type LoadState = 'loading' | 'ready' | 'error'

export function CanvasHistory() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const userId = useAuthStore((state) => state.auth.user?.id)
  const [entries, setEntries] = useState<CanvasHistoryEntry[]>([])
  const [query, setQuery] = useState('')
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [preview, setPreview] = useState<{
    src: string
    alt: string
  } | null>(null)
  const [brokenIds, setBrokenIds] = useState<Set<string>>(new Set())
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [clearOpen, setClearOpen] = useState(false)
  const [clearLoading, setClearLoading] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<CanvasHistoryEntry | null>(
    null
  )
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [batchDeleteLoading, setBatchDeleteLoading] = useState(false)
  const [migrationCount, setMigrationCount] = useState<number | null>(null)
  const [migrationLoading, setMigrationLoading] = useState(false)
  const busyActionRef = useRef<string | null>(null)
  const loadRequestRef = useRef(0)
  const [loadedUserId, setLoadedUserId] = useState<number | null | undefined>()
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matchesQuery = (entry: CanvasHistoryEntry, search: string) =>
    [entry.prompt, entry.model, entry.group, entry.size].some((value) =>
      value.toLocaleLowerCase().includes(search)
    )
  const filteredEntries = normalizedQuery
    ? entries.filter((entry) => matchesQuery(entry, normalizedQuery))
    : entries

  const setBusyActionValue = (value: string | null) => {
    busyActionRef.current = value
    setBusyAction(value)
  }

  const refreshHistory = useCallback(async () => {
    const requestId = ++loadRequestRef.current
    setLoadedUserId(undefined)
    if (!userId) {
      setEntries([])
      setLoadedUserId(null)
      setLoadState('ready')
      return
    }
    setLoadState('loading')
    try {
      const nextEntries = await loadHistory(userId)
      if (requestId !== loadRequestRef.current) return
      setEntries(nextEntries)
      setLoadedUserId(userId)
      setBrokenIds(new Set())
      setLoadState('ready')
      if (shouldShowLegacyMigrationPrompt()) {
        setMigrationCount(getLegacyHistory().length)
        markLegacyMigrationPromptShown()
      }
    } catch {
      if (requestId !== loadRequestRef.current) return
      setLoadedUserId(userId)
      setLoadState('error')
    }
  }, [userId])

  useEffect(() => {
    void refreshHistory()
  }, [refreshHistory])

  useEffect(() => {
    if (!userId) return
    return subscribeHistoryChanges(userId, () => {
      void refreshHistory()
    })
  }, [refreshHistory, userId])

  const handleDownload = async (entry: CanvasHistoryEntry) => {
    const action = `download:${entry.id}`
    if (busyActionRef.current) return
    setBusyActionValue(action)
    try {
      const success = await downloadImage(entry.image, `canvas-${entry.id}.png`)
      if (!success) {
        toast.error(t('Download failed. Try opening the original image.'))
      }
    } finally {
      setBusyActionValue(null)
    }
  }

  const handleDownloadSelected = async () => {
    if (busyActionRef.current || selectedIds.size === 0) return
    setBusyActionValue('batch-download')
    try {
      for (const entry of filteredEntries) {
        if (!selectedIds.has(entry.id)) continue
        const success = await downloadImage(
          entry.image,
          `canvas-${entry.id}.png`
        )
        if (!success) {
          toast.error(t('Download failed. Try opening the original image.'))
          break
        }
      }
    } finally {
      setBusyActionValue(null)
    }
  }

  const handleSearchChange = (value: string) => {
    setQuery(value)
    const nextQuery = value.trim().toLocaleLowerCase()
    if (!nextQuery) return
    const visibleIds = new Set(
      entries
        .filter((entry) => matchesQuery(entry, nextQuery))
        .map((entry) => entry.id)
    )
    setSelectedIds(
      (current) => new Set([...current].filter((id) => visibleIds.has(id)))
    )
  }

  const handleConfirmDelete = async () => {
    const entry = deleteTarget
    if (!userId || !entry || busyActionRef.current) return
    setDeleteLoading(true)
    setBusyActionValue(`delete:${entry.id}`)
    try {
      await removeHistoryEntry(userId, entry.id)
      setEntries((current) => current.filter((item) => item.id !== entry.id))
      setBrokenIds((current) => {
        const next = new Set(current)
        next.delete(entry.id)
        return next
      })
      setSelectedIds((current) => {
        if (!current.has(entry.id)) return current
        const next = new Set(current)
        next.delete(entry.id)
        return next
      })
      setDeleteTarget(null)
      toast.success(t('Drawing record deleted.'), {
        action: {
          label: t('Undo'),
          onClick: () => void handleUndo(entry),
        },
      })
    } catch {
      toast.error(t('Unable to delete this drawing record.'))
      void refreshHistory()
    } finally {
      setDeleteLoading(false)
      setBusyActionValue(null)
    }
  }

  const handleBatchDelete = async () => {
    if (!userId || busyActionRef.current || selectedIds.size === 0) return
    const ids = [...selectedIds]
    const idSet = new Set(ids)
    setBatchDeleteLoading(true)
    setBusyActionValue('batch-delete')
    try {
      await removeHistoryEntries(userId, ids)
      setEntries((current) => current.filter((item) => !idSet.has(item.id)))
      setBrokenIds((current) => {
        const next = new Set(current)
        for (const id of ids) next.delete(id)
        return next
      })
      setSelectedIds(new Set())
      setSelectMode(false)
      setBatchDeleteOpen(false)
      toast.success(t('Selected drawing records deleted.'))
    } catch {
      toast.error(t('Unable to delete the selected drawing records.'))
      void refreshHistory()
    } finally {
      setBatchDeleteLoading(false)
      setBusyActionValue(null)
    }
  }

  const toggleSelectMode = () => {
    setSelectMode((current) => {
      if (current) setSelectedIds(new Set())
      return !current
    })
  }

  const toggleSelected = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }

  const allSelected =
    filteredEntries.length > 0 &&
    filteredEntries.every((item) => selectedIds.has(item.id))

  const toggleSelectAll = () => {
    setSelectedIds(
      allSelected ? new Set() : new Set(filteredEntries.map((item) => item.id))
    )
  }

  const handleUndo = async (entry: CanvasHistoryEntry) => {
    if (!userId || busyActionRef.current) return
    setBusyActionValue(`undo:${entry.id}`)
    try {
      const result = await restoreHistoryEntry(userId, entry)
      if (!result.success) throw new Error(result.reason)
      await refreshHistory()
      toast.success(t('Drawing record restored.'))
    } catch {
      toast.error(t('Unable to restore this drawing record.'))
    } finally {
      setBusyActionValue(null)
    }
  }

  const handleClear = async () => {
    if (!userId || busyActionRef.current) return
    setClearLoading(true)
    setBusyActionValue('clear')
    try {
      await clearHistory(userId)
      setEntries([])
      setSelectedIds(new Set())
      setSelectMode(false)
      setBrokenIds(new Set())
      setClearOpen(false)
      toast.success(t('Drawing records cleared.'))
    } catch {
      toast.error(t('Unable to clear drawing records.'))
    } finally {
      setClearLoading(false)
      setBusyActionValue(null)
    }
  }

  const handleImportLegacy = async () => {
    if (!userId || migrationLoading) return
    setMigrationLoading(true)
    try {
      const result = await migrateLegacyHistory(userId)
      if (!result.success) throw new Error(result.reason)
      setMigrationCount(null)
      await refreshHistory()
      toast.success(t('Previous drawing records imported.'))
    } catch {
      toast.error(t('Unable to import previous drawing records.'))
    } finally {
      setMigrationLoading(false)
    }
  }

  const handleDiscardLegacy = () => {
    discardLegacyHistory()
    setMigrationCount(null)
    toast.success(t('Previous drawing records discarded.'))
  }

  const handleImageError = (id: string) => {
    setBrokenIds((current) => new Set(current).add(id))
  }

  const isBusy = (kind: string, id: string) =>
    busyAction === `${kind}:${id}` || busyAction === 'clear'

  const historyReadyForUser =
    userId === undefined ? loadedUserId === null : loadedUserId === userId

  if (!historyReadyForUser || loadState === 'loading') {
    return (
      <div className='text-muted-foreground flex min-h-64 items-center justify-center gap-2 text-sm'>
        <Loader2 className='h-4 w-4 animate-spin' />
        {t('Loading drawing records...')}
      </div>
    )
  }

  if (loadState === 'error') {
    return (
      <Alert variant='destructive'>
        <History className='h-4 w-4' />
        <AlertTitle>
          {t('Unable to load drawing records. Please try again.')}
        </AlertTitle>
        <AlertDescription className='mt-2'>
          <Button
            variant='outline'
            size='sm'
            onClick={() => void refreshHistory()}
          >
            <RotateCcw className='h-4 w-4' />
            {t('Retry')}
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  return (
    <div
      data-testid='canvas-history-scroll'
      className='min-h-0 flex-1 overflow-y-auto p-6'
    >
      <div className='mx-auto max-w-7xl'>
        <div className='flex flex-wrap items-start justify-between gap-3'>
          <div>
            <h1 className='text-lg font-bold'>{t('Drawing Records')}</h1>
            <p className='text-muted-foreground text-sm'>
              {t('Images and prompts generated in Canvas are saved here.')}
            </p>
            <p className='text-muted-foreground mt-1 max-w-2xl text-xs'>
              {t(
                'Records are stored in this browser, up to {{count}} per account. Clearing browser data or running low on storage may remove them. Download images you want to keep.',
                { count: HISTORY_MAX_ENTRIES }
              )}
            </p>
          </div>
          {entries.length > 0 && (
            <div className='flex flex-wrap items-center gap-2'>
              {selectMode ? (
                <>
                  <div className='text-muted-foreground flex items-center gap-2 text-sm'>
                    <Checkbox
                      checked={allSelected}
                      onCheckedChange={toggleSelectAll}
                      aria-label={t('Select all')}
                    />
                    {t('Selected {{count}} item(s)', {
                      count: selectedIds.size,
                    })}
                  </div>
                  <Button
                    variant='outline'
                    onClick={toggleSelectMode}
                    disabled={busyAction !== null}
                  >
                    {t('Cancel')}
                  </Button>
                  <Button
                    variant='outline'
                    onClick={() => void handleDownloadSelected()}
                    disabled={selectedIds.size === 0 || busyAction !== null}
                  >
                    {busyAction === 'batch-download' ? (
                      <Loader2 className='h-4 w-4 animate-spin' />
                    ) : (
                      <Download className='h-4 w-4' />
                    )}
                    {t('Download selected')}
                  </Button>
                  <Button
                    variant='destructive'
                    onClick={() => setBatchDeleteOpen(true)}
                    disabled={selectedIds.size === 0 || busyAction !== null}
                  >
                    <Trash2 className='h-4 w-4' />
                    {t('Delete selected')}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant='outline'
                    onClick={toggleSelectMode}
                    disabled={busyAction !== null}
                  >
                    <ListChecks className='h-4 w-4' />
                    {t('Select')}
                  </Button>
                  <Button
                    variant='outline'
                    onClick={() => setClearOpen(true)}
                    disabled={busyAction !== null}
                  >
                    <Trash2 className='h-4 w-4' />
                    {t('Clear')}
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
        {entries.length > 0 && (
          <div className='mt-6 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
            <InputGroup className='w-full sm:max-w-md'>
              <InputGroupAddon align='inline-start'>
                <Search className='text-muted-foreground h-4 w-4' />
              </InputGroupAddon>
              <InputGroupInput
                type='search'
                value={query}
                onChange={(event) => handleSearchChange(event.target.value)}
                placeholder={t('Search...')}
                aria-label={t('Search drawing records')}
              />
            </InputGroup>
            <p className='text-muted-foreground text-xs' aria-live='polite'>
              {t('Showing {{shown}} of {{total}} records', {
                shown: filteredEntries.length,
                total: entries.length,
              })}
            </p>
          </div>
        )}
        {migrationCount !== null && (
          <Alert className='mt-6'>
            <History className='h-4 w-4' />
            <AlertTitle>{t('Previous drawing records found')}</AlertTitle>
            <AlertDescription className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
              <span>
                {t(
                  '{{count}} previous drawing record(s) are available for import.',
                  {
                    count: migrationCount,
                  }
                )}
              </span>
              <span className='flex shrink-0 gap-2'>
                <Button
                  size='sm'
                  onClick={() => void handleImportLegacy()}
                  disabled={migrationLoading}
                >
                  {migrationLoading && (
                    <Loader2 className='h-4 w-4 animate-spin' />
                  )}
                  {t('Import')}
                </Button>
                <Button
                  variant='outline'
                  size='sm'
                  onClick={handleDiscardLegacy}
                  disabled={migrationLoading}
                >
                  {t('Discard')}
                </Button>
              </span>
            </AlertDescription>
          </Alert>
        )}
        {entries.length === 0 && (
          <EmptyState
            icon={History}
            title={t('No drawing records yet.')}
            bordered
            className='mt-6'
          />
        )}
        {entries.length > 0 && filteredEntries.length === 0 && (
          <EmptyState
            icon={Search}
            title={t('No matching results')}
            description={t(
              'No results for "{{query}}". Try adjusting your search or filters.',
              { query }
            )}
            action={
              <Button variant='outline' onClick={() => handleSearchChange('')}>
                {t('Clear search')}
              </Button>
            }
            bordered
            className='mt-6'
          />
        )}
        {filteredEntries.length > 0 && (
          <div className='mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3'>
            {filteredEntries.map((entry) => {
              const broken = brokenIds.has(entry.id)
              const imageAlt = entry.prompt || t('Generated image')
              const imageNode = (
                <img
                  src={entry.image}
                  alt={imageAlt}
                  loading='lazy'
                  decoding='async'
                  onError={() => handleImageError(entry.id)}
                  className='h-full w-full object-contain'
                />
              )
              let media: ReactNode
              if (broken) {
                media = (
                  <div className='text-muted-foreground flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-sm'>
                    <History className='h-8 w-8' />
                    <span>{t('Image unavailable')}</span>
                  </div>
                )
              } else if (selectMode) {
                media = <div className='h-full w-full'>{imageNode}</div>
              } else {
                media = (
                  <button
                    type='button'
                    className='h-full w-full cursor-zoom-in'
                    aria-label={t('Preview {{name}}', { name: imageAlt })}
                    onClick={() =>
                      setPreview({ src: entry.image, alt: imageAlt })
                    }
                  >
                    {imageNode}
                  </button>
                )
              }
              return (
                <Card
                  key={entry.id}
                  className={cn(
                    'group gap-0 overflow-hidden py-0 transition-shadow hover:shadow-md',
                    selectMode &&
                      selectedIds.has(entry.id) &&
                      'ring-primary ring-2 ring-offset-2'
                  )}
                >
                  <div className='bg-muted relative aspect-[4/3]'>
                    {media}
                    {selectMode ? (
                      <div className='absolute top-2 left-2'>
                        <Checkbox
                          checked={selectedIds.has(entry.id)}
                          onCheckedChange={() => toggleSelected(entry.id)}
                          aria-label={t('Select {{name}}', {
                            name: imageAlt,
                          })}
                          className='bg-background'
                        />
                      </div>
                    ) : (
                      <div className='absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100'>
                        {!broken && (
                          <Button
                            variant='secondary'
                            size='icon'
                            onClick={() => void handleDownload(entry)}
                            disabled={busyAction !== null}
                            aria-label={t('Download')}
                          >
                            {isBusy('download', entry.id) ? (
                              <Loader2 className='h-4 w-4 animate-spin' />
                            ) : (
                              <Download className='h-4 w-4' />
                            )}
                          </Button>
                        )}
                        <Button
                          variant='secondary'
                          size='icon-sm'
                          onClick={() => setDeleteTarget(entry)}
                          disabled={busyAction !== null}
                          aria-label={t('Delete')}
                        >
                          <Trash2 className='h-4 w-4' />
                        </Button>
                      </div>
                    )}
                  </div>
                  <CardContent className='flex flex-1 flex-col gap-3 p-4'>
                    <div className='flex items-start gap-1'>
                      <p
                        className='text-foreground line-clamp-2 min-w-0 flex-1 text-sm font-medium'
                        title={entry.prompt}
                      >
                        {entry.prompt || t('No prompt')}
                      </p>
                      {entry.prompt && (
                        <CopyButton
                          value={entry.prompt}
                          size='icon'
                          tooltip={t('Copy prompt')}
                        />
                      )}
                    </div>
                    <div className='flex flex-wrap items-center gap-2'>
                      <Badge
                        variant='secondary'
                        className='max-w-full truncate'
                      >
                        {entry.model}
                      </Badge>
                      <span className='text-muted-foreground text-xs'>
                        {entry.group} · {entry.size}
                      </span>
                    </div>
                    <time
                      dateTime={new Date(entry.createdAt).toISOString()}
                      className='text-muted-foreground text-xs'
                    >
                      {formatDateTimeStr(new Date(entry.createdAt))}
                    </time>
                    {entry.temporary && (
                      <p className='text-warning text-xs'>
                        {t('Temporary image link may expire.')}
                      </p>
                    )}
                    <div className='mt-auto flex flex-wrap gap-1 border-t pt-2'>
                      <Button
                        variant='ghost'
                        size='sm'
                        onClick={() => {
                          try {
                            sessionStorage.setItem(
                              getCanvasStorageKey(
                                STORAGE_KEYS.RESTORE,
                                userId ?? 0
                              ),
                              JSON.stringify({
                                userId,
                                prompt: entry.prompt,
                                model: entry.model,
                                group: entry.group,
                                size: entry.size,
                                n: entry.n,
                              })
                            )
                            void navigate({ to: '/canvas' })
                          } catch {
                            toast.error(t('Unable to prepare this prompt.'))
                          }
                        }}
                        disabled={busyAction !== null || !userId}
                      >
                        <RotateCcw className='h-3.5 w-3.5' />
                        {t('Reuse prompt')}
                      </Button>
                      {entry.temporary && (
                        <Button
                          variant='ghost'
                          size='sm'
                          onClick={() =>
                            window.open(
                              entry.image,
                              '_blank',
                              'noopener,noreferrer'
                            )
                          }
                          disabled={busyAction !== null}
                        >
                          <ExternalLink className='h-3.5 w-3.5' />
                          {t('Open original')}
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              )
            })}
          </div>
        )}
        <ImagePreviewDialog
          src={preview?.src ?? null}
          alt={preview?.alt}
          onClose={() => setPreview(null)}
        />
        <ConfirmDialog
          open={clearOpen}
          onOpenChange={setClearOpen}
          title={t('Clear drawing records?')}
          desc={t(
            'This action will permanently remove all saved drawing records.'
          )}
          confirmText={t('Clear')}
          destructive
          isLoading={clearLoading}
          handleConfirm={() => void handleClear()}
        />
        <ConfirmDialog
          open={deleteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null)
          }}
          title={t('Delete drawing record?')}
          desc={t('This action will permanently remove this drawing record.')}
          confirmText={t('Delete')}
          destructive
          isLoading={deleteLoading}
          handleConfirm={() => void handleConfirmDelete()}
        />
        <ConfirmDialog
          open={batchDeleteOpen}
          onOpenChange={setBatchDeleteOpen}
          title={t('Delete selected drawing records?')}
          desc={t(
            'This action will permanently remove the selected drawing records.'
          )}
          confirmText={t('Delete')}
          destructive
          isLoading={batchDeleteLoading}
          handleConfirm={() => void handleBatchDelete()}
        />
      </div>
    </div>
  )
}
