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
import { afterEach, describe, expect, test, vi } from 'vitest'

import { editImage, generateImages, getAvailableModels } from '../../api'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Canvas image requests', () => {
  test('keeps every model authorized for the selected API key', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            id: 'image-model',
            supported_endpoint_types: ['image-generation', 'openai'],
          },
          {
            id: 'gpt-image-2.6-flare',
            supported_endpoint_types: ['openai'],
          },
          {
            id: 'gpt-image-2.6-sunburst',
            supported_endpoint_types: ['openai'],
          },
          { id: 'custom-model' },
        ],
      }),
    } as Response)

    await expect(getAvailableModels('selected-key')).resolves.toEqual([
      { name: 'image-model' },
      { name: 'gpt-image-2.6-flare' },
      { name: 'gpt-image-2.6-sunburst' },
      { name: 'custom-model' },
    ])
    expect(fetchMock).toHaveBeenCalledWith(
      '/v1/models',
      expect.objectContaining({
        headers: { Authorization: 'Bearer selected-key' },
      })
    )
  })

  test('surfaces a model-list failure returned with HTTP 200', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: false, message: 'Invalid API key' }),
    } as Response)

    await expect(getAvailableModels('invalid-key')).rejects.toThrow(
      'Invalid API key'
    )
  })

  test('sends all selected reference images in an edit request', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [] }),
    } as Response)
    const first = new File(['first'], 'first.png', { type: 'image/png' })
    const second = new File(['second'], 'second.png', { type: 'image/png' })

    await editImage(
      { model: 'image-model', prompt: 'edit', images: [first, second] },
      'api-key'
    )

    const form = fetchMock.mock.calls[0][1]?.body as FormData
    expect(form.getAll('image')).toEqual([first, second])
  })

  test('retries once without response_format when the upstream rejects it', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({
          error: { message: 'response_format unsupported' },
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [{ b64_json: 'image' }] }),
      } as Response)

    await expect(
      generateImages({ model: 'image-model', prompt: 'a house' }, 'api-key')
    ).resolves.toEqual({ data: [{ b64_json: 'image' }] })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body))
    expect(firstBody.response_format).toBe('b64_json')
    expect(secondBody.response_format).toBeUndefined()
  })

  test('does not retry unrelated client errors', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { message: 'invalid prompt' } }),
    } as Response)

    await expect(
      generateImages({ model: 'image-model', prompt: 'bad' }, 'api-key')
    ).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
