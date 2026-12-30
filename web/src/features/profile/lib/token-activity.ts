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
import {
  getMyUsage,
  type PersonalUsageRange,
} from '@/features/usage-statistics/api'
import {
  getUsageMonthRange,
  type UsageDateRange,
} from '@/features/usage-statistics/lib/usage-range'
import type { UserUsageAggregate } from '@/features/usage-statistics/types'
import dayjs from '@/lib/dayjs'
import { createServerError } from '@/lib/server-error-message'
import {
  dateToUnixTimestamp,
  getEndOfDay,
  getNormalizedDateRange,
} from '@/lib/time'

export const MAX_RANGE_DAYS = 31
export const SUMMARY_PERIODS = [
  'today',
  'yesterday',
  'week',
  'previousWeek',
  'month',
  'previousMonth',
  '7d',
  '14d',
  '30d',
  'all',
] as const
export type SummaryPeriod = (typeof SUMMARY_PERIODS)[number]
export type SummarySelection = SummaryPeriod | UsageDateRange

type ActivityRange = { start?: Date; end: Date }
export type ActivityTotals = Pick<
  UserUsageAggregate,
  'user_cost' | 'total_tokens' | 'request_count'
>

interface ActivityDataset {
  days: Map<string, ActivityTotals>
  models: Map<string, ActivityTotals>
  hours?: Record<number, ActivityTotals>
}

export function getActivityRange(
  selection: SummarySelection,
  today: Date
): ActivityRange {
  if (typeof selection !== 'string') return selection
  const end = getEndOfDay(today)
  if (selection === 'all') return { end }
  if (selection === 'month' || selection === 'previousMonth') {
    return getUsageMonthRange(
      selection === 'month' ? 'current' : 'previous',
      end
    )
  }
  if (selection === 'week' || selection === 'previousWeek') {
    const monday = dayjs(today)
      .startOf('day')
      .subtract((today.getDay() + 6) % 7, 'day')
    if (selection === 'week') return { start: monday.toDate(), end }
    return {
      start: monday.subtract(7, 'day').toDate(),
      end: monday.subtract(1, 'millisecond').toDate(),
    }
  }
  if (selection === 'yesterday') {
    return getNormalizedDateRange(0, dayjs(today).subtract(1, 'day').toDate())
  }
  const days = { today: 1, '7d': 7, '14d': 14, '30d': 30 }
  return getNormalizedDateRange(days[selection] - 1, today)
}

function activityRequests(range: ActivityRange): PersonalUsageRange[] {
  const end = dateToUnixTimestamp(range.end)
  if (!range.start) return [{ all_time: true, end_timestamp: end }]
  const ranges: PersonalUsageRange[] = []
  let start = dateToUnixTimestamp(range.start)
  // A 31-day month with a fall-back transition can exceed the API's elapsed-time limit.
  while (end - start > MAX_RANGE_DAYS * 86400) {
    const boundary = dayjs(start * 1000)
      .startOf('day')
      .add(MAX_RANGE_DAYS, 'day')
    const next =
      boundary.unix() - start > MAX_RANGE_DAYS * 86400
        ? boundary.subtract(1, 'day').unix()
        : boundary.unix()
    ranges.push({ start_timestamp: start, end_timestamp: next - 1 })
    start = next
  }
  ranges.push({ start_timestamp: start, end_timestamp: end })
  return ranges
}

function addTotals(
  totals: Map<string, ActivityTotals>,
  key: string,
  value: ActivityTotals
) {
  const previous = totals.get(key)
  totals.set(key, {
    total_tokens: (previous?.total_tokens ?? 0) + value.total_tokens,
    user_cost: (previous?.user_cost ?? 0) + value.user_cost,
    request_count: (previous?.request_count ?? 0) + value.request_count,
  })
}

export async function loadActivity(
  range: ActivityRange,
  timezone: string,
  signal: AbortSignal
): Promise<ActivityDataset> {
  const ranges = activityRequests(range)
  const data: ActivityDataset = { days: new Map(), models: new Map() }
  for (let index = 0; index < ranges.length; index += 3) {
    if (signal.aborted) throw signal.reason ?? new Error('Cancelled')
    const results = await Promise.all(
      ranges
        .slice(index, index + 3)
        .map((params) => getMyUsage({ ...params, timezone }))
    )
    for (const result of results) {
      if (!result.success || !result.data) throw createServerError(result)
      if (!Array.isArray(result.data.daily)) {
        throw new Error('Invalid usage data')
      }
      for (const day of result.data.daily) data.days.set(day.day, day)
      for (const model of result.data.models ?? []) {
        addTotals(data.models, model.model_name, model)
      }
      if (ranges.length === 1) data.hours = result.data.hourly
    }
  }
  return data
}

const empty = { user_cost: 0, total_tokens: 0, request_count: 0 }

export function activityBreakdown(range: ActivityRange, data: ActivityDataset) {
  const rows: (ActivityTotals & { day: string })[] = []
  if (!range.start) {
    const months = new Map<string, ActivityTotals>()
    for (const [day, totals] of data.days) {
      addTotals(months, day.slice(0, 7), totals)
    }
    const first = months.keys().next().value
    if (!first) return rows
    for (
      let month = dayjs(first);
      month.isBefore(range.end);
      month = month.add(1, 'month')
    ) {
      const day = month.format('YYYY-MM')
      rows.push({ day, ...(months.get(day) ?? empty) })
    }
    return rows
  }
  if (
    dayjs(range.start).isSame(range.end, 'day') &&
    (data.hours || !data.days.size)
  ) {
    for (
      let hour = range.start.getHours();
      hour <= range.end.getHours();
      hour++
    ) {
      const day = `${String(hour).padStart(2, '0')}:00`
      rows.push({ day, ...(data.hours?.[hour] ?? empty) })
    }
    return rows
  }
  for (
    let date = dayjs(range.start).startOf('day');
    date.valueOf() <= range.end.getTime();
    date = date.add(1, 'day')
  ) {
    const day = date.format('YYYY-MM-DD')
    rows.push({ day, ...(data.days.get(day) ?? empty) })
  }
  return rows
}
