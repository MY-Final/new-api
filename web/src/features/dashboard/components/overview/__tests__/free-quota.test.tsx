import { act, render, screen } from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { describe, expect, it } from 'vitest'

import type { FreeGroupUsage } from '@/features/home/types'

import { freeQuotaDayStart } from '../../../lib/free-quota'
import { FreeQuotaDetails } from '../free-quota-panel'

const usage: FreeGroupUsage = {
  enabled: true,
  group: 'Free',
  used: 150,
  daily_limit: 200,
  remaining: 50,
  user: { used: 5, limit: 10, remaining: 5 },
}

describe('Free quota', () => {
  it('changes the quota day at midnight UTC+8, including the year boundary', () => {
    expect(freeQuotaDayStart(Date.parse('2026-12-31T15:59:59.999Z'))).toBe(
      Date.parse('2026-12-30T16:00:00Z')
    )
    expect(freeQuotaDayStart(Date.parse('2026-12-31T16:00:00Z'))).toBe(
      Date.parse('2026-12-31T16:00:00Z')
    )
  })

  it('reports the smaller remaining allowance and labels both progress bars', () => {
    const start = freeQuotaDayStart(Date.now())
    const view = render(<FreeQuotaDetails usage={usage} start={start} />)
    expect(screen.getByText('Remaining today: 5')).toBeVisible()
    expect(
      screen.getByRole('progressbar', { name: 'Your calls today' })
    ).toHaveAttribute('aria-valuenow', '50')
    expect(
      screen.getByRole('progressbar', { name: 'Site total' })
    ).toHaveAttribute('aria-valuenow', '75')
    expect(
      screen.getByRole('button', { name: 'Copy group name' })
    ).toBeEnabled()
    view.rerender(
      <FreeQuotaDetails
        usage={{ ...usage, remaining: 2, used: 198 }}
        start={start}
      />
    )
    expect(screen.getByText('Remaining today: 2')).toBeVisible()
  })

  it('shows only the shared cap when the user is unlimited and warns on exhaustion', () => {
    const unlimited = { ...usage, user: { used: 1, limit: 0, remaining: 0 } }
    const start = freeQuotaDayStart(Date.now())
    const view = render(<FreeQuotaDetails usage={unlimited} start={start} />)
    expect(screen.getByText('Remaining today: 50')).toBeVisible()
    expect(screen.getByText('1 / Unlimited')).toBeVisible()
    expect(screen.getAllByRole('progressbar')).toHaveLength(1)
    view.rerender(
      <FreeQuotaDetails
        usage={{ ...unlimited, used: 200, remaining: 0 }}
        start={start}
      />
    )
    expect(screen.getByText('Daily limit reached')).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Other groups may charge'
    )
  })

  it('reformats large counts when the interface locale changes', async () => {
    const i18n = createInstance()
    await i18n.init({
      lng: 'en',
      fallbackLng: 'en',
      resources: { en: { translation: {} } },
    })
    render(
      <I18nextProvider i18n={i18n}>
        <FreeQuotaDetails
          start={freeQuotaDayStart(Date.now())}
          usage={{ ...usage, daily_limit: 12345 }}
        />
      </I18nextProvider>
    )
    for (const [language, expected] of [
      ['zhCN', '12,345'],
      ['zhTW', '12,345'],
      ['en', '12,345'],
      ['fr', '12 345'],
      ['ja', '12,345'],
      ['ru', '12 345'],
      ['vi', '12.345'],
      ['invalid_locale', '12,345'],
    ]) {
      await act(async () => {
        await i18n.changeLanguage(language)
      })
      expect(screen.getByText(/^150 \//)).toHaveTextContent(
        `150 / ${expected.replaceAll(/\s/g, ' ')}`
      )
    }
  })

  it('shows locked state and recharge progress when below the lowest tier', () => {
    const start = freeQuotaDayStart(Date.now())
    render(
      <FreeQuotaDetails
        start={start}
        usage={{
          ...usage,
          recharge_window_days: 30,
          user: {
            used: 0,
            limit: 0,
            remaining: 0,
            locked: true,
            paid_recharge_quota: 1_000_000,
            next_tier: {
              min_recharge_quota: 5_000_000,
              daily_limit: 20,
              remaining_quota: 4_000_000,
            },
          },
        }}
      />
    )
    expect(screen.getByText('Locked')).toBeVisible()
    expect(
      screen.getByRole('progressbar', { name: 'Recharge progress' })
    ).toHaveAttribute('aria-valuenow', '20')
  })

  it('renders token-only daily quota progress bars when daily_limit is 0', () => {
    const start = freeQuotaDayStart(Date.now())
    render(
      <FreeQuotaDetails
        start={start}
        usage={{
          enabled: true,
          group: 'Free',
          used: 4,
          daily_limit: 0,
          remaining: 0,
          daily_token_limit: 100_000_000,
          tokens_used: 25_000_000,
          tokens_remaining: 75_000_000,
          user: {
            used: 2,
            limit: 0,
            remaining: 0,
            token_limit: 10_000_000,
            tokens_used: 5_000_000,
            tokens_remaining: 5_000_000,
          },
        }}
      />
    )
    expect(
      screen.getByRole('progressbar', { name: 'Your tokens today' })
    ).toHaveAttribute('aria-valuenow', '50')
    expect(
      screen.getByRole('progressbar', { name: 'Site tokens today' })
    ).toHaveAttribute('aria-valuenow', '25')
  })
})
