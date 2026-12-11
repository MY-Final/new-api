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
import { ExternalLink, Globe, PanelsTopLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { Main } from '@/components/layout/components/main'
import { LoadingState } from '@/components/loading-state'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { useCustomPages } from './hooks/use-custom-pages'

/**
 * Renders one administrator-configured page inside the console.
 *
 * The frame keeps `sandbox` (with same-origin so the embedded app can use its
 * own cookies) and never allows top-level navigation, so a configured page
 * cannot navigate the console away. Pages that refuse framing show an empty
 * frame, which is why "open in a new tab" stays visible next to the title.
 */
export function CustomPageEmbed(props: { slug: string }) {
  const { t } = useTranslation()
  const { links, isLoading, isError } = useCustomPages()
  const role = useAuthStore((state) => state.auth.user?.role ?? ROLE.GUEST)
  const page = links.find((link) => link.slug === props.slug)

  if (isLoading) {
    return <LoadingState className='min-h-[300px]' />
  }

  if (!page || (page.adminOnly && role < ROLE.ADMIN)) {
    return (
      <EmptyState
        icon={PanelsTopLeft}
        title={isError ? t('Failed to load custom pages') : t('Page not found')}
        description={t(
          'This page is not configured, was renamed, or is limited to administrators.'
        )}
      />
    )
  }

  return (
    <Main>
      <header className='flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-3'>
        <div className='min-w-0 flex-1'>
          <div className='flex min-w-0 items-center gap-2'>
            <h1 className='truncate text-base font-semibold'>
              {t(page.name)}
            </h1>
            <Badge variant='outline' className='shrink-0'>
              <Globe aria-hidden='true' />
              {t('External site')}
            </Badge>
          </div>
          <p className='text-muted-foreground truncate text-xs' title={page.url}>
            {page.url}
          </p>
        </div>
        <a
          href={page.url}
          target='_blank'
          rel='noopener noreferrer'
          className={buttonVariants({ variant: 'outline', size: 'sm' })}
        >
          <ExternalLink className='size-3.5' aria-hidden='true' />
          {t('Open in new tab')}
        </a>
      </header>
      {/* eslint-disable react/iframe-missing-sandbox -- the embedded app needs its own origin for cookies/sessionStorage; top-level navigation stays blocked */}
      <iframe
        key={page.url}
        src={page.url}
        title={t(page.name)}
        sandbox='allow-scripts allow-same-origin allow-forms allow-popups allow-downloads'
        referrerPolicy='no-referrer'
        className='min-h-0 w-full flex-1 border-0'
      />
      {/* eslint-enable react/iframe-missing-sandbox */}
    </Main>
  )
}
