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
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { getApiKeys } from '@/features/keys/api'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { useAuthStore } from '@/stores/auth-store'

const API_KEY_ENABLED_STATUS = 1

function maskApiKey(rawKey: string): string {
  const key = rawKey.startsWith('sk-') ? rawKey : `sk-${rawKey}`
  if (key.length <= 14) return key
  return `${key.slice(0, 10)}...${key.slice(-4)}`
}

export function ProfileApiKeysCard() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const userId = useAuthStore((state) => state.auth.user?.id)

  const query = useQuery({
    queryKey: ['profile-api-keys', userId],
    queryFn: async () => {
      const result = await getApiKeys({ p: 1, size: 100 })
      if (!result.success) {
        throw new Error(result.message || 'Failed to load API keys')
      }
      return {
        data: result.data,
        fetchedAtSeconds: Math.floor(Date.now() / 1000),
      }
    },
    enabled: userId != null,
    staleTime: 60_000,
    meta: { errorToast: false },
  })

  const stats = useMemo(() => {
    const items = query.data?.data?.items ?? []
    const total = query.data?.data?.total ?? items.length
    const nowSeconds = query.data?.fetchedAtSeconds ?? 0
    let active = 0
    let inactive = 0
    let latestCreated = 0
    for (const item of items) {
      const expired =
        nowSeconds > 0 &&
        item.expired_time > 0 &&
        item.expired_time <= nowSeconds
      if (item.status === API_KEY_ENABLED_STATUS && !expired) {
        active++
      } else {
        inactive++
      }
      if (item.created_time > latestCreated) {
        latestCreated = item.created_time
      }
    }
    const recent = [...items]
      .sort((a, b) => b.created_time - a.created_time)
      .slice(0, 5)
    return { total, active, inactive, latestCreated, recent }
  }, [query.data])

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }),
    [locale]
  )

  return (
    <section className='bg-card overflow-hidden rounded-xl border shadow-xs'>
      <div className='space-y-4 p-4 sm:p-5'>
        <div className='flex items-center justify-between gap-2'>
          <div className='flex items-center gap-2'>
            <h3 className='text-sm font-semibold'>{t('API Keys')}</h3>
            {query.data && (
              <Badge variant='secondary' className='font-mono text-xs'>
                {formatNumber(stats.total, locale)}
              </Badge>
            )}
          </div>
          <Link
            to='/keys'
            className='text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs font-medium transition-colors'
          >
            {t('Manage Keys')}
            <ArrowUpRight className='size-3.5' aria-hidden='true' />
          </Link>
        </div>

        {query.isPending && !query.data ? (
          <div className='space-y-3'>
            <div className='grid grid-cols-3 gap-4'>
              <Skeleton className='h-10 w-24' />
              <Skeleton className='h-10 w-24' />
              <Skeleton className='h-10 w-32' />
            </div>
            <Skeleton className='h-24 w-full' />
          </div>
        ) : (
          <>
            <dl className='grid grid-cols-2 gap-4 sm:grid-cols-3'>
              <div>
                <dt className='text-muted-foreground text-xs'>
                  {t('Active keys')}
                </dt>
                <dd className='mt-0.5 text-base font-semibold tracking-tight tabular-nums'>
                  {formatNumber(stats.active, locale)}
                </dd>
              </div>
              <div>
                <dt className='text-muted-foreground text-xs'>
                  {t('Disabled / Expired')}
                </dt>
                <dd className='mt-0.5 text-base font-semibold tracking-tight tabular-nums'>
                  {formatNumber(stats.inactive, locale)}
                </dd>
              </div>
              <div>
                <dt className='text-muted-foreground text-xs'>
                  {t('Latest created')}
                </dt>
                <dd className='mt-0.5 text-sm font-semibold tabular-nums'>
                  {stats.latestCreated > 0
                    ? dateFormatter.format(new Date(stats.latestCreated * 1000))
                    : '—'}
                </dd>
              </div>
            </dl>

            {stats.recent.length === 0 ? (
              <p className='text-muted-foreground border-t pt-4 text-xs'>
                {t('No API keys yet')}
              </p>
            ) : (
              <div className='overflow-x-auto border-t pt-2'>
                <Table>
                  <TableHeader>
                    <TableRow className='hover:bg-transparent'>
                      <TableHead className='text-muted-foreground text-xs font-medium'>
                        {t('Name')}
                      </TableHead>
                      <TableHead className='text-muted-foreground text-xs font-medium'>
                        {t('Key')}
                      </TableHead>
                      <TableHead className='text-muted-foreground text-xs font-medium'>
                        {t('Group')}
                      </TableHead>
                      <TableHead className='text-muted-foreground text-right text-xs font-medium'>
                        {t('Created')}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {stats.recent.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className='max-w-40 truncate text-xs font-medium'>
                          {item.name || '-'}
                        </TableCell>
                        <TableCell className='text-muted-foreground font-mono text-xs'>
                          {maskApiKey(item.key)}
                        </TableCell>
                        <TableCell className='text-muted-foreground text-xs'>
                          {item.group || 'default'}
                        </TableCell>
                        <TableCell className='text-muted-foreground text-right text-xs tabular-nums'>
                          {item.created_time > 0
                            ? dateFormatter.format(
                                new Date(item.created_time * 1000)
                              )
                            : '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  )
}
