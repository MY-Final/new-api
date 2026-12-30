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
import { createElement, useState } from 'react'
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
import { CUSTOM_PAGE_ICON_LABELS_ZH } from '@/features/custom-pages/lib/icon-labels-zh'
import {
  CUSTOM_PAGE_ICON_OPTIONS,
  customPageIcon,
  type CustomPageIconValue,
} from '@/features/custom-pages/lib/icons'

type CustomPageIconFieldProps = {
  value?: string
  disabled?: boolean
  onBlur?: () => void
  onChange: (value: string) => void
  id?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
}

const PAGE_ICON_VALUE = 'panels-top-left'
const LEGACY_ICONS: Record<string, string> = {
  '': PAGE_ICON_VALUE,
  pages: PAGE_ICON_VALUE,
  link: 'link',
  globe: 'globe',
  book: 'book-open',
  chart: 'chart-no-axes-combined',
  server: 'server',
  terminal: 'terminal',
  cloud: 'cloud',
  database: 'database',
  activity: 'activity',
  users: 'users',
  shopping: 'shopping-bag',
}

function resolveIconValue(value?: string): string {
  if (!value) return PAGE_ICON_VALUE
  return LEGACY_ICONS[value] ?? value
}

export function CustomPageIconField(props: CustomPageIconFieldProps) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const value = resolveIconValue(props.value)
  const isZh = i18n.resolvedLanguage?.startsWith('zh') ?? false
  const labelFor = (key: string) =>
    isZh ? (CUSTOM_PAGE_ICON_LABELS_ZH[key] ?? key) : key

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        id={props.id}
        aria-label={t('Menu icon')}
        aria-describedby={props['aria-describedby']}
        aria-invalid={props['aria-invalid']}
        disabled={props.disabled}
        onBlur={props.onBlur}
        render={
          <Button
            type='button'
            variant='outline'
            className='w-full justify-start sm:w-48'
          />
        }
      >
        {createElement(customPageIcon(value), { 'aria-hidden': true })}
        <span className='truncate'>{labelFor(value)}</span>
      </PopoverTrigger>
      <PopoverContent align='start' className='w-80 p-0'>
        <Command>
          <CommandInput placeholder={t('Search icons...')} />
          <CommandList className='max-h-80'>
            <CommandEmpty>{t('No icons found')}</CommandEmpty>
            <CommandGroup>
              {CUSTOM_PAGE_ICON_OPTIONS.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.value}
                  keywords={[
                    option.name,
                    CUSTOM_PAGE_ICON_LABELS_ZH[option.value],
                  ].filter((keyword): keyword is string => Boolean(keyword))}
                  onSelect={() => {
                    props.onChange(option.value)
                    setOpen(false)
                  }}
                >
                  {createElement(customPageIcon(option.value), {
                    'aria-hidden': true,
                  })}
                  <span className='flex min-w-0 flex-col'>
                    <span className='truncate'>{labelFor(option.value)}</span>
                    {labelFor(option.value) !== option.value && (
                      <span className='text-muted-foreground truncate text-[10px]'>
                        {option.value}
                      </span>
                    )}
                  </span>
                  {value === option.value && (
                    <span className='ml-auto text-xs'>✓</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

export type { CustomPageIconValue }
