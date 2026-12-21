function toOpenAIBaseURL(address: string): string {
  const url = new URL(address)
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path.endsWith('/v1') ? path : `${path}/v1`
  return url.toString().replace(/\/$/, '')
}

function toAnthropicBaseURL(address: string): string {
  const url = new URL(address)
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
  return url.toString().replace(/\/$/, '')
}

export async function fetchEndpointModels(
  address: string,
  key: string,
  signal?: AbortSignal
): Promise<string[]> {
  const url = new URL(toOpenAIBaseURL(address))
  url.pathname = `${url.pathname}/models`
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${key}` },
    cache: 'no-store',
    redirect: 'error',
    credentials: 'omit',
    signal,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error?.message || `HTTP ${response.status}`)
  }
  const body = await response.json()
  if (body.success === false) {
    throw new Error(body.message || 'Failed to load models')
  }
  if (!Array.isArray(body.data)) throw new Error('Failed to load models')
  return body.data.flatMap((model: { id?: string } | null) =>
    typeof model?.id === 'string' && model.id ? [model.id] : []
  )
}

export { fetchEndpointModels as fetchMagpieModels }

export function buildMagpieImportURL(input: {
  name: string
  address: string
  key: string
  models: string[]
}): string {
  const params = new URLSearchParams({
    name: input.name,
    chat: toOpenAIBaseURL(input.address),
    responses: toOpenAIBaseURL(input.address),
    anthropic: toAnthropicBaseURL(input.address),
  })
  if (input.key) params.set('key', input.key)
  if (input.models.length > 0) {
    params.set('models', input.models.join(','))
  }
  return `magpie://import?${params.toString()}`
}
