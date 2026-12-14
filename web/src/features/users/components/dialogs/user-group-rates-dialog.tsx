import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { getCurrencyLabel } from '@/lib/currency'
import { parseQuotaFromDollars } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { getGroups, getUser, updateUserGroupPolicy } from '../../api'
import {
  groupPolicyChanges,
  groupPolicyDefaults,
  type GroupPolicyValues,
} from '../../lib/user-form'
import type { User } from '../../types'
import { UserGroupRates } from '../user-group-rates'

type Props = {
  onClose: () => void
} & (
  | { user: User; onSaved: () => void }
  | { draft: GroupPolicyValues; onApply: (values: GroupPolicyValues) => void }
)

export function UserGroupRatesDialog(props: Props) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const formId = useId()
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState<GroupPolicyValues | undefined>(
    'draft' in props ? props.draft : undefined
  )
  const user = 'user' in props ? props.user : undefined
  const { data, isError, refetch } = useQuery({
    queryKey: ['user-group-policy', user?.id],
    queryFn: async () => {
      const saved = user
        ? requireServerSuccess(await getUser(user.id)).data
        : undefined
      if (user && !saved) throw new Error(t('Failed to load'))
      const groups = requireServerSuccess(await getGroups(saved?.group))
      return { saved, groups, initial: groupPolicyDefaults(saved ?? {}) }
    },
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  })
  const values = draft ?? data?.initial ?? {}
  const rates = values.group_rates ?? {}
  const limits = values.group_limits ?? {}
  const title = `${t('User Exclusive Ratio')} · ${t('Spending limits')}`
  const submitLabel = user ? t('Save changes') : t('Apply')
  const save = async () => {
    if (!data || saving) return
    for (const [group, value] of Object.entries(rates)) {
      if (value && (!Number.isFinite(Number(value)) || Number(value) < 0.001)) {
        toast.error(`${group} · ${t('Invalid group or multiplier')}`)
        return
      }
    }
    for (const [group, limit] of Object.entries(limits)) {
      const daily = Number(limit.daily)
      const quota = parseQuotaFromDollars(daily)
      const rpm = Number(limit.rpm)
      if (
        !Number.isInteger(rpm) ||
        (limit.rpm && rpm < 1) ||
        rpm > 2147483647 ||
        !Number.isFinite(daily) ||
        daily < 0 ||
        (daily > 0 && (!Number.isSafeInteger(quota) || quota < 1))
      ) {
        toast.error(`${group} · ${t('Invalid parameters')}`)
        return
      }
    }
    if ('draft' in props) {
      props.onApply(values)
      props.onClose()
      return
    }
    const changes = groupPolicyChanges(
      values,
      data.saved?.group_rates ?? {},
      data.saved?.group_limits ?? {}
    )
    if (!changes.group_rates && !changes.group_limits) {
      props.onClose()
      return
    }
    setSaving(true)
    try {
      requireServerSuccess(await updateUserGroupPolicy(props.user.id, changes))
      for (const key of ['group-users', 'pricing', 'user-groups']) {
        void client.invalidateQueries({ queryKey: [key] })
      }
      props.onSaved()
      toast.success(t('Saved'))
      props.onClose()
    } catch (error) {
      handleServerError(error)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) props.onClose()
      }}
      title={user ? `${title} · ${user.username}` : title}
      description={t(
        'Overrides the wallet multiplier for each group. Leave blank to use the default.'
      )}
      contentClassName='sm:max-w-4xl'
      footer={
        <>
          <Button
            type='button'
            variant='outline'
            disabled={saving}
            onClick={props.onClose}
          >
            {t('Cancel')}
          </Button>
          <Button type='submit' form={formId} disabled={!data || saving}>
            {saving ? t('Saving...') : submitLabel}
          </Button>
        </>
      }
    >
      {isError && (
        <div className='flex items-center justify-between gap-2' role='alert'>
          {t('Failed to load')}
          <Button variant='outline' onClick={() => void refetch()}>
            {t('Retry')}
          </Button>
        </div>
      )}
      {!data && !isError && <p role='status'>{t('Loading...')}</p>}
      {data && (
        <form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <fieldset disabled={saving} className='min-w-0'>
            <UserGroupRates
              groups={data.groups.data ?? []}
              defaults={data.groups.default_group_rates ?? {}}
              saved={data.saved?.group_rates ?? {}}
              savedLimits={data.saved?.group_limits ?? {}}
              currency={getCurrencyLabel()}
              values={rates}
              limits={limits}
              onChange={(group_rates) =>
                setDraft((prev) => ({ ...(prev ?? values), group_rates }))
              }
              onLimitsChange={(group_limits) =>
                setDraft((prev) => ({ ...(prev ?? values), group_limits }))
              }
            />
          </fieldset>
        </form>
      )}
    </Dialog>
  )
}
