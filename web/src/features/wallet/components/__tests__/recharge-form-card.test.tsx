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
import { render, screen } from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeEach, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'

import { RechargeFormCard } from '../recharge-form-card'

const i18n = createInstance()

beforeEach(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: false,
    nsSeparator: false,
    resources: { en },
    interpolation: { escapeValue: false },
  })
})

function renderCard(
  overrides: {
    topupInfo?: Parameters<typeof RechargeFormCard>[0]['topupInfo']
    topupAmount?: number
  } = {}
) {
  render(
    <I18nextProvider i18n={i18n}>
      <RechargeFormCard
        topupInfo={
          overrides.topupInfo ?? {
            enable_redemption: true,
            enable_online_topup: false,
            enable_stripe_topup: false,
            pay_methods: [],
            min_topup: 1,
            stripe_min_topup: 1,
            amount_options: [],
            discount: {},
            topup_link: 'https://shop.example.com/card',
          }
        }
        presetAmounts={[]}
        selectedPreset={null}
        onSelectPreset={vi.fn()}
        topupAmount={overrides.topupAmount ?? 0}
        onTopupAmountChange={vi.fn()}
        paymentAmount={0}
        calculating={false}
        onPaymentMethodSelect={vi.fn()}
        paymentLoading={null}
        redemptionCode=''
        onRedemptionCodeChange={vi.fn()}
        onRedeem={vi.fn()}
        redeeming={false}
        topupLink='https://shop.example.com/card'
      />
    </I18nextProvider>
  )
}

it('makes code redemption the primary action when online topup is unavailable', () => {
  renderCard()

  expect(screen.getByText('Redeem a Code')).toBeVisible()
  expect(
    screen.queryByText(
      'Online topup is not enabled. Please use redemption code or contact administrator.'
    )
  ).not.toBeInTheDocument()
  const input = screen.getByPlaceholderText('Enter your redemption code')
  expect(input).toHaveFocus()
  expect(screen.getByRole('button', { name: 'Redeem' })).toBeEnabled()
  expect(screen.getByRole('link', { name: /Get one here/ })).toHaveAttribute(
    'href',
    'https://shop.example.com/card'
  )
})

it('keeps redemption as a secondary section when online topup is enabled', () => {
  renderCard({
    topupInfo: {
      enable_redemption: true,
      enable_online_topup: false,
      enable_stripe_topup: true,
      pay_methods: [{ type: 'stripe', name: 'Stripe' }],
      min_topup: 1,
      stripe_min_topup: 1,
      amount_options: [],
      discount: {},
    },
    topupAmount: 10,
  })

  expect(screen.getByText('Add Funds')).toBeVisible()
  expect(
    screen.getByPlaceholderText('Enter your redemption code')
  ).not.toHaveFocus()
  expect(screen.getByRole('button', { name: 'Redeem' })).toBeEnabled()
})
