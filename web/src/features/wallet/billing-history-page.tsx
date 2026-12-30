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
import { functionalUpdate } from '@tanstack/react-table'
import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTablePage, useDataTable } from '@/components/data-table'
import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { FinanceUserFilter } from '@/features/finance/components/finance-user-filter'
import { CompactDateTimeRangePicker } from '@/features/usage-logs/components/compact-date-time-range-picker'
import { useIsAdmin } from '@/hooks/use-admin'
import { useAuthStore } from '@/stores/auth-store'

import { getBillingHistory } from './api'
import { useBillingHistoryColumns } from './components/billing-history-columns'
import type { BillingHistoryFilters, BillingRecord } from './types'

const emptyRecords: BillingRecord[] = []

export function BillingHistoryPage() {
  const { t } = useTranslation()
  const isAdmin = useIsAdmin()
  const userId = useAuthStore((state) => state.auth.user?.id)
  const [filters, setFilters] = useState<BillingHistoryFilters>({
    page: 1,
    pageSize: 20,
    keyword: '',
  })
  const query = useQuery({
    queryKey: ['billing-history', userId, isAdmin, filters],
    queryFn: () => getBillingHistory(filters, isAdmin),
    enabled: Boolean(userId),
    meta: { errorToast: false },
  })
  const columns = useBillingHistoryColumns(isAdmin)
  const { table } = useDataTable({
    data: query.isError ? emptyRecords : (query.data?.items ?? emptyRecords),
    columns,
    getRowId: (record) => `${record.record_type}-${record.id}`,
    enableRowSelection: false,
    enableSorting: false,
    manualFiltering: true,
    columnFilters: [],
    globalFilter: filters.keyword,
    onGlobalFilterChange: (updater) => {
      setFilters((current) => ({
        ...current,
        page: 1,
        keyword: functionalUpdate(updater, current.keyword),
      }))
    },
    manualPagination: true,
    totalCount: query.data?.total ?? 0,
    pagination: { pageIndex: filters.page - 1, pageSize: filters.pageSize },
    onPaginationChange: (updater) => {
      setFilters((current) => {
        const next = functionalUpdate(updater, {
          pageIndex: current.page - 1,
          pageSize: current.pageSize,
        })
        return {
          ...current,
          page: next.pageSize === current.pageSize ? next.pageIndex + 1 : 1,
          pageSize: next.pageSize,
        }
      })
    },
  })
  const types = [
    { value: 'all', label: t('All') },
    { value: 'manual_credit', label: t('Manual credit') },
    { value: 'redemption', label: t('Redemption code') },
    { value: 'topup', label: t('Online top-up') },
  ] as const

  return (
    <SectionPageLayout fixedContent>
      <SectionPageLayout.Title>
        {t('Top-up and redemption history')}
      </SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        <Button
          variant='outline'
          size='sm'
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCw aria-hidden='true' />
          {query.isError ? t('Retry') : t('Refresh')}
        </Button>
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        <DataTablePage
          table={table}
          columns={columns}
          applyHeaderSize
          isLoading={query.isPending}
          isFetching={query.isFetching}
          showPagination={!query.isError}
          emptyTitle={
            query.isError
              ? t('Failed to load billing history')
              : t('No billing records found')
          }
          emptyDescription={
            !query.isError && filters.keyword
              ? t('Try adjusting your search')
              : ''
          }
          toolbarProps={{
            searchPlaceholder: t('Order number, code or reason'),
            searchDebounceMs: 300,
            hideViewOptions: true,
            hasAdditionalFilters: Boolean(
              filters.recordType ||
              filters.userId ||
              filters.startTime ||
              filters.endTime
            ),
            onReset: () =>
              setFilters({ page: 1, pageSize: filters.pageSize, keyword: '' }),
            additionalSearch: (
              <>
                {isAdmin && (
                  <FinanceUserFilter
                    value={filters.userId}
                    onChange={(id) =>
                      setFilters((current) => ({
                        ...current,
                        page: 1,
                        userId: id,
                      }))
                    }
                  />
                )}
                <CompactDateTimeRangePicker
                  allowAllTime
                  weekStartsOnMonday
                  start={filters.startTime}
                  end={filters.endTime}
                  className='max-w-full max-sm:h-auto max-sm:min-h-8 max-sm:py-1 max-sm:text-left max-sm:text-xs sm:w-auto'
                  onChange={(range) =>
                    setFilters((current) => ({
                      ...current,
                      page: 1,
                      startTime: range.start,
                      endTime: range.end,
                    }))
                  }
                />
                <ToggleGroup
                  aria-label={t('Source')}
                  variant='outline'
                  className='max-w-full flex-wrap'
                  value={[filters.recordType ?? 'all']}
                  onValueChange={(values) => {
                    const type = types.find((item) => item.value === values[0])
                    if (!type) return
                    setFilters((current) => ({
                      ...current,
                      page: 1,
                      recordType: type.value === 'all' ? undefined : type.value,
                    }))
                  }}
                >
                  {types.map((type) => (
                    <ToggleGroupItem key={type.value} value={type.value}>
                      {type.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </>
            ),
          }}
        />
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
