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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Wallet } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { getSelf } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

import { SubscriptionPlansCard } from './components/subscription-plans-card'
import { useTopupInfo } from './hooks'

export function SubscriptionPlansPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { topupInfo } = useTopupInfo()

  const userQuotaQuery = useQuery({
    queryKey: ['self', 'quota'],
    queryFn: async () => {
      const res = requireServerSuccess(await getSelf())
      const data = res.data as
        | { quota?: number; paid_quota?: number; bonus_quota?: number }
        | undefined
      const quota = Number(data?.quota ?? 0)
      const paidQuota = Number(data?.paid_quota ?? 0)
      const bonusQuota = Number(data?.bonus_quota ?? 0)
      return {
        quota,
        // Legacy wallets recorded only a total quota; mirror the backend rule.
        paidQuota:
          paidQuota === 0 && bonusQuota === 0 && quota !== 0
            ? quota
            : paidQuota,
      }
    },
    staleTime: 30_000,
  })

  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>
        {t('Subscription Plans')}
      </SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        <Button
          variant='outline'
          size='sm'
          onClick={() => void navigate({ to: '/wallet' })}
        >
          <Wallet className='size-4' />
          {t('Wallet')}
        </Button>
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        <div className='mx-auto w-full max-w-6xl'>
          <SubscriptionPlansCard
            topupInfo={topupInfo}
            userQuota={userQuotaQuery.data?.quota}
            userPaidQuota={userQuotaQuery.data?.paidQuota}
            onPurchaseSuccess={async () => {
              await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['self', 'quota'] }),
                queryClient.invalidateQueries({ queryKey: ['user', 'self'] }),
                queryClient.invalidateQueries({
                  queryKey: ['header-subscriptions'],
                }),
              ])
            }}
          />
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
