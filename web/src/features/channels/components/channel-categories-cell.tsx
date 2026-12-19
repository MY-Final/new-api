import { Pencil } from 'lucide-react'
import { useContext, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { BadgeListCell } from '@/components/data-table'
import { Dialog } from '@/components/dialog'
import { MultiSelect } from '@/components/multi-select'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
  type ModelCategoryConfig,
  resolveChannelCategories,
  useModelCategoryConfig,
  useSaveModelCategoryConfig,
} from '@/features/model-categories'
import { hasPermission } from '@/lib/admin-permissions'
import { handleServerError } from '@/lib/handle-server-error'
import { getLobeIcon } from '@/lib/lobe-icon'
import { useAuthStore } from '@/stores/auth-store'

import { isTagAggregateRow, parseModelsList } from '../lib/channel-utils'
import type { Channel } from '../types'
import { ChannelRowActionsLayoutContext } from './channel-row-actions-context'
import { useChannels } from './channels-provider'

export function ChannelCategoriesCell(props: { channel: Channel }) {
  const { t } = useTranslation()
  const user = useAuthStore((state) => state.auth.user)
  const layout = useContext(ChannelRowActionsLayoutContext)
  const channel = props.channel
  const canRead =
    !isTagAggregateRow(channel) &&
    channel.id > 0 &&
    hasPermission(user, 'channel', 'read')
  const query = useModelCategoryConfig(canRead)
  const [editing, setEditing] = useState<ModelCategoryConfig | null>(null)
  if (!canRead) return null
  if (!query.data) {
    if (query.isError) {
      return (
        <Button variant='ghost' size='sm' onClick={() => void query.refetch()}>
          {t('Retry')}
        </Button>
      )
    }
    return <Skeleton className='h-5 w-24' aria-label={t('Loading...')} />
  }

  const config = query.data
  const canEdit = hasPermission(user, 'channel', 'write')
  const mode =
    config.overrides[channel.id] === undefined ? t('Auto') : t('Manual')
  const categories = resolveChannelCategories(
    config,
    channel.id,
    parseModelsList(channel.models)
  )
  return (
    <div className='flex min-w-0 flex-wrap items-center gap-2 text-xs'>
      {layout === 'card' && (
        <span className='text-muted-foreground'>{t('Model categories')}</span>
      )}
      {canEdit ? (
        <Button
          variant='outline'
          size='xs'
          aria-haspopup='dialog'
          onClick={() => setEditing(config)}
        >
          <Pencil aria-hidden='true' />
          <span className='sr-only'>{t('Model categories')}:</span>
          {mode}
        </Button>
      ) : (
        <span>{mode}</span>
      )}
      <BadgeListCell
        expandable
        expandLabel={t('Model categories')}
        items={categories.map((category) => (
          <StatusBadge
            key={category.id}
            label={category.name}
            size='sm'
            copyable={false}
            style={{ borderColor: category.color }}
            className='max-w-32 gap-1 border'
          >
            {category.icon && getLobeIcon(category.icon, 14)}
            <span className='truncate'>{category.name}</span>
          </StatusBadge>
        ))}
      />
      {canEdit && editing && (
        <ChannelCategoriesDialog
          channel={channel}
          config={editing}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}

function ChannelCategoriesDialog(props: {
  channel: Channel
  config: ModelCategoryConfig
  onClose: () => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const { sensitiveVisible } = useChannels()
  const save = useSaveModelCategoryConfig()
  const config = props.config
  const channel = props.channel
  const override = config.overrides[channel.id]
  const matches = resolveChannelCategories(
    { ...config, overrides: {} },
    channel.id,
    parseModelsList(channel.models)
  ).map((category) => category.id)
  const [automatic, setAutomatic] = useState(override === undefined)
  const [selected, setSelected] = useState(override ?? matches)

  function submit() {
    const overrides = { ...config.overrides }
    if (automatic) delete overrides[channel.id]
    else overrides[channel.id] = selected
    save.mutate(
      { ...config, overrides },
      {
        onSuccess: () => {
          toast.success(t('Saved successfully'))
          props.onClose()
        },
        onError: (error) => handleServerError(error, t('Failed to save')),
      }
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) props.onClose()
      }}
      title={t('Model categories')}
      description={sensitiveVisible ? channel.name : undefined}
      contentClassName='sm:max-w-md'
      bodyClassName='space-y-3'
      footer={
        <>
          <Button
            variant='outline'
            disabled={save.isPending}
            onClick={props.onClose}
          >
            {t('Cancel')}
          </Button>
          <Button disabled={save.isPending} onClick={submit}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <Label>
        <Checkbox
          checked={automatic}
          onCheckedChange={setAutomatic}
          disabled={save.isPending}
        />
        {t('Match categories automatically by model name')}
      </Label>
      <Label htmlFor={id}>{t('Model categories')}</Label>
      <MultiSelect
        id={id}
        options={config.categories
          .filter((category) => category.enabled)
          .sort((a, b) => a.sort - b.sort)
          .map((category) => ({ value: category.id, label: category.name }))}
        selected={automatic ? matches : selected}
        onChange={setSelected}
        disabled={automatic || save.isPending}
        placeholder={t('None')}
      />
    </Dialog>
  )
}
