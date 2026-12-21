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

import { useStatus } from '@/hooks/use-status'
import { api } from '@/lib/api'
import { getModuleAccessFromStatus } from '@/lib/nav-modules'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'
import { useNotificationStore } from '@/stores/notification-store'

import { sortAnnouncements } from '../lib/announcements'
import type { AnnouncementItem, ApiInfoItem, FAQItem } from '../types'

/**
 * Get specific list from status data
 */
export function useStatusData<T = unknown>(
  enabledKey: string,
  dataKey: string
): { items: T[]; loading: boolean } {
  const { status, loading } = useStatus()
  const enabled = status ? status[enabledKey] !== false : false
  const items = (enabled ? status?.[dataKey] || [] : []) as T[]

  return { items, loading }
}

/**
 * Get API info list
 */
export function useApiInfo() {
  return useStatusData<ApiInfoItem>('api_info_enabled', 'api_info')
}

/**
 * Get announcements list
 */
export function useAnnouncements() {
  const { status, loading } = useStatus()
  const enabled = Boolean(status) && status?.announcements_enabled !== false
  const userId = useAuthStore((state) => state.auth.user?.id)
  const local = useNotificationStore()
  const client = useQueryClient()
  const queryKey = ['announcements', userId]
  const query = useQuery({
    queryKey,
    enabled: enabled && !!userId,
    staleTime: 30000,
    refetchInterval: 60000,
    queryFn: async () => {
      const res = await api.get<{ success: boolean; data: AnnouncementItem[] }>(
        '/api/user/self/announcements'
      )
      return requireServerSuccess(res.data).data
    },
  })
  const publicItems = (status?.announcements ?? []) as AnnouncementItem[]
  const visible = userId && Array.isArray(query.data) ? query.data : publicItems
  const items = sortAnnouncements(enabled ? visible : [])
  const readKeys =
    userId && Array.isArray(query.data)
      ? items.filter((item) => item.read_at).map((item) => item.read_key ?? '')
      : local.readAnnouncementKeys
  const markRead = (keys: string[]) => {
    if (!userId || !Array.isArray(query.data)) {
      local.markAnnouncementsRead(keys)
      return
    }
    const pending = keys.filter((key) => !readKeys.includes(key))
    if (!pending.length) return
    client.setQueryData<AnnouncementItem[]>(queryKey, (old) =>
      old?.map((item) =>
        pending.includes(item.read_key ?? '')
          ? { ...item, read_at: Date.now() / 1000 }
          : item
      )
    )
    void api
      .post('/api/user/self/announcements/read', { keys: pending })
      .then((res) => requireServerSuccess(res.data))
      .catch(() => client.invalidateQueries({ queryKey }))
  }
  return { items, loading: loading || query.isLoading, readKeys, markRead }
}

/**
 * Get FAQ list
 */
export function useFAQ() {
  return useStatusData<FAQItem>('faq_enabled', 'faq')
}

/**
 * Get dashboard content panel visibility
 */
export function useDashboardContentVisibility() {
  const { status } = useStatus()
  const hasStatus = Boolean(status)

  return {
    ready: hasStatus,
    apiInfo:
      Array.isArray(status?.api_info) &&
      status.api_info.length > 0 &&
      status.api_info_enabled !== false,
    announcements: hasStatus && status?.announcements_enabled !== false,
    faq:
      Array.isArray(status?.faq) &&
      status.faq.length > 0 &&
      status.faq_enabled !== false,
    uptimeKuma: hasStatus && status?.uptime_kuma_enabled !== false,
    quickConnect: status?.quick_connect_enabled === true,
    pricing: getModuleAccessFromStatus(status, 'pricing').enabled,
    quickActions: hasStatus && status?.quick_actions_enabled !== false,
    setupGuide: hasStatus && status?.setup_guide_enabled !== false,
    usageSummary: hasStatus && status?.usage_summary_enabled !== false,
    spendingOverview: status?.spending_overview_enabled === true,
    freeQuota: status?.free_quota_panel_enabled === true,
    serviceActivity: status?.service_activity_enabled === true,
  }
}
