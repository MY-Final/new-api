import { Md5 } from 'ts-md5'

const MAX_AVATAR_CACHE_ENTRIES = 500
// Maps normalized email -> resolved image URL, or null when all candidates failed.
const resolvedAvatarCache = new Map<string, string | null>()

export function normalizeAvatarEmail(
  email: string | undefined
): string | undefined {
  const normalized = email?.trim().toLowerCase()
  return normalized || undefined
}

export function getCachedAvatarResolution(
  email: string | undefined
): { hit: true; url: string | undefined } | { hit: false } {
  const normalized = normalizeAvatarEmail(email)
  if (!normalized || !resolvedAvatarCache.has(normalized)) {
    return { hit: false }
  }
  return { hit: true, url: resolvedAvatarCache.get(normalized) ?? undefined }
}

export function setCachedAvatarResolution(
  email: string | undefined,
  value: string | null
) {
  const normalized = normalizeAvatarEmail(email)
  if (!normalized) return

  if (resolvedAvatarCache.has(normalized)) {
    resolvedAvatarCache.delete(normalized)
  } else if (resolvedAvatarCache.size >= MAX_AVATAR_CACHE_ENTRIES) {
    const oldestKey = resolvedAvatarCache.keys().next().value
    if (oldestKey !== undefined) {
      resolvedAvatarCache.delete(oldestKey)
    }
  }
  resolvedAvatarCache.set(normalized, value)
}

export function clearAvatarResolutionCache() {
  resolvedAvatarCache.clear()
}

export function getGravatarUrl(email: string | undefined): string | undefined {
  const normalizedEmail = normalizeAvatarEmail(email)
  if (!normalizedEmail) return undefined

  const hash = Md5.hashStr(normalizedEmail)
  return `https://gravatar.com/avatar/${hash}?s=96&d=404`
}

export function getEmailAvatarUrls(email: string | undefined): string[] {
  const gravatarUrl = getGravatarUrl(email)
  if (!gravatarUrl) return []

  const normalizedEmail = normalizeAvatarEmail(email) ?? ''
  const [localPart, domain] = normalizedEmail.split('@')
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    return [gravatarUrl]
  }
  if (domain === 'qq.com' && /^\d{5,12}$/.test(localPart)) {
    return [`https://q1.qlogo.cn/g?b=qq&nk=${localPart}&s=100`, gravatarUrl]
  }
  return [gravatarUrl]
}
