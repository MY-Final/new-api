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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'

import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { Footer } from '../footer'

async function renderFooterWithHtml(footerHtml: string): Promise<void> {
  useSystemConfigStore.getState().setConfig({ footerHtml })
  const queryClient = new QueryClient()
  queryClient.setQueryData(STATUS_QUERY_KEY, {})
  const root = createRootRoute({ component: Footer })
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  useSystemConfigStore.getState().setConfig({ footerHtml: undefined })
})

describe('custom footer HTML', () => {
  test('footer HTML with an inline event handler renders without the handler', async () => {
    await renderFooterWithHtml(
      '<a href="https://example.com">Support</a><img src="x" onerror="alert(1)">'
    )

    expect(document.querySelector('footer img')).not.toBeNull()
    expect(document.querySelector('footer [onerror]')).toBeNull()
  })

  test('footer link opening a new tab keeps target and gains noopener', async () => {
    await renderFooterWithHtml(
      '<a href="https://example.com/support" target="_blank">Support</a>'
    )

    const link = document.querySelector(
      'footer a[href="https://example.com/support"]'
    )

    expect(link).toHaveAttribute('target', '_blank')
    expect(link?.getAttribute('rel')?.split(' ')).toEqual(
      expect.arrayContaining(['noopener', 'noreferrer'])
    )
  })

  test('footer HTML renders in the page DOM so anchors and page styles reach it', async () => {
    await renderFooterWithHtml(
      '<p id="contact">Contact: <a href="https://example.com">example.com</a></p>'
    )

    expect(document.querySelector('#contact')).toHaveTextContent(
      'Contact: example.com'
    )
  })
})
