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
import type { DashboardChartPreferences, DashboardFilters } from './types'

export const USER_GRANULARITY_STORAGE_KEY = 'dashboard_users_time_granularity'
export const TIME_GRANULARITY_STORAGE_KEY = 'data_export_default_time'
export const DASHBOARD_CHART_PREFERENCES_STORAGE_KEY =
  'dashboard_models_chart_preferences'
export const DEFAULT_TIME_GRANULARITY = 'hour' as const
export const MAX_CHART_TREND_POINTS = 7
export const OVERVIEW_SERIES_COLORS = [
  'var(--color-blue-500)',
  'var(--color-emerald-500)',
  'var(--color-cyan-500)',
  'var(--color-amber-500)',
  'var(--color-violet-500)',
  'var(--color-rose-500)',
  'var(--color-indigo-400)',
  'var(--color-lime-500)',
  'var(--color-orange-600)',
  'var(--color-fuchsia-400)',
  'var(--color-teal-600)',
  'var(--color-slate-500)',
]
export const USAGE_METRICS = [
  'quota',
  'requests',
  'tokens',
  'cacheRead',
  'cacheWrite',
] as const

export const DEFAULT_DASHBOARD_CHART_PREFERENCES: DashboardChartPreferences = {
  consumptionDistributionChart: 'area',
  modelRankingMetric: 'quota',
  defaultTimeRangeDays: 0,
  defaultTimeGranularity: DEFAULT_TIME_GRANULARITY,
}

// Fallback range for a given granularity. Hourly analytics defaults to the
// current calendar day so the dashboard opens on today's consumption.
export const TIME_RANGE_BY_GRANULARITY = {
  hour: 0,
  day: 7,
  week: 29,
} as const

export const TIME_GRANULARITY_OPTIONS = [
  { label: 'Hour', value: 'hour' },
  { label: 'Day', value: 'day' },
  { label: 'Weekly', value: 'week' },
] as const

export const TIME_RANGE_PRESETS = [
  { label: 'Today', days: 0 },
  { label: '1 Day', days: 1 },
  { label: '7 Days', days: 7 },
  { label: '14 Days', days: 14 },
  { label: '29 Days', days: 29 },
  { label: '30 Days', days: 30 },
] as const

export const CONSUMPTION_DISTRIBUTION_CHART_OPTIONS = [
  { value: 'bar', labelKey: 'Bar Chart' },
  { value: 'area', labelKey: 'Area Chart' },
] as const

export const MODEL_RANKING_OPTIONS = [
  { value: 'quota', labelKey: 'Cost' },
  { value: 'count', labelKey: 'Requests' },
  { value: 'tokens', labelKey: 'Tokens' },
] as const

export const EMPTY_DASHBOARD_FILTERS: DashboardFilters = {
  start_timestamp: undefined,
  end_timestamp: undefined,
  time_granularity: 'hour',
  username: '',
}
