import { isValidAPIBaseEndpointURL } from '@/lib/api-endpoints'

import { API_KEY_STATUS } from '../constants'
import type { ApiKey } from '../types'

export const clients = [
  'Claude Code',
  'Codex CLI',
  'OpenCode',
  'Cursor',
  'Cline',
  'Cherry Studio',
  'Python',
  'Node.js',
  'cURL',
] as const

export type ConnectClient = (typeof clients)[number]
export type Shell = 'Bash' | 'PowerShell'
export const claudeFamilies = ['Opus', 'Sonnet', 'Haiku'] as const
export type ClaudeModels = Partial<
  Record<(typeof claudeFamilies)[number], string>
>

export function selectedModels(
  available: string[],
  selection: string[] | undefined
) {
  if (!selection) return available.slice(0, 1)
  const allowed = new Set(available)
  const chosen = selection.filter((name) => allowed.has(name))
  return selection.length && !chosen.length ? available.slice(0, 1) : chosen
}

export function claudeModel(
  models: string[],
  family: (typeof claudeFamilies)[number],
  overrides: ClaudeModels
) {
  const chosen = overrides[family]
  if (chosen && models.includes(chosen)) return chosen
  return (
    models.find((name) => name.toLowerCase().includes(family.toLowerCase())) ??
    models[0]
  )
}

export function preferredShell(): Shell {
  return /Windows/i.test(navigator.userAgent) ? 'PowerShell' : 'Bash'
}

export function canConnect(key: ApiKey, now: number): boolean {
  return (
    key.status === API_KEY_STATUS.ENABLED &&
    (key.expired_time === -1 || key.expired_time * 1000 > now) &&
    (key.unlimited_quota || key.remain_quota > 0)
  )
}

