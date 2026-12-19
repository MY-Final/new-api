import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

const path = '/api/channel-status/visibility'
const pair = z.object({ group: z.string(), model: z.string() })
const schema = z.object({ options: pair.array(), selected: pair.array() })
type Pair = z.infer<typeof pair>
const key = (item: Pair) => JSON.stringify([item.group, item.model])

export function VisibilityControls() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant='outline' size='sm' onClick={() => setOpen(true)}>
        <Eye />
        {t('User dashboard visibility')}
      </Button>
      {open && <VisibilityDialog close={() => setOpen(false)} />}
    </>
  )
}

function VisibilityDialog(props: { close: () => void }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const client = useQueryClient()
  const userId = useAuthStore((state) => state.auth.user?.id)
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<Set<string>>()
  const query = useQuery({
    queryKey: ['channel-status-visibility', userId],
    queryFn: async () =>
      schema.parse(requireServerSuccess((await api.get(path)).data).data),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    meta: { errorToast: false },
  })
  const save = useMutation({
    mutationFn: async (selected: Pair[]) =>
      requireServerSuccess((await api.put(path, { selected })).data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['channel-status'] })
      toast.success(t('Saved successfully'))
      props.close()
    },
  })
  const options = query.data?.options ?? []
  const selected = draft ?? new Set(query.data?.selected.map(key))
  const match = search.trim().toLowerCase()
  const filtered = options.filter(
    (item) =>
      item.group.toLowerCase().includes(match) ||
      item.model.toLowerCase().includes(match)
  )
  const groups = new Map<string, Pair[]>()
  for (const item of filtered) {
    const items = groups.get(item.group)
    if (items) items.push(item)
    else groups.set(item.group, [item])
  }
  function toggle(items: Pair[], checked: boolean) {
    const next = new Set(selected)
    for (const item of items) {
      if (checked) next.add(key(item))
      else next.delete(key(item))
    }
    setDraft(next)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) props.close()
      }}
      title={t('User dashboard visibility')}
      description={t(
        'After saving, users only see selected group and model pairs they can access. New pairs stay hidden until selected.'
      )}
      contentClassName='h-[720px] overflow-y-hidden sm:w-[960px] sm:max-w-[calc(100%-2rem)]'
      contentHeight='100%'
      footer={
        <>
          {query.isSuccess && (
            <span className='text-muted-foreground self-center text-sm sm:mr-auto'>
              {t('Selected')} {formatNumber(selected.size, locale)} /{' '}
              {formatNumber(options.length, locale)}
            </span>
          )}
          <Button
            variant='outline'
            disabled={save.isPending}
            onClick={props.close}
          >
            {t('Cancel')}
          </Button>
          <Button
            disabled={!query.isSuccess || query.isFetching || save.isPending}
            onClick={() =>
              save.mutate(options.filter((item) => selected.has(key(item))))
            }
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      {query.isPending && <LoadingState />}
      {query.isError && <ErrorState onRetry={() => void query.refetch()} />}
      {query.isSuccess && (
        <fieldset disabled={save.isPending} className='min-w-0 space-y-3'>
          <div className='bg-background sticky top-0 z-10 flex flex-wrap items-center gap-2 pb-2'>
            <Input
              type='search'
              className='min-w-32 flex-1'
              placeholder={t('Search models or groups')}
              aria-label={t('Search models or groups')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button
              size='sm'
              variant='outline'
              disabled={!filtered.length}
              onClick={() => toggle(filtered, true)}
            >
              {t('Select all')}
            </Button>
            <Button
              size='sm'
              variant='ghost'
              disabled={!filtered.length}
              onClick={() => toggle(filtered, false)}
            >
              {t('Clear selection')}
            </Button>
          </div>
          {!filtered.length && <EmptyState title={t('No results found')} />}
          {Array.from(groups, ([group, items]) => {
            const count = items.filter((item) => selected.has(key(item))).length
            return (
              <section key={group} className='rounded-lg border'>
                <label className='bg-muted/50 flex cursor-pointer items-center gap-3 rounded-t-lg px-4 py-2 text-sm font-medium'>
                  <Checkbox
                    checked={count === items.length}
                    indeterminate={count > 0 && count < items.length}
                    onCheckedChange={(checked) => toggle(items, checked)}
                  />
                  <span className='break-all'>{group}</span>
                  <span
                    aria-hidden='true'
                    className='text-muted-foreground ml-auto shrink-0 text-xs'
                  >
                    {formatNumber(count, locale)} /{' '}
                    {formatNumber(items.length, locale)}
                  </span>
                </label>
                <div className='grid gap-x-4 px-4 py-2 sm:grid-cols-2'>
                  {items.map((item) => (
                    <label
                      key={item.model}
                      className='flex cursor-pointer items-center gap-3 py-2 text-sm break-all'
                    >
                      <Checkbox
                        checked={selected.has(key(item))}
                        onCheckedChange={(checked) => toggle([item], checked)}
                      />
                      <span className='sr-only'>{`${group} / ${item.model}`}</span>
                      <span aria-hidden='true'>{item.model}</span>
                    </label>
                  ))}
                </div>
              </section>
            )
          })}
        </fieldset>
      )}
    </Dialog>
  )
}
