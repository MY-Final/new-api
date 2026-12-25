import type { Table } from '@tanstack/react-table'
import { ArrowDown, ArrowUp, Columns3, GripVertical } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

export function LogColumnOrder<T>(props: {
  table: Table<T>
  storageKey: string
}) {
  const { t } = useTranslation()
  const { table, storageKey } = props
  const [dragging, setDragging] = useState<string>()
  useEffect(() => {
    let order: string[] = []
    try {
      const saved: unknown = JSON.parse(
        localStorage.getItem(storageKey) ?? '[]'
      )
      if (Array.isArray(saved) && saved.every((id) => typeof id === 'string')) {
        order = [...new Set(saved)]
        // Keep the new admin column beside the existing timing column until
        // the viewer explicitly chooses a position for it.
        const timingIndex = order.indexOf('use_time')
        if (
          timingIndex >= 0 &&
          !order.includes('timing_breakdown') &&
          table
            .getAllColumns()
            .some((column) => column.id === 'timing_breakdown')
        ) {
          order.splice(timingIndex + 1, 0, 'timing_breakdown')
        }
      }
    } catch {
      /* Storage may be unavailable. */
    }
    table.setColumnOrder(order)
  }, [table, storageKey])

  const columns = table.getAllLeafColumns()
  function save(order: string[]) {
    table.setColumnOrder(order)
    try {
      localStorage.setItem(storageKey, JSON.stringify(order))
    } catch {
      /* Keep the current order in memory. */
    }
  }
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= columns.length || from === to) return
    const order = columns.map((column) => column.id)
    order.splice(to, 0, ...order.splice(from, 1))
    save(order)
  }
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant='outline' className='hidden sm:inline-flex' />}
      >
        <Columns3 />
        {t('Order')}
      </PopoverTrigger>
      <PopoverContent
        align='end'
        className='max-h-[70vh] w-64 overflow-y-auto p-2'
      >
        <div className='flex items-center justify-between px-1 text-xs'>
          {t('Drag to reorder')}
          <Button size='sm' variant='ghost' onClick={() => save([])}>
            {t('Reset')}
          </Button>
        </div>
        {columns.map((column, index) => {
          const label =
            typeof column.columnDef.header === 'string'
              ? column.columnDef.header
              : (column.columnDef.meta?.label ?? column.id)
          return (
            <div
              key={column.id}
              className='hover:bg-muted flex items-center gap-1 rounded px-1 text-sm'
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData('text/plain', column.id)
                setDragging(column.id)
              }}
              onDragOver={(event) => {
                if (dragging) event.preventDefault()
              }}
              onDragEnd={() => setDragging(undefined)}
              onDrop={(event) => {
                event.preventDefault()
                move(
                  columns.findIndex((c) => c.id === dragging),
                  index
                )
                setDragging(undefined)
              }}
            >
              <GripVertical className='text-muted-foreground size-4 cursor-grab' />
              <span
                className={
                  column.getIsVisible()
                    ? 'flex-1 truncate'
                    : 'text-muted-foreground flex-1 truncate'
                }
              >
                {label}
              </span>
              <Button
                variant='ghost'
                size='icon'
                className='size-7'
                disabled={!index}
                aria-label={`${t('Move up')} ${label}`}
                onClick={() => move(index, index - 1)}
              >
                <ArrowUp />
              </Button>
              <Button
                variant='ghost'
                size='icon'
                className='size-7'
                disabled={index === columns.length - 1}
                aria-label={`${t('Move down')} ${label}`}
                onClick={() => move(index, index + 1)}
              >
                <ArrowDown />
              </Button>
            </div>
          )
        })}
      </PopoverContent>
    </Popover>
  )
}
