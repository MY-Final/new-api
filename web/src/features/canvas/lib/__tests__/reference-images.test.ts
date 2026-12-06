import { beforeEach, describe, expect, test, vi } from 'vitest'

import { addReferenceImages } from '../reference-images'

const warning = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({ toast: { warning } }))

beforeEach(() => warning.mockReset())

describe('Canvas reference image validation', () => {
  test('rejects unsupported files and files over 10 MB', () => {
    const unsupported = new File(['text'], 'note.txt', { type: 'text/plain' })
    const large = new File(['image'], 'large.png', { type: 'image/png' })
    Object.defineProperty(large, 'size', { value: 10 * 1024 * 1024 + 1 })

    expect(addReferenceImages([], [unsupported, large], 4)).toEqual([])
    expect(warning).toHaveBeenCalledTimes(2)
  })

  test('deduplicates reference images and enforces the count limit', () => {
    const first = new File(['image'], 'image.png', { type: 'image/png' })
    const second = new File(['other'], 'other.jpg', { type: 'image/jpeg' })

    expect(addReferenceImages([], [first, first], 1)).toEqual([first])
    expect(addReferenceImages([first], [second], 1)).toEqual([first])
  })
})
