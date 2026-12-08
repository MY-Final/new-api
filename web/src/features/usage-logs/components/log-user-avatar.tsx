import { useQuery } from '@tanstack/react-query'

import { UserAvatar } from '@/components/user-avatar'

import { getUserInfo } from '../api'

interface LogUserAvatarProps {
  userId: number
  name: string
  email?: string
  sensitiveVisible: boolean
  className?: string
}

export function LogUserAvatar(props: LogUserAvatarProps) {
  const hasProvidedEmail = props.email !== undefined
  const { data } = useQuery({
    queryKey: ['usage-logs', 'user-info', props.userId],
    queryFn: async () => {
      const result = await getUserInfo(props.userId)
      return result.success ? result.data : null
    },
    enabled: props.sensitiveVisible && props.userId > 0 && !hasProvidedEmail,
    staleTime: 5 * 60 * 1000,
    retry: false,
    meta: { errorToast: false },
  })

  if (!props.sensitiveVisible) {
    return (
      <span className='bg-muted text-muted-foreground flex size-6 shrink-0 items-center justify-center rounded-full text-[11px]'>
        •
      </span>
    )
  }

  return (
    <UserAvatar
      name={props.name}
      email={hasProvidedEmail ? props.email : data?.email}
      className={props.className}
    />
  )
}
