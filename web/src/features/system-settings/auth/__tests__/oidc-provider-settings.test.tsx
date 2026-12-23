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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance, type i18n } from 'i18next'
import { useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { OIDCProviderSection } from '../oidc-provider-section'

let testI18n: i18n

const currentSettings = {
  enabled: true,
  issuer: 'https://accounts.example.com',
  has_private_key: true,
  clients: [
    {
      client_id: 'kunrouterai',
      name: 'KunrouterAI',
      redirect_uris: ['https://shop.example.com/api/v1/auth/newapi/callback'],
      scopes: ['openid', 'profile', 'email'],
      has_secret: true,
    },
  ],
}

function Fixture() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      })
  )
  return (
    <I18nextProvider i18n={testI18n}>
      <QueryClientProvider client={client}>
        <div ref={setContainer} />
        <SettingsPageProvider actionsContainer={container}>
          <OIDCProviderSection />
        </SettingsPageProvider>
      </QueryClientProvider>
    </I18nextProvider>
  )
}

beforeEach(async () => {
  testI18n = createInstance()
  await testI18n.init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: {} } },
    interpolation: { escapeValue: false },
  })
  vi.restoreAllMocks()
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: currentSettings },
  })
})

describe('OIDC provider settings', () => {
  it('loads saved clients and saves without replacing blank secrets or keys', async () => {
    const put = vi.spyOn(api, 'put').mockResolvedValue({
      data: { success: true, data: currentSettings },
    })
    const user = userEvent.setup()
    render(<Fixture />)

    const issuer = await screen.findByLabelText('Issuer URL')
    expect(issuer).toHaveValue('https://accounts.example.com')
    expect(screen.getByLabelText('Client ID')).toHaveValue('kunrouterai')
    expect(screen.getByLabelText('Client secret')).toHaveValue('')

    await user.click(screen.getByRole('button', { name: 'Save Changes' }))

    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    const body = put.mock.calls[0][1] as {
      enabled: boolean
      clients: Array<{
        client_id: string
        client_secret?: string
        redirect_uris: string[]
      }>
      private_key?: string
    }
    expect(body.enabled).toBe(true)
    expect(body.clients[0].client_id).toBe('kunrouterai')
    expect(body.clients[0].client_secret).toBeUndefined()
    expect(body.clients[0].redirect_uris).toEqual([
      'https://shop.example.com/api/v1/auth/newapi/callback',
    ])
    expect(body.private_key).toBeUndefined()
  })

  it('generates a client secret of at least 32 characters', async () => {
    vi.spyOn(api, 'put').mockResolvedValue({
      data: { success: true, data: currentSettings },
    })
    const user = userEvent.setup()
    render(<Fixture />)

    const secretInput = await screen.findByLabelText('Client secret')
    await user.click(screen.getByRole('button', { name: 'Generate secret' }))

    expect((secretInput as HTMLInputElement).value).toMatch(/^[0-9a-f]{64}$/)
  })
})
