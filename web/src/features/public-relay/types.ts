export interface PublicCredentialRule {
  name: string
  key: string
  group: string
  groups: string[]
  allowed_models: string[]
  max_prompt_tokens: number
  max_output_tokens: number
  ip_rate_limit_count: number
  ip_rate_limit_duration_min: number
  ip_max_concurrency: number
}

export interface PublicRelaySettings {
  enabled: boolean
  allow_empty_key: boolean
  bind_user_id: number
  group: string
  groups: string[]
  allowed_models: string[]
  max_prompt_tokens: number
  max_output_tokens: number
  ip_rate_limit_count: number
  ip_rate_limit_duration_min: number
  ip_max_concurrency: number
  rules: PublicCredentialRule[]
}

export interface PublicRelayStatsSummary {
  request_count: number
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  quota: number
}

export interface PublicRelayModelStat {
  model_name: string
  request_count: number
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

export interface PublicRelayTokenStat {
  token_name: string
  request_count: number
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

export interface PublicRelayStats {
  summary: PublicRelayStatsSummary
  by_model: PublicRelayModelStat[]
  by_token: PublicRelayTokenStat[]
}

export type StatsRangePreset = 'today' | '7d' | '30d' | 'all'
