import { afterEach, describe, expect, test, vi } from 'vitest'

import { buildMagpieImportURL, fetchMagpieModels } from '../magpie-import'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Magpie model lookup', () => {
  test('requests models from the selected address with the current key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: [{ id: 'allowed-model' }, { id: 'another-model' }],
        }),
        { status: 200 }
      )
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      fetchMagpieModels('https://relay.example', 'sk-test-only')
    ).resolves.toEqual(['allowed-model', 'another-model'])
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://relay.example/v1/models'),
      expect.objectContaining({
        headers: { Authorization: 'Bearer sk-test-only' },
      })
    )
  })

  test('reports a rejected key without falling back to account-wide models', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: { message: 'Invalid API key' } }),
          {
            status: 401,
          }
        )
      )
    )

    await expect(
      fetchMagpieModels('https://relay.example', 'sk-invalid')
    ).rejects.toThrow('Invalid API key')
  })
})

describe('Magpie import links', () => {
  test('builds New API compatible endpoints without duplicating /v1', () => {
    const url = new URL(
      buildMagpieImportURL({
        name: 'Production',
        address: 'https://relay.example/v1/',
        key: 'sk-test-key+with/symbols=',
        models: ['gpt-5.4', 'claude-sonnet-4-6'],
      })
    )

    expect(url.protocol).toBe('magpie:')
    expect(url.searchParams.get('name')).toBe('Production')
    expect(url.searchParams.get('chat')).toBe('https://relay.example/v1')
    expect(url.searchParams.get('responses')).toBe('https://relay.example/v1')
    expect(url.searchParams.get('anthropic')).toBe('https://relay.example')
    expect(url.searchParams.get('models')).toBe('gpt-5.4,claude-sonnet-4-6')
    expect(url.searchParams.get('key')).toBe('sk-test-key+with/symbols=')
  })

  test('adds /v1 to a root address and omits empty models', () => {
    const url = new URL(
      buildMagpieImportURL({
        name: 'Local',
        address: 'https://relay.example/',
        key: '',
        models: [],
      })
    )

    expect(url.searchParams.get('chat')).toBe('https://relay.example/v1')
    expect(url.searchParams.has('key')).toBe(false)
    expect(url.searchParams.has('models')).toBe(false)
  })
})
