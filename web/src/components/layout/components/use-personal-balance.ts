import { useQuery } from '@tanstack/react-query'

import { parseUserSettings } from '@/features/profile/lib'
import { getSelf } from '@/lib/api'
import { useAuthStore, type AuthUser } from '@/stores/auth-store'

export interface BalanceWarningOptions {
  quotaRemindEnabled: boolean
  quotaRemindThreshold: number
}

export function usePersonalBalance(
  props: BalanceWarningOptions,
  enabled = true
) {
  const currentUser = useAuthStore((state) => state.auth.user)
  const query = useQuery({
    queryKey: ['user', 'self', currentUser?.id],
    queryFn: async () => {
      const requestedUser = useAuthStore.getState().auth.user
      const response = await getSelf()
      if (!response.success || !response.data) {
        throw new Error(response.message || 'Failed to load user data')
      }
      const nextUser = response.data as AuthUser
      const auth = useAuthStore.getState().auth
      if (
        requestedUser &&
        auth.user === requestedUser &&
        requestedUser.id === nextUser.id
      ) {
        auth.setUser(nextUser)
      }
      return nextUser
    },
    enabled: enabled && Boolean(currentUser),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const quota = Number(currentUser?.quota)
  const settings = parseUserSettings(currentUser?.setting)
  const configuredThreshold = Number(settings.quota_warning_threshold)
  const threshold =
    Number.isFinite(configuredThreshold) && configuredThreshold > 0
      ? configuredThreshold
      : props.quotaRemindThreshold
  const low =
    props.quotaRemindEnabled &&
    settings.quota_warning_enabled !== false &&
    threshold > 0 &&
    quota <= threshold
  return { currentUser, quota, threshold, low, query }
}
