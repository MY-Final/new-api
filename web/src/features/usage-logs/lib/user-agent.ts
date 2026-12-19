export const agentOptions = [
  { label: 'Claude Code · claude-cli', value: 'claude-cli' },
  { label: 'Codex', value: 'codex' },
  { label: 'OpenCode', value: 'opencode' },
  { label: 'Cursor', value: 'cursor' },
  { label: 'Cline', value: 'cline' },
  { label: 'Cherry Studio', value: 'cherrystudio' },
  { label: 'AstrBot', value: 'astrbot' },
  { label: 'OpenAI Python', value: 'openai/python' },
  { label: 'OpenAI Node.js', value: 'openai/js' },
  { label: 'Python Requests', value: 'python-requests' },
  { label: 'cURL', value: 'curl/' },
]

// Prefer application signatures over embedded SDK and browser signatures.
const clients: [RegExp, string][] = [
  [/\bclaude[-_ ](?:cli|code)\b/i, 'Claude Code'],
  [/\bcodex(?:[_-](?:cli(?:_rs)?|exec|vscode|desktop))?\b/i, 'Codex'],
  [/\bopencode(?:-ai)?\b/i, 'OpenCode'],
  [/\bcursor\b/i, 'Cursor'],
  [/\bcline\b/i, 'Cline'],
  [/\bcherry[ -]?studio\b/i, 'Cherry Studio'],
  [/\bastrbot\b/i, 'AstrBot'],
  [/\bopenai[/-]python\b/i, 'OpenAI Python'],
  [/\bopenai[/-](?:js|node)\b/i, 'OpenAI Node.js'],
  [/\bpython-requests\b/i, 'Python Requests'],
  [/\bcurl\b/i, 'cURL'],
  [/\bedg\//i, 'Edge'],
  [/\bfirefox\//i, 'Firefox'],
  [/\bchrome\//i, 'Chrome'],
  [/\bversion\/(?=[\d.]+ .*Safari\/)/i, 'Safari'],
]

export function clientLabel(agent: string): string {
  for (const [pattern, name] of clients) {
    const match = pattern.exec(agent)
    if (!match) continue
    const suffix = agent.slice(match.index + match[0].length)
    const version = /^[/ ]?v?(\d+(?:\.\d+){0,4})/.exec(suffix)?.[1]
    return version ? `${name} ${version}` : name
  }
  return agent
}
