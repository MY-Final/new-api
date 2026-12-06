import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { MultiSelect } from '@/components/multi-select'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { useApiAddresses } from '../../hooks/use-api-addresses'
import {
  buildMagpieImportURL,
  fetchMagpieModels,
} from '../../lib/magpie-import'

interface MagpieImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  apiKeyName: string
  tokenKey: string
}

export function MagpieImportDialog(props: MagpieImportDialogProps) {
  const { t } = useTranslation()
  const { addresses, loading } = useApiAddresses()
  const currentDomain = window.location.origin
  const [address, setAddress] = useState(currentDomain)
  const [name, setName] = useState(props.apiKeyName)
  const [selectedModels, setSelectedModels] = useState<string[]>([])
  const {
    data: models = [],
    isLoading: modelsLoading,
    error: modelsError,
  } = useQuery({
    queryKey: ['user-models-magpie', address, props.tokenKey],
    queryFn: ({ signal }) => fetchMagpieModels(address, props.tokenKey, signal),
    enabled: props.open && Boolean(address && props.tokenKey),
    staleTime: 5 * 60 * 1000,
  })
  const modelOptions = useMemo(
    () => models.map((value) => ({ value, label: value })),
    [models]
  )
  const addressOptions = useMemo(() => {
    const options = addresses.map((item) => ({
      value: item.url,
      label: item.route ? `${item.route} · ${item.url}` : item.url,
    }))
    if (!options.some((item) => item.value === currentDomain)) {
      options.unshift({
        value: currentDomain,
        label: `${t('Current domain')} · ${currentDomain}`,
      })
    }
    return options
  }, [addresses, currentDomain, t])

  useEffect(() => {
    if (props.open) {
      setName(props.apiKeyName)
      setSelectedModels([])
      setAddress(currentDomain)
    }
  }, [props.open, props.apiKeyName, currentDomain])

  const handleSubmit = () => {
    if (!name.trim()) {
      toast.warning(t('Please enter a name'))
      return
    }
    if (!address) {
      toast.warning(t('Please select an API address'))
      return
    }
    const url = buildMagpieImportURL({
      name: name.trim(),
      address,
      key: props.tokenKey,
      models: selectedModels,
    })
    try {
      window.open(url, '_blank', 'noopener,noreferrer')
      props.onOpenChange(false)
    } catch {
      toast.error(t('Unable to open Magpie. Please make sure it is installed.'))
    }
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t('Import to Magpie')}
      description={t(
        'Magpie will preview the provider before saving. The current API key is filled in automatically.'
      )}
      contentClassName='sm:max-w-md'
      contentHeight='auto'
      bodyClassName='space-y-4'
      footer={
        <>
          <Button variant='outline' onClick={() => props.onOpenChange(false)}>
            {t('Cancel')}
          </Button>
          <Button onClick={handleSubmit} disabled={loading || !address}>
            {t('Open Magpie')}
          </Button>
        </>
      }
    >
      <div className='space-y-4'>
        <div className='space-y-2'>
          <Label htmlFor='magpie-name'>{t('Name')}</Label>
          <Input
            id='magpie-name'
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className='space-y-2'>
          <Label htmlFor='magpie-address'>{t('API Address')}</Label>
          <Combobox
            id='magpie-address'
            aria-label={t('API Address')}
            options={addressOptions}
            value={address}
            onValueChange={(value) => setAddress(value ?? '')}
            placeholder={t('Select an API address')}
          />
        </div>
        <div className='space-y-2'>
          <Label htmlFor='magpie-model'>{t('Models')}</Label>
          <MultiSelect
            id='magpie-model'
            options={modelOptions}
            selected={selectedModels}
            onChange={setSelectedModels}
            allowCreate
            disabled={modelsLoading}
            placeholder={t('Select models or add custom ones')}
            emptyText={
              modelsError ? t('Failed to load models') : t('No models found')
            }
          />
        </div>
        <Alert>
          <AlertDescription>
            {t(
              'The import link contains your API key. Only open it on a trusted device and do not share it.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    </Dialog>
  )
}
