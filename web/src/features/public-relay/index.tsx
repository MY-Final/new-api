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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  KeyRound,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { EmptyState } from '@/components/empty-state'
import { Main } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { MultiSelect, type Option } from '@/components/multi-select'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TitledCard } from '@/components/ui/titled-card'
import { DateRangePresets } from '@/features/dashboard/components/date-range-presets'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { getRollingDateRange } from '@/lib/time'

import {
  getPublicGroupModels,
  getPublicGroups,
  getPublicRelayConfig,
  getPublicRelayStats,
  updatePublicRelayConfig,
} from './api'
import { PublicRuleCard } from './components/public-rule-card'
import type { PublicCredentialRule, PublicRelaySettings } from './types'

type FormRule = PublicCredentialRule & { _uid: string }

interface FormState extends Omit<PublicRelaySettings, 'rules'> {
  rules: FormRule[]
}

const DEFAULT_SETTINGS: FormState = {
  enabled: false,
  allow_empty_key: false,
  bind_user_id: 0,
  group: '',
  groups: [],
  allowed_models: [],
  max_prompt_tokens: 20480,
  max_output_tokens: 2048,
  ip_rate_limit_count: 60,
  ip_rate_limit_duration_min: 1,
  ip_max_concurrency: 3,
  rules: [],
}

let ruleUidCounter = 0
function nextRuleUid(): string {
  ruleUidCounter += 1
  return `rule-${ruleUidCounter}`
}

function normalizeRuleGroups(
  groups?: string[],
  legacyGroup?: string
): string[] {
  if (groups && groups.length > 0) {
    return groups
  }
  const trimmed = legacyGroup?.trim()
  return trimmed ? [trimmed] : []
}

function toFormRules(rules?: PublicCredentialRule[]): FormRule[] {
  return (rules ?? []).map((rule) => ({
    ...rule,
    groups: normalizeRuleGroups(rule.groups, rule.group),
    allowed_models: rule.allowed_models ?? [],
    _uid: nextRuleUid(),
  }))
}

function createEmptyRule(): FormRule {
  return {
    _uid: nextRuleUid(),
    name: '',
    key: '',
    group: '',
    groups: [],
    allowed_models: [],
    max_prompt_tokens: 0,
    max_output_tokens: 0,
    ip_rate_limit_count: 0,
    ip_rate_limit_duration_min: 0,
    ip_max_concurrency: 0,
  }
}

