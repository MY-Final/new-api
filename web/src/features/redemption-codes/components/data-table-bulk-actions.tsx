import { useMutation } from '@tanstack/react-query'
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
import type { Table } from '@tanstack/react-table'
import { Edit, Loader2, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyButton } from '@/components/copy-button'
import { DataTableBulkActions as BulkActionsToolbar } from '@/components/data-table'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { getCurrencyDisplay, getCurrencyLabel } from '@/lib/currency'
import { getEditableQuotaStep, parseQuotaFromDollars } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { createServerError } from '@/lib/server-error-message'

import { batchRedemptionOperation } from '../api'
import { REDEMPTION_STATUS } from '../constants'
import type { Redemption } from '../types'
import { useRedemptions } from './redemptions-provider'

type DataTableBulkActionsProps<TData> = {
  table: Table<TData>
}

export function DataTableBulkActions<TData>({
  table,
}: DataTableBulkActionsProps<TData>) {
  const { t } = useTranslation()
  const { triggerRefresh } = useRedemptions()
  const selectedRows = table.getSelectedRowModel().rows
  const selectedRedemptions = useMemo(
    () => selectedRows.map((row) => row.original as Redemption),
    [selectedRows]
  )
  const [editOpen, setEditOpen] = useState(false)
  const [deleteTargets, setDeleteTargets] = useState<Redemption[] | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [fields, setFields] = useState({
    name: false,
    type: false,
    paidQuota: false,
    bonusQuota: false,
    status: false,
  })
  const [name, setName] = useState('')
  const [type, setType] = useState<'paid' | 'reward'>('reward')
  const [paidQuota, setPaidQuota] = useState('')
  const [bonusQuota, setBonusQuota] = useState('')
  const [status, setStatus] = useState('1')
  const { meta: currencyMeta } = getCurrencyDisplay()
  const currencyLabel = getCurrencyLabel()
  const quotaStep = getEditableQuotaStep()
  const tokensOnly = currencyMeta.kind === 'tokens'
  const hasLockedSelection = selectedRedemptions.some(
    (redemption) => redemption.status >= REDEMPTION_STATUS.USED
  )

  const contentToCopy = useMemo(() => {
    const selectedCodes = selectedRows.map((row) => {
      const redemption = row.original as Redemption
      return `${redemption.name}\t${redemption.key}`
    })
    return selectedCodes.join('\n')
  }, [selectedRows])

  const resetEditor = () => {
    setFields({
      name: false,
      type: false,
      paidQuota: false,
      bonusQuota: false,
      status: false,
    })
    setName('')
    setType('reward')
    setPaidQuota('')
    setBonusQuota('')
    setStatus('1')
  }

  const handleUpdate = async () => {
    const data: Parameters<typeof batchRedemptionOperation>[0] = {
      ids: selectedRedemptions.map((redemption) => redemption.id),
      operation: 'update',
    }
    if (fields.name) {
      if (!name.trim()) {
        toast.error(t('Name is required'))
        return
      }
      data.name = name.trim()
    }
    if (fields.type) data.type = type
    if (fields.paidQuota) {
      const parsedPaidQuota = parseQuotaFromDollars(
        Number.parseFloat(paidQuota)
      )
      if (parsedPaidQuota < 0) {
        toast.error(t('Quota must not be negative'))
        return
      }
      data.paid_quota = parsedPaidQuota
    }
    if (fields.bonusQuota) {
      const parsedBonusQuota = parseQuotaFromDollars(
        Number.parseFloat(bonusQuota)
      )
      if (parsedBonusQuota < 0) {
        toast.error(t('Quota must not be negative'))
        return
      }
      data.bonus_quota = parsedBonusQuota
    }
    if (fields.status) data.status = Number(status)
    if (
      hasLockedSelection &&
      (fields.type || fields.paidQuota || fields.bonusQuota || fields.status)
    ) {
      toast.error(t('Used or refunded redemption codes can only be renamed.'))
      return
    }
    if (
      !fields.name &&
      !fields.type &&
      !fields.paidQuota &&
      !fields.bonusQuota &&
      !fields.status
    ) {
      toast.error(t('Select at least one field to update'))
      return
    }

    setIsSubmitting(true)
    try {
      const result = await batchRedemptionOperation(data)
      if (!result.success) {
        throw new Error(result.message || t('Batch update failed'))
      }
      toast.success(t('Redemption codes updated successfully'))
      table.resetRowSelection()
      setEditOpen(false)
      resetEditor()
      triggerRefresh()
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t('Batch update failed')
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  const deletion = useMutation({
    mutationFn: async (targets: Redemption[]) => {
      // The batch endpoint dispatches on `operation`, so deletion still has to
      // name it even though the ids are the whole payload.
      const result = await batchRedemptionOperation({
        ids: targets.map((redemption) => redemption.id),
        operation: 'delete',
      })
      if (!result.success) throw createServerError(result)
      return result.data?.count ?? targets.length
    },
    onSuccess: (count, targets) => {
      toast.success(
        t('Successfully deleted {{count}} redemption codes', { count })
      )
      table.setRowSelection((previous) => {
        const next = { ...previous }
        for (const redemption of targets) delete next[String(redemption.id)]
        return next
      })
      setDeleteTargets(null)
      triggerRefresh()
    },
    onError: (error, targets) => {
      handleServerError(
        error,
        t('Failed to delete {{count}} redemption codes', {
          count: targets.length,
        })
      )
    },
  })

  const openEditor = () => {
    if (hasLockedSelection) {
      setFields({
        name: false,
        type: false,
        paidQuota: false,
        bonusQuota: false,
        status: false,
      })
    }
    setEditOpen(true)
  }

  const openDeleteDialog = () => {
    if (hasLockedSelection) {
      toast.error(
        t('Please select only unused redemption codes for batch operations')
      )
      return
    }
    setDeleteTargets(selectedRedemptions)
  }

  return (
    <>
      <BulkActionsToolbar table={table} entityName={t('redemption code')}>
        <CopyButton
          value={contentToCopy}
          variant='outline'
          size='icon'
          className='size-8'
          tooltip={t('Copy selected codes')}
          successTooltip={t('Codes copied!')}
          aria-label={t('Copy selected codes')}
        />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant='outline'
                size='icon'
                className='size-8'
                onClick={openEditor}
                aria-label={t('Edit')}
              />
            }
          >
            <Edit />
          </TooltipTrigger>
          <TooltipContent>{t('Edit')}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant='outline'
                size='icon'
                className='text-destructive hover:text-destructive size-8'
                onClick={openDeleteDialog}
                disabled={hasLockedSelection}
                aria-label={t('Delete selected redemption codes')}
              />
            }
          >
            <Trash2 aria-hidden='true' />
          </TooltipTrigger>
          <TooltipContent>
            {t('Delete selected redemption codes')}
          </TooltipContent>
        </Tooltip>
      </BulkActionsToolbar>

      <Sheet
        open={editOpen}
        onOpenChange={(open) => {
          setEditOpen(open)
          if (!open) resetEditor()
        }}
      >
        <SheetContent className='sm:max-w-[520px]'>
          <SheetHeader>
            <SheetTitle>{t('Edit selected redemption codes')}</SheetTitle>
            <SheetDescription>
              {t('Choose the fields to update for all selected codes.')}
            </SheetDescription>
          </SheetHeader>
          <div className='grid gap-5 overflow-y-auto p-4'>
            <div className='text-muted-foreground text-sm'>
              {t('Selected')}: {selectedRedemptions.length}
            </div>
            {hasLockedSelection && (
              <p className='bg-muted/40 text-muted-foreground rounded-md border px-3 py-2 text-sm'>
                {t(
                  'Selected codes include used or refunded codes. Only the name can be changed.'
                )}
              </p>
            )}
            <div className='space-y-2'>
              <div className='flex items-center gap-3'>
                <Checkbox
                  id='bulk-change-name'
                  checked={fields.name}
                  onCheckedChange={(checked) =>
                    setFields((current) => ({ ...current, name: !!checked }))
                  }
                />
                <Label htmlFor='bulk-change-name'>{t('Change name')}</Label>
              </div>
              <div className='pl-7'>
                <Input
                  aria-label={t('Change name')}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  disabled={!fields.name}
                  placeholder={t('Enter a name')}
                  maxLength={20}
                />
              </div>
            </div>
            <div className='space-y-2'>
              <div className='flex items-center gap-3'>
                <Checkbox
                  id='bulk-change-type-enabled'
                  checked={fields.type}
                  disabled={hasLockedSelection}
                  onCheckedChange={(checked) =>
                    setFields((current) => ({ ...current, type: !!checked }))
                  }
                />
                <Label htmlFor='bulk-change-type-enabled'>
                  {t('Change type')}
                </Label>
              </div>
              <div className='pl-7'>
                <Select
                  items={[
                    { value: 'reward', label: t('Reward code') },
                    { value: 'paid', label: t('Paid code') },
                  ]}
                  value={type}
                  onValueChange={(value) =>
                    setType(value === 'paid' ? 'paid' : 'reward')
                  }
                  disabled={hasLockedSelection || !fields.type}
                >
                  <SelectTrigger
                    id='bulk-change-type-value'
                    aria-label={t('Change type')}
                    className='w-full'
                  >
                    <SelectValue className='min-w-0 truncate'>
                      {type === 'paid' ? t('Paid code') : t('Reward code')}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectGroup>
                      <SelectItem value='reward'>{t('Reward code')}</SelectItem>
                      <SelectItem value='paid'>{t('Paid code')}</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className='space-y-2'>
              <div className='flex items-center gap-3'>
                <Checkbox
                  id='bulk-change-paid-quota-enabled'
                  checked={fields.paidQuota}
                  disabled={hasLockedSelection}
                  onCheckedChange={(checked) =>
                    setFields((current) => ({
                      ...current,
                      paidQuota: !!checked,
                    }))
                  }
                />
                <Label htmlFor='bulk-change-paid-quota-enabled'>
                  {t('Change paid quota')}
                </Label>
              </div>
              <div className='pl-7'>
                <Input
                  aria-label={t('Change paid quota')}
                  disabled={hasLockedSelection || !fields.paidQuota}
                  type='number'
                  min='0'
                  step={quotaStep}
                  value={paidQuota}
                  onChange={(event) => setPaidQuota(event.target.value)}
                  placeholder={
                    tokensOnly
                      ? t('Enter paid quota in tokens')
                      : t('Enter paid quota in {{currency}}', {
                          currency: currencyLabel,
                        })
                  }
                />
              </div>
            </div>
            <div className='space-y-2'>
              <div className='flex items-center gap-3'>
                <Checkbox
                  id='bulk-change-bonus-quota-enabled'
                  checked={fields.bonusQuota}
                  disabled={hasLockedSelection}
                  onCheckedChange={(checked) =>
                    setFields((current) => ({
                      ...current,
                      bonusQuota: !!checked,
                    }))
                  }
                />
                <Label htmlFor='bulk-change-bonus-quota-enabled'>
                  {t('Change bonus quota')}
                </Label>
              </div>
              <div className='pl-7'>
                <Input
                  aria-label={t('Change bonus quota')}
                  disabled={hasLockedSelection || !fields.bonusQuota}
                  type='number'
                  min='0'
                  step={quotaStep}
                  value={bonusQuota}
                  onChange={(event) => setBonusQuota(event.target.value)}
                  placeholder={
                    tokensOnly
                      ? t('Enter bonus quota in tokens')
                      : t('Enter bonus quota in {{currency}}', {
                          currency: currencyLabel,
                        })
                  }
                />
              </div>
            </div>
            <div className='space-y-2'>
              <div className='flex items-center gap-3'>
                <Checkbox
                  id='bulk-change-status-enabled'
                  checked={fields.status}
                  disabled={hasLockedSelection}
                  onCheckedChange={(checked) =>
                    setFields((current) => ({ ...current, status: !!checked }))
                  }
                />
                <Label htmlFor='bulk-change-status-enabled'>
                  {t('Change status')}
                </Label>
              </div>
              <div className='pl-7'>
                <Select
                  items={[
                    { value: '1', label: t('Unused') },
                    { value: '2', label: t('Disabled') },
                  ]}
                  value={status}
                  onValueChange={(value) => setStatus(value || '1')}
                  disabled={hasLockedSelection || !fields.status}
                >
                  <SelectTrigger
                    id='bulk-change-status-value'
                    aria-label={t('Change status')}
                    className='w-full'
                  >
                    <SelectValue className='min-w-0 truncate'>
                      {status === '2' ? t('Disabled') : t('Unused')}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectGroup>
                      <SelectItem value='1'>{t('Unused')}</SelectItem>
                      <SelectItem value='2'>{t('Disabled')}</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <SheetFooter>
            <SheetClose
              render={<Button variant='outline' disabled={isSubmitting} />}
            >
              {t('Cancel')}
            </SheetClose>
            <Button onClick={handleUpdate} disabled={isSubmitting}>
              {isSubmitting && <Loader2 className='animate-spin' />}
              {t('Save changes')}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        destructive
        open={deleteTargets !== null}
        onOpenChange={(open) => {
          if (!open && !deletion.isPending) setDeleteTargets(null)
        }}
        title={t('Delete {{count}} redemption codes?', {
          count: deleteTargets?.length ?? 0,
        })}
        desc={t('This action cannot be undone.')}
        confirmText={deletion.isPending ? t('Deleting...') : t('Delete')}
        isLoading={deletion.isPending}
        disabled={!deleteTargets?.length}
        handleConfirm={() => {
          if (deleteTargets?.length && !deletion.isPending) {
            deletion.mutate(deleteTargets)
          }
        }}
      />
    </>
  )
}
