import { useState } from 'react'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { getUserAvatarFallback, getUserAvatarStyle } from '@/lib/avatar'
import {
  getCachedAvatarResolution,
  getEmailAvatarUrls,
  normalizeAvatarEmail,
  setCachedAvatarResolution,
} from '@/lib/gravatar'
import { cn } from '@/lib/utils'

interface UserAvatarProps {
  name: string
  email?: string
  alt?: string
  className?: string
  fallbackClassName?: string
  imageClassName?: string
}

export function UserAvatar(props: UserAvatarProps) {
  const normalizedEmail = normalizeAvatarEmail(props.email)
  return <EmailAvatar key={normalizedEmail ?? ''} {...props} />
}

function EmailAvatar(props: UserAvatarProps) {
  const normalizedEmail = normalizeAvatarEmail(props.email)
  const cached = getCachedAvatarResolution(normalizedEmail)
  const urls = cached.hit ? [] : getEmailAvatarUrls(normalizedEmail)

  const [urlIndex, setUrlIndex] = useState(0)
  const activeUrl = cached.hit ? cached.url : urls[urlIndex]

  return (
    <Avatar className={props.className}>
      {activeUrl && (
        <AvatarImage
          src={activeUrl}
          alt={props.alt || props.name}
          loading='lazy'
          decoding='async'
          className={props.imageClassName}
          onLoadingStatusChange={(status) => {
            if (!normalizedEmail) return
            if (status === 'loaded') {
              setCachedAvatarResolution(normalizedEmail, activeUrl)
              return
            }
            if (status !== 'error') return

            if (cached.hit) {
              setCachedAvatarResolution(normalizedEmail, null)
              setUrlIndex((index) => index + 1)
              return
            }

            const nextIndex = urlIndex + 1
            if (nextIndex < urls.length) {
              setUrlIndex(nextIndex)
            } else {
              setCachedAvatarResolution(normalizedEmail, null)
              setUrlIndex(nextIndex)
            }
          }}
        />
      )}
      <AvatarFallback
        className={cn('font-semibold text-white', props.fallbackClassName)}
        style={getUserAvatarStyle(props.name)}
      >
        {getUserAvatarFallback(props.name)}
      </AvatarFallback>
    </Avatar>
  )
}
