import { skipToken, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { KeyRound, PlugZap } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Label } from '@/components/ui/label'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { getApiKey, getApiKeys } from '../../api'
import { useApiAddresses } from '../../hooks/use-api-addresses'
import { useKeyModels } from '../../hooks/use-key-models'
import {
  canConnect,
  clients,
  connectBaseUrl,
  selectedModels,
  type ConnectClient,
} from '../../lib/quick-connect'
import { ClientConfiguration } from './client-configuration'

interface QuickConnectDialogProps {
  initialKeyId?: number
  onClose: () => void
  onCreate: () => void
}

export function QuickConnectDialog(props: QuickConnectDialogProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const userId = useAuthStore((state) => state.auth.user?.id)
  const { addresses, loading } = useApiAddresses('relay')
  const [keyId, setKeyId] = useState(props.initialKeyId)
  const [client, setClient] = useState<ConnectClient>('cURL')
  const [address, setAddress] = useState('')
  const [selection, setSelection] = useState<string[]>()
  const keys = useInfiniteQuery({
    queryKey: ['quick-connect', userId, 'keys'],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const page = requireServerSuccess(
        await getApiKeys({ p: pageParam, size: 100 })
      ).data
      if (!page) throw new Error('Failed to load API keys')
      return page
    },
    getNextPageParam: (page) =>
      page.items?.length && page.page * page.page_size < page.total
        ? page.page + 1
        : undefined,
    enabled: Boolean(userId),
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
  })
  const items = keys.data?.pages.flatMap((page) => page.items ?? []) ?? []
  const missingId =
    keyId && !items.some((item) => item.id === keyId) ? keyId : undefined
  const selected = useQuery({
    queryKey: ['quick-connect', userId, 'key', missingId],
    enabled: Boolean(userId && missingId && keys.isSuccess && keys.hasNextPage),
    queryFn: missingId
      ? async () =>
          requireServerSuccess(await getApiKey(missingId)).data ?? null
      : skipToken,
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
  })
  if (selected.data) items.unshift(selected.data)
  const now = Math.max(keys.dataUpdatedAt, selected.dataUpdatedAt)
  const available = items.filter((item) => canConnect(item, now))
  const key = keyId ? available.find((item) => item.id === keyId) : available[0]
  const models = useKeyModels(key, client)
  const availableModels = models.data ?? []
  const chosen = selectedModels(availableModels, selection)
  const model = chosen[0]
  const endpoints = new Map<string, string>()
  for (const endpoint of addresses) {
    const base = connectBaseUrl(endpoint.url)
    if (base && !endpoints.has(base)) {
      endpoints.set(base, endpoint.route ? `${endpoint.route} · ${base}` : base)
    }
  }
  const baseUrl = endpoints.has(address)
    ? address
    : endpoints.keys().next().value
  const pending = keys.isLoading || selected.isLoading || loading
  const failed = keys.isError || selected.isError

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={
        <span className='flex items-center gap-2'>
          <PlugZap className='size-4' aria-hidden='true' />
          {t('Quick connect')}
        </span>
      }
      description={t(
        'Choose a client, API key and model to generate your configuration.'
      )}
      contentClassName='sm:max-w-2xl'
      bodyClassName='space-y-4'
    >
      {pending && <LoadingState />}
      {failed && (
        <ErrorState
          title={t('Failed to load API keys')}
          onRetry={() =>
            selected.isError ? void selected.refetch() : void keys.refetch()
          }
        />
      )}
      {!pending && !failed && (
        <>
          <div className='grid min-w-0 gap-3 sm:grid-cols-2'>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='connect-client'>{t('Client')}</Label>
              <Combobox
                id='connect-client'
                aria-label={t('Client')}
                options={clients.map((name) => ({ value: name, label: name }))}
                value={client}
                onValueChange={(value: string | null) => {
                  const selectedClient = clients.find((name) => name === value)
                  if (selectedClient) setClient(selectedClient)
                }}
              />
            </div>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='connect-endpoint'>{t('API address')}</Label>
              <Combobox
                id='connect-endpoint'
                aria-label={t('API address')}
                options={[...endpoints].map(([value, label]) => ({
                  value,
                  label,
                }))}
                value={baseUrl ?? null}
                disabled={!baseUrl}
                onValueChange={(value) => setAddress(value ?? '')}
                placeholder={t('Select an API address')}
              />
            </div>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='connect-key'>{t('API Key')}</Label>
              <Combobox
                id='connect-key'
                aria-label={t('API Key')}
                options={available.map((item) => ({
                  value: String(item.id),
                  label: `${item.name} · ${item.group || t('Default group')} · #${item.id}`,
                }))}
                value={key ? String(key.id) : null}
                onValueChange={(value) => {
                  setKeyId(Number(value))
                  setSelection(undefined)
                }}
                disabled={!available.length}
                placeholder={t('Select API key')}
              />
            </div>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='connect-model'>{t('Primary Model')}</Label>
              <Combobox
                id='connect-model'
                aria-label={t('Primary Model')}
                options={chosen.map((name) => ({
                  value: name,
                  label: name,
                }))}
                disabled={!model}
                value={model ?? null}
                onValueChange={(value) => {
                  if (!value) return
                  setSelection([
                    value,
                    ...chosen.filter((name) => name !== value),
                  ])
                }}
                placeholder={
                  models.isLoading ? t('Loading...') : t('No models selected')
                }
              />
            </div>
            {availableModels.length > 0 && (
              <div className='grid min-w-0 gap-1.5 sm:col-span-2'>
                <div className='flex flex-wrap items-center justify-between gap-1'>
                  <Label htmlFor='connect-models'>
                    {t('Models')}
                    <span className='text-muted-foreground text-xs tabular-nums'>
                      {formatNumber(chosen.length, locale)} /{' '}
                      {formatNumber(availableModels.length, locale)}
                    </span>
                  </Label>
                  <div className='flex gap-1'>
                    <Button
                      variant='ghost'
                      size='sm'
                      disabled={chosen.length === availableModels.length}
                      onClick={() =>
                        setSelection([
                          ...new Set([...chosen, ...availableModels]),
                        ])
                      }
                    >
                      {t('Select all')}
                    </Button>
                    <Button
                      variant='ghost'
                      size='sm'
                      disabled={!chosen.length}
                      onClick={() => setSelection([])}
                    >
                      {t('Clear all')}
                    </Button>
                  </div>
                </div>
                <MultiSelect
                  id='connect-models'
                  options={availableModels.map((name) => ({
                    value: name,
                    label: name,
                  }))}
                  selected={chosen}
                  onChange={setSelection}
                  placeholder={t('Select models')}
                  maxVisibleChips={3}
                />
                {!model && (
                  <p className='text-muted-foreground text-xs'>
                    {t('Please select at least one model')}
                  </p>
                )}
              </div>
            )}
          </div>
          {keys.hasNextPage && (
            <Button
              variant='outline'
              size='sm'
              disabled={keys.isFetchingNextPage}
              onClick={() => void keys.fetchNextPage()}
            >
              {t('Load more')}
            </Button>
          )}
          {!key && (
            <EmptyState
              icon={KeyRound}
              className='min-h-36'
              title={t('No usable API key selected')}
              action={
                <Button onClick={props.onCreate}>{t('Create API Key')}</Button>
              }
            />
          )}
          {key && !baseUrl && (
            <ErrorState
              className='min-h-32'
              title={t('Use an HTTPS or localhost API address.')}
            />
          )}
          {key && models.isError && (
            <ErrorState
              className='min-h-32'
              title={t('Failed to load models')}
              onRetry={() => void models.refetch()}
            />
          )}
          {key && models.isSuccess && !availableModels.length && (
            <EmptyState
              className='min-h-32'
              title={t('No models found')}
              description={t(
                'Try a different client or check the key’s group and model restrictions.'
              )}
            />
          )}
          {baseUrl && key && model && !models.isError && (
            <ClientConfiguration
              key={JSON.stringify([userId, key.id, baseUrl, client])}
              apiKey={key}
              models={chosen}
              baseUrl={baseUrl}
              client={client}
            />
          )}
        </>
      )}
    </Dialog>
  )
}
