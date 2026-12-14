import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { StaticDataTable } from '@/components/data-table/static/static-data-table'
import { Dialog } from '@/components/dialog'
import { GroupMultiplierBadge } from '@/components/group-badge'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Input } from '@/components/ui/input'
import { UserGroupRates } from '@/features/users/components/user-group-rates'
import { api } from '@/lib/api'
import { getCurrencyLabel } from '@/lib/currency'
import {
  formatNumber,
  formatQuota,
  parseQuotaFromDollars,
  quotaUnitsToDollars,
} from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

type Member = {
  id: number
  username: string
  rate: number
  limits: { rpm: number; daily_quota: number }
}
type GroupData = {
  items: Member[]
  total: number
  channels: string[] | null
  models: string[] | null
}

export function GroupUsers({
  groups,
  selected,
  onSelect,
}: {
  groups: string[]
  selected: string
  onSelect: (group: string) => void
}) {
  const { t } = useTranslation()
  const group = groups.includes(selected) ? selected : groups[0]
  const [keyword, setKeyword] = useState('')
  const [overrides, setOverrides] = useState(false)
  const [page, setPage] = useState(1)
  const [member, setMember] = useState<Member>()
  const { data, isLoading, isError } = useQuery({
    queryKey: ['group-users', group, keyword, overrides, page],
    enabled: !!group,
    queryFn: async () =>
      requireServerSuccess(
        (
          await api.get<{ success: boolean; data: GroupData }>(
            '/api/option/group_users',
            { params: { group, keyword, overrides, p: page, size: 20 } }
          )
        ).data
      ).data,
  })
  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap gap-2'>
        <Combobox
          options={groups.map((name) => ({ label: name, value: name }))}
          className='w-56'
          aria-label={t('Select a group')}
          value={group ?? null}
          onValueChange={(value) => {
            onSelect(value ?? '')
            setPage(1)
          }}
          placeholder={t('Select a group')}
        />
        <Input
          type='search'
          className='max-w-xs'
          value={keyword}
          onChange={(e) => {
            setKeyword(e.target.value)
            setPage(1)
          }}
          placeholder={t('Search by username or ID')}
        />
        <Button
          variant={overrides ? 'default' : 'outline'}
          aria-pressed={overrides}
          onClick={() => {
            setOverrides(!overrides)
            setPage(1)
          }}
        >
          {t('Overrides only')}
        </Button>
      </div>
      {data && (
        <div className='space-y-1 rounded-lg border p-3 text-sm'>
          <div className='break-words'>
            <Link
              className='text-primary underline'
              to='/channels'
              search={{ group: [group] }}
            >
              {t('Channels')}
            </Link>{' '}
            · {data.channels?.join(', ') || '—'}
          </div>
          <Link
            className='text-primary underline'
            to='/system-settings/security/$section'
            params={{ section: 'rate-limit' }}
          >
            {t('Rate Limiting')}
          </Link>
          <details>
            <summary className='cursor-pointer'>
              {t('Models')} · {formatNumber(data.models?.length ?? 0)}
            </summary>
            <p className='text-muted-foreground mt-2 break-words'>
              {data.models?.join(', ')}
            </p>
          </details>
        </div>
      )}
      {isError && t('Failed to load')}
      <StaticDataTable
        data={data?.items ?? []}
        getRowKey={(row) => row.id}
        emptyContent={isLoading ? t('Loading...') : t('No results')}
        columns={[
          {
            id: 'name',
            header: t('User'),
            cell: (row) => `${row.username} · #${row.id}`,
          },
          {
            id: 'price',
            header: t('User Exclusive Ratio'),
            cell: (row) =>
              row.rate ? (
                <GroupMultiplierBadge ratio={row.rate} />
              ) : (
                t('Default')
              ),
          },
          {
            id: 'rpm',
            header: t('RPM'),
            cell: (row) =>
              row.limits.rpm ? formatNumber(row.limits.rpm) : t('Default'),
          },
          {
            id: 'daily',
            header: t('Daily limit'),
            cell: (row) =>
              row.limits.daily_quota
                ? formatQuota(row.limits.daily_quota)
                : t('Unlimited'),
          },
          {
            id: 'actions',
            header: t('Actions'),
            cell: (row) => (
              <Button
                size='sm'
                variant='outline'
                onClick={() => setMember(row)}
              >
                {t('Edit')}
              </Button>
            ),
          },
        ]}
      />
      <div className='flex items-center justify-end gap-2'>
        <Button
          variant='outline'
          disabled={page === 1}
          onClick={() => setPage(page - 1)}
        >
          {t('Previous')}
        </Button>
        <Button
          variant='outline'
          disabled={20 * page >= (data?.total ?? 0)}
          onClick={() => setPage(page + 1)}
        >
          {t('Next')}
        </Button>
      </div>
      {member && group && (
        <EditMember
          group={group}
          member={member}
          close={() => setMember(undefined)}
        />
      )}
    </div>
  )
}

function EditMember({
  member,
  group,
  close,
}: {
  member: Member
  group: string
  close: () => void
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [saving, setSaving] = useState(false)
  const [rates, setRates] = useState<Record<string, string>>({
    [group]: String(member.rate || ''),
  })
  const [limits, setLimits] = useState<
    Record<string, { rpm: string; daily: string }>
  >({
    [group]: {
      rpm: String(member.limits.rpm || ''),
      daily: String(quotaUnitsToDollars(member.limits.daily_quota) || ''),
    },
  })
  const save = async () => {
    const daily = Number(limits[group].daily)
    const quota = parseQuotaFromDollars(daily)
    if (daily > 0 && (!Number.isSafeInteger(quota) || quota < 1)) {
      toast.error(t('Invalid parameters'))
      return
    }
    setSaving(true)
    try {
      requireServerSuccess(
        (
          await api.put('/api/option/group_users', {
            id: member.id,
            group,
            rate: rates[group] ? Number(rates[group]) : null,
            limits: { rpm: Number(limits[group].rpm), daily_quota: quota },
          })
        ).data
      )
      for (const key of ['group-users', 'users', 'pricing', 'user-groups']) {
        void client.invalidateQueries({ queryKey: [key] })
      }
      toast.success(t('Saved'))
      close()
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
        if (!open) close()
      }}
      title={`${t('User Exclusive Ratio')} · ${t('Spending limits')} · ${member.username}`}
      contentClassName='sm:max-w-4xl'
      contentHeight='auto'
      footer={
        <Button form='group-user' type='submit' disabled={saving}>
          {t('Save changes')}
        </Button>
      }
    >
      <form
        id='group-user'
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <UserGroupRates
          groups={[group]}
          saved={{}}
          savedLimits={{}}
          defaults={{}}
          currency={getCurrencyLabel()}
          values={rates}
          limits={limits}
          onChange={setRates}
          onLimitsChange={setLimits}
        />
      </form>
    </Dialog>
  )
}
