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
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { parseUserSettings } from '@/features/profile/lib'
import {
  INTERFACE_LANGUAGE_OPTIONS,
  normalizeInterfaceLanguage,
} from '@/i18n/languages'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

export function useInterfaceLanguage() {
  const { i18n } = useTranslation()
  const user = useAuthStore((s) => s.auth.user)
  const setUser = useAuthStore((s) => s.auth.setUser)
  const currentLanguage = normalizeInterfaceLanguage(i18n.language)
  const currentLanguageLabel =
    INTERFACE_LANGUAGE_OPTIONS.find((lang) => lang.code === currentLanguage)
      ?.label ?? 'English'

  const changeLanguage = useCallback(
    async (code: string) => {
      const nextLanguage = normalizeInterfaceLanguage(code)
      await i18n.changeLanguage(nextLanguage)
      if (user) {
        try {
          const response = await api.put('/api/user/self', {
            language: nextLanguage,
          })
          if (response.data?.success) {
            const existingSetting =
              typeof user.setting === 'string'
                ? parseUserSettings(user.setting)
                : (user.setting ?? {})
            setUser({
              ...user,
              setting: JSON.stringify({
                ...existingSetting,
                language: nextLanguage,
              }),
            })
          }
        } catch {
          // Best-effort persistence; don't block the UI on failure
        }
      }
    },
    [i18n, setUser, user]
  )

  return { currentLanguage, currentLanguageLabel, changeLanguage }
}
