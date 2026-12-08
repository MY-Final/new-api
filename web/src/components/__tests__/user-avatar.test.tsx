import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { getUserAvatarFallback, getUserAvatarStyle } from '@/lib/avatar'
import {
  clearAvatarResolutionCache,
  getEmailAvatarUrls,
  getGravatarUrl,
} from '@/lib/gravatar'

import { UserAvatar } from '../user-avatar'

afterEach(cleanup)

let loadedImage: HTMLImageElement
let loadedImages: HTMLImageElement[]

beforeEach(() => {
  clearAvatarResolutionCache()
  loadedImages = []
  vi.stubGlobal(
    'Image',
    class {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      naturalWidth = 0

      set src(value: string) {
        loadedImage = this as unknown as HTMLImageElement
        loadedImages.push(loadedImage)
        Object.defineProperty(loadedImage, 'src', { value })
      }
    }
  )
})

afterEach(() => {
  clearAvatarResolutionCache()
  vi.unstubAllGlobals()
})

describe('getGravatarUrl', () => {
  test('normalizes the email and requests no default avatar', () => {
    expect(getGravatarUrl(' User@Example.COM ')).toBe(
      'https://gravatar.com/avatar/b58996c504c5638798eb6b511e6f49af?s=96&d=404'
    )
  })

  test('returns no URL when the email is absent or blank', () => {
    expect(getGravatarUrl(undefined)).toBeUndefined()
    expect(getGravatarUrl('   ')).toBeUndefined()
  })
})

describe('getEmailAvatarUrls', () => {
  test('prioritizes the QQ avatar before Gravatar for a numeric QQ email', () => {
    expect(getEmailAvatarUrls('123456789@qq.com')).toEqual([
      'https://q1.qlogo.cn/g?b=qq&nk=123456789&s=100',
      getGravatarUrl('123456789@qq.com'),
    ])
  })

  test('does not use the QQ avatar for other domains', () => {
    expect(getEmailAvatarUrls('123456789@example.com')).toEqual([
      getGravatarUrl('123456789@example.com'),
    ])
  })
})

describe('UserAvatar', () => {
  test('shows the existing fallback when the user has no email', () => {
    render(<UserAvatar name='Alice' />)

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText('A')).toHaveStyle({
      ...getUserAvatarStyle('Alice'),
      color: 'rgb(255, 255, 255)',
    })
  })

  test('loads the Gravatar image with lazy loading when the user has an email', async () => {
    render(<UserAvatar name='Alice' email='user@example.com' alt='Alice' />)

    act(() => {
      Object.defineProperty(loadedImage, 'naturalWidth', { value: 1 })
      loadedImage.onload?.(new Event('load'))
    })

    const image = await screen.findByRole('img', { name: 'Alice' })
    expect(image).toHaveAttribute('src', getGravatarUrl('user@example.com'))
    expect(image).toHaveAttribute('loading', 'lazy')
    expect(image).toHaveAttribute('decoding', 'async')
  })

  test('keeps the existing fallback visible when the Gravatar request fails', async () => {
    render(<UserAvatar name='Alice' email='user@example.com' />)

    act(() => loadedImages[0].onerror?.(new Event('error')))
    expect(screen.getByText('A')).toBeVisible()
    expect(screen.getByText('A')).toHaveStyle({
      ...getUserAvatarStyle('Alice'),
      color: 'rgb(255, 255, 255)',
    })
    expect(screen.getByText('A')).toHaveTextContent(
      getUserAvatarFallback('Alice')
    )
  })

  test('falls back from QQ avatar to Gravatar when the QQ avatar is unavailable and caches the winner', async () => {
    const first = render(<UserAvatar name='Alice' email='123456789@qq.com' />)

    expect(loadedImages[0].src).toBe(
      'https://q1.qlogo.cn/g?b=qq&nk=123456789&s=100'
    )
    act(() => loadedImages[0].onerror?.(new Event('error')))
    act(() => {
      Object.defineProperty(loadedImages[1], 'naturalWidth', { value: 1 })
      loadedImages[1].onload?.(new Event('load'))
    })

    expect(await screen.findByRole('img', { name: 'Alice' })).toHaveAttribute(
      'src',
      getGravatarUrl('123456789@qq.com')
    )

    first.unmount()
    loadedImages = []

    render(<UserAvatar name='Alice' email='123456789@qq.com' />)
    expect(loadedImages).toHaveLength(1)
    expect(loadedImages[0].src).toBe(getGravatarUrl('123456789@qq.com'))
  })

  test('skips image requests on subsequent renders after all candidates fail', async () => {
    const first = render(<UserAvatar name='Alice' email='user@gmail.com' />)

    act(() => loadedImages[0].onerror?.(new Event('error')))

    expect(await screen.findByText('A')).toBeVisible()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()

    first.unmount()
    loadedImages = []

    render(<UserAvatar name='Alice' email='user@gmail.com' />)
    expect(loadedImages).toHaveLength(0)
    expect(screen.getByText('A')).toBeVisible()
  })
})
