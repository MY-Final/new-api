import { X } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { colorToBgClass } from '@/lib/colors'

import { API_KEY_COLORS } from '../constants'

interface ApiKeyColorPickerProps {
  value: string
  onChange: (value: string) => void
}

export function ApiKeyColorPicker(props: ApiKeyColorPickerProps) {
  const { t } = useTranslation()
  const customColor = useMemo(() => {
    if (props.value.startsWith('#')) return props.value
    const preset = API_KEY_COLORS.find((color) => color === props.value)
    return preset ? getColorHex(preset) : '#3b82f6'
  }, [props.value])

  return (
    <div className='flex flex-wrap gap-2' role='group' aria-label={t('Color')}>
      <Button
        type='button'
        variant='outline'
        size='sm'
        aria-label={t('No color')}
        aria-pressed={!props.value}
        onClick={() => props.onChange('')}
      >
        <X aria-hidden='true' />
        <span className='sr-only'>{t('No color')}</span>
      </Button>
      {API_KEY_COLORS.map((color) => (
        <Button
          key={color}
          type='button'
          variant='outline'
          size='icon-sm'
          aria-label={t(color.charAt(0).toUpperCase() + color.slice(1))}
          aria-pressed={props.value === color}
          onClick={() => props.onChange(color)}
        >
          <span
            className={`size-4 rounded-full ${colorToBgClass[color]}`}
            aria-hidden='true'
          />
        </Button>
      ))}
      <label className='flex items-center gap-2'>
        <span className='sr-only'>{t('Custom color')}</span>
        <Input
          type='color'
          aria-label={t('Custom color')}
          value={customColor}
          onChange={(event) => props.onChange(event.target.value)}
          className='h-8 w-10 p-1'
        />
        <span className='text-muted-foreground text-xs'>
          {props.value.startsWith('#') ? props.value : t('Custom color')}
        </span>
      </label>
    </div>
  )
}

function getColorHex(color: (typeof API_KEY_COLORS)[number]): string {
  const colors: Record<(typeof API_KEY_COLORS)[number], string> = {
    blue: '#3b82f6',
    green: '#22c55e',
    purple: '#a855f7',
    orange: '#f97316',
    pink: '#ec4899',
    slate: '#64748b',
    red: '#ef4444',
    amber: '#f59e0b',
    cyan: '#06b6d4',
    teal: '#14b8a6',
    indigo: '#6366f1',
    yellow: '#eab308',
  }
  return colors[color]
}
