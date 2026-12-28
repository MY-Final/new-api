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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChartNoAxesCombined,
  Link2,
  UserRound,
  UserRoundPlus,
  UsersRound,
  WalletCards,
} from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { GroupBadge } from '@/components/group-badge'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge, type StatusVariant } from '@/components/status-badge'
import { TableId } from '@/components/table-id'
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { UserAvatar } from '@/components/user-avatar'
import { UserSubscriptionsDialog } from '@/features/subscriptions/components/dialogs/user-subscriptions-dialog'
import { SubscriptionCycleUsage } from '@/features/subscriptions/components/subscription-cycle-usage'
import { UsersMutateDrawer } from '@/features/users/components/users-mutate-drawer'
import { UsersProvider } from '@/features/users/components/users-provider'
import {
  formatCompactNumber,
  formatNumber,
  formatQuota,
  formatTimestampToDate,
} from '@/lib/format'
import { ROLE, getRoleLabelKey } from '@/lib/roles'
import {
  getServerErrorMessage,
  requireServerSuccess,
} from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { getUserInfo } from '../../api'
import { UserInfoSubscriptions } from './user-info-subscriptions'
import { UserPeriodUsage } from './user-period-usage'
import { UserReferralDetails } from './user-referral-details'

interface UserInfoDialogProps {
  userId: number | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

function InfoItem(props: { label: string; children: ReactNode }) {
  return (
    <div className='min-w-0 space-y-1'>
      <dt className='text-muted-foreground text-xs font-medium'>
        {props.label}
      </dt>
      <dd className='text-sm font-semibold break-words'>{props.children}</dd>
    </div>
  )
}

function InfoCard(props: {
  title: string
  icon: ReactNode
  children: ReactNode
}) {
  return (
    <Card size='sm'>
      <CardHeader className='border-b'>
        <CardTitle className='flex items-center gap-2'>
          {props.icon}
          {props.title}
        </CardTitle>
      </CardHeader>
      <CardContent>{props.children}</CardContent>
    </Card>
  )
}

export function UserInfoDialog({
  userId,
  open,
  onOpenChange,
}: UserInfoDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const userInfoQuery = useQuery({
    queryKey: ['usage-logs', 'user-info', userId],
    queryFn: async () => {
      if (!userId) return null
      return requireServerSuccess(await getUserInfo(userId)).data ?? null
    },
    enabled: open && userId != null && userId > 0,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })
  const isLoading = userInfoQuery.isFetching
  const userInfo =
    !isLoading && userInfoQuery.isSuccess && userInfoQuery.data?.id === userId
      ? userInfoQuery.data
      : null

  const [activeDrawer, setActiveDrawer] = useState<{
    kind: 'edit' | 'subscriptions'
    userId: number
  } | null>(null)
  const currentRow = useMemo(
    () =>
      userInfo
        ? {
            ...userInfo,
            group: userInfo.group ?? '',
            display_name: userInfo.display_name ?? '',
          }
        : undefined,
    [userInfo]
  )
  const role = useAuthStore((state) => state.auth.user?.role ?? ROLE.GUEST)
  const canEdit =
    userInfo &&
    role >= ROLE.ADMIN &&
    (role === ROLE.SUPER_ADMIN || role > userInfo.role)
  const preferences = {
    wallet_first: t('Wallet First'),
    wallet_only: t('Wallet Only'),
    subscription_first: t('Subscription First'),
    subscription_only: t('Subscription Only'),
  }
  const groups = Object.entries(userInfo?.usable_groups ?? {}).sort(
    ([left], [right]) => left.localeCompare(right)
  )
  const inviterId = userInfo?.inviter_id ?? 0
  let statusLabel = t('Enabled')
  let statusVariant: StatusVariant = 'success'
  if (userInfo?.status === 2) {
    statusLabel = t('Disabled')
    statusVariant = 'neutral'
  } else if (userInfo?.status === 3) {
    statusLabel = t('Deleted')
    statusVariant = 'danger'
  }
  const bindings = userInfo
    ? [
        { label: t('GitHub'), value: userInfo.github_id },
        { label: t('Discord'), value: userInfo.discord_id },
        { label: t('OIDC'), value: userInfo.oidc_id },
        { label: t('WeChat'), value: userInfo.wechat_id },
        { label: t('Telegram'), value: userInfo.telegram_id },
        { label: t('LinuxDO'), value: userInfo.linux_do_id },
      ].filter((binding) => Boolean(binding.value))
    : []

  const isEditing = Boolean(
    open &&
    activeDrawer?.kind === 'edit' &&
    activeDrawer.userId === userInfo?.id &&
    canEdit &&
    currentRow
  )
  const isManagingSubscriptions = Boolean(
    open &&
    activeDrawer?.kind === 'subscriptions' &&
    activeDrawer.userId === userInfo?.id &&
    userInfo
  )

  return (
    <>
      <Dialog
        open={open && !isEditing && !isManagingSubscriptions}
        onOpenChange={(next) => {
          if (!next) setActiveDrawer(null)
          onOpenChange(next)
        }}
        title={t('User Information')}
        description={t(
          'View detailed information about this user including balance, usage statistics, and invitation details.'
        )}
        contentHeight='min(72vh, 660px)'
        contentClassName='sm:max-w-[min(94vw,1152px)]'
        bodyClassName='space-y-4'
      >
        {isLoading && <LoadingState className='min-h-0 py-8' size='md' />}
        {!isLoading && userInfo && (
          <UserInfoSubscriptions
            key={userInfo.id}
            user={userInfo}
            onManage={() =>
              setActiveDrawer({ kind: 'subscriptions', userId: userInfo.id })
            }
          >
            {({ manage, summary, details }) => (
              <div className='space-y-4'>
                <div className='bg-muted/40 flex flex-col items-start gap-3 rounded-xl border p-4 lg:flex-row lg:items-center lg:justify-between'>
                  <div className='flex max-w-full min-w-0 items-center gap-3'>
                    <UserAvatar
                      name={userInfo.display_name || userInfo.username}
                      email={userInfo.email}
                      className='size-12 shrink-0'
                    />
                    <div className='min-w-0'>
                      <div className='flex flex-wrap items-center gap-x-3 gap-y-1'>
                        <div className='truncate text-lg font-semibold'>
                          {userInfo.display_name || userInfo.username}
                        </div>
                        <div className='flex min-w-0 items-center gap-1.5 text-sm'>
                          <span className='text-muted-foreground shrink-0'>
                            {t('User Group')}
                          </span>
                          <GroupBadge group={userInfo.group || '-'} wrap />
                        </div>
                      </div>
                      <div className='text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 text-sm'>
                        <span className='break-all'>@{userInfo.username}</span>
                        <span className='inline-flex items-center gap-1'>
                          {t('User ID')} <TableId value={userInfo.id} />
                          <CopyButton
                            className='size-5'
                            value={String(userInfo.id)}
                          />
                        </span>
                        {userInfo.email && (
                          <span className='inline-flex min-w-0 items-center gap-1'>
                            <span className='break-all'>{userInfo.email}</span>
                            <CopyButton
                              className='size-5'
                              value={userInfo.email}
                            />
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className='flex max-w-full flex-wrap items-center gap-2'>
                    <StatusBadge
                      label={statusLabel}
                      variant={statusVariant}
                      copyable={false}
                    />
                    <StatusBadge
                      label={t(getRoleLabelKey(userInfo.role))}
                      variant='info'
                      copyable={false}
                    />
                    <div className='flex flex-wrap items-center gap-2'>
                      {canEdit && (
                        <Button
                          size='sm'
                          variant='outline'
                          onClick={() =>
                            setActiveDrawer({
                              kind: 'edit',
                              userId: userInfo.id,
                            })
                          }
                        >
                          {t('Edit User')}
                        </Button>
                      )}
                      {manage}
                    </div>
                  </div>
                </div>

                <dl className='grid grid-cols-2 gap-3 lg:grid-cols-4'>
                  {[
                    { label: t('Balance'), value: formatQuota(userInfo.quota) },
                    {
                      label: t('Total Cost'),
                      value: formatQuota(userInfo.used_quota),
                    },
                    {
                      label: t('Total Requests'),
                      value: formatNumber(userInfo.request_count),
                    },
                    { label: t('Current Subscriptions'), value: summary },
                  ].map((metric) => (
                    <Card
                      key={metric.label}
                      size='sm'
                      className='min-w-0 gap-1 px-3 sm:px-4'
                    >
                      <dt className='text-muted-foreground text-xs'>
                        {metric.label}
                      </dt>
                      <dd className='text-base font-semibold [overflow-wrap:anywhere] tabular-nums sm:text-lg'>
                        {metric.value}
                      </dd>
                    </Card>
                  ))}
                </dl>
                <Tabs defaultValue='basic' className='gap-4'>
                  <div className='overflow-x-auto border-b pb-1'>
                    <TabsList
                      variant='line'
                      className='max-w-full flex-wrap gap-y-2 group-data-horizontal/tabs:h-auto'
                    >
                      {[
                        ['basic', t('Basic Information')],
                        ['subscriptions', t('Subscriptions')],
                        ['usage', t('Usage Statistics')],
                        ['invites', t('Referral Program')],
                        ['bindings', t('Account Bindings')],
                      ].map(([value, label]) => (
                        <TabsTrigger
                          key={value}
                          value={value}
                          className='h-7 flex-none px-1.5 text-xs sm:px-3 sm:text-sm'
                        >
                          {label}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </div>
                  <TabsContent value='basic' className='space-y-4'>
                    <div className='grid gap-4 lg:grid-cols-2'>
                      <InfoCard
                        title={t('Account')}
                        icon={<UserRound className='size-4' />}
                      >
                        <dl className='grid grid-cols-2 gap-4'>
                          {' '}
                          <InfoItem label={t('Created At')}>
                            {formatTimestampToDate(userInfo.created_at)}
                          </InfoItem>
                          <InfoItem label={t('Last Login')}>
                            {formatTimestampToDate(userInfo.last_login_at)}
                          </InfoItem>
                          <InfoItem label={t('Wallet Usage')}>
                            {userInfo.wallet_used_quota == null
                              ? '-'
                              : formatQuota(userInfo.wallet_used_quota)}
                          </InfoItem>
                          <InfoItem label={t('Subscription Usage')}>
                            {userInfo.subscription_used_quota == null
                              ? '-'
                              : formatQuota(userInfo.subscription_used_quota)}
                          </InfoItem>
                        </dl>
                      </InfoCard>
                      <InfoCard
                        title={t('Wallet')}
                        icon={<WalletCards className='size-4' />}
                      >
                        <dl className='grid grid-cols-2 gap-4'>
                          {userInfo.bonus_quota !== undefined && (
                            <InfoItem label={t('Bonus Balance')}>
                              {formatQuota(userInfo.bonus_quota)}
                            </InfoItem>
                          )}
                          {userInfo.paid_quota !== undefined && (
                            <InfoItem label={t('Paid Balance')}>
                              {formatQuota(userInfo.paid_quota)}
                            </InfoItem>
                          )}
                          {userInfo.max_concurrency !== undefined && (
                            <InfoItem label={t('Concurrency')}>
                              {userInfo.max_concurrency === 0
                                ? t('Unlimited')
                                : formatNumber(userInfo.max_concurrency)}
                            </InfoItem>
                          )}
                          <InfoItem label={t('Billing Preference')}>
                            {userInfo.billing_preference
                              ? preferences[userInfo.billing_preference]
                              : '-'}
                          </InfoItem>
                        </dl>
                      </InfoCard>
                    </div>
                    {groups.length > 0 && (
                      <Accordion className='bg-card rounded-xl border'>
                        <AccordionItem>
                          <AccordionTrigger className='items-center gap-2 px-4 py-3 hover:no-underline'>
                            <UsersRound className='size-4' />
                            {t('Group Ratio')}
                            <span className='text-muted-foreground text-xs'>
                              {formatNumber(groups.length)}
                            </span>
                          </AccordionTrigger>
                          <AccordionContent className='px-4'>
                            <div className='grid gap-x-5 border-t sm:grid-cols-2 lg:grid-cols-3'>
                              {groups.map(([name, group]) => {
                                const limit = userInfo.group_limits?.[name]
                                return (
                                  <div
                                    key={name}
                                    className='border-border/50 flex min-w-0 flex-wrap items-center gap-2 border-b py-2.5 text-xs'
                                  >
                                    <GroupBadge
                                      group={name}
                                      containerClassName='w-full justify-between'
                                      wrap
                                      ratio={
                                        typeof group.ratio === 'number'
                                          ? group.ratio
                                          : undefined
                                      }
                                      originalRatio={group.original_ratio}
                                    />
                                    {group.original_ratio !== undefined && (
                                      <span className='text-muted-foreground'>
                                        {t('User Exclusive Ratio')}
                                      </span>
                                    )}
                                    {limit && limit.rpm > 0 && (
                                      <span>
                                        {t('RPM')} {formatNumber(limit.rpm)}
                                      </span>
                                    )}
                                    {limit && limit.daily_quota > 0 && (
                                      <span>
                                        {t('Daily limit')}{' '}
                                        {formatQuota(limit.daily_quota)}
                                      </span>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          </AccordionContent>
                        </AccordionItem>
                      </Accordion>
                    )}
                    {userInfo.remark && (
                      <InfoCard
                        title={t('Remark')}
                        icon={
                          <UserRound className='text-muted-foreground size-4' />
                        }
                      >
                        <p className='text-sm leading-relaxed font-medium break-words'>
                          {userInfo.remark}
                        </p>
                      </InfoCard>
                    )}
                  </TabsContent>
                  <TabsContent value='subscriptions'>{details}</TabsContent>
                  <TabsContent value='usage' className='space-y-4'>
                    <UserPeriodUsage userId={userInfo.id} />
                    <InfoCard
                      title={t('Subscription cycle usage')}
                      icon={
                        <ChartNoAxesCombined className='text-muted-foreground size-4' />
                      }
                    >
                      <SubscriptionCycleUsage userId={userInfo.id} />
                    </InfoCard>
                  </TabsContent>
                  <TabsContent value='invites' className='space-y-4'>
                    <InfoCard
                      title={t('Referral Program')}
                      icon={
                        <UserRoundPlus className='text-muted-foreground size-4' />
                      }
                    >
                      <dl className='grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2'>
                        <InfoItem label={t('Affiliate Code')}>
                          {userInfo.aff_code || '-'}
                        </InfoItem>
                        <InfoItem label={t('Invited Users')}>
                          {userInfo.aff_count === undefined
                            ? '-'
                            : formatCompactNumber(userInfo.aff_count)}
                        </InfoItem>
                        <InfoItem label={t('Inviter ID')}>
                          {inviterId > 0 ? <TableId value={inviterId} /> : '-'}
                        </InfoItem>
                        <InfoItem label={t('Invitation Quota')}>
                          {formatQuota(userInfo.aff_quota ?? 0)}
                        </InfoItem>
                        {userInfo.aff_history_quota !== undefined && (
                          <InfoItem label={t('Historical Affiliate Quota')}>
                            {formatQuota(userInfo.aff_history_quota)}
                          </InfoItem>
                        )}
                        {userInfo.aff_reversed_quota !== undefined && (
                          <InfoItem label={t('Reversed Affiliate Quota')}>
                            {formatQuota(userInfo.aff_reversed_quota)}
                          </InfoItem>
                        )}
                      </dl>
                    </InfoCard>
                    <UserReferralDetails
                      userId={userInfo.id}
                      inviterId={inviterId}
                      affCount={userInfo.aff_count}
                    />
                  </TabsContent>
                  <TabsContent value='bindings'>
                    {' '}
                    <InfoCard
                      title={t('Account Bindings')}
                      icon={<Link2 className='text-muted-foreground size-4' />}
                    >
                      {bindings.length > 0 ? (
                        <dl className='grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2'>
                          {bindings.map((binding) => (
                            <InfoItem key={binding.label} label={binding.label}>
                              {binding.value}
                            </InfoItem>
                          ))}
                        </dl>
                      ) : (
                        <p className='text-muted-foreground text-sm'>
                          {t('Not bound')}
                        </p>
                      )}
                    </InfoCard>
                  </TabsContent>
                </Tabs>
              </div>
            )}
          </UserInfoSubscriptions>
        )}
        {!isLoading && userInfoQuery.isError && (
          <ErrorState
            title={t('Failed to fetch user information')}
            description={getServerErrorMessage(userInfoQuery.error)}
            onRetry={() => void userInfoQuery.refetch()}
            className='min-h-0 py-8'
          />
        )}
        {!isLoading && !userInfo && !userInfoQuery.isError && (
          <div className='text-muted-foreground py-8 text-center text-sm'>
            {t('No user information available')}
          </div>
        )}
      </Dialog>

      {isEditing && currentRow && (
        <UsersProvider>
          <UsersMutateDrawer
            open
            currentRow={currentRow}
            onOpenChange={(next) => {
              if (!next) {
                setActiveDrawer(null)
                void userInfoQuery.refetch()
              }
            }}
          />
        </UsersProvider>
      )}

      {isManagingSubscriptions && userInfo && (
        <UserSubscriptionsDialog
          open
          onOpenChange={(next) => {
            if (!next) {
              setActiveDrawer(null)
              void queryClient.invalidateQueries({
                queryKey: ['usage-logs', 'user-subscriptions', userInfo.id],
              })
            }
          }}
          user={{ id: userInfo.id, username: userInfo.username }}
          onSuccess={() =>
            void queryClient.invalidateQueries({
              queryKey: ['usage-logs', 'user-subscriptions', userInfo.id],
            })
          }
        />
      )}
    </>
  )
}
