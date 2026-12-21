import { useMutation } from '@tanstack/react-query'
import { Check, Copy, ExternalLink, Loader2, RadioTower } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import {
  CodeBlock,
  CodeBlockCopyButton,
} from '@/components/ai-elements/code-block'
import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { copyToClipboard } from '@/lib/copy-to-clipboard'

import { fetchConnectionKey } from '../../api'
import { fetchEndpointModels } from '../../lib/magpie-import'
import {
  claudeFamilies,
  claudeModel,
  clientConfig,
  environmentCommand,
  preferredShell,
  type ClaudeModels,
  type ConnectClient,
  type Shell,
} from '../../lib/quick-connect'
import type { ApiKey } from '../../types'

interface ClientConfigurationProps {
  apiKey: ApiKey
  models: string[]
  baseUrl: string
  client: ConnectClient
}

const files = {
  'Codex CLI': { path: '~/.codex/config.toml', language: 'toml' },
  OpenCode: { path: 'opencode.json', language: 'json' },
  Python: { path: 'main.py', language: 'python' },
  'Node.js': { path: 'main.mjs', language: 'javascript' },
} as const

export function ClientConfiguration(props: ClientConfigurationProps) {
  const { t } = useTranslation()
  const [shell, setShell] = useState<Shell>(preferredShell)
  const [verified, setVerified] = useState<Set<string>>()
  const [claude, setClaude] = useState<ClaudeModels>({})
  const missing = verified && props.models.filter((name) => !verified.has(name))
  const primary = props.models[0]
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const file =
    props.client in files ? files[props.client as keyof typeof files] : null
  const config = clientConfig(props.client, shell, props.baseUrl, primary, {
    models: props.models,
    claude,
  })
  const mutation = useMutation({
    mutationFn: async (action: 'test' | 'key' | 'command') => {
      const controller = new AbortController()
      pending.current = controller
      const secret = await fetchConnectionKey(props.apiKey, controller.signal)
      if (action === 'test') {
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(15000),
        ])
        const result = await fetchEndpointModels(
          props.baseUrl,
          secret,
          signal
        ).catch(() => {
          throw new Error('Connection failed')
        })
        controller.signal.throwIfAborted()
        return new Set(result)
      }
      let value = secret
      if (action === 'command') {
        value = environmentCommand(shell, 'KUNCODE_API_KEY', secret)
        if (!file) value += `\n${config}`
      }
      if (!(await copyToClipboard(value))) throw new Error('Copy failed')
    },
    retry: false,
    gcTime: 0,
    onSuccess: (available) => {
      if (pending.current?.signal.aborted) return
      if (available === undefined) toast.success(t('Copied to clipboard'))
      else setVerified(available)
    },
    onError: (_error, action) => {
      if (!pending.current?.signal.aborted) {
        toast.error(
          action === 'test'
            ? t('Connection failed')
            : t('Failed to copy to clipboard')
        )
      }
    },
  })
  const testing = mutation.isPending && mutation.variables === 'test'
  const shellName = shell === 'Bash' ? 'bash' : 'powershell'
  return (
    <div className='min-w-0 space-y-3'>
      {config ? (
        <>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <Tabs
              value={shell}
              onValueChange={(value) => setShell(value as Shell)}
            >
              <TabsList aria-label={t('Terminal')}>
                <TabsTrigger value='Bash' disabled={mutation.isPending}>
                  Bash
                </TabsTrigger>
                <TabsTrigger value='PowerShell' disabled={mutation.isPending}>
                  PowerShell
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <Button
              size='sm'
              onClick={() => mutation.mutate('command')}
              disabled={mutation.isPending}
            >
              <Copy aria-hidden='true' />
              {file
                ? t('Copy key export command')
                : t('Copy command with API key')}
            </Button>
          </div>
          {props.client === 'Claude Code' && props.models.length > 1 && (
            <div className='grid gap-2 sm:grid-cols-3'>
              {claudeFamilies.map((family) => {
                const label = {
                  Opus: t('Opus Model'),
                  Sonnet: t('Sonnet Model'),
                  Haiku: t('Haiku Model'),
                }[family]
                return (
                  <div className='grid min-w-0 gap-1.5' key={family}>
                    <Label htmlFor={`connect-${family}`}>{label}</Label>
                    <Combobox
                      id={`connect-${family}`}
                      aria-label={label}
                      options={props.models.map((name) => ({
                        value: name,
                        label: name,
                      }))}
                      value={claudeModel(props.models, family, claude)}
                      onValueChange={(value) => {
                        if (value) setClaude({ ...claude, [family]: value })
                      }}
                    />
                  </div>
                )
              })}
            </div>
          )}
          {file && (
            <p className='text-muted-foreground text-xs'>
              {t(
                'Run the key export command in your terminal, then use the configuration in {{file}}.',
                { file: file.path }
              )}
            </p>
          )}
          {props.client === 'Python' && (
            <code className='block text-xs'>
              python -m pip install openai
              <br />
              python main.py
            </code>
          )}
          {props.client === 'Node.js' && (
            <code className='block text-xs'>
              npm install openai
              <br />
              node main.mjs
            </code>
          )}
          <CodeBlock
            showToolbar
            code={config}
            title={file?.path ?? shell}
            language={file?.language ?? shellName}
            filename={file?.path.split('/').pop()}
            maxExpandedLines={12}
          >
            <CodeBlockCopyButton />
          </CodeBlock>
        </>
      ) : (
        <div className='bg-muted/30 space-y-2 rounded-xl border p-3'>
          <p className='text-sm font-medium'>
            {props.client === 'Cursor' &&
              t(
                'In Cursor Settings → Models, enable the OpenAI API key and override the OpenAI base URL. Then add the model.'
              )}
            {props.client === 'Cline' &&
              t(
                'In Cline Settings, choose OpenAI Compatible and enter the base URL, API key and model ID.'
              )}
            {props.client === 'Cherry Studio' &&
              t(
                'In Cherry Studio Settings → Model Provider, add an OpenAI-compatible provider and enable the model.'
              )}
          </p>
          {[
            [t('API address'), props.baseUrl],
            [t('Primary Model'), primary],
          ].map(([label, value]) => (
            <div
              key={label}
              className='flex min-w-0 items-center gap-3 text-sm'
            >
              <span className='text-muted-foreground shrink-0'>{label}</span>
              <code className='min-w-0 flex-1 text-xs break-all'>{value}</code>
              <CopyButton
                value={value}
                size='sm'
                aria-label={t('Copy {{label}}', { label })}
              />
            </div>
          ))}
          <div className='flex flex-wrap gap-2'>
            {props.models.length > 1 && (
              <CopyButton
                value={props.models.join('\n')}
                aria-label={t('Copy model names')}
                variant='outline'
                size='sm'
              >
                {t('Copy model names')}
              </CopyButton>
            )}
            <Button
              size='sm'
              disabled={mutation.isPending}
              onClick={() => mutation.mutate('key')}
            >
              <Copy />
              {t('Copy API key')}
            </Button>
            {props.client === 'Cherry Studio' && (
              <Button
                size='sm'
                variant='outline'
                render={<a href='cherrystudio://navigate/settings/provider' />}
              >
                <ExternalLink />
                {t('Open Cherry Studio')}
              </Button>
            )}
          </div>
        </div>
      )}
      <div className='flex flex-wrap items-center gap-3 border-t pt-3'>
        <Button
          variant='outline'
          size='sm'
          disabled={mutation.isPending}
          onClick={() => {
            setVerified(undefined)
            mutation.mutate('test')
          }}
        >
          {testing ? <Loader2 className='animate-spin' /> : <RadioTower />}
          {testing ? t('Testing...') : t('Test Connection')}
        </Button>
        <div
          role='status'
          className='text-muted-foreground min-w-44 flex-1 text-xs'
        >
          {missing?.length === 0 && (
            <span className='text-success inline-flex items-center gap-1'>
              <Check className='size-4' />
              {t('Connection successful')}
            </span>
          )}
          {missing && missing.length > 0 && (
            <span className='text-destructive block max-h-28 overflow-auto break-all'>
              {t('Missing Models')}: {missing.join(', ')}
            </span>
          )}
          {mutation.isError && mutation.variables === 'test' && (
            <span className='text-destructive'>{t('Connection failed')}</span>
          )}
          {verified === undefined &&
            !(mutation.isError && mutation.variables === 'test') &&
            t(
              'The test uses this API key to read the endpoint’s model list without generating a response.'
            )}
        </div>
      </div>
    </div>
  )
}
