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

import { useGroupCategories } from '@/features/model-categories'
import { getPricing } from '@/features/pricing/api'
import type { PricingData } from '@/features/pricing/types'
import { fetchSelfSubscription } from '@/features/subscriptions/api'
import type { SelfSubscriptionData } from '@/features/subscriptions/types'
import { getUserGroups } from '@/lib/api'
import { resolveModelProvider } from '@/lib/model-provider'
import {
  requireServerSuccess,
  translateServerText,
} from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { getGroupHealth } from '../api'
import type { ApiKeyGroupOption } from '../components/api-key-group-combobox'

const EMPTY_GROUP_OPTIONS: ApiKeyGroupOption[] = []
const EMPTY_SUBSCRIPTION_RATIOS: Record<string, number> = {}

function selectGroupCatalog(pricing: PricingData) {
  const vendors = new Map(pricing.vendors?.map((vendor) => [vendor.id, vendor]))
  const catalog = new Map<
    string,
    { providers: Map<string, string>; models: string[] }
  >()
  for (const model of pricing.data ?? []) {
    const vendor = model.vendor_id ? vendors.get(model.vendor_id) : undefined
    const inferred = resolveModelProvider(model.model_name)
    const name = vendor?.name || inferred?.name
    for (const group of model.enable_groups ?? []) {
      let entry = catalog.get(group)
      if (!entry) {
        entry = { providers: new Map(), models: [] }
        catalog.set(group, entry)
      }
      entry.models.push(model.model_name.toLowerCase())
      if (name) {
        entry.providers.set(
          name,
          vendor?.icon || inferred?.icon || model.icon || ''
        )
      }
    }
  }
  return catalog
}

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
  // Keep optional telemetry independent of the form's initialization and group permissions.
  const enrich = Boolean(userId) && enabled !== false
  const { data: categories, isPending: loadingCategories } =
    useGroupCategories(enrich)
  const health = useQuery({
    queryKey: ['key-group-health', userId],
    queryFn: async () =>
      requireServerSuccess(await getGroupHealth()).data ?? {},
    enabled: enrich,
    staleTime: 30_000,
    refetchInterval: 30_000,
    retry: false,
    meta: { errorToast: false },
  })
  const catalog = useQuery({
    queryKey: ['pricing', userId],
    queryFn: async () => requireServerSuccess(await getPricing()),
    select: selectGroupCatalog,
    enabled: enrich,
    staleTime: 5 * 60_000,
    retry: false,
    meta: { errorToast: false },
  })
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

    const categoriesByGroup = new Map(Object.entries(categories?.groups ?? {}))
    return Object.entries(groups).map(([group, info]) => ({
      value: group,
      label: group,
      desc: info.desc ? translateServerText(t, info.desc) : undefined,
      ratio: info.ratio,
      originalRatio: info.original_ratio,
      catalog: catalog.data?.get(group),
      categories: loadingCategories
        ? []
        : categories?.categories.filter((category) =>
            categoriesByGroup.get(group)?.includes(category.id)
          ),
      health: health.isError ? undefined : health.data?.[group],
      healthLoaded: !health.isError && health.data !== undefined,
    }))
  }, [
    groupsQuery.data,
    t,
    catalog.data,
    categories,
    loadingCategories,
    health.data,
    health.isError,
  ])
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
