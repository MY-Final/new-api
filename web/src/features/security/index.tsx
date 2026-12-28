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
import { Link2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Main } from '@/components/layout'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { TitledCard } from '@/components/ui/titled-card'
import { useProfile } from '@/features/profile/hooks/use-profile'

import { AccessTokensCard } from './components/access-tokens-card'
import { AccountActionCard } from './components/account-action-card'
import { AccountBindings } from './components/account-bindings'
import { LoginSessionsCard } from './components/login-sessions-card'
import { PasskeyCard } from './components/passkey-card'
import { PrivacyCard } from './components/privacy-card'
import { TwoFACard } from './components/two-fa-card'

export function Security() {
  const { t } = useTranslation()
  const { profile, loading, refreshProfile, fetchProfile } = useProfile()

  let content: ReactNode
  if (loading) {
    content = (
      <div role='status' aria-label={t('Loading...')} className='space-y-4'>
        <Skeleton className='h-24 w-full rounded-xl' />
        <div className='grid gap-4 lg:grid-cols-2'>
          <Skeleton className='h-40 w-full rounded-xl' />
          <Skeleton className='h-40 w-full rounded-xl' />
        </div>
        <Skeleton className='h-56 w-full rounded-xl' />
      </div>
    )
  } else if (!profile) {
    content = (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t('Failed to load profile')}</EmptyTitle>
          <EmptyDescription>
            {t('Refresh the list and try again.')}
          </EmptyDescription>
        </EmptyHeader>
        <Button
          type='button'
          variant='outline'
          onClick={() => void fetchProfile()}
        >
          {t('Retry')}
        </Button>
      </Empty>
    )
  } else {
    content = (
      <div className='space-y-6'>
        <section
          aria-labelledby='security-authentication'
          className='space-y-3'
        >
          <h3 id='security-authentication' className='text-sm font-semibold'>
            {t('Login & Authentication')}
          </h3>
          <AccountActionCard
            action='password'
            username={profile.username}
            hasPassword={profile.has_password}
            onUpdate={refreshProfile}
          />
          <TitledCard
            title={t('Account Bindings')}
            icon={<Link2 className='size-4' />}
            headerClassName='px-4 py-3 !pb-3 sm:px-5 sm:py-3.5 sm:!pb-3.5'
            contentClassName='p-4 sm:p-5'
            titleClassName='text-sm sm:text-base'
            iconClassName='size-7 sm:size-8'
            disableHoverEffect
          >
            <AccountBindings profile={profile} onUpdate={refreshProfile} />
          </TitledCard>
        </section>

        <section aria-labelledby='security-verification' className='space-y-3'>
          <h3 id='security-verification' className='text-sm font-semibold'>
            {t('Security verification')}
          </h3>
          <div className='grid gap-4 lg:grid-cols-2'>
            <PasskeyCard loading={loading} />
            <TwoFACard loading={loading} />
          </div>
        </section>

        <section aria-labelledby='security-access' className='space-y-3'>
          <h3 id='security-access' className='text-sm font-semibold'>
            {t('Sessions & Access')}
          </h3>
          <div className='space-y-4'>
            <LoginSessionsCard />
            <AccessTokensCard />
          </div>
        </section>

        <div className='grid gap-4 lg:grid-cols-2'>
          <section
            aria-labelledby='security-privacy'
            className='flex flex-col space-y-3'
          >
            <h3 id='security-privacy' className='text-sm font-semibold'>
              {t('Privacy')}
            </h3>
            <div className='flex-1'>
              <PrivacyCard profile={profile} onUpdate={refreshProfile} />
            </div>
          </section>

          <section
            aria-labelledby='security-account'
            className='flex flex-col space-y-3'
          >
            <h3 id='security-account' className='text-sm font-semibold'>
              {t('Account Actions')}
            </h3>
            <div className='flex-1'>
              <AccountActionCard action='delete' username={profile.username} />
            </div>
          </section>
        </div>
      </div>
    )
  }

  return (
    <Main>
      <div
        data-app-scroll-container='true'
        className='min-h-0 flex-1 overflow-auto px-3 py-4 sm:px-4 sm:py-6'
      >
        <div className='mx-auto w-full max-w-7xl space-y-6'>
          <header className='space-y-1'>
            <h2 className='text-lg font-bold tracking-tight sm:text-xl'>
              {t('Security & Access')}
            </h2>
            <p className='text-muted-foreground text-xs sm:text-sm'>
              {t('Manage your security settings and account access')}
            </p>
          </header>
          {content}
        </div>
      </div>
    </Main>
  )
}
