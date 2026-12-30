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
import { describe, expect, it } from 'vitest'

import { activityBreakdown, getActivityRange } from '../token-activity'

const today = new Date(2027, 0, 3, 11, 30)
const end = new Date(2027, 0, 3, 23, 59, 59, 999)
const usage = { user_cost: 7, total_tokens: 52, request_count: 3 }
const empty = { user_cost: 0, total_tokens: 0, request_count: 0 }

describe('profile usage summary', () => {
  it.each([
    ['today', new Date(2027, 0, 3), end],
    ['yesterday', new Date(2027, 0, 2), new Date(2027, 0, 2, 23, 59, 59, 999)],
    ['week', new Date(2026, 11, 28), end],
    [
      'previousWeek',
      new Date(2026, 11, 21),
      new Date(2026, 11, 27, 23, 59, 59, 999),
    ],
    ['month', new Date(2027, 0, 1), end],
    [
      'previousMonth',
      new Date(2026, 11, 1),
      new Date(2026, 11, 31, 23, 59, 59, 999),
    ],
    ['7d', new Date(2026, 11, 28), end],
    ['14d', new Date(2026, 11, 21), end],
    ['30d', new Date(2026, 11, 5), end],
    ['all', undefined, end],
  ] as const)(
    'uses local calendar boundaries for %s across New Year',
    (selection, start, until) => {
      expect(getActivityRange(selection, today)).toEqual({ start, end: until })
    }
  )

  it('shows local hours for today including hours with no activity', () => {
    const range = getActivityRange('today', today)
    const rows = activityBreakdown(range, {
      days: new Map([['2027-01-03', usage]]),
      models: new Map(),
      hours: { 0: usage },
    })
    expect(rows).toHaveLength(24)
    expect(rows[0]).toEqual({ day: '00:00', ...usage })
    expect(rows[23]).toEqual({ day: '23:00', ...empty })
  })

  it('retains exact custom boundaries and includes only the selected clock hours', () => {
    const custom = {
      start: new Date(2026, 11, 24, 7, 30),
      end: new Date(2026, 11, 24, 8, 10),
    }
    const range = getActivityRange(custom, today)
    expect(range).toEqual(custom)
    expect(
      activityBreakdown(range, { days: new Map(), models: new Map() })
    ).toEqual([
      { day: '07:00', ...empty },
      { day: '08:00', ...empty },
    ])
  })

  it('fills gaps in this month without adding a day from the previous UTC month', () => {
    const rows = activityBreakdown(getActivityRange('month', today), {
      days: new Map([['2027-01-02', usage]]),
      models: new Map(),
    })
    expect(rows).toEqual([
      { day: '2027-01-01', ...empty },
      { day: '2027-01-02', ...usage },
      { day: '2027-01-03', ...empty },
    ])
  })

  it('combines usage by year and month and keeps inactive months in all-time results', () => {
    const days = new Map([
      ['2026-11-01', usage],
      ['2026-11-30', usage],
      ['2027-01-03', usage],
    ])
    expect(
      activityBreakdown(getActivityRange('all', today), {
        days,
        models: new Map(),
      })
    ).toEqual([
      { day: '2026-11', user_cost: 14, total_tokens: 104, request_count: 6 },
      { day: '2026-12', ...empty },
      { day: '2027-01', ...usage },
    ])
  })
})
