import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { getUserAvatarFallback, getUserAvatarStyle } from '@/lib/avatar'
import { getEmailAvatarUrls, getGravatarUrl } from '@/lib/gravatar'

import { UserAvatar } from '../user-avatar'

afterEach(cleanup)

let loadedImage: HTMLImageElement
let loadedImages: HTMLImageElement[]

beforeEach(() => {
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
  test('adds the QQ avatar after Gravatar for a numeric QQ email', () => {
    expect(getEmailAvatarUrls('123456789@qq.com')).toEqual([
      getGravatarUrl('123456789@qq.com'),
      'https://q1.qlogo.cn/g?b=qq&nk=123456789&s=100',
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

  test('loads the Gravatar image when the user has an email', async () => {
    render(<UserAvatar name='Alice' email='user@example.com' alt='Alice' />)

    act(() => {
      Object.defineProperty(loadedImage, 'naturalWidth', { value: 1 })
      loadedImage.onload?.(new Event('load'))
    })

    const image = await screen.findByRole('img', { name: 'Alice' })
    expect(image).toHaveAttribute('src', getGravatarUrl('user@example.com'))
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

  test('falls back from Gravatar to the QQ avatar when Gravatar is unavailable', async () => {
    render(<UserAvatar name='Alice' email='123456789@qq.com' />)

    act(() => loadedImages[0].onerror?.(new Event('error')))
    act(() => {
      Object.defineProperty(loadedImage, 'naturalWidth', { value: 1 })
      loadedImage.onload?.(new Event('load'))
    })

    expect(await screen.findByRole('img', { name: 'Alice' })).toHaveAttribute(
      'src',
      'https://q1.qlogo.cn/g?b=qq&nk=123456789&s=100'
    )
  })

  test('shows the text fallback when a Gmail Gravatar is unavailable', async () => {
    render(<UserAvatar name='Alice' email='user@gmail.com' />)

    act(() => loadedImages[0].onerror?.(new Event('error')))

    expect(await screen.findByText('A')).toBeVisible()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})
