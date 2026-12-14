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
import { useState } from 'react'
import { z } from 'zod'

import type { LogAnalysisTrendPoint } from '../types'

const percentage = z.number().min(0).max(100)
const alertSchema = z.object({
  sla: percentage,
  cpu: percentage,
  memory: percentage,
  ttft: z.number().positive(),
})
export type Rules = z.infer<typeof alertSchema>
export const defaultRules: Rules = { sla: 99, cpu: 80, memory: 85, ttft: 3000 }
const storageKey = 'monitoring:thresholds'

export function useAlertRules() {
  const [rules, setRules] = useState<Rules>(() => {
    try {
      return alertSchema.parse(
        JSON.parse(localStorage.getItem(storageKey) || 'null')
      )
    } catch {
      return defaultRules
    }
  })
  return {
    rules,
    save: (next: Rules) => {
      const parsed = alertSchema.parse(next)
      localStorage.setItem(storageKey, JSON.stringify(parsed))
      setRules(parsed)
    },
  }
}

export function rateSeries(
  points: LogAnalysisTrendPoint[],
  start: number,
  end: number,
  width: number
) {
  const buckets = new Map(points.map((point) => [point.ts, point]))
  const series = []
  if (width <= 0 || !Number.isFinite(width)) return []
  for (let ts = Math.floor(start / width) * width; ts <= end; ts += width) {
    const point = buckets.get(ts)
    const seconds = Math.min(ts + width, end + 1) - Math.max(ts, start)
    series.push({
      ts: Math.max(ts, start),
      qps: ((point?.consume ?? 0) + (point?.error ?? 0)) / seconds,
      tps: (point?.tokens ?? 0) / seconds,
      switches: point?.switch_samples
        ? (point.switches ?? 0) / point.switch_samples
        : null,
    })
  }
  return series
}
