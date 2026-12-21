import { useQuery } from '@tanstack/react-query'

import { getPricing } from '@/features/pricing/api'
import type { PricingData } from '@/features/pricing/types'
import { useStatus } from '@/hooks/use-status'
import { getUserModels } from '@/lib/api'
import { getModuleAccessFromStatus } from '@/lib/nav-modules'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { getAstrLinkModelGroups } from '../lib/astrlink'
import { connectModels, type ConnectClient } from '../lib/quick-connect'
import type { ApiKey } from '../types'

function modelProtocols(pricing: PricingData) {
  return new Map(
    (pricing.data ?? []).map((model) => [
      model.model_name,
      model.supported_endpoint_types ?? [],
    ])
  )
}

export function useKeyModels(key: ApiKey | undefined, client: ConnectClient) {
  const user = useAuthStore((state) => state.auth.user)
  const { status } = useStatus()
  const pricing = useQuery({
    queryKey: ['pricing', user?.id],
    queryFn: async () => requireServerSuccess(await getPricing()),
    select: modelProtocols,
    enabled:
      Boolean(user && key) &&
      getModuleAccessFromStatus(status, 'pricing').enabled,
    staleTime: 5 * 60_000,
    retry: false,
    meta: { errorToast: false },
  })
  const groups = getAstrLinkModelGroups({
    tokenGroup: key?.group,
    autoGroups: key?.auto_groups,
    userGroup: user?.group,
  })
  const models = useQuery({
    queryKey: ['connect-models', user?.id, groups],
    queryFn: async () => {
      const responses = await Promise.all(
        (groups ?? [undefined]).map((group) => getUserModels(group, 'connect'))
      )
      return responses.flatMap(
        (result) => requireServerSuccess(result).data ?? []
      )
    },
    select: (models) =>
      key && !pricing.isLoading
        ? connectModels(models, key, client, pricing.data)
        : [],
    enabled: Boolean(user && key),
    staleTime: 60_000,
    retry: false,
    meta: { errorToast: false },
  })
  return {
    data: models.data,
    isLoading: models.isLoading || pricing.isLoading,
    isSuccess: models.isSuccess && !pricing.isLoading,
    isError: models.isError,
    refetch: models.refetch,
  }
}
