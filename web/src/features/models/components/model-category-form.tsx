import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { LobeIconField } from '@/components/lobe-icon-field'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { getAllModels } from '@/features/channels/api'
import type { ModelCategory } from '@/features/model-categories'
import { requireServerSuccess } from '@/lib/server-error-message'

import { categorySchema } from '../lib/model-category-form'

export function ModelCategoryForm(props: {
  category?: ModelCategory
  pending: boolean
  onCancel: () => void
  onSave: (value: ModelCategory) => void
}) {
  const { t } = useTranslation()
  const category = props.category
  const form = useForm({
    resolver: zodResolver(categorySchema(t)),
    defaultValues: {
      name: category?.name ?? '',
      icon: category?.icon ?? '',
      color: category?.color ?? '#2563EB',
      sort: category?.sort ?? 0,
      enabled: category?.enabled ?? true,
      visible: category?.visible ?? true,
      models: category?.models ?? [],
      patterns: category?.patterns.join('\n') ?? '',
    },
  })
  const models = useQuery({
    queryKey: ['all-models'],
    queryFn: async () => requireServerSuccess(await getAllModels()),
    select: (response) =>
      response.data?.map(({ id }) => ({ label: id, value: id })),
  })

  return (
    <Dialog
      open
      title={category ? t('Edit category') : t('Add category')}
      onOpenChange={(open) => {
        if (!open && !props.pending) props.onCancel()
      }}
      footer={
        <>
          <Button
            variant='outline'
            disabled={props.pending}
            onClick={props.onCancel}
          >
            {t('Cancel')}
          </Button>
          <Button
            type='submit'
            form='model-category-form'
            disabled={props.pending}
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      <Form {...form}>
        <form
          id='model-category-form'
          noValidate
          onSubmit={form.handleSubmit((value) => {
            const id =
              category?.id ??
              crypto.randomUUID?.() ??
              crypto.getRandomValues(new Uint32Array(4)).join('-')
            const patterns = value.patterns
              .split('\n')
              .map((item) => item.trim())
              .filter(Boolean)
            props.onSave({ ...value, id, patterns: [...new Set(patterns)] })
          })}
        >
          <fieldset
            disabled={props.pending}
            className='grid min-w-0 gap-4 sm:grid-cols-2'
          >
            <FormField
              control={form.control}
              name='name'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Name')}</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='sort'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Sort order')}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type='number'
                      value={Number.isNaN(field.value) ? '' : field.value}
                      onChange={(event) =>
                        field.onChange(event.target.valueAsNumber)
                      }
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='icon'
              render={({ field }) => (
                <FormItem className='min-w-0'>
                  <FormLabel>{t('Icon')}</FormLabel>
                  <FormControl>
                    <LobeIconField
                      value={field.value}
                      onChange={field.onChange}
                    />
                  </FormControl>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='color'
              render={({ field }) => (
                <FormItem className='self-start'>
                  <FormLabel>{t('Color')}</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder='#2563EB' />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {(['enabled', 'visible'] as const).map((name) => (
              <FormField
                key={name}
                control={form.control}
                name={name}
                render={({ field }) => (
                  <FormItem className='flex items-center gap-2'>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <FormLabel>
                      {name === 'enabled'
                        ? t('Enabled')
                        : t('Show in API key group selector')}
                    </FormLabel>
                  </FormItem>
                )}
              />
            ))}
            <FormField
              control={form.control}
              name='patterns'
              render={({ field }) => (
                <FormItem className='sm:col-span-2'>
                  <FormLabel>{t('Model patterns')}</FormLabel>
                  <FormControl>
                    <Textarea {...field} placeholder='gpt-*' />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'One pattern per line. Matching ignores case. Only * is a wildcard.'
                    )}
                  </FormDescription>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='models'
              render={({ field }) => (
                <FormItem className='min-w-0 sm:col-span-2'>
                  <FormLabel>{t('Exact model names')}</FormLabel>
                  <FormControl>
                    <MultiSelect
                      allowCreate
                      options={models.data ?? []}
                      selected={field.value}
                      onChange={field.onChange}
                      placeholder={t('Select or enter models')}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </fieldset>
        </form>
      </Form>
    </Dialog>
  )
}
