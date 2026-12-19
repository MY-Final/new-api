import { createFileRoute, redirect } from '@tanstack/react-router'

import { AdminChannelHealth } from '@/features/channel-status'
import { canReadChannelHealth } from '@/features/channel-status/permissions'
import { useAuthStore } from '@/stores/auth-store'

export const Route = createFileRoute('/_authenticated/channel-health/')({
  beforeLoad: () => {
    if (!canReadChannelHealth(useAuthStore.getState().auth.user)) {
      throw redirect({ to: '/403' })
    }
  },
  component: AdminChannelHealth,
})
