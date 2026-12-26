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
  ArrowDownWideNarrow,
  Check,
  ChevronsUpDown,
  LayoutGrid,
} from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import type { GroupCategory } from '@/features/model-categories'
import { useMediaQuery } from '@/hooks'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { getLobeIcon } from '@/lib/lobe-icon'
import { cn } from '@/lib/utils'

import { groupSuccessRate } from '../lib/group-health'
import type { GroupHealth } from '../types'
import {
  AUTO_GROUP_FRAME_CLASS_NAME,
  AutoGroupFlowBorder,
  GroupRatioBadge,
} from './auto-group-visuals'
import { GroupHealthBar } from './group-health'

export type ApiKeyGroupOption = {
  value: string
  label: string
  desc?: string
  originalRatio?: number | null
  ratio?: number | string
  health?: GroupHealth
  healthLoaded?: boolean
  categories?: GroupCategory[]
  catalog?: { providers: Map<string, string>; models: string[] }
}

function groupCategories(option: ApiKeyGroupOption): GroupCategory[] {
  if (option.value === 'auto') return []
  // A successful empty classification is authoritative, including an explicit
  // channel override with no categories. Fall back only on older servers.
  if (option.categories) return option.categories
  return Array.from(option.catalog?.providers ?? [], ([name, icon]) => ({
    id: name,
    name,
    icon,
    color: '',
    sort: 0,
  }))
}

export function GroupProviderIcons(props: { option?: ApiKeyGroupOption }) {
  if (!props.option) return null
  const categories = groupCategories(props.option)
  if (!categories.length) return null
  return (
    <span className='inline-flex shrink-0 items-center gap-1'>
      {categories.slice(0, 3).map(({ id, name, icon, color }) => (
        <span
          key={id}
          title={name}
          className='inline-flex'
          style={{ color: color || undefined }}
        >
          {getLobeIcon(icon || name, 16)}
        </span>
      ))}
    </span>
  )
}

export function GroupDetails(props: {
  option: ApiKeyGroupOption
  selected?: boolean
  compact?: boolean
  reduced: boolean
}) {
  const { option } = props
  const auto = option.value === 'auto'
  return (
    <span className='flex min-w-0 flex-1 flex-col gap-1 text-start'>
      <span className='flex min-w-0 items-center gap-2'>
        {!auto && <GroupProviderIcons option={option} />}
        <span className='min-w-0 font-medium [overflow-wrap:anywhere] whitespace-normal'>
          {option.label}
        </span>
        {props.selected && (
          <Check aria-hidden='true' className='size-4 shrink-0' />
        )}
        <span className='ms-auto shrink-0'>
          <GroupRatioBadge
            ratio={option.ratio}
            originalRatio={option.originalRatio}
            isAuto={auto}
            shouldReduceMotion={props.reduced}
          />
        </span>
      </span>
      {option.desc && option.desc !== option.label && (
        <span className='text-muted-foreground text-xs font-normal [overflow-wrap:anywhere] whitespace-normal'>
          {option.desc}
        </span>
      )}
      {!auto && !props.compact && (option.healthLoaded || option.health) && (
        <GroupHealthBar group={option.label} health={option.health} />
      )}
    </span>
  )
}

type ApiKeyGroupComboboxProps = {
  options: ApiKeyGroupOption[]
  value?: string
  onValueChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  id?: string
  ariaLabel?: string
}

type ApiKeyGroupOptionsProps = {
  options: ApiKeyGroupOption[]
  searchValue: string
} & (
  | {
      value?: string
      onSelect: (value: string) => void
      onSearchValueChange: (value: string) => void
      renderCards?: never
    }
  | {
      renderCards: (options: ApiKeyGroupOption[], category: string) => ReactNode
    }
)

/**
 * Searchable group list shared by the dialog combobox and the inline
 * table-cell switcher, so Auto styling and ratio badges stay in one place.
 */
