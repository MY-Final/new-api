import { describe, expect, it } from 'vitest'

import { apiKeySchema } from '../../types'
import {
  canConnect,
  clientConfig,
  connectBaseUrl,
  connectModels,
  environmentCommand,
  selectedModels,
} from '../quick-connect'

const key = apiKeySchema.parse({
  id: 8,
  name: 'Personal',
  key: 'masked',
  status: 1,
  remain_quota: 1,
  used_quota: 0,
  unlimited_quota: false,
  expired_time: -1,
  created_time: 1,
  accessed_time: 1,
  model_limits_enabled: false,
})
const base = 'https://gateway.example/relay/v1'

describe('Quick connect', () => {
  it('keeps the primary first, respects clearing and drops unsupported selections', () => {
    const available = ['alpha', 'beta']
    expect(selectedModels(available, undefined)).toEqual(['alpha'])
    expect(selectedModels(available, [])).toEqual([])
    expect(selectedModels(available, ['beta', 'other', 'alpha'])).toEqual([
      'beta',
      'alpha',
    ])
    expect(selectedModels(available, ['other'])).toEqual(['alpha'])
    expect(selectedModels([], ['alpha'])).toEqual([])
  })

  it('generates every selected model exactly once and preserves the primary', () => {
    const models = ['vendor/a.b', 'beta', 'beta']
    const options = { models, claude: {} }
    const openCode = JSON.parse(
      clientConfig('OpenCode', 'Bash', base, 'beta', options)
    )
    expect(openCode.model).toBe('kuncode/beta')
    expect(Object.keys(openCode.providers.kuncode.models)).toEqual([
      'beta',
      'vendor/a.b',
    ])
    const codex = clientConfig('Codex CLI', 'Bash', base, 'beta', options)
    expect(codex.split('\n')[0]).toBe('model = "beta"')
    expect(codex.split('[profiles.')).toHaveLength(3)
    expect(codex).toContain('[profiles."vendor/a.b"]')
  })

  it('assigns Claude families only from the current selection', () => {
    const config = clientConfig('Claude Code', 'Bash', base, 'primary', {
      models: ['primary', 'custom', 'claude-sonnet-4'],
      claude: { Opus: 'custom', Haiku: 'removed' },
    })
    expect(config).toContain("ANTHROPIC_DEFAULT_OPUS_MODEL='custom'")
    expect(config).toContain("ANTHROPIC_DEFAULT_SONNET_MODEL='claude-sonnet-4'")
    expect(config).toContain("ANTHROPIC_DEFAULT_HAIKU_MODEL='primary'")
    expect(config).not.toContain('removed')
  })

  it.each(['cURL', 'Node.js', 'Python'] as const)(
    'allows switching %s models without sending multiple requests',
    (client) => {
      for (const shell of ['Bash', 'PowerShell'] as const) {
        const config = clientConfig(client, shell, base, 'first', {
          models: ['first', "vendor's model"],
          claude: {},
        })
        expect(config).toContain('KUNCODE_MODEL')
        expect(config).toContain('first')
        expect(config).toContain('vendor')
        expect(config).toContain('Invalid KUNCODE_MODEL')
        expect(config.match(/chat[./]completions/g)).toHaveLength(1)
      }
    }
  )

  it('omits disabled, expired and exhausted keys without excluding unlimited keys', () => {
    expect(canConnect(key, 50_000)).toBe(true)
    expect(canConnect({ ...key, status: 2 }, 50_000)).toBe(false)
    expect(canConnect({ ...key, expired_time: 50 }, 50_000)).toBe(false)
    expect(canConnect({ ...key, remain_quota: 0 }, 50_000)).toBe(false)
    expect(
      canConnect({ ...key, remain_quota: 0, unlimited_quota: true }, 50_000)
    ).toBe(true)
  })

  it.each([
    '',
    '/',
    '/v1',
    '/v1/',
    '/v1/messages',
    '/v1/chat/completions',
    '/v1/responses',
  ])('normalizes a relay prefix ending in %s exactly once', (suffix) => {
    expect(connectBaseUrl(`https://gateway.example/relay${suffix}`)).toBe(base)
  })

  it('allows local development over HTTP but rejects unsafe relay addresses', () => {
    expect(connectBaseUrl('http://127.0.0.1:3000')).toBe(
      'http://127.0.0.1:3000/v1'
    )
    for (const address of [
      'http://gateway.example',
      'https://a:b@gateway.example',
      'https://gateway.example/path?query=1',
      'https://gateway.example#test',
      'data:,test',
      '/v1',
      'https://gateway.example/\n',
    ]) {
      expect(connectBaseUrl(address)).toBeNull()
    }
  })

  it('intersects model permissions with the client protocol and preserves unclassified models', () => {
    const protocols = new Map([
      ['chat', ['openai']],
      ['codex', ['openai-response']],
      ['claude', ['anthropic']],
    ])
    const models = [
      'chat',
      'codex',
      'claude',
      'chat',
      'unclassified',
      'bad\nmodel',
      '{env:VALUE}',
      '',
    ]
    expect(connectModels(models, key, 'Codex CLI', protocols)).toEqual([
      'codex',
      'unclassified',
    ])
    expect(connectModels(models, key, 'Claude Code', protocols)).toEqual([
      'claude',
      'unclassified',
    ])
    expect(
      connectModels(
        models,
        { ...key, model_limits_enabled: true, model_limits: 'chat, claude' },
        'Python',
        protocols
      )
    ).toEqual(['chat'])
    expect(
      connectModels(
        models,
        { ...key, model_limits_enabled: true, model_limits: '' },
        'cURL',
        undefined
      )
    ).toEqual([])
    expect(connectModels([], key, 'Node.js', undefined)).toEqual([])
  })

  it('uses the Anthropic root for Claude Code and V1 Responses for Codex', () => {
    const claude = clientConfig('Claude Code', 'Bash', base, 'sonnet')
    expect(claude).toContain(
      "ANTHROPIC_BASE_URL='https://gateway.example/relay'"
    )
    expect(claude).toContain('ANTHROPIC_AUTH_TOKEN="$KUNCODE_API_KEY"')
    const codex = clientConfig('Codex CLI', 'PowerShell', base, 'codex')
    expect(codex).toContain(`base_url = "${base}"`)
    expect(codex).toContain('wire_api = "responses"')
    expect(codex).toContain('env_key = "KUNCODE_API_KEY"')
  })

  it('writes a valid OpenCode provider with an environment reference', () => {
    const config = JSON.parse(
      clientConfig('OpenCode', 'Bash', base, 'vendor/chat')
    )
    expect(config.model).toBe('kuncode/vendor/chat')
    expect(config.providers.kuncode).toMatchObject({
      env: ['KUNCODE_API_KEY'],
      settings: { baseURL: base },
      models: { 'vendor/chat': { name: 'vendor/chat' } },
    })
  })

  it('quotes shell data and reads the secret from the environment in both SDKs', () => {
    expect(environmentCommand('PowerShell', 'KUNCODE_API_KEY', "a'b")).toBe(
      "$env:KUNCODE_API_KEY='a''b'"
    )
    expect(environmentCommand('Bash', 'KUNCODE_API_KEY', "a'b")).toBe(
      "export KUNCODE_API_KEY='a'\\''b'"
    )
    const bash = clientConfig('cURL', 'Bash', base, "user's model")
    expect(bash).toContain("user'\\''s model")
    expect(bash).toContain(`${base}/chat/completions`)
    expect(clientConfig('cURL', 'PowerShell', base, "user's model")).toContain(
      "user''s model"
    )
    expect(clientConfig('Python', 'Bash', base, 'model')).toContain(
      'os.environ["KUNCODE_API_KEY"]'
    )
    expect(clientConfig('Node.js', 'Bash', base, 'model')).toContain(
      'process.env.KUNCODE_API_KEY'
    )
  })
})