export function PublicRelayPage() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const queryClient = useQueryClient()

  const [activeTab, setActiveTab] = useState<'usage' | 'settings'>('usage')
  const [range, setRange] = useState(() => getRollingDateRange(0))
  const [form, setForm] = useState<FormState>(DEFAULT_SETTINGS)

  const rangeParams = useMemo(
    () => ({
      start_timestamp: Math.floor(range.start.getTime() / 1000),
      end_timestamp: Math.floor(range.end.getTime() / 1000),
    }),
    [range]
  )

  const configQuery = useQuery({
    queryKey: ['public-relay-config'],
    queryFn: getPublicRelayConfig,
  })

  const statsQuery = useQuery({
    queryKey: [
      'public-relay-stats',
      rangeParams.start_timestamp,
      rangeParams.end_timestamp,
    ],
    queryFn: () => getPublicRelayStats(rangeParams),
  })

  const groupsQuery = useQuery({
    queryKey: ['public-relay-groups'],
    queryFn: getPublicGroups,
  })

  const groupModelsQuery = useQuery({
    queryKey: ['public-relay-group-models', form.groups],
    queryFn: () => getPublicGroupModels(form.groups),
    enabled: form.groups.length > 0,
  })

  const groupOptions = useMemo<Option[]>(() => {
    const merged = new Set<string>(groupsQuery.data ?? [])
    for (const g of form.groups) {
      if (g) merged.add(g)
    }
    return [...merged].map((g) => ({ label: g, value: g }))
  }, [groupsQuery.data, form.groups])

  const defaultModelOptions = useMemo<Option[]>(() => {
    const merged = new Set<string>(groupModelsQuery.data ?? [])
    for (const m of form.allowed_models) {
      if (m) merged.add(m)
    }
    return [...merged].map((m) => ({ label: m, value: m }))
  }, [groupModelsQuery.data, form.allowed_models])

  useEffect(() => {
    if (configQuery.data) {
      setForm({
        ...DEFAULT_SETTINGS,
        ...configQuery.data,
        groups: normalizeRuleGroups(
          configQuery.data.groups,
          configQuery.data.group
        ),
        allowed_models: configQuery.data.allowed_models ?? [],
        rules: toFormRules(configQuery.data.rules),
      })
    }
  }, [configQuery.data])

  const saveMutation = useMutation({
    mutationFn: updatePublicRelayConfig,
    onSuccess: (saved) => {
      setForm({
        ...DEFAULT_SETTINGS,
        ...saved,
        groups: normalizeRuleGroups(saved.groups, saved.group),
        allowed_models: saved.allowed_models ?? [],
        rules: toFormRules(saved.rules),
      })
      queryClient.invalidateQueries({ queryKey: ['public-relay-config'] })
      toast.success(t('Public relay settings saved'))
    },
    onError: (err) => {
      handleServerError(err)
    },
  })

  const handleSave = () => {
    if (form.enabled && form.bind_user_id <= 0) {
      toast.error(
        t('Please specify a valid Bind User ID before enabling public relay')
      )
      return
    }
    const payload: PublicRelaySettings = {
      ...form,
      rules: form.rules.map(({ _uid: _, ...rest }) => rest),
    }
    saveMutation.mutate(payload)
  }

  const updateRule = (index: number, patch: Partial<PublicCredentialRule>) => {
    setForm((prev) => ({
      ...prev,
      rules: prev.rules.map((item, idx) =>
        idx === index ? { ...item, ...patch } : item
      ),
    }))
  }

  const removeRule = (index: number) => {
    setForm((prev) => ({
      ...prev,
      rules: prev.rules.filter((_, idx) => idx !== index),
    }))
  }

  const summary = statsQuery.data?.summary
  const byModel = statsQuery.data?.by_model ?? []
  const byToken = statsQuery.data?.by_token ?? []

  return (
    <Main>
      <div
        data-app-scroll-container='true'
        className='min-h-0 flex-1 overflow-auto px-3 py-4 sm:px-4 sm:py-6'
      >
        <div className='mx-auto w-full max-w-7xl space-y-5'>
          <header className='flex flex-wrap items-center justify-between gap-3'>
            <h2 className='text-lg font-bold tracking-tight sm:text-xl'>
              {t('Public Relay')}
            </h2>
            <div className='flex flex-wrap items-center gap-2'>
              <Button
                variant='outline'
                size='sm'
                onClick={() => statsQuery.refetch()}
                disabled={statsQuery.isFetching}
              >
                <RefreshCw className='mr-1.5 h-4 w-4' />
                {t('Refresh')}
              </Button>
              <Button
                size='sm'
                onClick={handleSave}
                disabled={saveMutation.isPending || configQuery.isLoading}
              >
                <Save className='mr-1.5 h-4 w-4' />
                {saveMutation.isPending ? t('Saving...') : t('Save Settings')}
              </Button>
            </div>
          </header>

          <Tabs
            value={activeTab}
            onValueChange={(val) => setActiveTab(val as 'usage' | 'settings')}
            className='w-full space-y-5'
          >
            <TabsList>
              <TabsTrigger value='usage'>{t('Usage & Stats')}</TabsTrigger>
              <TabsTrigger value='settings'>
                {t('Settings & Credentials')}
              </TabsTrigger>
            </TabsList>

            <TabsContent value='usage' className='space-y-6'>
              <TitledCard
                title={t('Public Usage Overview')}
                description={t(
                  'Track free-tier request volume and token consumption across public credentials.'
                )}
                icon={<Activity className='h-4 w-4' />}
                action={
                  <DateRangePresets
                    range={range}
                    onChange={setRange}
                    variant='segmented'
                  />
                }
              >
                {statsQuery.isLoading ? (
                  <LoadingState />
                ) : (
                  <div className='space-y-6'>
                    <div className='grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4'>
                      <Card data-card-hover='false' className='gap-0 py-0'>
                        <CardContent className='p-4'>
                          <div className='text-muted-foreground text-xs font-medium'>
                            {t('Total Requests')}
                          </div>
                          <div className='mt-1.5 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl'>
                            {formatNumber(summary?.request_count ?? 0, locale)}
                          </div>
                        </CardContent>
                      </Card>
                      <Card data-card-hover='false' className='gap-0 py-0'>
                        <CardContent className='p-4'>
                          <div className='text-muted-foreground text-xs font-medium'>
                            {t('Prompt Tokens')}
                          </div>
                          <div className='mt-1.5 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl'>
                            {formatNumber(summary?.prompt_tokens ?? 0, locale)}
                          </div>
                        </CardContent>
                      </Card>
                      <Card data-card-hover='false' className='gap-0 py-0'>
                        <CardContent className='p-4'>
                          <div className='text-muted-foreground text-xs font-medium'>
                            {t('Completion Tokens')}
                          </div>
                          <div className='mt-1.5 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl'>
                            {formatNumber(
                              summary?.completion_tokens ?? 0,
                              locale
                            )}
                          </div>
                        </CardContent>
                      </Card>
                      <Card data-card-hover='false' className='gap-0 py-0'>
                        <CardContent className='p-4'>
                          <div className='text-muted-foreground text-xs font-medium'>
                            {t('Total Tokens')}
                          </div>
                          <div className='mt-1.5 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl'>
                            {formatNumber(summary?.total_tokens ?? 0, locale)}
                          </div>
                        </CardContent>
                      </Card>
                    </div>

                    <div className='grid grid-cols-1 gap-6 lg:grid-cols-2'>
                      <div>
                        <h4 className='mb-2 text-sm font-medium'>
                          {t('Consumption by Model')}
                        </h4>
                        {byModel.length === 0 ? (
                          <EmptyState
                            title={t('No public usage records yet')}
                          />
                        ) : (
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>{t('Model')}</TableHead>
                                <TableHead className='text-right'>
                                  {t('Requests')}
                                </TableHead>
                                <TableHead className='text-right'>
                                  {t('Prompt')}
                                </TableHead>
                                <TableHead className='text-right'>
                                  {t('Completion')}
                                </TableHead>
                                <TableHead className='text-right'>
                                  {t('Total')}
                                </TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {byModel.map((row) => (
                                <TableRow key={row.model_name}>
                                  <TableCell className='font-mono text-xs'>
                                    {row.model_name}
                                  </TableCell>
                                  <TableCell className='text-right tabular-nums'>
                                    {formatNumber(row.request_count, locale)}
                                  </TableCell>
                                  <TableCell className='text-right tabular-nums'>
                                    {formatNumber(row.prompt_tokens, locale)}
                                  </TableCell>
                                  <TableCell className='text-right tabular-nums'>
                                    {formatNumber(
                                      row.completion_tokens,
                                      locale
                                    )}
                                  </TableCell>
                                  <TableCell className='text-right font-medium tabular-nums'>
                                    {formatNumber(row.total_tokens, locale)}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        )}
                      </div>

                      <div>
                        <h4 className='mb-2 text-sm font-medium'>
                          {t('Consumption by Credential')}
                        </h4>
                        {byToken.length === 0 ? (
                          <EmptyState
                            title={t('No public usage records yet')}
                          />
                        ) : (
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>{t('Credential Label')}</TableHead>
                                <TableHead className='text-right'>
                                  {t('Requests')}
                                </TableHead>
                                <TableHead className='text-right'>
                                  {t('Prompt')}
                                </TableHead>
                                <TableHead className='text-right'>
                                  {t('Completion')}
                                </TableHead>
                                <TableHead className='text-right'>
                                  {t('Total')}
                                </TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {byToken.map((row) => (
                                <TableRow key={row.token_name}>
                                  <TableCell>
                                    <Badge variant='outline'>
                                      {row.token_name}
                                    </Badge>
                                  </TableCell>
                                  <TableCell className='text-right tabular-nums'>
                                    {formatNumber(row.request_count, locale)}
                                  </TableCell>
                                  <TableCell className='text-right tabular-nums'>
                                    {formatNumber(row.prompt_tokens, locale)}
                                  </TableCell>
                                  <TableCell className='text-right tabular-nums'>
                                    {formatNumber(
                                      row.completion_tokens,
                                      locale
                                    )}
                                  </TableCell>
                                  <TableCell className='text-right font-medium tabular-nums'>
                                    {formatNumber(row.total_tokens, locale)}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </TitledCard>
            </TabsContent>

            <TabsContent value='settings' className='space-y-6'>
              {configQuery.isLoading ? (
                <LoadingState />
              ) : (
                <>
                  <TitledCard
                    title={t('Public Access & Limits')}
                    description={t(
                      'Configure default group, allowed models, context cap, and per-IP rate limits.'
                    )}
                    icon={<ShieldCheck className='h-4 w-4' />}
                  >
                    <div className='space-y-6'>
                      <div className='flex flex-wrap gap-8'>
                        <div className='flex items-center gap-3'>
                          <Switch
                            id='public-relay-enabled'
                            checked={form.enabled}
                            onCheckedChange={(checked) =>
                              setForm((prev) => ({ ...prev, enabled: checked }))
                            }
                          />
                          <Label htmlFor='public-relay-enabled'>
                            {t('Enable Public Relay')}
                          </Label>
                        </div>
                        <div className='flex items-center gap-3'>
                          <Switch
                            id='public-relay-allow-empty'
                            checked={form.allow_empty_key}
                            onCheckedChange={(checked) =>
                              setForm((prev) => ({
                                ...prev,
                                allow_empty_key: checked,
                              }))
                            }
                          />
                          <Label htmlFor='public-relay-allow-empty'>
                            {t('Allow Empty API Key')}
                          </Label>
                        </div>
                      </div>

                      <Separator />

                      <div className='grid grid-cols-1 gap-5 md:grid-cols-2'>
                        <div className='space-y-2'>
                          <Label htmlFor='bind-user-id'>
                            {t('Bind User ID')}
                          </Label>
                          <Input
                            id='bind-user-id'
                            type='number'
                            min={1}
                            value={form.bind_user_id || ''}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                bind_user_id: Number(e.target.value) || 0,
                              }))
                            }
                            placeholder='1'
                          />
                        </div>

                        <div className='space-y-2'>
                          <Label htmlFor='default-groups'>
                            {t('Default Groups')}
                          </Label>
                          <MultiSelect
                            id='default-groups'
                            options={groupOptions}
                            selected={form.groups}
                            onChange={(values) =>
                              setForm((prev) => ({
                                ...prev,
                                groups: values,
                                group: values[0] ?? '',
                              }))
                            }
                            placeholder={t('Select groups...')}
                            allowCreate
                          />
                        </div>
                      </div>

                      <div className='space-y-2'>
                        <Label htmlFor='default-allowed-models'>
                          {t('Default Allowed Models')}
                        </Label>
                        <MultiSelect
                          id='default-allowed-models'
                          options={defaultModelOptions}
                          selected={form.allowed_models}
                          onChange={(values) =>
                            setForm((prev) => ({
                              ...prev,
                              allowed_models: values,
                            }))
                          }
                          placeholder={t(
                            'Select models from selected groups...'
                          )}
                          allowCreate
                        />
                      </div>

                      <Separator />

                      <div className='grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3'>
                        <div className='space-y-2'>
                          <Label htmlFor='max-prompt-tokens'>
                            {t('Max Prompt Tokens')}
                          </Label>
                          <Input
                            id='max-prompt-tokens'
                            type='number'
                            min={1}
                            value={form.max_prompt_tokens || ''}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                max_prompt_tokens: Number(e.target.value) || 0,
                              }))
                            }
                            placeholder='20480'
                          />
                        </div>

                        <div className='space-y-2'>
                          <Label htmlFor='max-output-tokens'>
                            {t('Max Output Tokens')}
                          </Label>
                          <Input
                            id='max-output-tokens'
                            type='number'
                            min={1}
                            value={form.max_output_tokens || ''}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                max_output_tokens: Number(e.target.value) || 0,
                              }))
                            }
                            placeholder='2048'
                          />
                        </div>

                        <div className='space-y-2'>
                          <Label htmlFor='ip-max-concurrency'>
                            {t('Max Concurrency per IP')}
                          </Label>
                          <Input
                            id='ip-max-concurrency'
                            type='number'
                            min={1}
                            value={form.ip_max_concurrency || ''}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                ip_max_concurrency: Number(e.target.value) || 0,
                              }))
                            }
                            placeholder='3'
                          />
                        </div>

                        <div className='space-y-2'>
                          <Label htmlFor='ip-rate-count'>
                            {t('IP Rate Limit (Requests)')}
                          </Label>
                          <Input
                            id='ip-rate-count'
                            type='number'
                            min={1}
                            value={form.ip_rate_limit_count || ''}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                ip_rate_limit_count:
                                  Number(e.target.value) || 0,
                              }))
                            }
                            placeholder='60'
                          />
                        </div>

                        <div className='space-y-2'>
                          <Label htmlFor='ip-rate-duration'>
                            {t('Rate Limit Window (Minutes)')}
                          </Label>
                          <Input
                            id='ip-rate-duration'
                            type='number'
                            min={1}
                            value={form.ip_rate_limit_duration_min || ''}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                ip_rate_limit_duration_min:
                                  Number(e.target.value) || 0,
                              }))
                            }
                            placeholder='1'
                          />
                        </div>
                      </div>
                    </div>
                  </TitledCard>

                  <TitledCard
                    title={t('Custom Public Credentials')}
                    description={t(
                      'Define one or more public keys. Optional label sets token_name (public:<label>) for separate cost tracking.'
                    )}
                    icon={<KeyRound className='h-4 w-4' />}
                    action={
                      <Button
                        type='button'
                        variant='outline'
                        size='sm'
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            rules: [...prev.rules, createEmptyRule()],
                          }))
                        }
                      >
                        <Plus className='mr-1.5 h-4 w-4' />
                        {t('Add Credential')}
                      </Button>
                    }
                  >
                    {form.rules.length === 0 ? (
                      <EmptyState
                        title={t('No custom public credentials configured')}
                      />
                    ) : (
                      <div className='space-y-4'>
                        {form.rules.map((rule, index) => (
                          <PublicRuleCard
                            key={rule._uid}
                            rule={rule}
                            groupOptions={groupOptions}
                            defaultGroups={form.groups}
                            defaultMaxPromptTokens={form.max_prompt_tokens}
                            onChange={(patch) => updateRule(index, patch)}
                            onRemove={() => removeRule(index)}
                          />
                        ))}
                      </div>
                    )}
                  </TitledCard>
                </>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </Main>
  )
}
