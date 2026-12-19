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
import { describe, expect, test } from 'vitest'

import {
  buildSandboxedPreviewHtml,
  extractCompleteHtml,
  validateDrawingHtml,
} from '../lib/animation-preview'

const VALID_DRAWING_HTML = `<!DOCTYPE html>
<html>
<head>
<style>
@keyframes pedal-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.pedal { animation: pedal-spin 1s linear infinite; }
</style>
</head>
<body>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">
<circle class="pedal" cx="300" cy="500" r="40" fill="#333333" />
</svg>
</body>
</html>`

describe('extractCompleteHtml', () => {
  test('extracts a fenced HTML document', () => {
    const html = extractCompleteHtml(
      `\`\`\`html\n${VALID_DRAWING_HTML}\n\`\`\``
    )
    expect(html).toBe(VALID_DRAWING_HTML)
  })

  test('extracts a raw HTML document and ignores trailing prose', () => {
    const html = extractCompleteHtml(`${VALID_DRAWING_HTML}\nThis is the code.`)
    expect(html).toBe(VALID_DRAWING_HTML)
  })

  test('returns null when the document is incomplete', () => {
    expect(extractCompleteHtml('<html><body><svg /></body>')).toBeNull()
  })
})

describe('validateDrawingHtml', () => {
  test('accepts a 1200x800 SVG with an infinite CSS animation', () => {
    const result = validateDrawingHtml(VALID_DRAWING_HTML)
    expect(result.issues).toEqual([])
    expect(result.valid).toBe(true)
    expect(result.animationDeclared).toBe(true)
    expect(result.infiniteLoop).toBe(true)
  })

  test('accepts an infinite SMIL animation', () => {
    const html = `<!DOCTYPE html><html><body>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">
<circle cx="10" cy="10" r="5">
<animate attributeName="cx" values="10;20;10" dur="2s" repeatCount="indefinite" />
</circle>
</svg></body></html>`
    const result = validateDrawingHtml(html)
    expect(result.valid).toBe(true)
    expect(result.infiniteLoop).toBe(true)
  })

  test('rejects scripts and external resources', () => {
    const withScript = validateDrawingHtml(
      VALID_DRAWING_HTML.replace('<body>', '<body><script>alert(1)</script>')
    )
    expect(withScript.valid).toBe(false)
    expect(withScript.issues).toContain('Forbidden elements: script.')

    const withImage = validateDrawingHtml(
      VALID_DRAWING_HTML.replace(
        '<circle',
        '<image href="https://example.com/a.png" /><circle'
      )
    )
    expect(withImage.valid).toBe(false)
    expect(withImage.issues).toContain('External resources are not allowed.')
  })

  test('rejects a canvas that is not 1200x800', () => {
    const result = validateDrawingHtml(
      VALID_DRAWING_HTML.replace(
        'width="1200" height="800" viewBox="0 0 1200 800"',
        'width="800" height="600" viewBox="0 0 800 600"'
      )
    )
    expect(result.valid).toBe(false)
    expect(result.issues).toContain('The SVG must use a 1200x800 canvas.')
  })

  test('rejects an animation that does not loop indefinitely', () => {
    const result = validateDrawingHtml(
      VALID_DRAWING_HTML.replace('linear infinite', 'linear')
    )
    expect(result.valid).toBe(false)
    expect(result.issues).toContain('The animation must loop indefinitely.')
  })

  test('rejects output without an animation declaration', () => {
    const result = validateDrawingHtml(`<!DOCTYPE html><html><body>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">
<rect width="10" height="10" />
</svg></body></html>`)
    expect(result.valid).toBe(false)
    expect(result.issues).toContain(
      'The output must declare SVG or CSS animation.'
    )
  })
})

describe('buildSandboxedPreviewHtml', () => {
  test('injects a restrictive CSP into the document head', () => {
    const preview = buildSandboxedPreviewHtml(VALID_DRAWING_HTML)
    expect(preview).toContain('Content-Security-Policy')
    expect(preview).toContain("script-src 'none'")
    expect(preview.indexOf('Content-Security-Policy')).toBeLessThan(
      preview.indexOf('<style>')
    )
  })
})
