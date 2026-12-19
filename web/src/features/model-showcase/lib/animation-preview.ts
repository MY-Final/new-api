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
const DRAWING_SIZE = {
  width: 1200,
  height: 800,
} as const

export function extractCompleteHtml(source: string): string | null {
  const fencedMatches = source.matchAll(/```(?:html)?\s*([\s\S]*?)```/gi)

  for (const match of fencedMatches) {
    const html = extractHtmlDocument(match[1] ?? '')
    if (html) return html
  }

  return extractHtmlDocument(source)
}

function extractHtmlDocument(source: string): string | null {
  const startMatch = /<!doctype\s+html|<html(?:\s|>)/i.exec(source)
  if (!startMatch || startMatch.index === undefined) return null

  const closingIndex = source.toLowerCase().lastIndexOf('</html>')
  if (closingIndex < startMatch.index) return null

  return source.slice(startMatch.index, closingIndex + '</html>'.length).trim()
}

const FORBIDDEN_TAGS = [
  'script',
  'iframe',
  'img',
  'link',
  'object',
  'embed',
  'foreignObject',
  'picture',
  'video',
  'audio',
  'canvas',
].join(',')

function hasExternalReference(value: string): boolean {
  const normalized = value.trim().toLocaleLowerCase()
  if (!normalized) return false
  if (normalized.startsWith('#')) return false
  return (
    normalized.startsWith('http:') ||
    normalized.startsWith('https:') ||
    normalized.startsWith('//') ||
    normalized.startsWith('javascript:') ||
    normalized.startsWith('data:text/html')
  )
}

function hasExternalCss(value: string): boolean {
  return (
    /@import/i.test(value) ||
    /url\(\s*['"]?(?:https?:|\/\/|data:text\/html)/i.test(value) ||
    /expression\s*\(/i.test(value)
  )
}

function hasExpectedDimensions(svg: Element): boolean {
  const width = Number.parseFloat(svg.getAttribute('width') ?? '')
  const height = Number.parseFloat(svg.getAttribute('height') ?? '')
  const viewBox = (svg.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  const style = svg.getAttribute('style') ?? ''

  const hasRootSize =
    width === DRAWING_SIZE.width && height === DRAWING_SIZE.height
  const hasViewBox =
    viewBox.length === 4 &&
    viewBox[0] === 0 &&
    viewBox[1] === 0 &&
    viewBox[2] === DRAWING_SIZE.width &&
    viewBox[3] === DRAWING_SIZE.height
  const hasStyleSize =
    new RegExp(`width\\s*:\\s*${DRAWING_SIZE.width}px`, 'i').test(style) &&
    new RegExp(`height\\s*:\\s*${DRAWING_SIZE.height}px`, 'i').test(style)

  return hasRootSize || hasViewBox || hasStyleSize
}

export function validateDrawingHtml(html: string) {
  const issues: string[] = []
  const parser = new DOMParser()
  const documentNode = parser.parseFromString(html, 'text/html')
  const svg = documentNode.querySelector('svg')

  if (/<!doctype\s+html/i.test(html) === false) {
    issues.push('The output must be a complete HTML document.')
  }
  if (!svg) {
    issues.push('The output must contain an SVG element.')
  }

  const forbiddenElements = documentNode.querySelectorAll(FORBIDDEN_TAGS)
  if (forbiddenElements.length > 0) {
    const names = new Set(
      [...forbiddenElements].map((element) =>
        element.tagName.toLocaleLowerCase()
      )
    )
    issues.push(`Forbidden elements: ${[...names].join(', ')}.`)
  }

  for (const element of documentNode.querySelectorAll('*')) {
    for (const attribute of element.attributes) {
      const attributeName = attribute.name.toLocaleLowerCase()
      const value = attribute.value
      if (attributeName.startsWith('on')) {
        issues.push('Event handler attributes are not allowed.')
        break
      }
      if (
        attributeName === 'src' ||
        attributeName === 'href' ||
        attributeName === 'xlink:href'
      ) {
        if (hasExternalReference(value)) {
          issues.push('External resources are not allowed.')
          break
        }
      }
      if (attributeName === 'style' && hasExternalCss(value)) {
        issues.push('External CSS resources are not allowed.')
        break
      }
    }
  }

  const css = [...documentNode.querySelectorAll('style')]
    .map((style) => style.textContent ?? '')
    .join('\n')
  if (hasExternalCss(css)) {
    issues.push('External CSS resources are not allowed.')
  }

  const hasDimensions = svg ? hasExpectedDimensions(svg) : false
  if (svg && !hasDimensions) {
    issues.push('The SVG must use a 1200x800 canvas.')
  }

  const hasSmilAnimation =
    svg?.querySelector('animate, animateTransform, animateMotion, set') !== null
  const hasCssAnimation = /@keyframes/i.test(css) && /animation\s*:/i.test(css)
  const animationDeclared = hasSmilAnimation || hasCssAnimation
  if (!animationDeclared) {
    issues.push('The output must declare SVG or CSS animation.')
  }

  const smilInfinite = [
    ...(svg?.querySelectorAll(
      'animate, animateTransform, animateMotion, set'
    ) ?? []),
  ].some((element) => element.getAttribute('repeatCount') === 'indefinite')
  const cssInfinite = /\binfinite\b/i.test(css)
  const infiniteLoop = smilInfinite || cssInfinite
  if (animationDeclared && !infiniteLoop) {
    issues.push('The animation must loop indefinitely.')
  }

  return {
    valid: issues.length === 0,
    issues: [...new Set(issues)],
    animationDeclared,
    infiniteLoop,
  }
}

function buildPreviewPolicy(): string {
  return [
    "default-src 'none'",
    "script-src 'none'",
    "style-src 'unsafe-inline'",
    'img-src data:',
    "font-src 'none'",
    "connect-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

export function buildSandboxedPreviewHtml(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${buildPreviewPolicy()}">`
  const headMatch = /<head[^>]*>/i.exec(html)

  if (headMatch?.index === undefined) {
    return html.replace(/<html[^>]*>/i, (tag) => `${tag}${meta}`)
  }

  const insertionIndex = headMatch.index + headMatch[0].length
  return `${html.slice(0, insertionIndex)}${meta}${html.slice(insertionIndex)}`
}