export function ApiKeyGroupOptions(props: ApiKeyGroupOptionsProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const shouldReduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [selectedCategory, setSelectedCategory] = useState('')
  const [ranked, setRanked] = useState(false)
  const batch = !!props.renderCards
  const categories = useMemo(() => {
    const counts = new Map<string, GroupCategory & { count: number }>()
    for (const option of props.options) {
      for (const category of groupCategories(option)) {
        const entry = counts.get(category.id)
        if (entry) entry.count++
        else counts.set(category.id, { ...category, count: 1 })
      }
    }
    return [...counts.values()].sort(
      (a, b) => a.sort - b.sort || a.name.localeCompare(b.name, locale)
    )
  }, [props.options, locale])
  const activeCategory = categories.some(
    (category) => category.id === selectedCategory
  )
    ? selectedCategory
    : ''
  const hasHealth = props.options.some(
    (option) => option.health?.samples.length
  )
  const filteredOptions = useMemo(() => {
    const search = props.searchValue.trim().toLowerCase()
    const filtered = props.options.filter((option) => {
      if (
        activeCategory &&
        !groupCategories(option).some(
          (category) => category.id === activeCategory
        )
      ) {
        return false
      }
      if (!search) return true
      const ratioText = String(option.ratio ?? '').toLowerCase()
      return (
        option.value.toLowerCase().includes(search) ||
        option.label.toLowerCase().includes(search) ||
        option.desc?.toLowerCase().includes(search) ||
        option.categories?.some((category) =>
          category.name.toLowerCase().includes(search)
        ) ||
        option.catalog?.models.some((model) => model.includes(search)) ||
        [...(option.catalog?.providers.keys() ?? [])].some((name) =>
          name.toLowerCase().includes(search)
        ) ||
        ratioText.includes(search)
      )
    })
    if (ranked) {
      filtered.sort(
        (a, b) => groupSuccessRate(b.health) - groupSuccessRate(a.health)
      )
    }
    const autoIndex = filtered.findIndex((option) => option.value === 'auto')
    if (autoIndex > 0) {
      const autoOption = filtered[autoIndex]
      filtered.splice(autoIndex, 1)
      filtered.unshift(autoOption)
    }
    return filtered
  }, [props.options, props.searchValue, activeCategory, ranked])

  const categoryFilter = categories.length > 0 && (
    <div
      role='group'
      aria-label={t('Category')}
      className={
        batch
          ? 'flex max-h-[min(9rem,22dvh)] shrink-0 flex-wrap gap-1.5 overflow-y-auto p-1'
          : 'flex shrink-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain border-b bg-muted/25 px-2 py-2'
      }
    >
      {[
        {
          id: '',
          name: '',
          icon: '',
          color: '',
          count: props.options.length,
        },
        ...categories,
      ].map(({ id, name, icon, color, count }) => (
        <Button
          key={id}
          type='button'
          variant='outline'
          aria-label={name || t('All categories')}
          title={name || t('All categories')}
          aria-pressed={activeCategory === id}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.stopPropagation()
          }}
          onClick={() => setSelectedCategory(id)}
          style={
            color && activeCategory === id
              ? { borderColor: color, backgroundColor: `${color}12` }
              : undefined
          }
          className={cn(
            'group/vendor aria-pressed:border-primary aria-pressed:bg-primary/10 relative gap-1.5 rounded-full px-2.5 text-xs shadow-none focus-visible:ring-inset',
            batch ? 'h-9 max-w-full' : 'h-8 flex-none'
          )}
        >
          <span
            aria-hidden='true'
            style={{ color: color || undefined }}
            className={cn(
              'inline-flex items-center justify-center',
              batch ? '[&_svg]:size-5!' : '[&_svg]:size-4!'
            )}
          >
            {name ? (
              getLobeIcon(icon || name, batch ? 20 : 16)
            ) : (
              <LayoutGrid className={batch ? 'size-5' : 'size-4'} />
            )}
          </span>
          <span className='max-w-full truncate'>{name || t('All')}</span>
          <span className='bg-muted text-muted-foreground group-aria-pressed/vendor:bg-primary group-aria-pressed/vendor:text-primary-foreground min-w-4 rounded-full px-1 text-[10px] leading-4 tabular-nums'>
            {formatNumber(count, locale)}
          </span>
        </Button>
      ))}
    </div>
  )
  if (props.renderCards) {
    return (
      <>
        {categoryFilter}
        {props.renderCards(filteredOptions, activeCategory)}
        {hasHealth && <GroupHealthLegend expanded />}
      </>
    )
  }
  return (
    <Command shouldFilter={false} className='max-h-[var(--available-height)]'>
      <div className='flex shrink-0 items-center gap-1 pe-1 [&>[data-slot=command-input-wrapper]]:min-w-0 [&>[data-slot=command-input-wrapper]]:flex-1'>
        <CommandInput
          placeholder={t('Search...')}
          value={props.searchValue}
          onValueChange={props.onSearchValueChange}
        />
        {hasHealth && (
          <Button
            type='button'
            variant={ranked ? 'secondary' : 'ghost'}
            size='sm'
            aria-label={t('Sort by success rate')}
            title={t('Sort by success rate')}
            aria-pressed={ranked}
            className='mt-1 text-xs'
            onClick={() => setRanked(!ranked)}
          >
            <ArrowDownWideNarrow />
            <span className='hidden sm:inline'>{t('Success rate')}</span>
          </Button>
        )}
      </div>
      {categoryFilter}
      <CommandList className='max-h-[min(420px,50dvh)] min-h-0 overscroll-contain'>
        <CommandEmpty>{t('No group found.')}</CommandEmpty>
        <CommandGroup>
          {filteredOptions.map((option) => {
            const isAutoOption = option.value === 'auto'

            return (
              <CommandItem
                key={option.value}
                value={option.value}
                data-auto-group-effect={isAutoOption ? 'option' : undefined}
                onSelect={() => props.onSelect(option.value)}
                className={cn(
                  'data-[selected=true]:bg-muted items-start rounded-lg px-3 py-2.5 transition-colors [&>svg]:hidden',
                  isAutoOption &&
                    cn(
                      AUTO_GROUP_FRAME_CLASS_NAME,
                      'my-1 border-primary/35 data-[selected=true]:border-primary/55'
                    )
                )}
              >
                {isAutoOption && (
                  <AutoGroupFlowBorder
                    shouldReduceMotion={shouldReduceMotion}
                  />
                )}
                <GroupDetails
                  option={option}
                  selected={props.value === option.value}
                  reduced={shouldReduceMotion}
                />
              </CommandItem>
            )
          })}
        </CommandGroup>
      </CommandList>
      {hasHealth && <GroupHealthLegend />}
    </Command>
  )
}

