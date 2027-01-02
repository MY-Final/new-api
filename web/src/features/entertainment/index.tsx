import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CalendarDays,
  CheckCircle2,
  Egg,
  Gift,
  Lock,
  Sparkles,
  Trophy,
} from 'lucide-react'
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
      <div className='mx-auto w-full max-w-6xl space-y-5 px-3 py-4 sm:space-y-6 sm:px-4 sm:py-6'>
        <header className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
          <div className='flex items-center gap-3'>
            <IconBadge size='title' tone='warning'>
              <Egg />
            </IconBadge>
            <div>
              <h1 className='text-xl font-bold tracking-tight sm:text-2xl'>
                {t('Daily egg')}
              </h1>
              <p className='text-muted-foreground text-xs sm:text-sm'>
                {t('Open one egg each day for a chance to win quota.')}
              </p>
            </div>
          </div>
          {data?.day && (
            <Badge
              variant='outline'
              className='text-muted-foreground w-fit gap-1.5 px-2.5 py-1 font-mono text-xs font-normal tabular-nums'
            >
              <CalendarDays className='size-3.5' aria-hidden='true' />
              {t('Today')} · {data.day}
            </Badge>
          )}
        </header>

        {status.isLoading && (
          <div className='grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]'>
            <Skeleton className='h-96 w-full rounded-xl' />
            <Skeleton className='h-72 w-full rounded-xl' />
          </div>
        )}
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
          <div className='grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start'>
            <Card
              data-card-hover='false'
              className='relative overflow-hidden rounded-xl border-amber-500/20 bg-gradient-to-br from-amber-500/[0.07] via-card to-card py-0 shadow-xs'
            >
              <CardContent className='space-y-6 p-5 sm:p-6'>
                <div className='flex flex-col items-center text-center'>
                  <Badge
                    variant='secondary'
                    className={cn(
                      'gap-1.5 rounded-full border px-3 py-1 font-mono text-xs font-semibold tabular-nums',
                      data.free_draw_remaining > 0
                        ? 'border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                        : 'border-border bg-muted text-muted-foreground'
                    )}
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
                    <p className='text-muted-foreground mt-1.5 inline-flex items-center gap-1.5 text-xs sm:text-sm'>
                      <Lock className='size-3.5 text-amber-600 dark:text-amber-400' />
                      {t('Reach the daily minimum spend to open an egg.')}
                    </p>
                  )}
                </div>

                <div className='bg-background/90 space-y-2.5 rounded-xl border p-4 shadow-2xs'>
                  <div className='flex flex-wrap items-center justify-between gap-2 text-xs'>
                    <div className='flex items-center gap-2'>
                      <span className='text-muted-foreground font-medium'>
                        {t('Spending source')}: {spendingSourceLabel}
                      </span>
                      {data.eligible && (
                        <CheckCircle2
                          aria-hidden='true'
                          className='size-3.5 text-emerald-600 dark:text-emerald-400'
                        />
                      )}
                    </div>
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
                    className={cn(
                      'gap-0 [&_[data-slot=progress-track]]:h-2',
                      data.eligible
                        ? '[&_[data-slot=progress-indicator]]:bg-emerald-500'
                        : '[&_[data-slot=progress-indicator]]:bg-amber-500'
                    )}
                    aria-hidden='true'
                  />
                </div>

                <div
                  role='group'
                  aria-label={t('Choose an egg')}
                  className={cn(
                    'grid gap-3.5 sm:gap-4',
                    data.egg_count <= 3
                      ? 'grid-cols-1 sm:grid-cols-3'
                      : 'grid-cols-2 sm:grid-cols-3'
                  )}
                >
                  {Array.from(
                    { length: data.egg_count },
                    (_, index) => index + 1
                  ).map((egg) => {
                    const isPicked = result?.egg === egg
                    const canPick =
                      !draw.isPending && data.eligible && !Boolean(result)
                    return (
                      <Button
                        key={egg}
                        variant='outline'
                        aria-label={t('Egg {{number}}', { number: egg })}
                        disabled={!canPick}
                        onClick={() => draw.mutate(egg)}
                        className={cn(
                          'group relative h-36 min-w-0 flex-col gap-3 rounded-2xl border bg-background/90 transition-all duration-200 sm:h-44',
                          canPick &&
                            'cursor-pointer border-amber-500/30 hover:-translate-y-1 hover:border-amber-500/60 hover:bg-amber-50/40 hover:shadow-md dark:hover:bg-amber-500/[0.08]',
                          !canPick &&
                            !isPicked &&
                            'border-border/70 bg-background/60 opacity-75',
                          isPicked &&
                            'border-amber-500 bg-amber-500/10 opacity-100 ring-2 ring-amber-500/25'
                        )}
                      >
                        <span
                          className={cn(
                            'flex size-16 items-center justify-center rounded-full shadow-xs ring-1 transition-transform duration-200',
                            canPick && 'group-hover:scale-105',
                            isPicked
                              ? 'bg-gradient-to-br from-amber-200 via-amber-100 to-orange-200 text-amber-700 ring-amber-400/50 dark:from-amber-500/30 dark:to-orange-500/20 dark:text-amber-300'
                              : canPick
                                ? 'bg-gradient-to-br from-amber-100 via-amber-50 to-orange-100 text-amber-600 ring-amber-400/35 dark:from-amber-500/20 dark:to-orange-500/15 dark:text-amber-300'
                                : 'bg-muted/70 text-muted-foreground ring-border/60'
                          )}
                        >
                          {isPicked ? (
                            <Sparkles aria-hidden='true' className='size-8' />
                          ) : (
                            <Egg aria-hidden='true' className='size-8' />
                          )}
                        </span>
                        <span
                          className={cn(
                            'rounded-full px-3 py-0.5 font-mono text-xs font-semibold tabular-nums',
                            isPicked
                              ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                              : canPick
                                ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                : 'bg-muted text-muted-foreground'
                          )}
                        >
                          #{formatNumber(egg, locale)}
                        </span>
                      </Button>
                    )
                  })}
                </div>

                <div
                  className={
                    result || draw.isPending
                      ? 'mt-6 text-center'
                      : 'text-center'
                  }
                  aria-live='polite'
                >
                  {result && (
                    <motion.div
                      initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: reducedMotion ? 0 : 0.3 }}
                      className={cn(
                        'mx-auto max-w-md rounded-xl border p-4 shadow-xs',
                        result.quota > 0
                          ? 'border-emerald-500/30 bg-emerald-500/[0.06]'
                          : 'bg-background/90'
                      )}
                    >
                      {result.quota > 0 && (
                        <div className='mx-auto mb-2 flex size-9 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'>
                          <Trophy className='size-4' aria-hidden='true' />
                        </div>
                      )}
                      <p className='text-lg font-bold'>
                        {result.quota > 0
                          ? result.prize_name
                          : t('No prize this time')}
                      </p>
                      {result.quota > 0 && (
                        <p className='mt-1 font-mono text-lg font-bold text-emerald-600 tabular-nums dark:text-emerald-400'>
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
              <div className='flex items-center justify-between gap-2.5 border-b px-4 py-3.5 sm:px-5'>
                <div className='flex items-center gap-2.5'>
                  <IconBadge tone='warning' size='sm'>
                    <Gift />
                  </IconBadge>
                  <h2 className='text-sm font-semibold'>{t('Prize pool')}</h2>
                </div>
                <Badge
                  variant='secondary'
                  className='font-mono text-xs tabular-nums'
                >
                  {formatNumber(data.prizes.length, locale)}
                </Badge>
              </div>
              <CardContent className='space-y-3 p-4 sm:p-5'>
                <ul className='space-y-2.5'>
                  {data.prizes.map((prize) => (
                    <li
                      key={prize.id}
                      className='bg-muted/25 flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3 text-sm'
                    >
                      <div className='min-w-0 space-y-1'>
                        <p className='truncate font-medium'>{prize.name}</p>
                        <p className='font-mono text-xs font-semibold text-amber-700 tabular-nums dark:text-amber-300'>
                          {formatQuotaWithCurrency(prize.quota)}
                        </p>
                      </div>
                      <div className='shrink-0 space-y-1 text-right tabular-nums'>
                        <Badge
                          variant='secondary'
                          className='border-amber-500/20 bg-amber-500/10 font-mono text-xs text-amber-700 dark:text-amber-300'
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