export function connectBaseUrl(address: string): string | null {
  if (!isValidAPIBaseEndpointURL(address) || /[?#\p{Cc}]/u.test(address)) {
    return null
  }
  const url = new URL(address)
  if (
    url.protocol !== 'https:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  ) {
    return null
  }
  const path = url.pathname
    .replace(/\/+$/, '')
    .replace(/\/v1(?:\/(?:chat\/completions|messages|responses|models))?$/i, '')
  return `${url.origin}${path}/v1`
}

export function connectModels(
  models: string[],
  key: ApiKey,
  client: ConnectClient,
  protocols: Map<string, string[]> | undefined
): string[] {
  let protocol = 'openai'
  if (client === 'Claude Code') protocol = 'anthropic'
  if (client === 'Codex CLI') protocol = 'openai-response'
  const limits = new Set(
    key.model_limits?.split(',').map((name) => name.trim())
  )
  return [...new Set(models)].filter((model) => {
    if (!model.trim() || /[\p{Cc}\p{Cf}{}‘’‚‛]/u.test(model)) return false
    if (key.model_limits_enabled && !limits.has(model)) return false
    const supported = protocols?.get(model)
    return !supported?.length || supported.includes(protocol)
  })
}

function shellQuote(value: string, shell: Shell): string {
  const escaped =
    shell === 'PowerShell'
      ? value.replaceAll("'", "''")
      : value.replaceAll("'", "'\\''")
  return `'${escaped}'`
}

export function environmentCommand(
  shell: Shell,
  name: string,
  value: string
): string {
  const prefix = shell === 'PowerShell' ? '$env:' : 'export '
  return `${prefix}${name}=${shellQuote(value, shell)}`
}

export function clientConfig(
  client: ConnectClient,
  shell: Shell,
  baseUrl: string,
  model: string,
  selection?: { models: string[]; claude: ClaudeModels }
): string {
  const models = [...new Set([model, ...(selection?.models ?? [])])]
  const multiple = models.length > 1
  const modelValue = JSON.stringify(model)
  const urlValue = JSON.stringify(baseUrl)
  const keyRef =
    shell === 'PowerShell' ? '$env:KUNCODE_API_KEY' : '"$KUNCODE_API_KEY"'
  switch (client) {
    case 'Claude Code':
      return [
        environmentCommand(shell, 'ANTHROPIC_BASE_URL', baseUrl.slice(0, -3)),
        environmentCommand(shell, 'ANTHROPIC_MODEL', model),
        ...claudeFamilies.map((family) => {
          return environmentCommand(
            shell,
            `ANTHROPIC_DEFAULT_${family.toUpperCase()}_MODEL`,
            claudeModel(models, family, selection?.claude ?? {})
          )
        }),
        shell === 'PowerShell'
          ? `$env:ANTHROPIC_AUTH_TOKEN=${keyRef}`
          : `export ANTHROPIC_AUTH_TOKEN=${keyRef}`,
        'claude',
      ].join('\n')
    case 'Codex CLI':
      return [
        `model = ${modelValue}`,
        'model_provider = "kuncode"',
        '',
        '[model_providers.kuncode]',
        'name = "KunCode"',
        `base_url = ${urlValue}`,
        'env_key = "KUNCODE_API_KEY"',
        'wire_api = "responses"',
        ...(multiple
          ? models.flatMap((name) => [
              '',
              `[profiles.${JSON.stringify(name)}]`,
              `model = ${JSON.stringify(name)}`,
              'model_provider = "kuncode"',
            ])
          : []),
      ].join('\n')
    case 'OpenCode':
      return JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          model: `kuncode/${model}`,
          providers: {
            kuncode: {
              name: 'KunCode',
              env: ['KUNCODE_API_KEY'],
              package: '@opencode/ai/providers/openai-compatible',
              settings: { baseURL: baseUrl },
              models: Object.fromEntries(
                models.map((name) => [name, { name }])
              ),
            },
          },
        },
        null,
        2
      )
    case 'Python':
      return [
        'import os',
        'from openai import OpenAI',
        '',
        ...(multiple
          ? [
              `models = ${JSON.stringify(models)}`,
              'model = os.getenv("KUNCODE_MODEL", models[0])',
              'if model not in models:',
              '    raise ValueError("Invalid KUNCODE_MODEL")',
            ]
          : []),
        `client = OpenAI(base_url=${urlValue}, api_key=os.environ["KUNCODE_API_KEY"])`,
        'response = client.chat.completions.create(',
        `    model=${multiple ? 'model' : modelValue},`,
        '    messages=[{"role": "user", "content": "Hello!"}],',
        ')',
        'print(response.choices[0].message.content)',
      ].join('\n')
    case 'Node.js':
      return [
        'import OpenAI from "openai"',
        '',
        ...(multiple
          ? [
              `const models = ${JSON.stringify(models)}`,
              'const model = process.env.KUNCODE_MODEL ?? models[0]',
              'if (!models.includes(model)) throw new Error("Invalid KUNCODE_MODEL")',
            ]
          : []),
        `const client = new OpenAI({ baseURL: ${urlValue}, apiKey: process.env.KUNCODE_API_KEY })`,
        'const response = await client.chat.completions.create({',
        multiple ? '  model,' : `  model: ${modelValue},`,
        '  messages: [{ role: "user", content: "Hello!" }],',
        '})',
        'console.log(response.choices[0].message.content)',
      ].join('\n')
    case 'cURL': {
      const url = shellQuote(`${baseUrl}/chat/completions`, shell)
      if (multiple) {
        const names = models.map((name) => shellQuote(name, shell))
        if (shell === 'PowerShell') {
          return [
            '& {',
            '  $OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
            `  $models = @(${names.join(', ')})`,
            '  $model = if ($env:KUNCODE_MODEL) { $env:KUNCODE_MODEL } else { $models[0] }',
            '  if ($model -cnotin $models) { throw "Invalid KUNCODE_MODEL" }',
            '  $data = @{ model = $model; messages = @(@{ role = "user"; content = "Hello!" }) }',
            `  $data | ConvertTo-Json -Depth 4 -Compress | curl.exe ${url} -H "Authorization: Bearer $env:KUNCODE_API_KEY" -H 'Content-Type: application/json' --data-binary '@-'`,
            '}',
          ].join('\n')
        }
        return [
          '(',
          `  model=${names[0]}`,
          '  case "${KUNCODE_MODEL:-$model}" in',
          ...models.map(
            (name, index) =>
              `    ${names[index]}) data=${shellQuote(JSON.stringify({ model: name, messages: [{ role: 'user', content: 'Hello!' }] }), shell)} ;;`
          ),
          '    *) echo "Invalid KUNCODE_MODEL" >&2; exit 1 ;;',
          '  esac',
          `  curl ${url} -H "Authorization: Bearer $KUNCODE_API_KEY" -H 'Content-Type: application/json' -d "$data"`,
          ')',
        ].join('\n')
      }
      const data = shellQuote(
        JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Hello!' }],
        }),
        shell
      )
      if (shell === 'PowerShell') {
        return [
          '& {',
          '  $OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
          `  ${data} | curl.exe ${url} -H "Authorization: Bearer $env:KUNCODE_API_KEY" -H 'Content-Type: application/json' --data-binary '@-'`,
          '}',
        ].join('\n')
      }
      return [
        `curl ${url} \\`,
        '  -H "Authorization: Bearer $KUNCODE_API_KEY" \\',
        '  -H "Content-Type: application/json" \\',
        `  -d ${data}`,
      ].join('\n')
    }
    case 'Cursor':
    case 'Cline':
    case 'Cherry Studio':
      return ''
  }
}
