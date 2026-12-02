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
import { useQuery } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { MultiSelect, type Option } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { getPublicGroupModels } from '../api'
import type { PublicCredentialRule } from '../types'

interface PublicRuleCardProps {
  rule: PublicCredentialRule
  groupOptions: Option[]
  defaultGroups: string[]
  defaultMaxPromptTokens: number
  onChange: (patch: Partial<PublicCredentialRule>) => void
  onRemove: () => void
}

export function PublicRuleCard(props: PublicRuleCardProps) {
  const { t } = useTranslation()

  const effectiveGroups = useMemo(
    () =>
      props.rule.groups.length > 0 ? props.rule.groups : props.defaultGroups,
    [props.rule.groups, props.defaultGroups]
  )

  const modelsQuery = useQuery({
    queryKey: ['public-relay-group-models', effectiveGroups],
    queryFn: () => getPublicGroupModels(effectiveGroups),
    enabled: effectiveGroups.length > 0,
  })

  const modelOptions = useMemo<Option[]>(() => {
    const merged = new Set<string>(modelsQuery.data ?? [])
    for (const m of props.rule.allowed_models) {
      if (m) merged.add(m)
    }
    return [...merged].map((m) => ({ label: m, value: m }))
  }, [modelsQuery.data, props.rule.allowed_models])

  return (
    <Card>
      <CardContent className='space-y-4 pt-6'>
        <div className='grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-12'>
          <div className='space-y-2 lg:col-span-3'>
            <Label>{t('Label (for stats)')}</Label>
            <Input
              value={props.rule.name}
              onChange={(e) => props.onChange({ name: e.target.value })}
              placeholder={t('e.g. tea')}
            />
          </div>

          <div className='space-y-2 lg:col-span-5'>
            <Label>{t('Public Key')}</Label>
            <Input
              value={props.rule.key}
              onChange={(e) => props.onChange({ key: e.target.value })}
              placeholder={t('Enter custom public key')}
            />
          </div>

          <div className='flex items-end gap-2 lg:col-span-4'>
            <div className='flex-1 space-y-2'>
              <Label>{t('Max Prompt Override')}</Label>
              <Input
                type='number'
                min={0}
                value={props.rule.max_prompt_tokens || ''}
                onChange={(e) =>
                  props.onChange({
                    max_prompt_tokens: Number(e.target.value) || 0,
                  })
                }
                placeholder={String(props.defaultMaxPromptTokens || 20480)}
              />
            </div>
            <Button
              type='button'
              variant='ghost'
              size='icon'
              onClick={props.onRemove}
              aria-label={t('Remove')}
            >
              <Trash2 className='text-destructive h-4 w-4' />
            </Button>
          </div>
        </div>

        <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
          <div className='space-y-2'>
            <Label>{t('Groups Override')}</Label>
            <MultiSelect
              options={props.groupOptions}
              selected={props.rule.groups}
              onChange={(values) =>
                props.onChange({ groups: values, group: values[0] ?? '' })
              }
              placeholder={t('Leave empty to inherit default groups')}
              allowCreate
            />
          </div>

          <div className='space-y-2'>
            <Label>{t('Allowed Models Override')}</Label>
            <MultiSelect
              options={modelOptions}
              selected={props.rule.allowed_models}
              onChange={(values) => props.onChange({ allowed_models: values })}
              placeholder={t('Leave empty to inherit default allowed models')}
              allowCreate
            />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
