import { fireEvent, render, screen } from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { expect, test, vi } from 'vitest'

import { useDataTable } from '@/components/data-table'

import { LogColumnOrder } from '../log-column-order'

const columns = [
  { accessorKey: 'time', header: 'Time' },
  { accessorKey: 'client', header: 'Client' },
]
const data = [
  {
    time: 'now',
    client: 'Codex',
    use_time: 'summary',
    timing_breakdown: 'stages',
  },
]

function Fixture(props: { timing?: boolean }) {
  const { table } = useDataTable({
    columns: props.timing
      ? [
          ...columns,
          { accessorKey: 'use_time', header: 'Timing' },
          { accessorKey: 'timing_breakdown', header: 'Timing breakdown' },
        ]
      : columns,
    data,
  })
  return (
    <>
      <LogColumnOrder table={table} storageKey='log-order-test' />
      <output>
        {table
          .getRowModel()
          .rows[0].getVisibleCells()
          .map((cell) => cell.getValue())
          .join(' ')}
      </output>
    </>
  )
}

test('adds the new stage column after timing in an existing custom order and respects later moves', async () => {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { translation: {} } } })
  const ui = (
    <I18nextProvider i18n={i18n}>
      <Fixture timing />
    </I18nextProvider>
  )
  localStorage.setItem(
    'log-order-test',
    JSON.stringify(['client', 'use_time', 'time'])
  )
  try {
    const view = render(ui)
    expect(screen.getByText('Codex summary stages now')).toBeVisible()
    fireEvent.click(screen.getByText('Order'))
    fireEvent.click(await screen.findByLabelText('Move up Timing breakdown'))
    view.unmount()
    render(ui)
    expect(screen.getByText('Codex stages summary now')).toBeVisible()
  } finally {
    localStorage.removeItem('log-order-test')
  }
})

test('moving a column persists its position until reset', async () => {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { translation: {} } } })
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  })
  const ui = (
    <I18nextProvider i18n={i18n}>
      <Fixture />
    </I18nextProvider>
  )
  try {
    const view = render(ui)
    fireEvent.click(screen.getByText('Order'))
    fireEvent.click(await screen.findByLabelText('Move up Client'))
    expect(screen.getByText('Codex now')).toBeVisible()
    view.unmount()
    render(ui)
    expect(screen.getByText('Codex now')).toBeVisible()
    fireEvent.click(screen.getByText('Order'))
    fireEvent.click(await screen.findByText('Reset'))
    expect(screen.getByText('now Codex')).toBeVisible()
  } finally {
    vi.unstubAllGlobals()
  }
})
