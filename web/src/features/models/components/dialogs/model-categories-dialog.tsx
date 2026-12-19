import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import {
  type ModelCategory,
  type ModelCategoryConfig,
  useModelCategoryConfig,
  useSaveModelCategoryConfig,
} from '@/features/model-categories'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { getLobeIcon } from '@/lib/lobe-icon'

import { ModelCategoryForm } from '../model-category-form'

type Action = { config: ModelCategoryConfig } & (
  | { kind: 'edit'; category?: ModelCategory }
  | { kind: 'delete'; category: ModelCategory }
)

export function ModelCategoriesDialog(props: { onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const query = useModelCategoryConfig(true)
  const save = useSaveModelCategoryConfig()
  // Keep the revision that the user actually reviewed, even across refetches.
  const [action, setAction] = useState<Action>()
  const config = query.data

  function persist(next: ModelCategoryConfig) {
    if (save.isPending) return
    if (next.revision !== config?.revision) {
      toast.error(t('Categories changed. Cancel and reopen the editor.'))
      return
    }
    save.mutate(next, {
      onSuccess: () => {
        toast.success(t('Saved successfully'))
        setAction(undefined)
      },
      onError: (error) => handleServerError(error),
    })
  }

  if (action?.kind === 'edit') {
    const base = action.config
    return (
      <ModelCategoryForm
        category={action.category}
        pending={save.isPending}
        onCancel={() => setAction(undefined)}
        onSave={(value) => {
          const categories = action.category
            ? base.categories.map((item) =>
                item.id === value.id ? value : item
              )
            : [...base.categories, value]
          persist({ ...base, categories })
        }}
      />
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !action) props.onClose()
      }}
      title={t('Category management')}
      footer={
        config &&
        !query.isError && (
          <Button onClick={() => setAction({ kind: 'edit', config })}>
            {t('Add category')}
          </Button>
        )
      }
    >
      {query.isPending && <LoadingState />}
      {query.isError && <ErrorState onRetry={() => void query.refetch()} />}
      {config && !query.isError && config.categories.length === 0 && (
        <EmptyState title={t('No model categories')} />
      )}
      {config && !query.isError && (
        <ul className='divide-y'>
          {[...config.categories]
            .sort((a, b) => a.sort - b.sort)
            .map((category) => (
              <li
                key={category.id}
                className='flex flex-wrap items-center gap-2 py-3'
              >
                <span
                  className='rounded-md border-2 p-1'
                  style={{ borderColor: category.color }}
                >
                  {getLobeIcon(category.icon, 20)}
                </span>
                <div className='min-w-0 flex-1 basis-36'>
                  <p className='font-medium break-all'>{category.name}</p>
                  <p className='text-muted-foreground text-xs'>
                    {t('Sort order')}: {formatNumber(category.sort, locale)} ·{' '}
                    {category.enabled ? t('Enabled') : t('Disabled')}
                    {category.visible &&
                      ` · ${t('Show in API key group selector')}`}
                  </p>
                </div>
                <Button
                  size='sm'
                  variant='outline'
                  onClick={() => setAction({ kind: 'edit', config, category })}
                >
                  {t('Edit')}
                </Button>
                <Button
                  size='sm'
                  variant='destructive'
                  onClick={() =>
                    setAction({ kind: 'delete', config, category })
                  }
                >
                  {t('Delete')}
                </Button>
              </li>
            ))}
        </ul>
      )}
      {action?.kind === 'delete' && (
        <ConfirmDialog
          open
          destructive
          isLoading={save.isPending}
          title={t('Delete category')}
          desc={t('Delete “{{name}}” and remove it from channel overrides?', {
            name: action.category.name,
          })}
          confirmText={t('Delete')}
          onOpenChange={(open) => {
            if (!open && !save.isPending) setAction(undefined)
          }}
          handleConfirm={() => {
            const base = action.config
            const id = action.category.id
            const overrides = Object.fromEntries(
              Object.entries(base.overrides).map(([key, ids]) => [
                key,
                ids.filter((value) => value !== id),
              ])
            )
            persist({
              ...base,
              categories: base.categories.filter((item) => item.id !== id),
              overrides,
            })
          }}
        />
      )}
    </Dialog>
  )
}
