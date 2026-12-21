export const FREE_QUOTA_DAY_MS = 86_400_000
const resetOffset = 8 * 3_600_000

export function freeQuotaDayStart(timestamp: number): number {
  const day = Math.floor((timestamp + resetOffset) / FREE_QUOTA_DAY_MS)
  return day * FREE_QUOTA_DAY_MS - resetOffset
}
