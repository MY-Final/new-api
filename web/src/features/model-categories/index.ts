import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

export type ModelCategory = {
  id: string
  name: string
  icon: string
  color: string
  patterns: string[]
  models: string[]
  sort: number
  enabled: boolean
  visible: boolean
}

export type ModelCategoryConfig = {
  revision: string
  categories: ModelCategory[]
  overrides: Record<string, string[]>
}

export type GroupCategory = Pick<
  ModelCategory,
  'id' | 'name' | 'icon' | 'color' | 'sort'
>

type GroupCategories = {
  categories: GroupCategory[]
  groups: Record<string, string[]>
}

const adminPath = '/api/models/categories'

export function useModelCategoryConfig(enabled: boolean) {
  const userId = useAuthStore((state) => state.auth.user?.id)
  return useQuery({
    queryKey: ['model-categories', userId],
    queryFn: async (): Promise<ModelCategoryConfig> => {
      const response = await api.get(adminPath)
      return requireServerSuccess(response.data).data
    },
    enabled,
    staleTime: 30_000,
    retry: false,
  })
}

export function useSaveModelCategoryConfig() {
  const client = useQueryClient()
  return useMutation<void, Error, ModelCategoryConfig>({
    mutationFn: async (config) => {
      const response = await api.put(adminPath, config)
      requireServerSuccess(response.data)
    },
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['model-categories'] }),
        client.invalidateQueries({ queryKey: ['key-group-categories'] }),
      ])
    },
  })
}

export function useGroupCategories(enabled: boolean) {
  const userId = useAuthStore((state) => state.auth.user?.id)
  return useQuery({
    queryKey: ['key-group-categories', userId],
    queryFn: async (): Promise<GroupCategories> => {
      const response = await api.get('/api/token/group-categories')
      return requireServerSuccess(response.data).data
    },
    enabled,
    staleTime: 30_000,
    retry: false,
    meta: { errorToast: false },
  })
}

// Only '*' is special. Match literal segments in order without building
// a regular expression from administrator-supplied model names.
function matchesModelPattern(model: string, pattern: string): boolean {
  const parts = pattern.toLowerCase().split('*')
  if (parts.length === 1) return model === parts[0]
  const first = parts[0]
  const last = parts.at(-1) ?? ''
  if (!model.startsWith(first) || !model.endsWith(last)) return false
  let offset = first.length
  for (const part of parts.slice(1, -1)) {
    const next = model.indexOf(part, offset)
    if (next === -1) return false
    offset = next + part.length
  }
  return offset <= model.length - last.length
}

export function resolveChannelCategories(
  config: ModelCategoryConfig,
  channelId: number,
  models: string[]
): ModelCategory[] {
  const override = config.overrides[channelId]
  const exact = new Set(models.map((name) => name.trim()).filter(Boolean))
  const names = Array.from(exact, (name) => name.toLowerCase())
  return config.categories
    .filter((category) => {
      if (!category.enabled) return false
      if (override) return override.includes(category.id)
      if (category.models.some((model) => exact.has(model))) {
        return true
      }
      for (const name of names) {
        if (
          category.patterns.some((pattern) =>
            matchesModelPattern(name, pattern)
          )
        ) {
          return true
        }
      }
      return false
    })
    .sort((a, b) => a.sort - b.sort)
}