function GroupHealthLegend(props: { expanded?: boolean }) {
  const { t } = useTranslation()
  return (
    <div
      className={cn(
        'text-muted-foreground shrink-0 text-[11px]',
        props.expanded
          ? 'hidden flex-wrap items-center gap-x-4 px-1 sm:flex [@media(max-height:560px)]:hidden'
          : 'border-t px-3 py-2'
      )}
    >
      <div
        className={cn(
          'flex flex-wrap gap-x-3 gap-y-1',
          !props.expanded && 'mb-1'
        )}
      >
        <span className='inline-flex items-center gap-1'>
          <span className='size-2 rounded-xs bg-emerald-600 dark:bg-emerald-500' />
          {t('Success')}
        </span>
        <span className='inline-flex items-center gap-1'>
          <span className='size-2 rounded-xs bg-amber-500' />
          {t('Fluctuating')}
        </span>
        <span className='inline-flex items-center gap-1'>
          <span className='size-2 rounded-xs bg-red-500' />
          {t('Failed')}
        </span>
      </div>
      {t(
        'Last 100 requests, including failures. Up to 5 per block, newest on the right.'
      )}
    </div>
  )
}

export function ApiKeyGroupCombobox({
  options,
  value,
  onValueChange,
  placeholder,
  disabled,
  id,
  ariaLabel,
}: ApiKeyGroupComboboxProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [searchValue, setSearchValue] = useState('')
  const shouldReduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const selectedOption = options.find((option) => option.value === value)
  const isAutoSelected = selectedOption?.value === 'auto'

  const handleSelect = (selectedValue: string) => {
    onValueChange(selectedValue)
    setOpen(false)
    setSearchValue('')
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type='button'
            variant='outline'
            role='combobox'
            id={id}
            aria-label={ariaLabel}
            aria-expanded={open}
            data-auto-group-effect={isAutoSelected ? 'trigger' : undefined}
            disabled={disabled}
            className={cn(
              'border-input bg-muted/40 hover:bg-muted/55 hover:text-foreground active:bg-background data-popup-open:border-ring data-popup-open:bg-background data-popup-open:ring-ring/20 relative h-auto min-h-14 w-full justify-between gap-2 rounded-lg px-3 py-2 text-start whitespace-normal shadow-none transition-[background-color,border-color,box-shadow] duration-150 data-popup-open:ring-[3px] sm:min-h-20 sm:gap-3 sm:px-4 sm:py-3',
              isAutoSelected &&
                cn(
                  AUTO_GROUP_FRAME_CLASS_NAME,
                  'hover:border-primary/55 data-popup-open:border-primary/55 data-popup-open:ring-primary/20'
                )
            )}
          />
        }
      >
        {isAutoSelected && (
          <AutoGroupFlowBorder shouldReduceMotion={shouldReduceMotion} />
        )}
        {selectedOption ? (
          <GroupDetails
            option={selectedOption}
            compact={open}
            reduced={shouldReduceMotion}
          />
        ) : (
          <span>{placeholder || t('Select a group')}</span>
        )}
        <ChevronsUpDown
          aria-hidden='true'
          className='size-4 shrink-0 opacity-50'
        />
      </PopoverTrigger>
      <PopoverContent
        collisionPadding={16}
        className='data-closed:zoom-out-100 data-open:zoom-in-100 data-[side=bottom]:slide-in-from-top-0 data-[side=left]:slide-in-from-right-0 data-[side=right]:slide-in-from-left-0 data-[side=top]:slide-in-from-bottom-0 w-[var(--anchor-width)] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl p-0 shadow-lg data-closed:duration-75 data-open:duration-100'
        onWheel={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <ApiKeyGroupOptions
          options={options}
          value={value}
          onSelect={handleSelect}
          searchValue={searchValue}
          onSearchValueChange={setSearchValue}
        />
      </PopoverContent>
    </Popover>
  )
}
