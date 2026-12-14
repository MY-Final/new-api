import { RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { GroupBadge } from '@/components/group-badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const rowLayout =
  'grid grid-cols-[1fr_1fr_1.35fr_auto] items-center gap-2 px-3 py-2 md:grid-cols-[minmax(0,1.8fr)_1fr_1fr_1.3fr_2rem] md:gap-4 md:py-3'

type Limits = Record<string, { rpm: string; daily: string }>

export function UserGroupRates(props: {
  groups: string[]
  limits: Limits
  savedLimits: Record<string, unknown>
  currency: string
  onLimitsChange: (limits: Limits) => void
  defaults: Record<string, number>
  saved: Record<string, number>
  values: Record<string, string>
  onChange: (values: Record<string, string>) => void
}) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const groups = [
    ...new Set([
      ...Object.keys(props.saved),
      ...Object.keys(props.savedLimits),
      ...props.groups,
    ]),
  ]
    .filter((group) => group && group !== 'auto')
    .sort(
      (a, b) =>
        Number(Object.hasOwn(props.saved, b)) -
          Number(Object.hasOwn(props.saved, a)) || a.localeCompare(b)
    )
  const visible = groups.filter((group) =>
    group.toLowerCase().includes(search.trim().toLowerCase())
  )
  return (
    <div className='space-y-3'>
      {groups.length > 5 && (
        <Input
          type='search'
          className='max-w-xs'
          aria-label={t('Search groups...')}
          placeholder={t('Search groups...')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      <div className='divide-y rounded-lg border'>
        <div
          className={`${rowLayout} bg-muted text-muted-foreground sticky top-0 z-10 hidden rounded-t-lg text-xs font-medium md:grid`}
        >
          <span>{t('Group')}</span>
          <span>{t('User Exclusive Ratio')}</span>
          <span>{t('RPM')}</span>
          <span>
            {t('Daily limit')} ({props.currency})
          </span>
        </div>
        {visible.map((group) => {
          const value = Object.hasOwn(props.values, group)
            ? props.values[group]
            : ''
          const update = (next: string) =>
            props.onChange({ ...props.values, [group]: next })
          const limit = props.limits[group] ?? { rpm: '', daily: '' }
          const changeLimit = (patch: Partial<Limits[string]>) =>
            props.onLimitsChange({
              ...props.limits,
              [group]: { ...limit, ...patch },
            })
          const label = `${group} · ${t('User Exclusive Ratio')}`
          return (
            <div key={group} className={rowLayout}>
              <div className='col-span-4 min-w-0 md:col-span-1'>
                <GroupBadge group={group} ratio={props.defaults[group]} wrap />
              </div>
              <label className='text-muted-foreground grid min-w-0 gap-1 text-xs'>
                <span className='md:hidden'>{t('User Exclusive Ratio')}</span>
                <Input
                  aria-label={label}
                  type='number'
                  inputMode='decimal'
                  min='0.001'
                  step='any'
                  className='text-foreground h-8 tabular-nums'
                  placeholder={t('Default')}
                  value={value}
                  onChange={(event) => update(event.target.value)}
                />
              </label>
              <label className='text-muted-foreground grid min-w-0 gap-1 text-xs'>
                <span className='md:hidden'>{t('RPM')}</span>
                <Input
                  aria-label={`${group} · ${t('RPM')}`}
                  max={2147483647}
                  type='number'
                  min={1}
                  step={1}
                  className='text-foreground h-8 tabular-nums'
                  placeholder={t('Default')}
                  value={limit.rpm}
                  onChange={(event) => changeLimit({ rpm: event.target.value })}
                />
              </label>
              <label className='text-muted-foreground grid min-w-0 gap-1 text-xs'>
                <span className='md:hidden'>
                  {t('Daily limit')} ({props.currency})
                </span>
                <Input
                  aria-label={`${group} · ${t('Daily limit')} (${props.currency})`}
                  type='number'
                  min={0}
                  step='any'
                  className='text-foreground h-8 tabular-nums'
                  placeholder={t('Unlimited')}
                  value={limit.daily}
                  onChange={(event) =>
                    changeLimit({ daily: event.target.value })
                  }
                />
              </label>
              <Button
                className='self-end md:self-center'
                type='button'
                size='icon-sm'
                variant='ghost'
                disabled={!value && !limit.rpm && !limit.daily}
                title={t('Reset')}
                aria-label={`${t('Reset')} ${group}`}
                onClick={() => {
                  update('')
                  changeLimit({ rpm: '', daily: '' })
                }}
              >
                <RotateCcw />
              </Button>
            </div>
          )
        })}
        {!visible.length && (
          <p className='text-muted-foreground p-3 text-sm'>
            {t('No group found.')}
          </p>
        )}
      </div>
    </div>
  )
}
