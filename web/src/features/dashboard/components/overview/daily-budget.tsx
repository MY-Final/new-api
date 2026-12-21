import { zodResolver } from '@hookform/resolvers/zod'
import { Link } from '@tanstack/react-router'
import { BellRing, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { useIsSidebarModuleVisible } from '@/hooks/use-sidebar-config'
import { getCurrencyLabel } from '@/lib/currency'
import {
  formatLogQuota,
  getEditableQuotaStep,
  parseQuotaFromDollars,
  quotaUnitsToEditableAmount,
} from '@/lib/format'
import { useSpendingBudgets } from '@/stores/spending-budget-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

export function DailyBudget(props: { userId: number; spent: number }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const showKeys = useIsSidebarModuleVisible('/keys')
  useSystemConfigStore((state) => state.config.currency)
  const budget = useSpendingBudgets((state) => state.daily[props.userId] ?? 0)
  const setBudget = useSpendingBudgets((state) => state.setBudget)
  const exceeded = budget > 0 && props.spent >= budget
  const schema = z.object({
    amount: z.string().refine((value) => {
      const quota = parseQuotaFromDollars(Number(value))
      return Number.isSafeInteger(quota) && quota > 0
    }, t('Enter a valid amount')),
  })
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { amount: '' },
  })

  return (
    <div className='space-y-2 border-t pt-2'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-1.5 text-xs tabular-nums'>
          <span className='text-muted-foreground'>
            {t('Net spending today')}
          </span>
          <span className='font-medium'>
            {formatLogQuota(props.spent)}
            {budget > 0 && ` / ${formatLogQuota(budget)}`}
          </span>
          {exceeded && (
            <span
              role='alert'
              className='text-destructive inline-flex items-center gap-1'
            >
              <BellRing className='size-3.5' />
              {t('Daily budget reached')}
            </span>
          )}
        </div>
        <Button
          variant='ghost'
          size='sm'
          onClick={() => {
            form.reset({
              amount: budget ? String(quotaUnitsToEditableAmount(budget)) : '',
            })
            setOpen(true)
          }}
        >
          <SlidersHorizontal aria-hidden='true' />
          {t('Daily budget')}
        </Button>
      </div>
      {budget > 0 && (
        <Progress
          value={Math.min(100, (100 * props.spent) / budget)}
          aria-label={t('Daily budget')}
          className={
            exceeded
              ? '[&_[data-slot=progress-indicator]]:bg-destructive'
              : undefined
          }
        />
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t('Daily budget')}
        contentClassName='sm:max-w-md'
        description={t(
          'This browser alerts you when today’s net spending reaches the budget. Requests continue.'
        )}
        footer={
          <>
            {budget > 0 && (
              <Button
                variant='outline'
                onClick={() => {
                  setBudget(props.userId, 0)
                  setOpen(false)
                }}
              >
                {t('Remove budget')}
              </Button>
            )}
            <Button type='submit' form='daily-budget-form'>
              {t('Save')}
            </Button>
          </>
        }
      >
        <Form {...form}>
          <form
            id='daily-budget-form'
            onSubmit={form.handleSubmit((values) => {
              setBudget(
                props.userId,
                parseQuotaFromDollars(Number(values.amount))
              )
              setOpen(false)
            })}
          >
            <FormField
              name='amount'
              control={form.control}
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {t('Daily budget')} ({getCurrencyLabel()})
                  </FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type='number'
                      min={getEditableQuotaStep()}
                      step={getEditableQuotaStep()}
                      required
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </form>
        </Form>
        {showKeys && (
          <Button
            className='mt-3 h-auto max-w-full whitespace-normal'
            variant='link'
            render={<Link to='/keys' />}
          >
            {t('Set rolling spending limits per API key')}
          </Button>
        )}
      </Dialog>
    </div>
  )
}
