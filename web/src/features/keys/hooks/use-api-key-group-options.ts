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
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { fetchSelfSubscription } from '@/features/subscriptions/api'
import type { SelfSubscriptionData } from '@/features/subscriptions/types'
import { getUserGroups } from '@/lib/api'
import {
  requireServerSuccess,
  translateServerText,
} from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import type { ApiKeyGroupOption } from '../components/api-key-group-combobox'

const EMPTY_GROUP_OPTIONS: ApiKeyGroupOption[] = []
const EMPTY_SUBSCRIPTION_RATIOS: Record<string, number> = {}

function selectSubscriptionRatios(data: SelfSubscriptionData) {
  if (
    data.billing_preference === 'wallet_only' ||
    data.billing_preference === 'wallet_first'
  ) {
    return EMPTY_SUBSCRIPTION_RATIOS
  }
  const now = Date.now() / 1000
  const ratios: Record<string, number> = {}
  const candidates = (data.subscriptions || [])
    .map((record) => record.subscription)
    .sort(
      (first, second) =>
        first.end_time - second.end_time || first.id - second.id
    )
  for (const plan of candidates) {
    if (
      plan.status !== 'active' ||
      plan.start_time > now ||
      plan.end_time <= now
    ) {
      continue
    }
    if (plan.quota_windows?.length) {
      if (plan.quota_windows.some((window) => window.remaining <= 0)) continue
    } else if (
      plan.amount_total > 0 &&
      (plan.amount_used_with_reserved ?? plan.amount_used) >= plan.amount_total
    ) {
      continue
    }
    for (const group of plan.route_groups || []) {
      ratios[group] ??= Number(plan.route_group_ratios?.[group] || 0)
    }
  }
  return ratios
}

export function useApiKeyGroupOptions(enabled?: boolean): {
  options: ApiKeyGroupOption[]
  isFetched: boolean
  isFetching: boolean
} {
  const { t } = useTranslation()
  const userId = useAuthStore((state) => state.auth.user?.id)
  const groupsQuery = useQuery({
    queryKey: ['user-groups', userId],
    queryFn: async () => requireServerSuccess(await getUserGroups()),
    ...(enabled === undefined ? {} : { enabled }),
    staleTime: 0,
  })
  const subscriptionRatiosQuery = useQuery({
    queryKey: ['header-subscriptions', userId],
    queryFn: fetchSelfSubscription,
    select: selectSubscriptionRatios,
    meta: { errorToast: false },
    ...(enabled === undefined ? {} : { enabled }),
    staleTime: 30_000,
    retry: false,
  })

  const subscriptionRatios =
    subscriptionRatiosQuery.data ?? EMPTY_SUBSCRIPTION_RATIOS
  const options = useMemo(() => {
    const groups = groupsQuery.data?.data
    if (!groups) return EMPTY_GROUP_OPTIONS

    return Object.entries(groups).map(([group, info]) => ({
      value: group,
      label: group,
      desc: info.desc ? translateServerText(t, info.desc) : group,
      ratio: info.ratio,
      originalRatio: info.original_ratio,
    }))
  }, [groupsQuery.data, t])
  const optionsWithSubscriptionRatios = useMemo(
    () =>
      options.map((option) => {
        if (typeof option.ratio !== 'number') return option
        const subscriptionRatio = subscriptionRatios[option.value]
        if (subscriptionRatio == null) return option
        if (option.originalRatio != null) {
          return {
            ...option,
            ratio: subscriptionRatio || option.originalRatio,
            originalRatio: option.originalRatio,
          }
        }
        if (!subscriptionRatio || subscriptionRatio >= option.ratio) {
          return option
        }
        return {
          ...option,
          ratio: subscriptionRatio,
          originalRatio: option.ratio,
        }
      }),
    [options, subscriptionRatios]
  )

  return {
    options: optionsWithSubscriptionRatios,
    isFetched: groupsQuery.isFetched,
    isFetching: groupsQuery.isFetching,
  }
}
