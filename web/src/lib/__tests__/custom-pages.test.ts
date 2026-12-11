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
import { describe, expect, it } from 'vitest'
import type { CustomPage } from '../custom-pages'

import {
  buildCustomPageLinks,
  customPageSlug,
  normalizeCustomPages,
  parseCustomPagesOption,
  serializeCustomPages,
} from '../custom-pages'

describe('custom page links', () => {
  it('derives a slug from the name and falls back for non-latin names', () => {
    expect(customPageSlug('Status Page')).toBe('status-page')
    expect(customPageSlug('  监控 大屏  ')).toMatch(/^page-[a-z0-9]+$/)
  })

  it('keeps duplicate slugs unique so every entry opens its own page', () => {
    const links = buildCustomPageLinks([
      {
        name: 'Status',
        url: 'https://a.example.com',
        adminOnly: false,
        highlight: false,
        inWallet: false,
      },
      {
        name: 'status',
        url: 'https://b.example.com',
        adminOnly: true,
        highlight: true,
        inWallet: false,
      },
    ])

    expect(links[0].slug).toBe('status')
    expect(links[1].slug).toMatch(/^status-[a-z0-9]+$/)
    expect(new Set(links.map((link) => link.slug)).size).toBe(2)
    expect(links[1].adminOnly).toBe(true)
    expect(links[1].highlight).toBe(true)
  })
})

describe('custom page payload handling', () => {
  it('drops malformed entries from an API payload', () => {
    expect(
      normalizeCustomPages([
        {
          name: ' ok ',
          url: ' https://a.example.com ',
          adminOnly: true,
          highlight: true,
          inWallet: false,
        },
        { name: '', url: 'https://missing-name.example.com' },
        { name: 'missing url' },
        null,
        'not an entry',
      ])
    ).toEqual([
      {
        name: 'ok',
        url: 'https://a.example.com',
        adminOnly: true,
        highlight: true,
        inWallet: false,
      },
    ])

    expect(normalizeCustomPages('nope')).toEqual([])
  })

  it('round-trips the stored option value', () => {
    const pages = [
      {
        name: '监控',
        url: 'https://mon.example.com',
        adminOnly: true,
        highlight: true,
        inWallet: false,
      },
    ]
    expect(parseCustomPagesOption(serializeCustomPages(pages))).toEqual(pages)
    expect(parseCustomPagesOption('')).toEqual([])
    expect(parseCustomPagesOption('not json')).toEqual([])
  })

  it.each([
    'cyan',
    'teal',
    'emerald',
    'lime',
    'pink',
    'rose',
    'indigo',
    'slate',
    'sunset',
    'ocean',
    'aurora',
    'rainbow',
  ])(
    'keeps the %s highlight when reading, saving and building links',
    (color) => {
      const raw = JSON.stringify([
        {
          name: 'Status',
          url: 'https://status.example.com',
          highlight: true,
          highlightColor: color,
        },
      ])
      const pages = parseCustomPagesOption(raw)
      expect(pages[0]?.highlightColor).toBe(color)
      expect(
        parseCustomPagesOption(serializeCustomPages(pages))[0]?.highlightColor
      ).toBe(color)
      expect(buildCustomPageLinks(pages)[0]?.highlightColor).toBe(color)
    }
  )

  it('discards unsupported highlight styles from server payloads', () => {
    const pages = normalizeCustomPages([
      {
        name: 'Status',
        url: 'https://status.example.com',
        highlightColor: 'url(https://evil.example)',
      },
    ])
    expect(pages[0]).not.toHaveProperty('highlightColor')
  })
})

describe('custom page colors and icons', () => {
  it('round-trips custom hex colors and icons', () => {
    const page: CustomPage = {
      name: 'Hex',
      url: 'https://example.com',
      icon: 'globe',
      adminOnly: false,
      highlight: true,
      highlightColor: '#A1B2C3',
      inWallet: false,
    }
    expect(parseCustomPagesOption(serializeCustomPages([page]))).toEqual([
      { ...page, highlightColor: '#a1b2c3' },
    ])
  })

  it('keeps a non-latin slug stable when other pages are filtered or moved', () => {
    const pages: CustomPage[] = [
      { name: '监控', url: 'https://a.example', adminOnly: true, highlight: false, inWallet: false },
      { name: '文档', url: 'https://b.example', adminOnly: false, highlight: false, inWallet: false },
    ]
    const href = buildCustomPageLinks(pages)[1].href
    expect(buildCustomPageLinks([pages[1]])[0].href).toBe(href)
    expect(buildCustomPageLinks([pages[1], pages[0]])[0].href).toBe(href)
  })
})
