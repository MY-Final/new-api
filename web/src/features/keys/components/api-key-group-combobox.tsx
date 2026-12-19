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
import { ArrowDownWideNarrow, Check, ChevronsUpDown } from 'lucide-react'
import { useMemo, useState } from 'react'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useMediaQuery } from '@/hooks'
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
  catalog?: { providers: Map<string, string>; models: string[] }
}

export function GroupProviderIcons(props: { option?: ApiKeyGroupOption }) {
  const providers = props.option?.catalog?.providers
  if (!providers?.size) return null
  return (
    <span className='inline-flex shrink-0 items-center gap-1'>
      {[...providers].slice(0, 3).map(([name, icon]) => (
        <span key={name} title={name} className='inline-flex'>
          {getLobeIcon(icon || name, 16)}
        </span>
      ))}
    </span>
  )
}

function GroupDetails(props: {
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
        <GroupProviderIcons option={option} />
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
  value?: string
  onSelect: (value: string) => void
  searchValue: string
  onSearchValueChange: (value: string) => void
}

/**
 * Searchable group list shared by the dialog combobox and the inline
 * table-cell switcher, so Auto styling and ratio badges stay in one place.
 */
export function ApiKeyGroupOptions(props: ApiKeyGroupOptionsProps) {
  const { t } = useTranslation()
  const shouldReduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [provider, setProvider] = useState('')
  const [ranked, setRanked] = useState(false)
  const providers = useMemo(
    () =>
      [
        ...new Set(
          props.options.flatMap((option) => [
            ...(option.catalog?.providers.keys() ?? []),
          ])
        ),
      ].sort(),
    [props.options]
  )
  const hasHealth = props.options.some(
    (option) => option.health?.samples.length
  )
  const filteredOptions = useMemo(() => {
    const search = props.searchValue.trim().toLowerCase()
    const filtered = props.options.filter((option) => {
      if (provider && !option.catalog?.providers.has(provider)) return false
      if (!search) return true
      const ratioText = String(option.ratio ?? '').toLowerCase()
      return (
        option.value.toLowerCase().includes(search) ||
        option.label.toLowerCase().includes(search) ||
        option.desc?.toLowerCase().includes(search) ||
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
    return filtered
  }, [props.options, props.searchValue, provider, ranked])

  return (
    <Command shouldFilter={false} className='max-h-[var(--available-height)]'>
      <div className='flex shrink-0 items-center gap-1 pe-1 [&>[data-slot=command-input-wrapper]]:min-w-0 [&>[data-slot=command-input-wrapper]]:flex-1'>
        <CommandInput
          placeholder={t('Search...')}
          value={props.searchValue}
          onValueChange={props.onSearchValueChange}
        />
        {providers.length > 0 && (
          <Select
            value={provider}
            onValueChange={(value) => setProvider(value ?? '')}
          >
            <SelectTrigger
              size='sm'
              aria-label={t('All Vendors')}
              className='mt-1 max-w-[36%] border-none text-xs'
            >
              <SelectValue>{provider || t('All Vendors')}</SelectValue>
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectItem value=''>{t('All Vendors')}</SelectItem>
              {providers.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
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
                      'border-primary/35 data-[selected=true]:border-primary/55'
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
      {hasHealth && (
        <div className='text-muted-foreground shrink-0 border-t px-3 py-2 text-[11px]'>
          <div className='mb-1 flex flex-wrap gap-x-3 gap-y-1'>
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
      )}
    </Command>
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
