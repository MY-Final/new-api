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

import type { ContactEntry } from '@/lib/contact-entries'

import { useContactSettings } from './use-contact-settings'

function ContactEntryCard(props: { entry: ContactEntry }) {
  const entry = props.entry
  const content = (
    <div className='border-border bg-muted/20 rounded-xl border p-4'>
      <div className='text-muted-foreground text-sm'>{entry.label}</div>
      {entry.value ? (
        <div className='mt-1 text-lg font-semibold break-all'>
          {entry.value}
        </div>
      ) : null}
      {entry.url && !entry.value ? (
        <div className='mt-1 text-sm break-all'>{entry.url}</div>
      ) : null}
    </div>
  )

  if (!entry.url) return content
  return (
    <a
      href={entry.url}
      target='_blank'
      rel='noopener noreferrer'
      className='hover:bg-muted/40 block rounded-xl transition-colors'
    >
      {content}
    </a>
  )
}

export function ContactDetails() {
  const { t } = useTranslation()
  const { configured, entries, qrcodeSrc } = useContactSettings()

  if (!configured) {
    return (
      <div className='bg-muted/40 text-muted-foreground rounded-lg p-6 text-center text-sm'>
        {t('No contact information has been configured.')}
      </div>
    )
  }

  return (
    <div className='space-y-5'>
      {qrcodeSrc && (
        <div className='border-border bg-muted/20 flex justify-center rounded-xl border p-3 sm:p-5'>
          <img
            src={qrcodeSrc}
            alt={t('Contact QR code')}
            className='h-auto max-h-[min(60vh,34rem)] w-auto max-w-full rounded-lg object-contain'
          />
        </div>
      )}

      {entries.length > 0 && (
        <ul className='space-y-3'>
          {entries.map((entry) => (
            <li key={`${entry.label}-${entry.value}-${entry.url}`}>
              <ContactEntryCard entry={entry} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
