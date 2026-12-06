import { Md5 } from 'ts-md5'

export function getGravatarUrl(email: string | undefined): string | undefined {
  const normalizedEmail = email?.trim().toLowerCase()
  if (!normalizedEmail) return undefined

  const hash = Md5.hashStr(normalizedEmail)
  return `https://gravatar.com/avatar/${hash}?s=96&d=404`
}

export function getEmailAvatarUrls(email: string | undefined): string[] {
  const gravatarUrl = getGravatarUrl(email)
  if (!gravatarUrl) return []

  const normalizedEmail = email?.trim().toLowerCase() ?? ''
  const [localPart, domain] = normalizedEmail.split('@')
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    return [gravatarUrl]
  }
  if (domain === 'qq.com' && /^\d{5,12}$/.test(localPart)) {
    return [gravatarUrl, `https://q1.qlogo.cn/g?b=qq&nk=${localPart}&s=100`]
  }
  return [gravatarUrl]
}
