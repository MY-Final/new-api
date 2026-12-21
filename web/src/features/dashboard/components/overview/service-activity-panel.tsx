import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { GroupHealthBar } from '@/features/keys/components/group-health'
import { useGroupHealth } from '@/features/keys/hooks/use-group-health'
import { useSidebarModuleVisibility } from '@/hooks/use-sidebar-config'
import { useStatus } from '@/hooks/use-status'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { RecentUsage } from '../models/recent-usage'
import { PanelWrapper } from '../ui/panel-wrapper'

export function ServiceActivityPanel() {
  const { t } = useTranslation()
  const visible = useSidebarModuleVisibility()
  const { status } = useStatus()
  const user = useAuthStore((state) => state.auth.user)
  const showHealth = visible('/keys')
  const showErrors =
    visible('/usage-logs') && status?.error_log_enabled !== false
  const health = useGroupHealth(showHealth)
  const groups = Object.entries(health.data ?? {}).filter(
    ([, group]) => group.samples?.length
  )
  if (!showHealth && !showErrors) return null
  return (
    <div className='grid min-w-0 gap-4 xl:grid-cols-2 [&>section:only-child]:col-span-full'>
      {showHealth && (
        <PanelWrapper
          title={t('Group health')}
          description={t(
            'Success rate and time to first token for available groups.'
          )}
          className='min-w-0'
          loading={health.isLoading}
          height='h-36'
          empty={!health.isError && !groups.length}
          emptyMessage={t('No request samples yet')}
        >
          {health.isError ? (
            <ErrorState
              title={t('Unavailable')}
              className='min-h-32'
              onRetry={() => void health.refetch()}
            />
          ) : (
            <ul className='max-h-72 divide-y overflow-y-auto'>
              {groups.map(([name, group]) => (
                <li
                  key={name}
                  className='space-y-1 py-2.5 first:pt-0 last:pb-0'
                >
                  <p className='text-sm font-medium break-all'>{name}</p>
                  <GroupHealthBar group={name} health={group} />
                </li>
              ))}
            </ul>
          )}
        </PanelWrapper>
      )}
      {showErrors && (
        <RecentUsage
          errorsOnly
          username={user && user.role >= ROLE.ADMIN ? user.username : undefined}
          refetchInterval={60_000}
        />
      )}
    </div>
  )
}
