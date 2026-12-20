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
import { fireEvent, render, screen } from '@testing-library/react'
import { createInstance } from 'i18next'
import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { describe, expect, test, vi } from 'vitest'

import { useTopNavLinks } from '@/hooks/use-top-nav-links'

import { isTopNavLinkActive } from '../../lib/url-utils'
import { PublicNavigation } from '../public-navigation'
import { TopNav } from '../top-nav'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    disabled: _disabled,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    children: ReactNode
    to: string
    disabled?: boolean
  }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))

const i18n = createInstance()
await i18n.use(initReactI18next).init({
  lng: 'en',
  resources: {
    en: {
      translation: {
        'Contact Us': 'Contact Us',
        'Join QQ Group': 'Join QQ Group',
        'QQ Group Number': 'QQ Group Number',
        'QQ group QR code': 'QQ group QR code',
        'Questions, announcements and communication are welcome.':
          'Questions, announcements and communication are welcome.',
        'Scan the QR code to join, or use the link below.':
          'Scan the QR code to join, or use the link below.',
      },
    },
  },
})

function NavLinksHarness() {
  const links = useTopNavLinks()
  return <TopNav links={links} />
}

function PublicNavigationHarness() {
  const links = useTopNavLinks()
  return <PublicNavigation links={links} pathname='/' />
}

function renderWithStatus(status: Record<string, unknown>, content: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(['status'], status, { updatedAt: Date.now() + 60_000 })
  render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>{content}</I18nextProvider>
    </QueryClientProvider>
  )
}

function renderNavLinks(status: Record<string, unknown>) {
  renderWithStatus(status, <NavLinksHarness />)
}

describe('top navigation contact action', () => {
  test('shows administrator-defined links as public external links', () => {
    renderNavLinks({
      HeaderNavModules: JSON.stringify({
        links: [
          { name: '官网', url: 'https://example.com' },
          { name: 'Help', url: 'https://help.example.com' },
          // Dropped before rendering: it must never become a navigation target.
          { name: 'Bad', url: 'javascript:alert(1)' },
        ],
      }),
    })

    const official = screen.getByRole('link', { name: '官网' })
    expect(official).toHaveAttribute('href', 'https://example.com')
    expect(official).toHaveAttribute('target', '_blank')
    expect(official).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute(
      'href',
      'https://help.example.com'
    )
    expect(screen.queryByRole('link', { name: 'Bad' })).not.toBeInTheDocument()
  })

  test('opens the contact dialog instead of navigating to the contact route', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(['status'], {}, { updatedAt: Date.now() + 60_000 })

    render(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <TopNav links={[{ title: 'Contact Us', href: '/contact' }]} />
        </I18nextProvider>
      </QueryClientProvider>
    )

    fireEvent.click(screen.getByRole('link', { name: 'Contact Us' }))

    expect(
      screen.getByRole('dialog', { name: 'Contact Us' })
    ).toBeInTheDocument()
  })

  test('hides the contact entry until contact details are configured', () => {
    renderNavLinks({ HeaderNavModules: JSON.stringify({ contact: true }) })

    expect(screen.queryByText('Contact Us')).not.toBeInTheDocument()
  })

  test('shows the contact entry once contact details are configured', () => {
    renderNavLinks({
      HeaderNavModules: JSON.stringify({ contact: true }),
      contact: { qq_group_number: '123456789' },
    })

    expect(screen.getByText('Contact Us')).toBeInTheDocument()
  })
})

describe('public navigation placement', () => {
  test('shows public product and resource destinations without opening a menu', () => {
    renderWithStatus(
      {
        HeaderNavModules: JSON.stringify({}),
        contact: { qq_group_number: '123456789' },
      },
      <PublicNavigationHarness />
    )

    for (const name of [
      'Model Square',
      'Rankings',
      'Docs',
      'About',
      'Contact Us',
    ]) {
      expect(screen.getByRole('link', { name })).toBeVisible()
    }
    expect(
      screen.queryByRole('button', { name: 'Product' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Resources' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Download Setup' })
    ).not.toBeInTheDocument()
  })
})

describe('top navigation section activity', () => {
  test('keeps Model showcase in the sidebar instead of the top navigation', () => {
    renderNavLinks({ HeaderNavModules: JSON.stringify({ showcase: true }) })
    expect(
      screen.queryByRole('link', { name: 'Model showcase' })
    ).not.toBeInTheDocument()
    expect(isTopNavLinkActive('/showcase', '/dashboard')).toBe(true)
  })

  test('keeps the console entry active throughout authenticated console pages', () => {
    expect(
      isTopNavLinkActive('/system-settings/site/system-info', '/dashboard')
    ).toBe(true)
    expect(isTopNavLinkActive('/keys', '/dashboard')).toBe(true)
    expect(isTopNavLinkActive('/channel-status/', '/dashboard')).toBe(false)
    expect(isTopNavLinkActive('/channel-health/', '/dashboard')).toBe(false)
    expect(isTopNavLinkActive('/request-processing', '/dashboard')).toBe(true)
  })

  test('does not mark console active on public pages or product routes', () => {
    expect(isTopNavLinkActive('/about', '/dashboard')).toBe(false)
    expect(isTopNavLinkActive('/pricing', '/dashboard')).toBe(false)
  })
})
