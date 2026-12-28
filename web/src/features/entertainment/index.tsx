import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, Egg, Gift, Sparkles } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { Main } from '@/components/layout'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { IconBadge } from '@/components/ui/icon-badge'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import {
  formatCurrencyFromUSD,
  formatQuotaWithCurrency,
  getCurrencyDisplay,
} from '@/lib/currency'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useSystemConfigStore } from '@/stores/system-config-store'

type Prize = {
  id: string
  name: string
  quota: number
  quantity: number
  probability: number
}

type Draw = {
  day: string
  egg: number
  prize_name: string
  quota: number
}

type DailyEggStatus = {
  enabled: boolean
  day: string
  min_spend_cny: number
  spend_cny: number
  spend_source?: 'all' | 'wallet' | 'subscription'
  egg_count: number
  prizes: Prize[]
  eligible: boolean
  free_draw_limit: number
  free_draw_used: number
  free_draw_remaining: number
  draw: Draw | null
}

export function Entertainment() {
  const { t, i18n } = useTranslation()
  useSystemConfigStore((state) => state.config.currency)
  const { config } = getCurrencyDisplay()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const reducedMotion = useReducedMotion()
  const queryClient = useQueryClient()
  const status = useQuery({
    queryKey: ['daily-egg'],
    queryFn: async () => {
      const response = await api.get('/api/user/daily_egg')
      return requireServerSuccess(response.data).data as DailyEggStatus
    },
    refetchInterval: 60_000,
  })
  const draw = useMutation({
    mutationFn: async (egg: number) => {
      const response = await api.post('/api/user/daily_egg', { egg })
      return requireServerSuccess(response.data).data as Draw
    },
    onSuccess: (result) => {
      queryClient.setQueryData<DailyEggStatus>(['daily-egg'], (previous) =>
        previous
          ? {
              ...previous,
              day: result.day,
              draw: result,
              free_draw_used: previous.draw
                ? previous.free_draw_used
                : Math.min(
                    previous.free_draw_used + 1,
                    previous.free_draw_limit
                  ),
              free_draw_remaining: previous.draw
                ? previous.free_draw_remaining
                : Math.max(previous.free_draw_remaining - 1, 0),
            }
          : previous
      )
      void queryClient.invalidateQueries({ queryKey: ['daily-egg'] })
      void queryClient.invalidateQueries({ queryKey: ['user'] })
      void queryClient.invalidateQueries({ queryKey: ['self'] })
    },
    onError: (error) => {
      handleServerError(error, t('Unable to open an egg'))
      void queryClient.invalidateQueries({ queryKey: ['daily-egg'] })
    },
  })
  const data = status.data
  const result = data?.draw
  let spendingSourceLabel = t('Wallet and subscription')
  if (data?.spend_source === 'wallet') {
    spendingSourceLabel = t('Wallet')
  } else if (data?.spend_source === 'subscription') {
    spendingSourceLabel = t('Subscription')
  }

  const spendProgress =
    data && data.min_spend_cny > 0
      ? Math.min(100, (data.spend_cny / data.min_spend_cny) * 100)
      : 100

  return (
    <Main className='overflow-y-auto'>
      <div className='mx-auto w-full max-w-7xl space-y-5 px-3 py-4 sm:space-y-6 sm:px-4 sm:py-6'>
        <header className='flex flex-wrap items-end justify-between gap-3'>
          <div className='space-y-1'>
            <p className='text-primary text-xs font-semibold tracking-wider uppercase'>
              {t('Entertainment')}
            </p>
            <h1 className='text-lg font-bold tracking-tight sm:text-xl'>
              {t('Daily egg')}
            </h1>
            <p className='text-muted-foreground text-xs sm:text-sm'>
              {t('Open one egg each day for a chance to win quota.')}
            </p>
          </div>
          {data?.day && (
            <Badge
              variant='outline'
              className='text-muted-foreground gap-1.5 font-mono text-xs font-normal tabular-nums'
            >
              <CalendarDays className='size-3.5' aria-hidden='true' />
              {t('Today')} · {data.day}
            </Badge>
          )}
        </header>

        {status.isLoading && <Skeleton className='h-96 w-full rounded-xl' />}
        {status.isError && (
          <ErrorState
            title={t("Unable to load today's egg")}
            onRetry={() => void status.refetch()}
          />
        )}
        {data && !data.enabled && (
          <EmptyState icon={Egg} title={t('Daily egg is not enabled')} />
        )}
        {data?.enabled && (
          <div className='grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.42fr)] lg:items-start'>
            <Card
              data-card-hover='false'
              className='from-primary/10 via-card to-card overflow-hidden rounded-xl bg-gradient-to-br py-0 shadow-xs'
            >
              <CardContent className='space-y-6 p-5 sm:p-7'>
                <div className='flex flex-col items-center text-center'>
                  <Badge
                    variant='secondary'
                    className='border-primary/20 bg-primary/10 text-primary gap-1.5 font-mono text-xs font-semibold tabular-nums'
                  >
                    <Sparkles className='size-3' aria-hidden='true' />
                    {t('Free draws remaining today: {{remaining}}/{{limit}}', {
                      remaining: formatNumber(data.free_draw_remaining, locale),
                      limit: formatNumber(data.free_draw_limit, locale),
                    })}
                  </Badge>
                  <h2 className='mt-3 text-xl font-bold tracking-tight sm:text-2xl'>
                    {t('Choose an egg')}
                  </h2>
                  {!data.eligible && !result && (
                    <p className='text-muted-foreground mt-1.5 text-xs sm:text-sm'>
                      {t('Reach the daily minimum spend to open an egg.')}
                    </p>
                  )}
                </div>

                <div className='bg-background/80 mx-auto max-w-xl space-y-2.5 rounded-xl border p-3.5 sm:p-4'>
                  <div className='flex flex-wrap items-center justify-between gap-2 text-xs'>
                    <span className='text-muted-foreground font-medium'>
                      {t('Spending source')}: {spendingSourceLabel}
                    </span>
                    <span className='text-foreground font-mono font-medium tabular-nums'>
                      {t('Daily spending')}:{' '}
                      {formatCurrencyFromUSD(
                        data.spend_cny / config.usdExchangeRate,
                        {
                          digitsLarge: 6,
                          digitsSmall: 8,
                          abbreviate: false,
                          locale,
                        }
                      )}
                      {' / '}
                      {formatCurrencyFromUSD(
                        data.min_spend_cny / config.usdExchangeRate,
                        {
                          digitsLarge: 6,
                          digitsSmall: 8,
                          abbreviate: false,
                          locale,
                        }
                      )}
                    </span>
                  </div>
                  <Progress
                    value={spendProgress}
                    className='h-1.5 gap-0'
                    aria-hidden='true'
                  />
                </div>

                <div
                  role='group'
                  aria-label={t('Choose an egg')}
                  className='mx-auto grid max-w-xl grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4'
                >
                  {Array.from(
                    { length: data.egg_count },
                    (_, index) => index + 1
                  ).map((egg) => {
                    const isPicked = result?.egg === egg
                    return (
                      <Button
                        key={egg}
                        variant='outline'
                        aria-label={t('Egg {{number}}', { number: egg })}
                        disabled={
                          draw.isPending || !data.eligible || Boolean(result)
                        }
                        onClick={() => draw.mutate(egg)}
                        className={cn(
                          'border-primary/20 bg-background/85 hover:border-primary/50 hover:bg-background h-32 min-w-0 flex-col gap-3 rounded-2xl transition-all hover:-translate-y-0.5 hover:shadow-sm disabled:hover:translate-y-0 disabled:hover:shadow-none sm:h-40',
                          isPicked &&
                            'border-primary bg-primary/5 ring-primary/25 ring-2'
                        )}
                      >
                        <span
                          className={cn(
                            'flex size-14 items-center justify-center rounded-2xl transition-colors',
                            isPicked
                              ? 'bg-primary/15 text-primary'
                              : 'bg-primary/10 text-primary'
                          )}
                        >
                          {isPicked ? (
                            <Sparkles aria-hidden='true' className='size-8' />
                          ) : (
                            <Egg aria-hidden='true' className='size-8' />
                          )}
                        </span>
                        <span className='bg-muted text-muted-foreground rounded-full px-2.5 py-0.5 font-mono text-xs font-medium tabular-nums'>
                          {formatNumber(egg, locale)}
                        </span>
                      </Button>
                    )
                  })}
                </div>

                <div
                  className={
                    result || draw.isPending
                      ? 'mt-8 text-center'
                      : 'text-center'
                  }
                  aria-live='polite'
                >
                  {result && (
                    <motion.div
                      initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: reducedMotion ? 0 : 0.3 }}
                      className='bg-background/90 mx-auto max-w-md rounded-xl border p-4'
                    >
                      <p className='text-lg font-bold'>
                        {result.quota > 0
                          ? result.prize_name
                          : t('No prize this time')}
                      </p>
                      {result.quota > 0 && (
                        <p className='mt-1 font-mono text-base font-semibold text-emerald-600 tabular-nums dark:text-emerald-400'>
                          +{formatQuotaWithCurrency(result.quota)}
                        </p>
                      )}
                      <p className='text-muted-foreground mt-1.5 text-xs'>
                        {t('Come back tomorrow')}
                      </p>
                    </motion.div>
                  )}
                  {draw.isPending && (
                    <p className='text-muted-foreground text-sm'>
                      {t('Opening...')}
                    </p>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card
              data-card-hover='false'
              className='gap-0 overflow-hidden rounded-xl py-0 shadow-xs'
            >
              <div className='flex items-center gap-2.5 border-b px-4 py-3.5 sm:px-5'>
                <IconBadge tone='warning' size='sm'>
                  <Gift />
                </IconBadge>
                <h2 className='text-sm font-semibold'>{t('Prize pool')}</h2>
              </div>
              <CardContent className='space-y-4 p-4 sm:p-5'>
                <ul className='divide-y'>
                  {data.prizes.map((prize) => (
                    <li
                      key={prize.id}
                      className='flex items-center justify-between gap-3 py-3 text-sm first:pt-0 last:pb-0'
                    >
                      <div className='min-w-0 space-y-0.5'>
                        <p className='truncate font-medium'>{prize.name}</p>
                        <p className='text-primary font-mono text-xs font-semibold tabular-nums'>
                          {formatQuotaWithCurrency(prize.quota)}
                        </p>
                      </div>
                      <div className='shrink-0 space-y-1 text-right tabular-nums'>
                        <Badge
                          variant='secondary'
                          className='font-mono text-xs'
                        >
                          {formatNumber(prize.probability / 100, locale)}%
                        </Badge>
                        <p className='text-muted-foreground text-xs'>
                          {t('Daily quantity')}:{' '}
                          {formatNumber(prize.quantity, locale)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
                <p className='bg-muted/40 text-muted-foreground rounded-lg px-3 py-2.5 text-xs leading-5'>
                  {t(
                    'Quantities reset daily. Remaining probability and exhausted prizes result in no prize.'
                  )}
                </p>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </Main>
  )
}
