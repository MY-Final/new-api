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
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { useFieldArray, useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import * as z from 'zod'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { getOIDCProviderSettings, updateOIDCProviderSettings } from '../api'
import {
  SettingsForm,
  SettingsFormGrid,
  SettingsFormGridItem,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useResetForm } from '../hooks/use-reset-form'
import type {
  OIDCProviderSettings,
  UpdateOIDCProviderSettingsRequest,
} from '../types'

const clientSchema = z.object({
  client_id: z.string(),
  name: z.string(),
  client_secret: z.string(),
  redirect_uris: z.string(),
  scopes: z.string(),
  has_secret: z.boolean(),
})

const oidcProviderSchema = z.object({
  enabled: z.boolean(),
  issuer: z.string(),
  private_key: z.string(),
  clients: z.array(clientSchema),
})

type OIDCProviderFormInput = z.input<typeof oidcProviderSchema>
type OIDCProviderFormValues = z.output<typeof oidcProviderSchema>

const emptyClient = () => ({
  client_id: '',
  name: '',
  client_secret: '',
  redirect_uris: '',
  scopes: 'openid profile email',
  has_secret: false,
})

const buildFormDefaults = (
  settings: OIDCProviderSettings | undefined
): OIDCProviderFormInput => ({
  enabled: settings?.enabled ?? false,
  issuer: settings?.issuer ?? '',
  private_key: '',
  clients: settings?.clients?.length
    ? settings.clients.map((client) => ({
        client_id: client.client_id,
        name: client.name,
        client_secret: '',
        redirect_uris: client.redirect_uris.join('\n'),
        scopes: client.scopes.join(' '),
        has_secret: client.has_secret,
      }))
    : [emptyClient()],
})

const splitLines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean)

const splitScopes = (value: string) =>
  value
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean)

