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
export const API_ENDPOINTS = {
  MODELS: '/v1/models',
  IMAGES_GENERATIONS: '/v1/images/generations',
  IMAGES_EDITS: '/v1/images/edits',
} as const

export const DEFAULT_MODEL = ''
export const DEFAULT_GROUP = 'default'

export const IMAGE_SIZES = [
  '1024x1024',
  '512x512',
  '256x256',
  '1792x1024',
  '1024x1792',
] as const

export const ASPECT_RATIO_VALUES = [
  'auto',
  '1:1',
  '4:3',
  '3:2',
  '16:9',
  '21:9',
  '3:4',
  '2:3',
  '9:16',
] as const

export const RESOLUTIONS = [
  { value: '512P', longEdge: 512 },
  { value: '1024P', longEdge: 1024 },
  { value: '1536P', longEdge: 1536 },
  { value: '2048P', longEdge: 2048 },
  { value: '4K', longEdge: 4096 },
] as const

export const DEFAULT_ASPECT_RATIO = '1:1'
export const DEFAULT_RESOLUTION = '1024P'
export const DEFAULT_COUNT = 1
export const COUNT_MAX = 10
export const HISTORY_MAX_ENTRIES = 50
export const REFERENCE_IMAGE_MAX_BYTES = 10 * 1024 * 1024

export const STORAGE_KEYS = {
  API_KEY: 'canvas_api_key',
  KEY_INFO: 'canvas_key_info',
  GROUP: 'canvas_group',
  MODEL: 'canvas_model',
  PROMPT: 'canvas_prompt',
  RESTORE: 'canvas_restore',
  ASPECT_RATIO: 'canvas_aspect_ratio',
  RESOLUTION: 'canvas_resolution',
  COUNT: 'canvas_count',
  LAST_BATCH: 'canvas_last_batch',
} as const

const LOCAL_STORAGE_KEYS: readonly string[] = [
  STORAGE_KEYS.GROUP,
  STORAGE_KEYS.MODEL,
  STORAGE_KEYS.ASPECT_RATIO,
  STORAGE_KEYS.RESOLUTION,
  STORAGE_KEYS.COUNT,
  STORAGE_KEYS.LAST_BATCH,
]

export function getCanvasStorageKey(key: string, userId: number): string {
  return `${key}:${userId}`
}

export function clearCanvasSessionData(userId?: number): void {
  for (const key of Object.values(STORAGE_KEYS)) {
    try {
      sessionStorage.removeItem(key)
    } catch {
      // Authentication cleanup must not fail when session storage is blocked.
    }
    if (userId !== undefined) {
      try {
        sessionStorage.removeItem(getCanvasStorageKey(key, userId))
      } catch {
        // Continue clearing the remaining Canvas keys.
      }
    }
  }
  if (userId === undefined) return
  for (const key of LOCAL_STORAGE_KEYS) {
    try {
      localStorage.removeItem(getCanvasStorageKey(key, userId))
    } catch {
      // Continue clearing the remaining Canvas workspace keys.
    }
  }
}
