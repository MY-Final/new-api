import { Analytics02Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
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
import type { Row } from '@tanstack/react-table'
import {
  Pencil,
  Trash2,
  Power,
  PowerOff,
  ArrowUp,
  ArrowDown,
  KeyRound,
  ShieldAlert,
  Link2,
  CreditCard,
  Mail,
  Loader2,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { DataTableRowActionMenu } from '@/components/data-table/core/row-action-menu'
import { Dialog } from '@/components/dialog'
import { GroupBadge } from '@/components/group-badge'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from '@/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import type { AdminUserManageAction } from '@/features/auth/secure-verification'
import { UserSubscriptionsDialog } from '@/features/subscriptions/components/dialogs/user-subscriptions-dialog'
import { CompactDateTimeRangePicker } from '@/features/usage-logs/components/compact-date-time-range-picker'
import { handleServerError } from '@/lib/handle-server-error'
import { ROLE } from '@/lib/roles'
import { AuthOperationError } from '@/lib/secure-verification'
import { dateToUnixTimestamp, getRollingDateRange } from '@/lib/time'
import { useAuthStore } from '@/stores/auth-store'

import {
  manageUser,
  resetUserPasskey,
  resetUserTwoFA,
  sendUserUsageReport,
} from '../api'
import {
  USER_STATUS,
  USER_ROLE,
  ERROR_MESSAGES,
  isUserDeleted,
} from '../constants'
import { getUserActionMessage } from '../lib'
import type { User } from '../types'
import { UserBindingDialog } from './dialogs/user-binding-dialog'
import { UserUsageDialog } from './dialogs/user-usage-dialog'
import { useUsers } from './users-provider'

const MANAGE_ACTION_TITLES: Record<AdminUserManageAction, string> = {
  disable: 'Verify to disable user',
  enable: 'Verify to enable user',
  promote: 'Verify to promote user',
  demote: 'Verify to demote user',
}

export function UserRatesAction({ user }: { user: User }) {
  const { t } = useTranslation()
  const { setCurrentRow, setOpen } = useUsers()
  const role = useAuthStore((state) => state.auth.user?.role ?? ROLE.GUEST)
  const canEdit = role === ROLE.SUPER_ADMIN || role > user.role
  const rates = Object.entries(user.group_rates ?? {})
  if (!canEdit && !rates.length) return null

  const trigger = canEdit ? (
    <Button
      type='button'
      size='xs'
      variant={rates.length ? 'secondary' : 'link'}
      className='h-auto min-h-6 max-w-full px-1.5 whitespace-normal'
      aria-label={`${t('User Exclusive Ratio')} · ${user.username}`}
      onClick={() => {
        setCurrentRow(user)
        setOpen('rates')
      }}
    >
      <Pencil />
      {t('User Exclusive Ratio')}
    </Button>
  ) : (
    <StatusBadge variant='success' copyable={false}>
      {t('User Exclusive Ratio')}
    </StatusBadge>
  )
  if (!rates.length) return trigger
  return (
    <Tooltip>
      <TooltipTrigger render={trigger} />
      <TooltipContent className='grid gap-1'>
        {rates.map(([name, rate]) => (
          <GroupBadge key={name} group={name} ratio={rate} wrap />
        ))}
      </TooltipContent>
    </Tooltip>
  )
}

interface DataTableRowActionsProps {
  row: Row<User>
}

export function DataTableRowActions({ row }: DataTableRowActionsProps) {
  const { t } = useTranslation()
  const user = row.original
  const {
    setOpen,
    setCurrentRow,
    triggerRefresh,
    requestVerification,
    verificationActive,
  } = useUsers()
  const [resetPasskeyOpen, setResetPasskeyOpen] = useState(false)
  const [resetTwoFAOpen, setResetTwoFAOpen] = useState(false)
  const [bindingDialogOpen, setBindingDialogOpen] = useState(false)
  const [subscriptionsDialogOpen, setSubscriptionsDialogOpen] = useState(false)
  const [usageDialogOpen, setUsageDialogOpen] = useState(false)
  const [sendReportOpen, setSendReportOpen] = useState(false)
  const [sendingReport, setSendingReport] = useState(false)
  const [reportRange, setReportRange] = useState(() => getRollingDateRange(0))

  const handleEdit = () => {
    setCurrentRow(user)
    setOpen('update')
  }

  const handleDelete = () => {
    setCurrentRow(user)
    setOpen('delete')
  }

  const handleManage = async (action: AdminUserManageAction) => {
    try {
      const proof = await requestVerification({
        scope: 'admin.user.manage',
        context: { user_id: user.id, action },
        title: t(MANAGE_ACTION_TITLES[action]),
        description: t(
          'Confirm your identity before changing the account {{username}}.',
          { username: user.username }
        ),
      })
      if (!proof) return
      const result = await manageUser(user.id, action, proof.proof_token)
      if (result.success) {
        toast.success(t(getUserActionMessage(action)))
        triggerRefresh()
      } else {
        handleServerError(result, t('Failed to {{action}} user', { action }))
      }
    } catch (error) {
      handleServerError(
        AuthOperationError.from(error),
        t(ERROR_MESSAGES.UNEXPECTED)
      )
    }
  }

  const handleResetPasskey = async () => {
    try {
      const proof = await requestVerification({
        scope: 'admin.user.passkey.reset',
        context: { user_id: user.id },
        title: t('Verify to reset Passkey'),
        description: t(
          'Confirm your identity before changing the account {{username}}.',
          { username: user.username }
        ),
      })
      if (!proof) return
      const result = await resetUserPasskey(user.id, proof.proof_token)
      if (result.success) {
        toast.success(t('Passkey reset successfully'))
        triggerRefresh()
      } else {
        handleServerError(result, t('Failed to reset Passkey'))
      }
    } catch (error) {
      handleServerError(
        AuthOperationError.from(error),
        t(ERROR_MESSAGES.UNEXPECTED)
      )
    } finally {
      setResetPasskeyOpen(false)
    }
  }

  const handleResetTwoFA = async () => {
    try {
      const proof = await requestVerification({
        scope: 'admin.user.2fa.disable',
        context: { user_id: user.id },
        title: t('Verify to reset 2FA'),
        description: t(
          'Confirm your identity before changing the account {{username}}.',
          { username: user.username }
        ),
      })
      if (!proof) return
      const result = await resetUserTwoFA(user.id, proof.proof_token)
      if (result.success) {
        toast.success(t('Two-factor authentication reset'))
        triggerRefresh()
      } else {
        handleServerError(result, t('Failed to reset 2FA'))
      }
    } catch (error) {
      handleServerError(
        AuthOperationError.from(error),
        t(ERROR_MESSAGES.UNEXPECTED)
      )
    } finally {
      setResetTwoFAOpen(false)
    }
  }

  const isDisabled = user.status === USER_STATUS.DISABLED
  const isAdmin = user.role >= USER_ROLE.ADMIN
  const isRoot = user.role === USER_ROLE.ROOT

  const handleSendUsageReport = async () => {
    const start = dateToUnixTimestamp(reportRange.start)
    const end = dateToUnixTimestamp(reportRange.end)
    if (end <= start) {
      toast.error(t('Invalid parameters'))
      return
    }
    setSendingReport(true)
    try {
      const result = await sendUserUsageReport(user.id, start, end)
      if (!result.success || !result.data) {
        handleServerError(result, t('Failed to send usage email'))
        return
      }
      if (result.data.failed > 0) {
        toast.warning(
          t('Usage email sent to {{sent}} recipient(s), {{failed}} failed', {
            sent: result.data.sent,
            failed: result.data.failed,
          })
        )
        return
      }
      toast.success(
        t('Usage email sent to {{count}} recipient(s)', {
          count: result.data.sent,
        })
      )
    } catch (error) {
      handleServerError(error, t('Failed to send usage email'))
    } finally {
      setSendingReport(false)
      setSendReportOpen(false)
    }
  }

  const openSendReport = () => {
    setReportRange(getRollingDateRange(0))
    setSendReportOpen(true)
  }

  if (isUserDeleted(user)) {
    return null
  }

  return (
    <div className='-ml-1.5 flex items-center gap-1'>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant='ghost'
              size='icon-sm'
              onClick={handleEdit}
              aria-label={t('Edit')}
            />
          }
        >
          <Pencil />
        </TooltipTrigger>
        <TooltipContent>{t('Edit')}</TooltipContent>
      </Tooltip>

      <DataTableRowActionMenu
        ariaLabel={t('Open menu')}
        contentClassName='w-48'
      >
        {isDisabled ? (
          <DropdownMenuItem onClick={() => handleManage('enable')}>
            {t('Enable')}
            <DropdownMenuShortcut>
              <Power size={16} />
            </DropdownMenuShortcut>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            onClick={() => handleManage('disable')}
            disabled={isRoot}
          >
            {t('Disable')}
            <DropdownMenuShortcut>
              <PowerOff size={16} />
            </DropdownMenuShortcut>
          </DropdownMenuItem>
        )}

        {isAdmin && !isRoot && (
          <DropdownMenuItem onClick={() => handleManage('demote')}>
            {t('Demote')}
            <DropdownMenuShortcut>
              <ArrowDown size={16} />
            </DropdownMenuShortcut>
          </DropdownMenuItem>
        )}

        {!isAdmin && (
          <DropdownMenuItem onClick={() => handleManage('promote')}>
            {t('Promote')}
            <DropdownMenuShortcut>
              <ArrowUp size={16} />
            </DropdownMenuShortcut>
          </DropdownMenuItem>
        )}

        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            setBindingDialogOpen(true)
          }}
        >
          {t('Manage Bindings')}
          <DropdownMenuShortcut>
            <Link2 size={16} />
          </DropdownMenuShortcut>
        </DropdownMenuItem>

        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            setSubscriptionsDialogOpen(true)
          }}
        >
          {t('Manage Subscriptions')}
          <DropdownMenuShortcut>
            <CreditCard size={16} />
          </DropdownMenuShortcut>
        </DropdownMenuItem>

        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            setUsageDialogOpen(true)
          }}
        >
          {t('Usage Details')}
          <DropdownMenuShortcut>
            <HugeiconsIcon icon={Analytics02Icon} strokeWidth={2} />
          </DropdownMenuShortcut>
        </DropdownMenuItem>

        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            openSendReport()
          }}
        >
          {t('Send Usage Email')}
          <DropdownMenuShortcut>
            <Mail size={16} />
          </DropdownMenuShortcut>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            setResetPasskeyOpen(true)
          }}
          disabled={isRoot}
        >
          {t('Reset Passkey')}
          <DropdownMenuShortcut>
            <KeyRound size={16} />
          </DropdownMenuShortcut>
        </DropdownMenuItem>

        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            setResetTwoFAOpen(true)
          }}
          disabled={isRoot}
        >
          {t('Reset 2FA')}
          <DropdownMenuShortcut>
            <ShieldAlert size={16} />
          </DropdownMenuShortcut>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={handleDelete}
          className='text-destructive focus:text-destructive'
          disabled={isRoot}
        >
          {t('Delete')}
          <DropdownMenuShortcut>
            <Trash2 size={16} />
          </DropdownMenuShortcut>
        </DropdownMenuItem>
      </DataTableRowActionMenu>

      <ConfirmDialog
        open={resetPasskeyOpen && !verificationActive}
        onOpenChange={setResetPasskeyOpen}
        title={t('Reset Passkey')}
        desc={t(
          'Reset Passkey for {{username}}? The user will need to register a new Passkey before using passwordless login.',
          { username: user.username }
        )}
        confirmText={t('Reset Passkey')}
        handleConfirm={handleResetPasskey}
      />

      <ConfirmDialog
        open={resetTwoFAOpen && !verificationActive}
        onOpenChange={setResetTwoFAOpen}
        title={t('Reset Two-Factor Authentication')}
        desc={t(
          'Reset 2FA for {{username}}? The user must set up 2FA again to continue using it.',
          { username: user.username }
        )}
        confirmText={t('Reset 2FA')}
        handleConfirm={handleResetTwoFA}
      />

      <UserBindingDialog
        open={bindingDialogOpen}
        onOpenChange={setBindingDialogOpen}
        userId={user.id}
        onUnbindSuccess={triggerRefresh}
      />

      <UserSubscriptionsDialog
        open={subscriptionsDialogOpen}
        onOpenChange={setSubscriptionsDialogOpen}
        user={{ id: user.id, username: user.username }}
        onSuccess={triggerRefresh}
      />

      <UserUsageDialog
        open={usageDialogOpen}
        onOpenChange={setUsageDialogOpen}
        userId={user.id}
        username={user.username}
      />

      <Dialog
        open={sendReportOpen}
        onOpenChange={(open) => {
          if (!sendingReport) setSendReportOpen(open)
        }}
        title={t('Send Usage Email')}
        description={t(
          "Choose the period for the usage email to {{username}}'s verified addresses.",
          { username: user.username }
        )}
        footer={
          <>
            <Button
              variant='outline'
              disabled={sendingReport}
              onClick={() => setSendReportOpen(false)}
            >
              {t('Cancel')}
            </Button>
            <Button disabled={sendingReport} onClick={handleSendUsageReport}>
              {sendingReport && (
                <Loader2
                  className='mr-2 size-4 animate-spin'
                  aria-hidden='true'
                />
              )}
              {t('Send')}
            </Button>
          </>
        }
      >
        <CompactDateTimeRangePicker
          start={reportRange.start}
          end={reportRange.end}
          onChange={(next) => {
            if (next.start && next.end) {
              setReportRange({ start: next.start, end: next.end })
            }
          }}
          maxRangeDays={31}
        />
      </Dialog>
    </div>
  )
}
