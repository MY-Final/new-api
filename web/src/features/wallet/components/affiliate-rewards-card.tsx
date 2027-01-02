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
import { Clock, Link2, List, Share2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { TitledCard } from '@/components/ui/titled-card'
import { formatPercent, formatQuotaPrecise } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { UserWalletData } from '../types'

interface AffiliateRewardsCardProps {
  user: UserWalletData | null
  affiliateLink: string
  onTransfer: () => void
  /** Kept for compatibility with older consumers; the ledger moved to its own page. */
  onViewLedger?: () => void
  onViewInvitees: () => void
  complianceConfirmed?: boolean
  loading?: boolean
  /** Narrow sidebar placement (next to the shop): two stat columns per row. */
  compact?: boolean
}

export function AffiliateRewardsCard({
  user,
  affiliateLink,
  onTransfer,
  onViewInvitees,
  complianceConfirmed = true,
  loading,
  compact = false,
}: AffiliateRewardsCardProps) {
  const { t } = useTranslation()
  if (loading) {
    return (
      <Card data-card-hover='false' className='min-w-0 rounded-lg py-0'>
        <CardContent className='space-y-4 p-3 sm:p-5'>
          <div className='flex items-start justify-between gap-3 border-b pb-4'>
            <div className='flex items-center gap-3'>
              <Skeleton className='size-10 shrink-0 rounded-lg' />
              <div className='space-y-1.5'>
                <Skeleton className='h-5 w-32' />
                <Skeleton className='h-4 w-72 max-w-full' />
              </div>
            </div>
            <Skeleton className='h-8 w-24 rounded-md' />
          </div>
          <div className='flex flex-wrap gap-2'>
            <Skeleton className='h-6 w-28 rounded-md' />
            <Skeleton className='h-6 w-28 rounded-md' />
          </div>
          <div
            className={cn(
              'grid grid-cols-2 gap-3',
              !compact && 'sm:grid-cols-4'
            )}
          >
            {['one', 'two', 'three', 'four'].map((key) => (
              <Skeleton key={key} className='h-16 rounded-lg' />
            ))}
          </div>
          <Skeleton className='h-9 w-full rounded-lg' />
        </CardContent>
      </Card>
    )
  }

  const hasRewards = (user?.aff_quota ?? 0) > 0
  const frozenQuota = user?.aff_frozen_quota ?? 0
  const minRechargeQuota = user?.affiliate_signup_min_recharge_quota ?? 0
  const freezeHours = user?.affiliate_signup_freeze_hours ?? 0
  const showFrozen = frozenQuota > 0 || minRechargeQuota > 0 || freezeHours > 0
  const statItems: Array<{
    key: string
    label: string
    value: string
    valueClassName?: string
    tileClassName?: string
    icon?: typeof Clock
  }> = [
    {
      key: 'transferable',
      label: t('Transferable'),
      value: formatQuotaPrecise(user?.aff_quota ?? 0),
      tileClassName: hasRewards
        ? 'border-emerald-500/30 bg-emerald-500/[0.04]'
        : undefined,
      valueClassName: hasRewards
        ? 'text-emerald-600 dark:text-emerald-400'
        : undefined,
    },
    ...(showFrozen
      ? [
          {
            key: 'frozen',
            label: t('Frozen'),
            value: formatQuotaPrecise(frozenQuota),
            icon: Clock,
            tileClassName:
              frozenQuota > 0
                ? 'border-amber-500/35 bg-amber-500/[0.06]'
                : undefined,
            valueClassName:
              frozenQuota > 0
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-muted-foreground',
          },
        ]
      : []),
    {
      key: 'total',
      label: t('Total Earned'),
      value: formatQuotaPrecise(user?.aff_history_quota ?? 0),
    },
    {
      key: 'reversed',
      label: t('Reversed'),
      value: formatQuotaPrecise(user?.aff_reversed_quota ?? 0),
    },
    {
      key: 'invites',
      label: t('Invites'),
      value: String(user?.aff_count ?? 0),
    },
  ]

  const headerActions = (
    <div
      data-slot='affiliate-rewards-actions'
      className='flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end'
    >
      <Button
        variant='outline'
        onClick={onViewInvitees}
        className='h-8 w-full px-3 sm:w-auto'
        size='sm'
      >
        <List className='mr-1.5 size-3.5' />
        {t('Invite Details')}
      </Button>
      {hasRewards && (
        <Button
          onClick={onTransfer}
          disabled={!complianceConfirmed}
          className='h-8 w-full px-3 sm:w-auto'
          size='sm'
        >
          {t('Transfer to Balance')}
        </Button>
      )}
    </div>
  )

  return (
    <TitledCard
      title={t('Referral Program')}
      description={
        showFrozen
          ? t(
              'Signup rewards stay frozen until the unlock conditions are met, then become transferable to your balance.'
            )
          : t(
              'Earn rewards when users join through your referral link. Transfer accumulated rewards to your balance anytime.'
            )
      }
      icon={<Share2 className='size-4' />}
      iconTone='chart-3'
      action={headerActions}
      disableHoverEffect
      className='min-w-0 rounded-lg'
      contentClassName='space-y-4'
    >
      <div className='flex flex-wrap items-center gap-2'>
        <Badge
          variant='secondary'
          className='h-6 rounded-md px-2.5 text-xs font-normal'
        >
          {t('Top-up rebate')}:{' '}
          <span className='ml-1 font-medium tabular-nums'>
            {formatPercent((user?.affiliate_topup_rebate_rate ?? 0) / 100)}
          </span>
        </Badge>
        <Badge
          variant='secondary'
          className='h-6 rounded-md px-2.5 text-xs font-normal'
        >
          {t('Paid-code rebate')}:{' '}
          <span className='ml-1 font-medium tabular-nums'>
            {formatPercent((user?.affiliate_redemption_rebate_rate ?? 0) / 100)}
          </span>
        </Badge>
        {minRechargeQuota > 0 ? (
          <Badge
            variant='outline'
            className='h-6 rounded-md border-amber-500/35 bg-amber-500/[0.06] px-2.5 text-xs font-normal text-amber-700 dark:text-amber-300'
          >
            {t('Min recharge')}:{' '}
            <span className='ml-1 font-medium tabular-nums'>
              {formatQuotaPrecise(minRechargeQuota)}
            </span>
          </Badge>
        ) : null}
        {freezeHours > 0 ? (
          <Badge
            variant='outline'
            className='h-6 rounded-md border-amber-500/35 bg-amber-500/[0.06] px-2.5 text-xs font-normal text-amber-700 dark:text-amber-300'
          >
            <Clock className='mr-1 size-3' />
            {t('Freeze period')}:{' '}
            <span className='ml-1 font-medium tabular-nums'>
              {t('{{hours}}h', { hours: freezeHours })}
            </span>
          </Badge>
        ) : null}
      </div>

      <div
        data-slot='affiliate-rewards-stats'
        className={cn(
          'grid gap-3 text-left',
          compact
            ? 'grid-cols-2'
            : showFrozen
              ? 'grid-cols-2 sm:grid-cols-5'
              : 'grid-cols-2 sm:grid-cols-4'
        )}
      >
        {statItems.map(
          ({
            key,
            label,
            value,
            valueClassName,
            tileClassName,
            icon: TileIcon,
          }) => (
            <div
              key={key}
              className={cn(
                'bg-muted/25 min-w-0 rounded-lg border px-3.5 py-2.5',
                tileClassName
              )}
            >
              <div className='text-muted-foreground flex items-center gap-1 text-xs font-medium'>
                {TileIcon ? <TileIcon className='size-3 shrink-0' /> : null}
                <span className='truncate'>{label}</span>
              </div>
              <div
                className={cn(
                  'mt-1 truncate text-base font-semibold tracking-tight tabular-nums sm:text-lg',
                  valueClassName
                )}
              >
                {value}
              </div>
            </div>
          )
        )}
      </div>

      <div className='flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2'>
        <div className='relative min-w-0 flex-1'>
          <Link2 className='text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2' />
          <Input
            value={affiliateLink}
            readOnly
            aria-label={t('Referral link:')}
            className='bg-muted/20 h-9 min-w-0 px-8 text-center font-mono text-xs'
          />
        </div>
        <CopyButton
          value={affiliateLink}
          variant='outline'
          size='sm'
          className='bg-background h-9 w-full shrink-0 gap-1.5 px-3 sm:w-auto'
          iconClassName='size-3.5'
          tooltip={t('Copy referral link')}
          aria-label={t('Copy referral link')}
        >
          {t('Copy referral link')}
        </CopyButton>
      </div>

      {!complianceConfirmed ? (
        <p className='text-muted-foreground border-t pt-3 text-xs'>
          {t(
            'Referral reward transfer is disabled until the administrator confirms compliance terms.'
          )}
        </p>
      ) : null}
    </TitledCard>
  )
}
