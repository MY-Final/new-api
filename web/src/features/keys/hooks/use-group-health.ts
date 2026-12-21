import { useQuery } from '@tanstack/react-query'

import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { getGroupHealth } from '../api'

export function useGroupHealth(enabled: boolean) {
  const userId = useAuthStore((state) => state.auth.user?.id)
  return useQuery({
    queryKey: ['key-group-health', userId],
    queryFn: async () =>
      requireServerSuccess(await getGroupHealth()).data ?? {},
    enabled: enabled && Boolean(userId),
    staleTime: 30_000,
    refetchInterval: 30_000,
    retry: false,
    meta: { errorToast: false },
  })
}
