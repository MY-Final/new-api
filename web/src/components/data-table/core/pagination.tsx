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
import type { Table } from '@tanstack/react-table'
import {
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  ChevronsLeft as DoubleArrowLeftIcon,
  ChevronsRight as DoubleArrowRightIcon,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn, getPageNumbers } from '@/lib/utils'

type DataTablePaginationProps<TData> = {
  table: Table<TData>
  compact?: boolean
}

const PAGE_SIZE_OPTIONS = [10, 20, 30, 40, 50, 100] as const
const PAGE_SIZE_SELECT_ITEMS = PAGE_SIZE_OPTIONS.map((pageSize) => ({
  value: `${pageSize}`,
  label: pageSize,
}))

function CompactPagination(props: {
  page: number
  pageSize: number
  total: number
  totalPages: number
  onPageChange: (page: number) => void
  onPageSizeChange?: (pageSize: number) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  return (
    <nav
      aria-label={t('Page')}
      className='flex w-full min-w-0 flex-wrap items-center justify-between gap-3 text-sm'
    >
      <div className='flex min-w-0 flex-wrap items-center gap-2'>
        <span className='text-muted-foreground min-w-0 [overflow-wrap:anywhere]'>
          {t('Total:')} {formatNumber(props.total, locale)}
        </span>
        {props.onPageSizeChange && (
          <Select
            items={PAGE_SIZE_SELECT_ITEMS}
            value={`${props.pageSize}`}
            onValueChange={(value) => props.onPageSizeChange?.(Number(value))}
          >
            <SelectTrigger
              aria-label={t('Rows per page')}
              className='h-8 w-16 tabular-nums'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent side='top' alignItemWithTrigger={false}>
              <SelectGroup>
                {PAGE_SIZE_OPTIONS.map((size) => (
                  <SelectItem key={size} value={`${size}`}>
                    {size}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
      </div>
      <div className='flex shrink-0 items-center gap-2'>
        <Button
          variant='outline'
          size='icon'
          className='size-11'
          aria-label={t('Go to previous page')}
          onClick={() => props.onPageChange(props.page - 1)}
          disabled={props.page <= 1}
        >
          <ChevronLeftIcon />
        </Button>
        <span className='tabular-nums' aria-live='polite'>
          {formatNumber(props.page, locale)} /{' '}
          {formatNumber(Math.max(1, props.totalPages), locale)}
        </span>
        <Button
          variant='outline'
          size='icon'
          className='size-11'
          aria-label={t('Go to next page')}
          onClick={() => props.onPageChange(props.page + 1)}
          disabled={props.totalPages !== -1 && props.page >= props.totalPages}
        >
          <ChevronRightIcon />
        </Button>
      </div>
    </nav>
  )
}

type PaginationControlsProps = {
  currentPage: number
  pageSize: number
  totalPages: number
  totalRows: number
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: number) => void
}

function PaginationControls(props: PaginationControlsProps) {
  const { t } = useTranslation()
  const pageNumbers = getPageNumbers(
    props.currentPage,
    props.totalPages
  ).reduce<{ value: number | string; key: string }[]>((items, value) => {
    const duplicateCount = items.filter((item) => item.value === value).length
    return [...items, { value, key: `${value}-${duplicateCount}` }]
  }, [])
  const canPreviousPage = props.currentPage > 1
  const canNextPage = props.currentPage < props.totalPages

  return (
    <div
      className={cn(
        '@container/pagination flex min-w-0 items-center justify-end overflow-clip'
      )}
      style={{ overflowClipMargin: 1 }}
    >
      <div className='flex min-w-0 shrink-0 items-center gap-2 @xl/pagination:gap-3'>
        <div className='flex shrink-0 items-baseline gap-1.5 text-xs font-medium whitespace-nowrap sm:text-sm'>
          <span className='text-muted-foreground/80'>{t('Total:')}</span>
          <span className='text-foreground tabular-nums'>
            {props.totalRows.toLocaleString()}
          </span>
        </div>

        <div className='flex shrink-0 items-center gap-1.5 @lg/pagination:gap-2'>
          <p className='text-muted-foreground/80 hidden text-sm font-medium whitespace-nowrap @2xl/pagination:block'>
            {t('Rows per page')}
          </p>
          <Select
            items={PAGE_SIZE_SELECT_ITEMS}
            value={`${props.pageSize}`}
            onValueChange={(value) => {
              props.onPageSizeChange(Number(value))
            }}
          >
            <SelectTrigger className='text-foreground h-8 w-[64px] font-medium tabular-nums sm:w-[70px]'>
              <SelectValue placeholder={props.pageSize} />
            </SelectTrigger>
            <SelectContent side='top' alignItemWithTrigger={false}>
              <SelectGroup>
                {PAGE_SIZE_OPTIONS.map((pageSize) => (
                  <SelectItem key={pageSize} value={`${pageSize}`}>
                    {pageSize}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>

        <div className='flex min-w-0 shrink-0 items-center gap-1 @lg/pagination:gap-1.5 @xl/pagination:gap-2'>
          <Button
            variant='outline'
            className='text-muted-foreground hover:text-foreground disabled:text-muted-foreground/50 size-8 p-0 @max-lg/pagination:hidden'
            onClick={() => props.onPageChange(1)}
            disabled={!canPreviousPage}
          >
            <span className='sr-only'>{t('Go to first page')}</span>
            <DoubleArrowLeftIcon className='h-4 w-4' />
          </Button>
          <Button
            variant='outline'
            className='text-muted-foreground hover:text-foreground disabled:text-muted-foreground/50 size-8 p-0'
            onClick={() => props.onPageChange(props.currentPage - 1)}
            disabled={!canPreviousPage}
          >
            <span className='sr-only'>{t('Go to previous page')}</span>
            <ChevronLeftIcon className='h-4 w-4' />
          </Button>

          {pageNumbers.map(({ value: pageNumber, key }) => (
            <div key={key} className='flex items-center'>
              {pageNumber === '...' ? (
                <span className='text-muted-foreground/60 px-0.5 text-sm @lg/pagination:px-1'>
                  ...
                </span>
              ) : (
                <Button
                  variant={
                    props.currentPage === pageNumber ? 'default' : 'outline'
                  }
                  className={cn(
                    'h-8 min-w-8 px-2 tabular-nums',
                    props.currentPage === pageNumber
                      ? 'font-semibold'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  aria-current={
                    props.currentPage === pageNumber ? 'page' : undefined
                  }
                  aria-label={t('Go to page {{page}}', { page: pageNumber })}
                  onClick={() => props.onPageChange(pageNumber as number)}
                >
                  <span className='sr-only'>
                    {t('Go to page {{page}}', { page: pageNumber })}
                  </span>
                  {pageNumber}
                </Button>
              )}
            </div>
          ))}

          <Button
            variant='outline'
            className='text-muted-foreground hover:text-foreground disabled:text-muted-foreground/50 size-8 p-0'
            onClick={() => props.onPageChange(props.currentPage + 1)}
            disabled={!canNextPage}
          >
            <span className='sr-only'>{t('Go to next page')}</span>
            <ChevronRightIcon className='h-4 w-4' />
          </Button>
          <Button
            variant='outline'
            className='text-muted-foreground hover:text-foreground disabled:text-muted-foreground/50 size-8 p-0 @max-lg/pagination:hidden'
            onClick={() => props.onPageChange(props.totalPages)}
            disabled={!canNextPage}
          >
            <span className='sr-only'>{t('Go to last page')}</span>
            <DoubleArrowRightIcon className='h-4 w-4' />
          </Button>
        </div>
      </div>
    </div>
  )
}

export function DataTablePagination<TData>({
  table,
  compact = false,
}: DataTablePaginationProps<TData>) {
  const pagination = table.getState().pagination
  if (compact) {
    return (
      <CompactPagination
        page={pagination.pageIndex + 1}
        pageSize={pagination.pageSize}
        total={table.getRowCount()}
        totalPages={table.getPageCount()}
        onPageChange={(page) => table.setPageIndex(page - 1)}
      />
    )
  }

  return (
    <PaginationControls
      currentPage={pagination.pageIndex + 1}
      pageSize={pagination.pageSize}
      totalPages={table.getPageCount()}
      totalRows={table.getRowCount()}
      onPageChange={(page) => table.setPageIndex(page - 1)}
      onPageSizeChange={(pageSize) => table.setPageSize(pageSize)}
    />
  )
}

type DataTableServerPaginationProps = {
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
} & (
  | { compact?: boolean; onPageSizeChange: (pageSize: number) => void }
  | { compact: true; onPageSizeChange?: never }
)

export function DataTableServerPagination(
  props: DataTableServerPaginationProps
) {
  const totalPages = Math.ceil(Math.max(0, props.total) / props.pageSize)
  const currentPage =
    totalPages === 0 ? 1 : Math.min(Math.max(props.page, 1), totalPages)

  if (props.compact) {
    return (
      <CompactPagination
        {...props}
        page={currentPage}
        totalPages={totalPages}
      />
    )
  }

  return (
    <PaginationControls
      currentPage={currentPage}
      pageSize={props.pageSize}
      totalPages={totalPages}
      totalRows={props.total}
      onPageChange={props.onPageChange}
      onPageSizeChange={props.onPageSizeChange}
    />
  )
}
