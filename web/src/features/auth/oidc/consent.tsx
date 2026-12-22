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
import { useMutation, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

const endpoint = '/api/oidc/consent'
const consentSchema = z.object({
  name: z.string(),
  origin: z.string().url(),
  scopes: z.array(z.string()),
  username: z.string(),
  confirmation: z.string().min(1),
})

export function OidcConsent(props: { flow: string }) {
  const { t } = useTranslation()
  const request = useQuery({
    queryKey: ['oidc-consent', props.flow],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
    queryFn: async ({ signal }) => {
      const response = await api.post(
        endpoint,
        { flow: props.flow },
        { signal }
      )
      return consentSchema.parse(requireServerSuccess(response.data).data)
    },
  })
  const data = request.data
  const decision = useMutation({
    retry: false,
    meta: { errorToast: false },
    mutationFn: async (approve: boolean) => {
      if (!data) return
      const result = await api.post(
        endpoint,
        { flow: props.flow, approve, confirmation: data.confirmation },
        { singleUseAuthorization: true }
      )
      const target = new URL(
        requireServerSuccess(result.data).data.callback_url
      )
      if (target.origin !== data.origin || target.username || target.password) {
        throw new Error(t('Invalid authorization callback.'))
      }
      window.location.replace(target.href)
    },
  })
  if (request.isPending) return <LoadingState />
  if (!data || decision.isError || window.self !== window.top) {
    return (
      <ErrorState
        title={t(
          'This authorization request is invalid or expired. Start again in the requesting app.'
        )}
      />
    )
  }
  return (
    <ConsentDialog
      data={data}
      pending={decision.isPending || decision.isSuccess}
      decide={decision.mutate}
    />
  )
}

export function ConsentDialog(props: {
  data: z.infer<typeof consentSchema>
  pending: boolean
  decide: (approve: boolean) => void
}) {
  const { t } = useTranslation()
  const { name, username, origin, scopes } = props.data
  const fields = [t('User ID')]
  if (scopes.includes('profile')) fields.push(t('Username'))
  if (scopes.includes('email')) fields.push(t('Email address'))
  return (
    <ConfirmDialog
      open
      title={t('Authorize sign-in to {{app}}?', { app: name })}
      desc={
        <div className='space-y-3 break-words'>
          <p className='text-foreground font-medium'>{origin}</p>
          <p>
            {t('Account')}: {username}
          </p>
          <p>{t('Share these details for this sign-in only (5 minutes):')}</p>
          <ul className='list-inside list-disc'>
            {fields.map((field) => (
              <li key={field}>{field}</li>
            ))}
          </ul>
        </div>
      }
      confirmText={t('Authorize')}
      isLoading={props.pending}
      onOpenChange={(open) => {
        if (!open && !props.pending) props.decide(false)
      }}
      handleConfirm={() => props.decide(true)}
    />
  )
}