async function generatePrivateKeyPEM(): Promise<string> {
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair
  const der = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey)
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)))
  const lines = base64.match(/.{1,64}/g)?.join('\n') ?? base64
  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`
}

function generateClientSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  )
}

export function OIDCProviderSection() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const settingsQuery = useQuery({
    queryKey: ['oidc-provider-settings'],
    queryFn: async () => {
      const response = requireServerSuccess(await getOIDCProviderSettings())
      return response.data
    },
  })
  const updateMutation = useMutation({
    mutationFn: async (request: UpdateOIDCProviderSettingsRequest) =>
      requireServerSuccess(await updateOIDCProviderSettings(request)),
    onSuccess: (response) => {
      queryClient.setQueryData(['oidc-provider-settings'], response.data)
      toast.success(t('Setting updated successfully'))
    },
    onError: (error: Error) => {
      handleServerError(error, t('Failed to update setting'))
    },
  })

  const formDefaults = useMemo(
    () => buildFormDefaults(settingsQuery.data),
    [settingsQuery.data]
  )
  const form = useForm<OIDCProviderFormInput, unknown, OIDCProviderFormValues>({
    resolver: zodResolver(oidcProviderSchema),
    defaultValues: formDefaults,
  })
  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: 'clients',
  })
  useResetForm(form, formDefaults)

  const watchedClients = useWatch({ control: form.control, name: 'clients' })
  const privateKeyValue = useWatch({
    control: form.control,
    name: 'private_key',
  })

  useEffect(() => {
    if (settingsQuery.isError) {
      handleServerError(
        settingsQuery.error as Error,
        t('Failed to load settings')
      )
    }
  }, [settingsQuery.isError, settingsQuery.error, t])

  const onSubmit = async (values: OIDCProviderFormValues) => {
    const request: UpdateOIDCProviderSettingsRequest = {
      enabled: values.enabled,
      issuer: values.issuer.trim(),
      clients: values.clients.map((client) => ({
        client_id: client.client_id.trim(),
        name: client.name.trim(),
        client_secret: client.client_secret.trim() || undefined,
        redirect_uris: splitLines(client.redirect_uris),
        scopes: splitScopes(client.scopes),
      })),
      private_key: values.private_key.trim() || undefined,
    }
    try {
      await updateMutation.mutateAsync(request)
    } catch {
      // The mutation reports the error once. Keep the draft for retry.
    }
  }

  if (settingsQuery.isLoading) {
    return (
      <SettingsSection title={t('OIDC Provider')}>
        <div className='text-muted-foreground py-8 text-center text-sm'>
          {t('Loading...')}
        </div>
      </SettingsSection>
    )
  }

  let privateKeyDescription = t(
    'No signing key is configured yet. Click Generate key or paste an RSA private key in PKCS#8 format.'
  )
  if (privateKeyValue?.trim()) {
    privateKeyDescription = t(
      'A new RSA signing key will be saved. The private key is never returned by the API.'
    )
  } else if (settingsQuery.data?.has_private_key) {
    privateKeyDescription = t(
      'A signing key is already configured. Leave this field empty to keep it unchanged.'
    )
  }

  return (
    <SettingsSection title={t('OIDC Provider')}>
      <Alert>
        <AlertTitle>{t('OpenID Connect identity provider')}</AlertTitle>
        <AlertDescription className='text-sm leading-relaxed'>
          {t(
            'Allow other applications to sign in with New API accounts through OIDC. Configure the issuer URL, clients, and signing key below; environment variables are no longer required.'
          )}
        </AlertDescription>
      </Alert>

      <Form {...form}>
        <SettingsForm onSubmit={form.handleSubmit(onSubmit)}>
          <SettingsPageFormActions
            onSave={form.handleSubmit(onSubmit)}
            isSaving={updateMutation.isPending}
          />

          <FormField
            control={form.control}
            name='enabled'
            render={({ field }) => (
              <SettingsSwitchItem>
                <SettingsSwitchContent>
                  <FormLabel>{t('Enable OIDC provider')}</FormLabel>
                  <FormDescription>
                    {t(
                      'Publish the OIDC discovery, authorization, token, userinfo, and JWKS endpoints.'
                    )}
                  </FormDescription>
                </SettingsSwitchContent>
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                </FormControl>
              </SettingsSwitchItem>
            )}
          />

          <FormField
            control={form.control}
            name='issuer'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Issuer URL')}</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    placeholder='https://accounts.example.com'
                    autoComplete='off'
                  />
                </FormControl>
                <FormDescription>
                  {t(
                    'Public HTTPS origin of this New API site, without a trailing slash. It must match the issuer configured in the client application.'
                  )}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name='private_key'
            render={({ field }) => (
              <FormItem data-settings-form-span='full'>
                <div className='flex flex-wrap items-center justify-between gap-2'>
                  <FormLabel>{t('Signing private key (PEM)')}</FormLabel>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={async () => {
                      try {
                        const pem = await generatePrivateKeyPEM()
                        form.setValue('private_key', pem, {
                          shouldDirty: true,
                          shouldValidate: true,
                        })
                      } catch {
                        toast.error(t('Failed to generate private key'))
                      }
                    }}
                  >
                    {t('Generate key')}
                  </Button>
                </div>
                <FormControl>
                  <Textarea
                    {...field}
                    rows={6}
                    className='font-mono text-xs'
                    spellCheck={false}
                    placeholder={
                      settingsQuery.data?.has_private_key
                        ? t('Leave empty to keep the existing signing key')
                        : '-----BEGIN PRIVATE KEY-----'
                    }
                  />
                </FormControl>
                <FormDescription>{privateKeyDescription}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <SettingsFormGridItem span='full' className='space-y-3'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div>
                <h4 className='text-sm font-medium'>{t('OIDC clients')}</h4>
                <p className='text-muted-foreground text-xs'>
                  {t(
                    'Register each application that will use New API as its OIDC identity provider.'
                  )}
                </p>
              </div>
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() => append(emptyClient())}
              >
                {t('Add client')}
              </Button>
            </div>

            <div className='space-y-4'>
              {fields.map((item, index) => (
                <div
                  key={item.id}
                  className='border-border/70 space-y-4 rounded-xl border p-4'
                >
                  <div className='flex items-center justify-between gap-2'>
                    <span className='text-sm font-medium'>
                      {t('Client')} #{index + 1}
                    </span>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      disabled={fields.length <= 1}
                      onClick={() => remove(index)}
                    >
                      {t('Remove')}
                    </Button>
                  </div>

                  <SettingsFormGrid className='lg:grid-cols-2'>
                    <FormField
                      control={form.control}
                      name={`clients.${index}.client_id`}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('Client ID')}</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              placeholder='kunrouterai'
                              autoComplete='off'
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name={`clients.${index}.name`}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('Client name')}</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              placeholder='KunrouterAI'
                              autoComplete='off'
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name={`clients.${index}.client_secret`}
                      render={({ field }) => (
                        <FormItem>
                          <div className='flex items-center justify-between gap-2'>
                            <FormLabel>{t('Client secret')}</FormLabel>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() =>
                                form.setValue(
                                  `clients.${index}.client_secret`,
                                  generateClientSecret(),
                                  { shouldDirty: true, shouldValidate: true }
                                )
                              }
                            >
                              {t('Generate secret')}
                            </Button>
                          </div>
                          <FormControl>
                            <Input
                              {...field}
                              className='font-mono text-xs'
                              autoComplete='off'
                              spellCheck={false}
                              placeholder={
                                watchedClients?.[index]?.has_secret
                                  ? t('Leave empty to keep the existing secret')
                                  : t('At least 32 characters')
                              }
                            />
                          </FormControl>
                          <FormDescription>
                            {watchedClients?.[index]?.has_secret
                              ? t(
                                  'A secret is already configured. It is only stored as a SHA-256 digest.'
                                )
                              : t(
                                  'Copy this secret to the client application. New API stores only its SHA-256 digest.'
                                )}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name={`clients.${index}.scopes`}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t('Scopes')}</FormLabel>
                          <FormControl>
                            <Input
                              {...field}
                              placeholder='openid profile email'
                              autoComplete='off'
                            />
                          </FormControl>
                          <FormDescription>
                            {t(
                              'Supported values: openid, profile, email. Separate with spaces or commas.'
                            )}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name={`clients.${index}.redirect_uris`}
                      render={({ field }) => (
                        <FormItem className='lg:col-span-2'>
                          <FormLabel>{t('Redirect URIs')}</FormLabel>
                          <FormControl>
                            <Textarea
                              {...field}
                              rows={3}
                              className='font-mono text-xs'
                              spellCheck={false}
                              placeholder='https://shop.example.com/api/v1/auth/newapi/callback'
                            />
                          </FormControl>
                          <FormDescription>
                            {t(
                              'One callback URL per line. HTTPS is required except for localhost.'
                            )}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </SettingsFormGrid>
                </div>
              ))}
            </div>
          </SettingsFormGridItem>
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
