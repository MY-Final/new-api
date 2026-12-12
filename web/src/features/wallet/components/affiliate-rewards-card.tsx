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
import { List, Share2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { IconBadge } from '@/components/ui/icon-badge'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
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
          <div className='flex items-start gap-3'>
            <Skeleton className='size-10 shrink-0 rounded-lg' />
            <div className='min-w-0 flex-1'>
              <div className='flex flex-wrap gap-2'>
                <Skeleton className='h-5 w-32' />
                <Skeleton className='h-5 w-28 rounded-md' />
                <Skeleton className='h-5 w-32 rounded-md' />
              </div>
              <Skeleton className='mt-2 h-4 w-full max-w-2xl' />
            </div>
          </div>
          <div
            className={cn(
              'grid grid-cols-2 gap-3 border-y py-3 sm:gap-4',
              !compact && 'sm:grid-cols-4'
            )}
          >
            {['one', 'two', 'three', 'four'].map((key) => (
              <Skeleton key={key} className='h-10 rounded-lg' />
            ))}
          </div>
          <div className='space-y-2'>
            <Skeleton className='h-9 w-full rounded-lg' />
            <div className='flex flex-wrap justify-end gap-2'>
              <Skeleton className='h-9 w-28 rounded-lg' />
              <Skeleton className='h-9 w-32 rounded-lg' />
            </div>
          </div>
        </CardContent>
      </Card>
    )
  }

  const hasRewards = (user?.aff_quota ?? 0) > 0

  return (
    <Card data-card-hover='false' className='min-w-0 rounded-lg py-0'>
      <CardContent className='space-y-4 p-3 sm:p-5'>
        <div className='flex items-start gap-3'>
          <IconBadge tone='chart-3'>
            <Share2 />
          </IconBadge>
          <div className='min-w-0 flex-1'>
            <div className='flex flex-wrap items-center gap-x-2 gap-y-1.5'>
              <h3 className='text-sm font-semibold'>{t('Referral Program')}</h3>
              <div className='flex flex-wrap gap-1.5'>
                <Badge variant='secondary' className='h-5 px-1.5 text-[10px]'>
                  {t('Top-up rebate')}:{' '}
                  {formatPercent(
                    (user?.affiliate_topup_rebate_rate ?? 0) / 100
                  )}
                </Badge>
                <Badge variant='outline' className='h-5 px-1.5 text-[10px]'>
                  {t('Paid-code rebate')}:{' '}
                  {formatPercent(
                    (user?.affiliate_redemption_rebate_rate ?? 0) / 100
                  )}
                </Badge>
              </div>
            </div>
            <p className='text-muted-foreground mt-1 text-xs'>
              {t(
                'Earn rewards when users join through your referral link. Transfer accumulated rewards to your balance anytime.'
              )}
            </p>
          </div>
        </div>

        <div
          data-slot='affiliate-rewards-stats'
          className={cn(
            'grid gap-x-4 gap-y-3 border-y py-3 text-left',
            compact
              ? 'grid-cols-2'
              : 'grid-cols-2 sm:grid-cols-4 sm:gap-4 sm:text-center'
          )}
        >
          {[
            [t('Transferable'), formatQuotaPrecise(user?.aff_quota ?? 0)],
            [
              t('Total Earned'),
              formatQuotaPrecise(user?.aff_history_quota ?? 0),
            ],
            [t('Reversed'), formatQuotaPrecise(user?.aff_reversed_quota ?? 0)],
            [t('Invites'), String(user?.aff_count ?? 0)],
          ].map(([label, value]) => (
            <div key={label}>
              <div className='text-muted-foreground truncate text-[10px] font-medium tracking-wider uppercase'>
                {label}
              </div>
              <div className='mt-0.5 truncate text-sm font-semibold tabular-nums'>
                {value}
              </div>
            </div>
          ))}
        </div>

        <div className='space-y-2'>
          <div className='flex min-w-0 gap-2'>
            <Input
              value={affiliateLink}
              readOnly
              className='border-muted bg-background/70 h-9 min-w-0 flex-1 text-center font-mono text-xs'
            />
            <CopyButton
              value={affiliateLink}
              variant='outline'
              className='bg-background size-9 shrink-0'
              iconClassName='size-4'
              tooltip={t('Copy referral link')}
              aria-label={t('Copy referral link')}
            />
          </div>
          <div
            data-slot='affiliate-rewards-actions'
            className='flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end'
          >
            <Button
              variant='outline'
              onClick={onViewInvitees}
              className='h-9 w-full px-3 sm:w-auto'
              size='sm'
            >
              <List className='mr-1.5 size-3.5' />
              {t('Invite Details')}
            </Button>
            {hasRewards && (
              <Button
                onClick={onTransfer}
                disabled={!complianceConfirmed}
                className='h-9 w-full px-3 sm:w-auto'
                size='sm'
              >
                {t('Transfer to Balance')}
              </Button>
            )}
          </div>
        </div>
        {!complianceConfirmed ? (
          <p className='text-muted-foreground border-t pt-3 text-xs'>
            {t(
              'Referral reward transfer is disabled until the administrator confirms compliance terms.'
            )}
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}
