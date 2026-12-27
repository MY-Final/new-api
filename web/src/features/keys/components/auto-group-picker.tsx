import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { groupSuccessRate } from '../lib/group-health'
import {
  ApiKeyGroupOptions,
  GroupDetails,
  type ApiKeyGroupOption,
} from './api-key-group-combobox'

type Props = {
  options: ApiKeyGroupOption[]
  existing: string[]
  maxCount: number
  onConfirm: (groups: string[]) => void
}

const scores = {
  success: (option: ApiKeyGroupOption) => -groupSuccessRate(option.health),
  ratio: (option: ApiKeyGroupOption) =>
    typeof option.ratio === 'number' ? option.ratio : Infinity,
  latency: (option: ApiKeyGroupOption) => option.health?.ttft_ms || Infinity,
}

export function AutoGroupPicker(props: Props) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<keyof typeof scores | null>(null)
  const [draft, setDraft] = useState<string[]>([])
  const options = useMemo(() => {
    const groups = props.options.filter((option) => option.value !== 'auto')
    if (sort) {
      const score = scores[sort]
      groups.sort((a, b) => score(a) - score(b))
    }
    return groups
  }, [props.options, sort])
  const pending = draft.filter(
    (value) =>
      !props.existing.includes(value) &&
      options.some((option) => option.value === value)
  )
  const ordered = [...props.existing, ...pending]
  const count = ordered.length
  const limit = props.maxCount
  const maximum = t('Maximum {{max}} groups selected', {
    max: formatNumber(limit, locale),
  })
  const labels = {
    success: t('Success rate'),
    ratio: t('Ratio'),
    latency: t('Upstream response'),
  }
  function toggle(value: string) {
    if (pending.includes(value)) {
      setDraft(pending.filter((group) => group !== value))
    } else if (count < limit && !props.existing.includes(value)) {
      setDraft([...pending, value])
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setSearch('')
          setSort(null)
          setDraft([])
        }
        setOpen(next)
      }}
      trigger={
        <Button
          type='button'
          variant='outline'
          className='h-10 w-full border-dashed'
          disabled={
            props.existing.length >= limit ||
            !options.some((item) => !props.existing.includes(item.value))
          }
        >
          <Plus aria-hidden />
          {props.existing.length >= limit ? maximum : t('Add Auto group')}
        </Button>
      }
      title={t('Add Auto group')}
      description={t('Add groups in the order they should be tried.')}
      contentHeight='100%'
      contentClassName='h-[680px] gap-3 overflow-y-hidden rounded-[20px] sm:w-[960px] sm:max-w-[calc(100%-2rem)]'
      bodyClassName='flex h-full min-h-0 flex-col gap-2 [@media(max-height:520px)]:h-auto'
      footerClassName='flex-row flex-wrap items-center border-t pt-3 sm:pt-4'
      footer={
        <>
          <span
            className='text-muted-foreground me-auto text-xs tabular-nums'
            aria-live='polite'
          >
            {t('{{count}} / {{max}} groups selected', {
              count: formatNumber(count, locale),
              max: formatNumber(limit, locale),
            })}
          </span>
          <Button
            type='button'
            variant='outline'
            onClick={() => setOpen(false)}
          >
            {t('Cancel')}
          </Button>
          <Button
            type='button'
            disabled={!pending.length || count > limit}
            onClick={() => {
              props.onConfirm(ordered)
              setOpen(false)
            }}
          >
            {t('Confirm')}
            {pending.length > 0 &&
              ` (+${formatNumber(pending.length, locale)})`}
          </Button>
        </>
      }
    >
      <div className='flex flex-wrap items-center gap-2 px-1'>
        <Input
          type='search'
          className='min-w-40 flex-1 basis-56'
          aria-label={t('Search groups...')}
          placeholder={t('Search groups by name or description')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault()
          }}
        />
        <div
          role='group'
          aria-label={t('Sort')}
          className='flex flex-wrap gap-1'
        >
          {(['success', 'ratio', 'latency'] as const).map((key) => {
            const Arrow = key === 'success' ? ArrowDown : ArrowUp
            return (
              <Button
                key={key}
                type='button'
                size='sm'
                variant={sort === key ? 'secondary' : 'ghost'}
                aria-pressed={sort === key}
                title={key === 'success' ? t('Descending') : t('Ascending')}
                onClick={() => setSort(sort === key ? null : key)}
              >
                {labels[key]}
                <Arrow aria-hidden className='size-3.5' />
              </Button>
            )
          })}
        </div>
      </div>
      <ApiKeyGroupOptions
        options={options}
        searchValue={search}
        renderCards={(filtered, category) => (
          <>
            <div
              className='min-h-28 flex-1 overflow-y-auto overscroll-contain p-1 [@media(max-height:520px)]:flex-none [@media(max-height:520px)]:overflow-visible'
              key={JSON.stringify([search, sort, category])}
            >
              {!filtered.length && <EmptyState title={t('No group found.')} />}
              <div className='grid grid-cols-1 gap-3 md:grid-cols-2'>
                {filtered.map((option) => {
                  const index = ordered.indexOf(option.value)
                  const existing = props.existing.includes(option.value)
                  const selected = index >= 0
                  return (
                    <Button
                      key={option.value}
                      type='button'
                      variant='outline'
                      aria-label={option.label}
                      aria-pressed={selected}
                      disabled={existing || (!selected && count >= limit)}
                      onClick={() => toggle(option.value)}
                      className={cn(
                        'h-auto min-w-0 items-start justify-start gap-2.5 rounded-xl p-3 text-sm whitespace-normal shadow-none sm:p-4',
                        selected &&
                          'border-primary bg-primary/5 hover:bg-primary/10'
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border text-xs tabular-nums',
                          selected &&
                            'bg-primary text-primary-foreground border-primary'
                        )}
                      >
                        {selected && formatNumber(index + 1, locale)}
                      </span>
                      <GroupDetails option={option} reduced />
                    </Button>
                  )
                })}
              </div>
            </div>
            {pending.length > 0 && (
              <div
                className='flex max-h-20 shrink-0 flex-wrap items-center gap-1.5 overflow-y-auto px-1'
                role='group'
                aria-label={t('Selected')}
              >
                {pending.map((value, index) => (
                  <Button
                    key={value}
                    type='button'
                    size='sm'
                    variant='secondary'
                    className='max-w-full text-xs'
                    aria-label={t('Remove {{group}}', { group: value })}
                    onClick={() => toggle(value)}
                  >
                    <span className='text-muted-foreground'>
                      {formatNumber(props.existing.length + index + 1, locale)}
                    </span>
                    <span className='truncate'>{value}</span>
                    <X aria-hidden className='size-3' />
                  </Button>
                ))}
              </div>
            )}
          </>
        )}
      />
    </Dialog>
  )
}
