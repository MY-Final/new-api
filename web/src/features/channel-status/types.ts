export type Bucket = {
  at: number
  end_at?: number
  total: number
  failed: number
  ttft_ms?: number
}

export type Target = {
  group: string
  model: string
  ratio: number
  categories: Array<{
    id: string
    name: string
    icon: string
    color: string
    sort: number
  }>
  channel_id?: number
  channel_name?: string
  models?: string[]
  groups?: string[]
  last_probe?: { at: number; ok: boolean; model: string }
  probe_supported?: boolean
  probe_models?: string[]
  probe_enabled?: boolean
  group_check?: { at: number; ok: boolean; ttft_ms?: number }
  requests: Bucket[]
  probes: Bucket[]
  recent: Bucket
  last_request_at?: number
  window_ttft_ms?: number
  p50_ttft_ms?: number
  p95_ttft_ms?: number
  timing_samples?: number
  slow_samples?: number
  critical_samples?: number
  error_counts?: Record<string, number>
  ignored_counts?: Record<string, number>
  last_error?: string
}

export type Category = Target['categories'][number]
export type WindowHours = 1 | 24 | 168 | 'recent'
export type View = 'model' | 'group' | 'channel'
