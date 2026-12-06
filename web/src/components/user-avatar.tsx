import { useState } from 'react'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { getUserAvatarFallback, getUserAvatarStyle } from '@/lib/avatar'
import { getEmailAvatarUrls } from '@/lib/gravatar'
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
  return <EmailAvatar key={props.email} {...props} />
}

function EmailAvatar(props: UserAvatarProps) {
  const [urlIndex, setUrlIndex] = useState(0)
  const urls = getEmailAvatarUrls(props.email)

  return (
    <Avatar className={props.className}>
      <AvatarImage
        src={urls[urlIndex]}
        alt={props.alt || props.name}
        className={props.imageClassName}
        onLoadingStatusChange={(status) => {
          if (status === 'error' && urlIndex < urls.length) {
            setUrlIndex((index) => index + 1)
          }
        }}
      />
      <AvatarFallback
        className={cn('font-semibold text-white', props.fallbackClassName)}
        style={getUserAvatarStyle(props.name)}
      >
        {getUserAvatarFallback(props.name)}
      </AvatarFallback>
    </Avatar>
  )
}
