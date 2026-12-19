import type { GroupHealth } from '../types'

// Groups without logs sort after measured groups, including those with 0% success.
export function groupSuccessRate(health?: GroupHealth): number {
  const samples = health?.samples
  if (!samples?.length) return -1
  return (samples.filter((sample) => sample.ok).length * 100) / samples.length
}

// Align to the newest result, so a partial block always sits on the left.
export const historySlots = Array.from({ length: 20 }, (_, i) => (19 - i) * 5)

export function groupHistoryBlock(
  samples: GroupHealth['samples'],
  offset: number
) {
  const end = Math.max(0, samples.length - offset)
  return samples.slice(Math.max(0, end - 5), end)
}
