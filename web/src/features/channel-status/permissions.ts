import { hasPermission } from '@/lib/admin-permissions'
import { ROLE } from '@/lib/roles'
import type { AuthUser } from '@/stores/auth-store'

export function canReadChannelHealth(
  user: AuthUser | null | undefined
): boolean {
  return (
    !!user && user.role >= ROLE.ADMIN && hasPermission(user, 'channel', 'read')
  )
}
