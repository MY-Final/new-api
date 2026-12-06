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
import { api } from '@/lib/api'

import { API_ENDPOINTS } from './constants'
import type {
  GroupOption,
  ImageEditRequest,
  ImageGenerationRequest,
  ImageResponse,
  ModelOption,
} from './types'

export class CanvasRelayError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'CanvasRelayError'
    this.status = status
  }
}

function supportsResponseFormatRetry(error: unknown): boolean {
  if (
    !(error instanceof CanvasRelayError) ||
    ![400, 422].includes(error.status)
  ) {
    return false
  }
  return /response[_ ]?format|b64[_ ]?json/i.test(error.message)
}

async function relayFetch<T>(
  url: string,
  init: RequestInit,
  apiKey: string,
  signal?: AbortSignal
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    signal,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${apiKey}`,
    },
  })
  const json = (await response.json().catch(() => ({}))) as {
    error?: { message?: string }
    message?: string
  }
  if (!response.ok) {
    throw new CanvasRelayError(
      json.error?.message || json.message || `HTTP ${response.status}`,
      response.status
    )
  }
  return json as T
}

export async function generateImages(
  payload: ImageGenerationRequest,
  apiKey: string,
  signal?: AbortSignal
): Promise<ImageResponse> {
  try {
    return await relayFetch<ImageResponse>(
      API_ENDPOINTS.IMAGES_GENERATIONS,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, response_format: 'b64_json' }),
      },
      apiKey,
      signal
    )
  } catch (error) {
    if (!supportsResponseFormatRetry(error)) throw error
    const { response_format: _responseFormat, ...retryPayload } = payload
    return relayFetch<ImageResponse>(
      API_ENDPOINTS.IMAGES_GENERATIONS,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(retryPayload),
      },
      apiKey,
      signal
    )
  }
}

export async function editImage(
  payload: ImageEditRequest,
  apiKey: string,
  signal?: AbortSignal
): Promise<ImageResponse> {
  const form = new FormData()
  form.append('model', payload.model)
  form.append('prompt', payload.prompt)
  if (payload.size) form.append('size', payload.size)
  if (payload.n && payload.n > 1) form.append('n', String(payload.n))
  form.append('response_format', 'b64_json')
  for (const image of payload.images) {
    form.append('image', image, image.name)
  }
  try {
    return await relayFetch<ImageResponse>(
      API_ENDPOINTS.IMAGES_EDITS,
      { method: 'POST', body: form },
      apiKey,
      signal
    )
  } catch (error) {
    if (!supportsResponseFormatRetry(error)) throw error
    const retryForm = new FormData()
    retryForm.append('model', payload.model)
    retryForm.append('prompt', payload.prompt)
    if (payload.size) retryForm.append('size', payload.size)
    if (payload.n && payload.n > 1) retryForm.append('n', String(payload.n))
    for (const image of payload.images) {
      retryForm.append('image', image, image.name)
    }
    return relayFetch<ImageResponse>(
      API_ENDPOINTS.IMAGES_EDITS,
      { method: 'POST', body: retryForm },
      apiKey,
      signal
    )
  }
}

export async function getAvailableModels(
  apiKey: string,
  signal?: AbortSignal
): Promise<ModelOption[]> {
  const response = await relayFetch<{
    success?: boolean
    message?: string
    data?: Array<{
      id?: string
    }>
  }>(API_ENDPOINTS.MODELS, { cache: 'no-store' }, apiKey, signal)
  if (response.success === false) {
    throw new Error(response.message || 'Failed to load models')
  }
  return (response.data ?? []).flatMap((item) => {
    if (typeof item.id !== 'string' || item.id === '') return []
    return {
      name: item.id,
    }
  })
}

export async function getAvailableGroups(): Promise<GroupOption[]> {
  const res = await api.get('/api/user/self/groups')
  const data = res.data?.data
  if (!data || typeof data !== 'object') return []
  return Object.entries(data as Record<string, { desc?: string }>).map(
    ([name, info]) => ({ name, desc: info?.desc })
  )
}
