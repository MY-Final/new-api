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
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { Skeleton } from '@/components/ui/skeleton'
import { useContactSettings } from '@/features/contact/use-contact-settings'
import { useSystemConfig } from '@/hooks/use-system-config'
import { cn } from '@/lib/utils'

type AuthLayoutProps = {
  children: React.ReactNode
  signIn?: boolean
}

export function AuthLayout(props: AuthLayoutProps) {
  const { t } = useTranslation()
  const { systemName, logo, loading } = useSystemConfig()
  const { entries } = useContactSettings()

  return (
    <div
      className={cn(
        'bg-background text-foreground flex min-h-svh items-center justify-center px-6 sm:px-8',
        props.signIn ? 'py-6' : 'py-12'
      )}
    >
      <main
        className={cn(
          'w-full min-w-0',
          props.signIn
            ? 'grid min-h-[calc(100svh-3rem)] grid-rows-[1fr_auto_1fr] gap-10'
            : 'max-w-sm'
        )}
      >
        <header
          className={cn(
            'flex',
            props.signIn ? 'self-start' : 'mb-8 justify-center'
          )}
        >
          <Link
            to='/'
            className='flex min-w-0 items-center gap-2.5 transition-opacity hover:opacity-80'
          >
            <div className='relative size-8 shrink-0'>
              {loading ? (
                <Skeleton className='absolute inset-0 rounded-full' />
              ) : (
                <img
                  src={logo}
                  alt={t('Logo')}
                  className='size-8 rounded-full object-cover'
                />
              )}
            </div>
            {loading ? (
              <Skeleton className='h-6 w-24' />
            ) : (
              <h1 className='truncate text-xl font-semibold tracking-tight'>
                {systemName}
              </h1>
            )}
          </Link>
        </header>
        {props.children}
        <div
          className={cn(
            'text-muted-foreground flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-xs wrap-anywhere',
            props.signIn ? 'self-end' : 'mt-8'
          )}
        >
          <Link
            to='/contact'
            className='hover:text-foreground underline underline-offset-4'
          >
            {t('Contact Us')}
          </Link>
          {entries.map((entry) => {
            const text = entry.value
              ? `${entry.label}: ${entry.value}`
              : entry.label
            return entry.url ? (
              <a
                key={`${entry.label}-${entry.value}-${entry.url}`}
                href={entry.url}
                target='_blank'
                rel='noopener noreferrer'
                className='hover:text-foreground underline underline-offset-4'
              >
                {text}
              </a>
            ) : (
              <span key={`${entry.label}-${entry.value}-${entry.url}`}>
                {text}
              </span>
            )
          })}
        </div>
      </main>
    </div>
  )
}
