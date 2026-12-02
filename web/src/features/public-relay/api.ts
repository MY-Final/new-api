import { api } from '@/lib/api'

import type { PublicRelaySettings, PublicRelayStats } from './types'

interface ApiResponse<T> {
  success: boolean
  message: string
  data: T
}

export async function getPublicRelayConfig(): Promise<PublicRelaySettings> {
  const res = await api.get<ApiResponse<PublicRelaySettings>>(
    '/api/public_relay/config'
  )
  if (!res.data.success) {
    throw new Error(res.data.message || 'Failed to load public relay config')
  }
  return res.data.data
}

export async function updatePublicRelayConfig(
  payload: PublicRelaySettings
): Promise<PublicRelaySettings> {
  const res = await api.put<ApiResponse<PublicRelaySettings>>(
    '/api/public_relay/config',
    payload
  )
  if (!res.data.success) {
    throw new Error(res.data.message || 'Failed to save public relay config')
  }
  return res.data.data
}

export async function getPublicRelayStats(params?: {
  start_timestamp?: number
  end_timestamp?: number
}): Promise<PublicRelayStats> {
  const res = await api.get<ApiResponse<PublicRelayStats>>(
    '/api/public_relay/stats',
    { params }
  )
  if (!res.data.success) {
    throw new Error(res.data.message || 'Failed to load public relay stats')
  }
  return res.data.data
}

export async function getPublicGroups(): Promise<string[]> {
  const res = await api.get<ApiResponse<string[]>>('/api/group/')
  if (!res.data.success) {
    throw new Error(res.data.message || 'Failed to load groups')
  }
  return res.data.data ?? []
}

export async function getPublicGroupModels(groups: string[]): Promise<string[]> {
  const cleaned = groups.map((g) => g.trim()).filter(Boolean)
  if (cleaned.length === 0) {
    return []
  }
  const res = await api.get<ApiResponse<string[]>>(
    '/api/public_relay/group_models',
    { params: { groups: cleaned.join(',') } }
  )
  if (!res.data.success) {
    throw new Error(res.data.message || 'Failed to load group models')
  }
  return res.data.data ?? []
}
