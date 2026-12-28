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
import { useNavigate } from '@tanstack/react-router'
import {
  User,
  Wallet,
  LogOut,
  Settings,
  ShieldCheck,
  Crown,
  Languages,
  Monitor,
  Moon,
  Palette,
  SlidersHorizontal,
  Sun,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfigDrawer } from '@/components/config-drawer'
import { SignOutDialog } from '@/components/sign-out-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { UserAvatar } from '@/components/user-avatar'
import { useTheme } from '@/context/theme-provider'
import useDialogState from '@/hooks/use-dialog'
import { useInterfaceLanguage } from '@/hooks/use-interface-language'
import { useIsSidebarModuleVisible } from '@/hooks/use-sidebar-config'
import { useUserDisplay } from '@/hooks/use-user-display'
import { INTERFACE_LANGUAGE_OPTIONS } from '@/i18n/languages'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

type ProfileDropdownProps = {
  /**
   * Show the full Theme Settings drawer entry inside the Theme submenu.
   * Requires rendering within SidebarProvider.
   */
  showThemeSettings?: boolean
}

export function ProfileDropdown(props: ProfileDropdownProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [open, setOpen] = useDialogState()
  const [configOpen, setConfigOpen] = useState(false)
  const user = useAuthStore((state) => state.auth.user)
  const { displayName, roleLabel } = useUserDisplay(user)
  const { theme, setTheme } = useTheme()
  const { currentLanguage, currentLanguageLabel, changeLanguage } =
    useInterfaceLanguage()
  const isSuperAdmin = user?.role === ROLE.SUPER_ADMIN
  const isWalletVisible = useIsSidebarModuleVisible('/wallet')
  const isSubscriptionPlansVisible = useIsSidebarModuleVisible(
    '/subscription-plans'
  )
  const isSecurityVisible = useIsSidebarModuleVisible('/security')

  const themeLabels: Record<'light' | 'dark' | 'system', string> = {
    light: t('Light'),
    dark: t('Dark'),
    system: t('System'),
  }
  const currentThemeLabel = themeLabels[theme]

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger
          render={<Button variant='ghost' className='relative size-6 p-0' />}
        >
          <UserAvatar
            name={user?.username || displayName}
            email={user?.email}
            alt={displayName}
            className='size-6'
            fallbackClassName='text-[11px]'
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end' sideOffset={8} className='w-56'>
          <div className='flex items-center gap-2 px-1.5 py-1.5'>
            <UserAvatar
              name={user?.username || displayName}
              email={user?.email}
              alt={displayName}
              className='size-8'
              fallbackClassName='text-xs'
            />
            <div className='flex flex-1 flex-col gap-0.5 overflow-hidden'>
              <p className='text-foreground truncate text-sm font-medium'>
                {displayName}
              </p>
              <div className='flex items-center gap-1.5'>
                <span className='text-muted-foreground text-xs'>
                  {roleLabel}
                </span>
                {user?.group && (
                  <>
                    <span className='text-muted-foreground text-xs'>·</span>
                    <span className='text-muted-foreground truncate text-xs'>
                      {String(user.group)}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <DropdownMenuSeparator />

          <DropdownMenuItem onClick={() => navigate({ to: '/profile' })}>
            <User className='size-4' />
            {t('Profile')}
          </DropdownMenuItem>

          {isSecurityVisible && (
            <DropdownMenuItem onClick={() => navigate({ to: '/security' })}>
              <ShieldCheck className='size-4' />
              {t('Security & Access')}
            </DropdownMenuItem>
          )}

          {isSubscriptionPlansVisible && (
            <DropdownMenuItem
              onClick={() => navigate({ to: '/subscription-plans' })}
            >
              <Crown className='size-4' />
              {t('Subscription Plans')}
            </DropdownMenuItem>
          )}

          {isWalletVisible && (
            <DropdownMenuItem onClick={() => navigate({ to: '/wallet' })}>
              <Wallet className='size-4' />
              {t('Wallet')}
            </DropdownMenuItem>
          )}

          {isSuperAdmin && (
            <DropdownMenuItem
              onClick={() =>
                navigate({
                  to: '/system-settings/site/$section',
                  params: { section: 'system-info' },
                })
              }
            >
              <Settings className='size-4' />
              {t('System Settings')}
            </DropdownMenuItem>
          )}

          <DropdownMenuSeparator />

          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Palette className='size-4' />
              <span className='flex min-w-0 flex-1 items-center justify-between gap-2'>
                <span>{t('Theme')}</span>
                <span className='text-muted-foreground truncate text-xs'>
                  {currentThemeLabel}
                </span>
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent sideOffset={4} className='min-w-36'>
              <DropdownMenuRadioGroup
                value={theme}
                onValueChange={(value) =>
                  setTheme(value as 'light' | 'dark' | 'system')
                }
              >
                <DropdownMenuRadioItem value='light' closeOnClick>
                  <Sun className='size-4' />
                  {t('Light')}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value='dark' closeOnClick>
                  <Moon className='size-4' />
                  {t('Dark')}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value='system' closeOnClick>
                  <Monitor className='size-4' />
                  {t('System')}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              {props.showThemeSettings && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setConfigOpen(true)}>
                    <SlidersHorizontal className='size-4' />
                    {t('Theme Settings')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Languages className='size-4' />
              <span className='flex min-w-0 flex-1 items-center justify-between gap-2'>
                <span>{t('Language')}</span>
                <span className='text-muted-foreground truncate text-xs'>
                  {currentLanguageLabel}
                </span>
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent sideOffset={4} className='min-w-36'>
              <DropdownMenuRadioGroup
                value={currentLanguage}
                onValueChange={(value) => void changeLanguage(String(value))}
              >
                {INTERFACE_LANGUAGE_OPTIONS.map((lang) => (
                  <DropdownMenuRadioItem
                    key={lang.code}
                    value={lang.code}
                    closeOnClick
                  >
                    {lang.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSeparator />

          <DropdownMenuItem variant='destructive' onClick={() => setOpen(true)}>
            <LogOut className='size-4' />
            {t('Sign out')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {props.showThemeSettings && (
        <ConfigDrawer
          open={configOpen}
          onOpenChange={setConfigOpen}
          hideTrigger
        />
      )}
      <SignOutDialog open={!!open} onOpenChange={setOpen} />
    </>
  )
}
