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
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Maximize, Minimize, RefreshCw, Settings } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { getChannels } from '@/features/channels/api'
import { ModelsFilter } from '@/features/dashboard/components/models/models-filter-dialog'
import { getSavedChartPreferences } from '@/features/dashboard/lib'
import type { DashboardFilters } from '@/features/dashboard/types'
import { AutoRefreshControl } from '@/features/usage-logs/components/auto-refresh-control'
import { getGroups } from '@/features/users/api'
import {
  DASHBOARD_AUTO_REFRESH_STORAGE_KEY,
  useAutoRefreshInterval,
} from '@/hooks'
import {
  ADMIN_PERMISSION_ACTIONS,
  ADMIN_PERMISSION_RESOURCES,
  hasPermission,
} from '@/lib/admin-permissions'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { AlertRules } from './components/alert-rules'
import { useAlertRules } from './components/operations'
import { ReliabilityPanel } from './components/reliability-panel'

export function Monitoring() {
  const { t } = useTranslation()
  const user = useAuthStore((state) => state.auth.user)
  const client = useQueryClient()
  const loading = useIsFetching({ queryKey: ['log-analysis'] }) > 0
  const [preferences] = useState(() => getSavedChartPreferences())
  const [filters, setFilters] = useState<DashboardFilters>({})
  const [hours, setHours] = useState(1)
  const [channel, setChannel] = useState('')
  const [group, setGroup] = useState('')
  const [expanded, setExpanded] = useState(false)
  const { rules, save } = useAlertRules()
  const { autoRefreshInterval, setAutoRefreshInterval } =
    useAutoRefreshInterval(DASHBOARD_AUTO_REFRESH_STORAGE_KEY)
  const groups = useQuery({
    queryKey: ['groups'],
    queryFn: async () => requireServerSuccess(await getGroups()),
  })
  const channels = useQuery({
    queryKey: ['channels', 'list', 'monitoring'],
    enabled: hasPermission(
      user,
      ADMIN_PERMISSION_RESOURCES.CHANNEL,
      ADMIN_PERMISSION_ACTIONS.READ
    ),
    staleTime: 60000,
    queryFn: async () => {
      const items: { id: number; name: string }[] = []
      for (let page = 1; ; page++) {
        const result = requireServerSuccess(
          await getChannels({ p: page, page_size: 100 })
        ).data
        if (!result?.items.length) break
        items.push(...result.items.map(({ id, name }) => ({ id, name })))
        if (items.length >= result.total) break
      }
      return items
    },
  })
  useEffect(() => {
    if (!expanded) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setExpanded(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [expanded])
  const reset = () => {
    setFilters({})
    setGroup('')
    setChannel('')
    setHours(1)
  }
  const now = new Date()
  const range = hours
    ? {
        ...filters,
        start_timestamp: new Date(now.getTime() - hours * 3600000),
        end_timestamp: now,
      }
    : filters
  return (
    <div
      className={
        expanded ? 'bg-background fixed inset-0 z-40 flex flex-col' : 'contents'
      }
    >
      <SectionPageLayout stackActionsOnMobile>
        <SectionPageLayout.Title>
          {t('Operations Monitoring')}
        </SectionPageLayout.Title>
        <SectionPageLayout.Actions>
          <div className='flex flex-wrap items-center gap-1.5'>
            {channels.data && (
              <NativeSelect
                aria-label={t('Channel')}
                value={channel}
                className='max-w-44'
                onChange={(event) => setChannel(event.target.value)}
              >
                <NativeSelectOption value=''>
                  {t('All channels')}
                </NativeSelectOption>
                {channels.data.map((item) => (
                  <NativeSelectOption key={item.id} value={item.id}>
                    #{item.id} {item.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
            <NativeSelect
              aria-label={t('Group')}
              value={group}
              className='max-w-40'
              onChange={(event) => setGroup(event.target.value)}
            >
              <NativeSelectOption value=''>
                {t('All Groups')}
              </NativeSelectOption>
              {groups.data?.data
                ?.filter((item) => item !== 'auto')
                .map((item) => (
                  <NativeSelectOption key={item} value={item}>
                    {item}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
            <NativeSelect
              aria-label={t('Time range')}
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
            >
              {!hours && (
                <NativeSelectOption value={0}>{t('Custom')}</NativeSelectOption>
              )}
              <NativeSelectOption value={1}>
                {t('Last hour')}
              </NativeSelectOption>
              <NativeSelectOption value={6}>
                {t('Last 6 hours')}
              </NativeSelectOption>
              <NativeSelectOption value={24}>
                {t('Last 24 hours')}
              </NativeSelectOption>
              <NativeSelectOption value={168}>
                {t('Last 7 days')}
              </NativeSelectOption>
            </NativeSelect>
            <ModelsFilter
              preferences={preferences}
              currentFilters={range}
              onFilterChange={(next) => {
                setFilters(next)
                setHours(0)
              }}
              onReset={reset}
              titleKey='Monitoring Filters'
              descriptionKey='Filter the monitoring view by time range and user.'
              showGranularity={false}
              maxRangeDays={366}
            />
            <Button
              variant='outline'
              size='icon'
              aria-label={t('Refresh')}
              disabled={loading}
              onClick={() =>
                void client.invalidateQueries({ queryKey: ['log-analysis'] })
              }
            >
              <RefreshCw className={loading ? 'animate-spin' : ''} />
            </Button>
            <AutoRefreshControl
              autoRefreshInterval={autoRefreshInterval}
              onAutoRefreshIntervalChange={setAutoRefreshInterval}
            />
            <AlertRules rules={rules} save={save} />
            {user?.role === ROLE.SUPER_ADMIN && (
              <Button
                variant='outline'
                size='icon'
                aria-label={t('Settings')}
                render={
                  <Link
                    to='/system-settings/operations/$section'
                    params={{ section: 'performance' }}
                  />
                }
              >
                <Settings />
              </Button>
            )}
            <Button
              variant='outline'
              size='icon'
              aria-label={expanded ? t('Exit fullscreen') : t('Fullscreen')}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <Minimize /> : <Maximize />}
            </Button>
          </div>
        </SectionPageLayout.Actions>
        <SectionPageLayout.Content>
          <ReliabilityPanel
            filters={filters}
            hours={hours}
            group={group}
            channel={Number(channel) || undefined}
            rules={rules}
            refetchInterval={autoRefreshInterval || false}
          />
        </SectionPageLayout.Content>
      </SectionPageLayout>
    </div>
  )
}
