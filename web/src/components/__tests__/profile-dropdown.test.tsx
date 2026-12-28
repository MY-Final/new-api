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
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ProfileDropdown } from '../profile-dropdown'

const mockSetTheme = vi.fn()
const mockChangeLanguage = vi.fn().mockResolvedValue(undefined)
const mockApiPut = vi.fn().mockResolvedValue({ data: { success: true } })
let mockTheme: 'light' | 'dark' | 'system' = 'system'
let mockLanguage = 'zhCN'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: {
      language: mockLanguage,
      changeLanguage: mockChangeLanguage,
    },
  }),
}))

vi.mock('@/context/theme-provider', () => ({
  useTheme: () => ({
    theme: mockTheme,
    setTheme: mockSetTheme,
  }),
}))

vi.mock('@/components/config-drawer', () => ({
  ConfigDrawer: (props: { open?: boolean }) =>
    props.open ? <div role='dialog'>Theme Settings Drawer</div> : null,
}))

vi.mock('@/components/sign-out-dialog', () => ({
  SignOutDialog: () => null,
}))

vi.mock('@/hooks/use-sidebar-config', () => ({
  useIsSidebarModuleVisible: () => true,
}))

vi.mock('@/lib/api', () => ({
  api: {
    put: (...args: unknown[]) => mockApiPut(...args),
  },
}))

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({
      auth: {
        user: {
          id: 1,
          username: 'root',
          display_name: 'Root User',
          role: 100,
          group: 'adminGroup',
        },
      },
    }),
}))

afterEach(() => {
  cleanup()
  mockSetTheme.mockClear()
  mockChangeLanguage.mockClear()
  mockApiPut.mockClear()
  mockTheme = 'system'
  mockLanguage = 'zhCN'
})

describe('ProfileDropdown', () => {
  it('switches theme and opens Theme Settings from the avatar menu', async () => {
    const user = userEvent.setup()
    render(<ProfileDropdown showThemeSettings />)

    await user.click(screen.getByRole('button'))
    const themeTrigger = await screen.findByRole('menuitem', {
      name: /Theme.*System/,
    })
    expect(themeTrigger).toBeVisible()

    await user.click(themeTrigger)
    const darkOption = await screen.findByRole('menuitemradio', {
      name: 'Dark',
    })
    fireEvent.click(darkOption)
    expect(mockSetTheme).toHaveBeenCalledWith('dark')

    await user.click(screen.getByRole('button'))
    await user.click(
      await screen.findByRole('menuitem', { name: /Theme.*System/ })
    )
    const settingsItem = await screen.findByRole('menuitem', {
      name: 'Theme Settings',
    })
    fireEvent.click(settingsItem)
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Theme Settings Drawer'
    )
  })

  it('switches language and persists preference from the avatar menu', async () => {
    const user = userEvent.setup()
    render(<ProfileDropdown />)

    await user.click(screen.getByRole('button'))
    const languageTrigger = await screen.findByRole('menuitem', {
      name: /Language.*简体中文/,
    })
    expect(languageTrigger).toBeVisible()

    await user.click(languageTrigger)
    const englishOption = await screen.findByRole('menuitemradio', {
      name: 'English',
    })
    fireEvent.click(englishOption)
    expect(mockChangeLanguage).toHaveBeenCalledWith('en')
    await vi.waitFor(() => {
      expect(mockApiPut).toHaveBeenCalledWith('/api/user/self', {
        language: 'en',
      })
    })
  })
})
