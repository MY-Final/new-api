import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { DateTimePicker } from '@/components/datetime-picker'
import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import dayjs from '@/lib/dayjs'
import { formatNumber } from '@/lib/format'

import { nextReminder, type Reminder } from '../lib/announcement-reminders'

export function AnnouncementReminders({
  now,
  published,
  plans,
  close,
  save,
  pending,
}: {
  now: number
  published: string
  plans: Reminder[]
  close: () => void
  save: (items: Reminder[]) => void
  pending: boolean
}) {
  const { t } = useTranslation()
  const [start, setStart] = useState<Date>()
  const [end, setEnd] = useState<Date>()
  const [repeat, setRepeat] = useState('0')
  const [custom, setCustom] = useState('2')
  const [unread, setUnread] = useState(false)
  const [action, setAction] = useState<number | 'add'>()
  const hours = Number(repeat === 'custom' ? custom : repeat)
  const choices = [
    { value: '0', label: t('Once') },
    { value: '1', label: t('Hourly') },
    { value: '24', label: t('Daily') },
    { value: '168', label: t('Weekly') },
    { value: 'custom', label: t('Custom') },
  ]
  const interval = (value: number) =>
    choices.find((choice) => choice.value === String(value))?.label ??
    t('Every {{hours}} hours', { hours: formatNumber(value) })
  const date = (value: number) =>
    dayjs.unix(value).format('YYYY-MM-DD HH:mm:ss')
  const scope = (onlyUnread: boolean) =>
    onlyUnread ? t('Unread only') : t('All recipients')
  const future = dayjs(published).unix() >= now
  const confirm = () => {
    setAction(undefined)
    const current = dayjs().unix()
    if (typeof action === 'number') {
      save(
        plans.flatMap((plan, index) => {
          if (index !== action) return [plan]
          return plan.start > current ? [] : [{ ...plan, end: current }]
        })
      )
      return
    }
    const at = start ? dayjs(start).unix() : current
    const until = end && hours ? dayjs(end).unix() : 0
    if (
      at < current ||
      at <= dayjs(published).unix() ||
      (until && until < at + hours * 3600)
    ) {
      toast.error(t('Invalid reminder time'))
      return
    }
    const active = plans.filter((plan) => nextReminder(plan, current))
    if (active.length >= 10 || plans.some((plan) => plan.start === at)) {
      toast.error(
        t('Check for duplicate reminders or stop an existing schedule.')
      )
      return
    }
    const finished = plans
      .filter((plan) => !nextReminder(plan, current))
      .map((plan) => {
        const step = plan.hours * 3600
        const last = step
          ? plan.start + Math.floor((plan.end - plan.start) / step) * step
          : plan.start
        return { ...plan, end: last }
      })
      .sort((left, right) => right.end - left.end)
    const history = finished.filter((plan) => !plan.unread).slice(0, 6)
    if (finished[0]?.unread) history.push(finished[0])
    save([...history, ...active, { start: at, hours, end: until, unread }])
  }
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !pending) close()
        }}
        title={t('Remind again')}
        description={`${t('Publish Date')} · ${date(dayjs(published).unix())}`}
        contentHeight='auto'
        footer={
          <Button
            disabled={
              pending ||
              (!start && future) ||
              !Number.isInteger(hours) ||
              hours > 8760 ||
              hours < (repeat === 'custom' ? 1 : 0)
            }
            onClick={() => setAction('add')}
          >
            {t('Next')}
          </Button>
        }
      >
        <div className='space-y-4 text-sm'>
          {plans.map((plan, index) => {
            const next = nextReminder(plan, now)
            return next ? (
              <div
                key={plan.start}
                className='flex items-center justify-between gap-2 rounded-lg border p-3'
              >
                <div>
                  {interval(plan.hours)} · {scope(plan.unread)}
                  <div className='text-muted-foreground'>
                    {t('Next reminder')} · {date(next)}
                  </div>
                </div>
                <Button
                  variant='outline'
                  size='sm'
                  disabled={pending}
                  onClick={() => setAction(index)}
                >
                  {t('Stop')}
                </Button>
              </div>
            ) : null
          })}
          <div className='space-y-2'>
            <label htmlFor='reminder-start'>{t('Start Time')}</label>
            <DateTimePicker
              id='reminder-start'
              value={start}
              onChange={setStart}
              placeholder={future ? t('Select date') : t('Now')}
            />
          </div>
          <div className='space-y-2'>
            <label htmlFor='repeat'>{t('Repeat')}</label>
            <Select
              items={choices}
              value={repeat}
              onValueChange={(value) => {
                if (value) setRepeat(value)
              }}
            >
              <SelectTrigger
                id='repeat'
                aria-label={t('Repeat')}
                className='w-full'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectGroup>
                  {choices.map((choice) => (
                    <SelectItem key={choice.value} value={choice.value}>
                      {choice.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          {repeat === 'custom' && (
            <label className='grid gap-2'>
              {t('Interval (hours)')}
              <Input
                type='number'
                min={1}
                max={8760}
                value={custom}
                onChange={(event) => setCustom(event.target.value)}
              />
            </label>
          )}
          {repeat !== '0' && (
            <div className='space-y-2'>
              <label htmlFor='reminder-end'>{t('End Time')}</label>
              <DateTimePicker
                id='reminder-end'
                value={end}
                onChange={setEnd}
                placeholder={t('Unlimited')}
              />
            </div>
          )}
          <label className='flex items-center gap-2'>
            <Checkbox checked={unread} onCheckedChange={setUnread} />
            {t('Unread only')}
          </label>
        </div>
      </Dialog>
      <ConfirmDialog
        open={action !== undefined}
        onOpenChange={(open) => {
          if (!open) setAction(undefined)
        }}
        title={action === 'add' ? t('Remind again') : t('Stop')}
        desc={
          action === 'add'
            ? [
                scope(unread),
                start ? date(dayjs(start).unix()) : t('Now'),
                interval(hours),
                hours && end ? date(dayjs(end).unix()) : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : t('Are you sure?')
        }
        handleConfirm={confirm}
        confirmText={t('Confirm')}
        isLoading={pending}
      />
    </>
  )
}
