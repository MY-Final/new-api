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
import { useQuery } from '@tanstack/react-query'
import { UserRoundCheck, UsersRound } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { GroupBadge } from '@/components/group-badge'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge, type StatusVariant } from '@/components/status-badge'
import { TableId } from '@/components/table-id'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { UserAvatar } from '@/components/user-avatar'
import { searchUsers } from '@/features/users/api'
import {
  formatCompactNumber,
  formatNumber,
  formatQuota,
  formatTimestampToDate,
} from '@/lib/format'
import {
  getServerErrorMessage,
  requireServerSuccess,
} from '@/lib/server-error-message'

import { getUserInfo } from '../../api'

const INVITEES_PAGE_SIZE = 20

function resolveUserStatus(
  status: number | undefined,
  t: (key: string) => string
): { label: string; variant: StatusVariant } {
  if (status === 2) return { label: t('Disabled'), variant: 'neutral' }
  if (status === 3) return { label: t('Deleted'), variant: 'danger' }
  return { label: t('Enabled'), variant: 'success' }
}

interface UserReferralDetailsProps {
  userId: number
  inviterId: number
  affCount?: number
}

export function UserReferralDetails(props: UserReferralDetailsProps) {
  const { t } = useTranslation()
  const [openItems, setOpenItems] = useState<string[]>([])
  const [inviteesPage, setInviteesPage] = useState(1)

  const hasInviter = props.inviterId > 0
  const hasInvitees = (props.affCount ?? 0) > 0
  const inviterExpanded = openItems.includes('inviter')
  const inviteesExpanded = openItems.includes('invitees')

  const inviterQuery = useQuery({
    queryKey: ['usage-logs', 'user-info', props.inviterId],
    queryFn: async () =>
      requireServerSuccess(await getUserInfo(props.inviterId)).data ?? null,
    enabled: hasInviter && inviterExpanded,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })

  const inviteesQuery = useQuery({
    queryKey: ['usage-logs', 'user-invitees', props.userId, inviteesPage],
    queryFn: async () => {
      const response = await searchUsers({
        inviter: String(props.userId),
        p: inviteesPage,
        page_size: INVITEES_PAGE_SIZE,
      })
      if (!response.success) {
        throw new Error(response.message || t('Failed to load'))
      }
      return response.data ?? { items: [], total: 0 }
    },
    enabled: hasInvitees && inviteesExpanded,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })

  if (!hasInviter && !hasInvitees) {
    return null
  }

  const inviter = inviterQuery.data
  const inviterStatus = resolveUserStatus(inviter?.status, t)
  const invitees = inviteesQuery.data?.items ?? []
  const totalInvitees = inviteesQuery.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalInvitees / INVITEES_PAGE_SIZE))

  return (
    <Accordion
      multiple
      value={openItems}
      onValueChange={(next) => setOpenItems(next as string[])}
      className='bg-card rounded-xl border'
    >
      {hasInviter && (
        <AccordionItem value='inviter'>
          <AccordionTrigger className='items-center gap-2 px-4 py-3 hover:no-underline'>
            <UserRoundCheck className='text-muted-foreground size-4' />
            <span>{t('Inviter')}</span>
            <TableId value={props.inviterId} />
          </AccordionTrigger>
          <AccordionContent className='px-4'>
            <div className='border-t pt-3'>
              {inviterQuery.isLoading && <LoadingState size='sm' />}
              {inviterQuery.isError && (
                <ErrorState
                  title={t('Failed to fetch user information')}
                  description={getServerErrorMessage(inviterQuery.error)}
                  onRetry={() => void inviterQuery.refetch()}
                  className='min-h-0 py-4'
                />
              )}
              {inviter && (
                <div className='bg-muted/30 flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between'>
                  <div className='flex min-w-0 items-center gap-3'>
                    <UserAvatar
                      name={inviter.display_name || inviter.username}
                      email={inviter.email}
                      className='size-9 shrink-0'
                    />
                    <div className='min-w-0'>
                      <div className='flex flex-wrap items-center gap-2'>
                        <span className='truncate text-sm font-semibold'>
                          {inviter.display_name || inviter.username}
                        </span>
                        <span className='text-muted-foreground text-xs'>
                          @{inviter.username}
                        </span>
                        <TableId value={inviter.id} />
                        <StatusBadge
                          label={inviterStatus.label}
                          variant={inviterStatus.variant}
                          copyable={false}
                        />
                        {inviter.group && <GroupBadge group={inviter.group} />}
                      </div>
                      <div className='text-muted-foreground mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums'>
                        <span>
                          {t('Balance')}: {formatQuota(inviter.quota)}
                        </span>
                        <span>
                          {t('Used Quota')}: {formatQuota(inviter.used_quota)}
                        </span>
                        {inviter.created_at != null &&
                          inviter.created_at > 0 && (
                            <span>
                              {t('Created At')}:{' '}
                              {formatTimestampToDate(inviter.created_at)}
                            </span>
                          )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </AccordionContent>
        </AccordionItem>
      )}

      {hasInvitees && (
        <AccordionItem value='invitees'>
          <AccordionTrigger className='items-center gap-2 px-4 py-3 hover:no-underline'>
            <UsersRound className='text-muted-foreground size-4' />
            <span>{t('Invited Users')}</span>
            <span className='text-muted-foreground text-xs tabular-nums'>
              {formatCompactNumber(props.affCount ?? 0)}
            </span>
          </AccordionTrigger>
          <AccordionContent className='px-4'>
            <div className='space-y-3 border-t pt-3'>
              {inviteesQuery.isLoading && <LoadingState size='sm' />}
              {inviteesQuery.isError && (
                <ErrorState
                  title={t('Failed to load')}
                  description={getServerErrorMessage(inviteesQuery.error)}
                  onRetry={() => void inviteesQuery.refetch()}
                  className='min-h-0 py-4'
                />
              )}
              {!inviteesQuery.isLoading &&
                !inviteesQuery.isError &&
                invitees.length === 0 && (
                  <p className='text-muted-foreground py-4 text-center text-xs'>
                    {t('No data')}
                  </p>
                )}
              {!inviteesQuery.isLoading &&
                !inviteesQuery.isError &&
                invitees.length > 0 && (
                  <>
                    <div className='overflow-x-auto rounded-lg border'>
                      <Table>
                        <TableHeader className='bg-muted/40'>
                          <TableRow className='hover:bg-transparent'>
                            <TableHead className='text-xs'>
                              {t('User ID')}
                            </TableHead>
                            <TableHead className='text-xs'>
                              {t('Username')}
                            </TableHead>
                            <TableHead className='text-xs'>
                              {t('User Group')}
                            </TableHead>
                            <TableHead className='text-xs'>
                              {t('Status')}
                            </TableHead>
                            <TableHead className='text-right text-xs'>
                              {t('Balance')}
                            </TableHead>
                            <TableHead className='text-right text-xs'>
                              {t('Used Quota')}
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {invitees.map((item) => {
                            const status = resolveUserStatus(item.status, t)
                            return (
                              <TableRow key={item.id}>
                                <TableCell className='text-xs'>
                                  <TableId value={item.id} />
                                </TableCell>
                                <TableCell className='max-w-44'>
                                  <div className='truncate text-xs font-medium'>
                                    {item.display_name || item.username}
                                  </div>
                                  {item.display_name &&
                                    item.display_name !== item.username && (
                                      <div className='text-muted-foreground truncate text-[11px]'>
                                        @{item.username}
                                      </div>
                                    )}
                                </TableCell>
                                <TableCell className='text-xs'>
                                  {item.group ? (
                                    <GroupBadge group={item.group} />
                                  ) : (
                                    '-'
                                  )}
                                </TableCell>
                                <TableCell className='text-xs'>
                                  <StatusBadge
                                    label={status.label}
                                    variant={status.variant}
                                    copyable={false}
                                  />
                                </TableCell>
                                <TableCell className='text-right text-xs tabular-nums'>
                                  {formatQuota(item.quota)}
                                </TableCell>
                                <TableCell className='text-right text-xs tabular-nums'>
                                  {formatQuota(item.used_quota)}
                                </TableCell>
                              </TableRow>
                            )
                          })}
                        </TableBody>
                      </Table>
                    </div>

                    {totalPages > 1 && (
                      <div className='flex items-center justify-between gap-2 text-xs'>
                        <span className='text-muted-foreground tabular-nums'>
                          {formatNumber(inviteesPage)} /{' '}
                          {formatNumber(totalPages)}
                        </span>
                        <div className='flex items-center gap-1.5'>
                          <Button
                            type='button'
                            size='sm'
                            variant='outline'
                            disabled={inviteesPage <= 1}
                            onClick={() =>
                              setInviteesPage((page) => Math.max(1, page - 1))
                            }
                          >
                            {t('Previous')}
                          </Button>
                          <Button
                            type='button'
                            size='sm'
                            variant='outline'
                            disabled={inviteesPage >= totalPages}
                            onClick={() =>
                              setInviteesPage((page) =>
                                Math.min(totalPages, page + 1)
                              )
                            }
                          >
                            {t('Next')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                )}
            </div>
          </AccordionContent>
        </AccordionItem>
      )}
    </Accordion>
  )
}
