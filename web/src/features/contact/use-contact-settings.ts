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
import { useTranslation } from 'react-i18next'

import type { ContactStatus } from '@/features/auth/types'
import { useStatus } from '@/hooks/use-status'
import {
  contactEntriesFromStatus,
  type ContactEntry,
} from '@/lib/contact-entries'

export interface ContactSettings {
  title: string
  description: string
  entries: ContactEntry[]
  qrcodeSrc: string
  /** Whether any contact detail is configured; nothing renders until it is. */
  configured: boolean
}

function contactEntries(contact: ContactStatus): ContactEntry[] {
  return contactEntriesFromStatus(
    contact.entries,
    contact.qq_group_number,
    contact.qq_group_url
  )
}

/** Contact details only exist once an administrator configures them. */
export function isContactConfigured(contact?: ContactStatus): boolean {
  if (!contact) return false
  if (contact.qrcode_version?.trim()) return true
  return contactEntries(contact).length > 0
}

/**
 * Resolve the public contact configuration from `/api/status`. Empty fields
 * stay empty: the page and dialog show an empty state instead of baked-in
 * defaults, so a fresh deployment carries no project-specific contact data.
 */
export function useContactSettings(): ContactSettings {
  const { t } = useTranslation()
  const { status } = useStatus()
  const contact = status?.contact
  const qrcodeVersion = contact?.qrcode_version?.trim()

  return {
    title: contact?.title?.trim() || t('Contact Us'),
    description:
      contact?.description?.trim() ||
      t('Questions, announcements and communication are welcome.'),
    entries: contact ? contactEntries(contact) : [],
    qrcodeSrc: qrcodeVersion
      ? `/api/contact/qrcode?v=${encodeURIComponent(qrcodeVersion)}`
      : '',
    configured: isContactConfigured(contact),
  }
}
