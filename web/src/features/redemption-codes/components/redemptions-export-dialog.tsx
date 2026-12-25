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
import { Download, Loader2 } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { formatQuota, formatTimestampToDate } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'

import { isRedemptionExpired } from '../lib'
import type { Redemption } from '../types'

export type RedemptionExportData = {
  keys: string[]
  name: string
  quota: string
}

type RedemptionsExportDialogProps =
  | {
      mode?: 'created'
      data: RedemptionExportData
      onClose: () => void
    }
  | {
      mode: 'list'
      selectedRows: Redemption[]
      filteredTotal: number
      loadFiltered: () => Promise<Redemption[]>
      onClose: () => void
    }

type ExportFormat = 'txt' | 'csv' | 'md'

type ExportTable = {
  headers: string[]
  rows: string[][]
}

function escapeMarkdown(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll(/[\\`*_[\]|<>]/g, '\\$&')
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`
  }
  return value
}

function serializeTable(table: ExportTable, format: ExportFormat): string {
  const rows = table.rows.map((row) =>
    row.map((value) => value.replaceAll(/[\t\r\n]+/g, ' '))
  )
  if (format === 'csv') {
    return `${[table.headers, ...rows]
      .map((row) => row.map(escapeCsvCell).join(','))
      .join('\n')}\n`
  }
  if (format === 'md') {
    const markdownRows = [
      table.headers,
      table.headers.map(() => '---'),
      ...rows.map((row) => row.map((value) => escapeMarkdown(value))),
    ]
    return `${markdownRows.map((row) => `| ${row.join(' | ')} |`).join('\n')}\n`
  }
  return `${rows.map((row) => row.join('\t')).join('\n')}\n`
}

function downloadExport(content: string, format: ExportFormat) {
  let mimeType = 'text/plain;charset=utf-8'
  if (format === 'md') {
    mimeType = 'text/markdown;charset=utf-8'
  } else if (format === 'csv') {
    mimeType = 'text/csv;charset=utf-8'
  }
  const blob = new Blob([format === 'csv' ? `\ufeff${content}` : content], {
    type: mimeType,
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `redemption-codes-${Date.now()}.${format}`
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function RedemptionsExportDialog(props: RedemptionsExportDialogProps) {
  const { t } = useTranslation()
  const id = useId()
  const [format, setFormat] = useState<ExportFormat>('txt')
  const [includeName, setIncludeName] = useState(true)
  const [includeQuota, setIncludeQuota] = useState(true)
  const [includeType, setIncludeType] = useState(false)
  const [includeExpires, setIncludeExpires] = useState(false)
  const [includeCreated, setIncludeCreated] = useState(false)
  const [onlyAvailable, setOnlyAvailable] = useState(false)
  const [scope, setScope] = useState<'selected' | 'filtered'>(
    props.mode !== 'list' || props.selectedRows.length > 0
      ? 'selected'
      : 'filtered'
  )
  const [downloading, setDownloading] = useState(false)
  const [saveToFile, setSaveToFile] = useState(false)

  const exportList = async () => {
    if (props.mode !== 'list') return
    setDownloading(true)
    try {
      let rows =
        scope === 'selected' ? props.selectedRows : await props.loadFiltered()
      if (onlyAvailable) {
        rows = rows.filter(
          (item) =>
            item.status === 1 &&
            !isRedemptionExpired(item.expired_time, item.status)
        )
      }
      if (rows.length === 0) {
        handleServerError(
          new Error(t('No redemption codes to export')),
          t('No redemption codes to export')
        )
        return
      }
      const headers: string[] = []
      if (includeName) headers.push(t('Name'))
      headers.push(t('Code'))
      if (includeQuota) headers.push(t('Quota'))
      if (includeType) headers.push(t('Type'))
      if (includeExpires) headers.push(t('Expires'))
      if (includeCreated) headers.push(t('Created'))
      const tableRows = rows.map((item) => {
        const row: string[] = []
        if (includeName) row.push(item.name)
        row.push(item.key)
        if (includeQuota) row.push(formatQuota(item.quota))
        if (includeType) {
          row.push(item.type === 'paid' ? t('Paid code') : t('Reward code'))
        }
        if (includeExpires) {
          row.push(
            item.expired_time === 0
              ? t('Never')
              : formatTimestampToDate(item.expired_time)
          )
        }
        if (includeCreated) {
          row.push(formatTimestampToDate(item.created_time))
        }
        return row
      })
      downloadExport(
        serializeTable({ headers, rows: tableRows }, format),
        format
      )
      props.onClose()
    } catch (error) {
      handleServerError(error, t('Failed to export redemption codes'))
    } finally {
      setDownloading(false)
    }
  }

  if (props.mode === 'list') {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !downloading) props.onClose()
        }}
        title={t('Export Redemption Codes')}
        description={t(
          'Export selected rows or all results matching the current filters.'
        )}
        contentClassName='sm:max-w-md'
        bodyClassName='space-y-5'
        footer={
          <>
            <Button
              variant='outline'
              onClick={props.onClose}
              disabled={downloading}
            >
              {t('Cancel')}
            </Button>
            <Button onClick={() => void exportList()} disabled={downloading}>
              {downloading ? (
                <Loader2 className='h-4 w-4 animate-spin' />
              ) : (
                <Download className='h-4 w-4' />
              )}
              {t('Export')}
            </Button>
          </>
        }
      >
        {props.selectedRows.length > 0 ? (
          <RadioGroup
            value={scope}
            onValueChange={(value) => {
              if (value === 'selected' || value === 'filtered') {
                setScope(value)
              }
            }}
            aria-label={t('Rows to export')}
            className='space-y-2'
          >
            <div className='flex items-center gap-2'>
              <RadioGroupItem value='selected' id={`${id}-selected`} />
              <Label htmlFor={`${id}-selected`}>
                {t('Selected rows ({{count}})', {
                  count: props.selectedRows.length,
                })}
              </Label>
            </div>
            <div className='flex items-center gap-2'>
              <RadioGroupItem value='filtered' id={`${id}-filtered`} />
              <Label htmlFor={`${id}-filtered`}>
                {t('All filtered results ({{count}})', {
                  count: props.filteredTotal,
                })}
              </Label>
            </div>
          </RadioGroup>
        ) : (
          <p className='text-muted-foreground text-sm'>
            {t('All filtered results ({{count}})', {
              count: props.filteredTotal,
            })}
          </p>
        )}

        <div className='flex items-center gap-2'>
          <Checkbox
            id={`${id}-only-available`}
            checked={onlyAvailable}
            onCheckedChange={setOnlyAvailable}
          />
          <Label htmlFor={`${id}-only-available`}>
            {t('Only unused and unexpired')}
          </Label>
        </div>

        <div className='space-y-2'>
          <Label>{t('Save redemption codes')}</Label>
          <RadioGroup
            value={format}
            onValueChange={(value) => {
              if (value === 'txt' || value === 'csv' || value === 'md') {
                setFormat(value)
              }
            }}
            aria-label={t('Save redemption codes')}
            className='flex flex-wrap gap-x-5 gap-y-3'
          >
            {[
              { value: 'txt', label: t('Save as TXT') },
              { value: 'csv', label: t('Save as CSV') },
              { value: 'md', label: t('Save as Markdown') },
            ].map((option) => (
              <div key={option.value} className='flex items-center gap-2'>
                <RadioGroupItem
                  value={option.value}
                  id={`${id}-${option.value}`}
                />
                <Label htmlFor={`${id}-${option.value}`}>{option.label}</Label>
              </div>
            ))}
          </RadioGroup>
        </div>

        <div className='flex flex-wrap gap-x-6 gap-y-3'>
          <div className='flex items-center gap-2'>
            <Checkbox
              id={`${id}-name`}
              checked={includeName}
              onCheckedChange={setIncludeName}
            />
            <Label htmlFor={`${id}-name`}>{t('Include name')}</Label>
          </div>
          <div className='flex items-center gap-2'>
            <Checkbox
              id={`${id}-quota`}
              checked={includeQuota}
              onCheckedChange={setIncludeQuota}
            />
            <Label htmlFor={`${id}-quota`}>{t('Include quota')}</Label>
          </div>
          <div className='flex items-center gap-2'>
            <Checkbox
              id={`${id}-type`}
              checked={includeType}
              onCheckedChange={setIncludeType}
            />
            <Label htmlFor={`${id}-type`}>{t('Include type')}</Label>
          </div>
          <div className='flex items-center gap-2'>
            <Checkbox
              id={`${id}-expires`}
              checked={includeExpires}
              onCheckedChange={setIncludeExpires}
            />
            <Label htmlFor={`${id}-expires`}>
              {t('Include expiration time')}
            </Label>
          </div>
          <div className='flex items-center gap-2'>
            <Checkbox
              id={`${id}-created`}
              checked={includeCreated}
              onCheckedChange={setIncludeCreated}
            />
            <Label htmlFor={`${id}-created`}>
              {t('Include creation time')}
            </Label>
          </div>
        </div>
      </Dialog>
    )
  }

  const handleComplete = () => {
    if (!saveToFile) {
      props.onClose()
      return
    }
    const headers: string[] = []
    if (includeName) headers.push(t('Name'))
    headers.push(t('Code'))
    if (includeQuota) headers.push(t('Quota'))
    const rows = props.data.keys.map((key) => {
      const row: string[] = []
      if (includeName) row.push(props.data.name)
      row.push(key)
      if (includeQuota) row.push(props.data.quota)
      return row
    })
    downloadExport(serializeTable({ headers, rows }, format), format)
    props.onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t('Redemption codes created')}
      description={t('Successfully created {{count}} redemption codes', {
        count: props.data.keys.length,
      })}
      contentClassName='sm:max-w-md'
      bodyClassName='space-y-5'
      footer={<Button onClick={handleComplete}>{t('Done')}</Button>}
    >
      <div className='flex items-center gap-2'>
        <Checkbox
          id={`${id}-save-file`}
          checked={saveToFile}
          onCheckedChange={setSaveToFile}
        />
        <Label htmlFor={`${id}-save-file`}>{t('Save as a file')}</Label>
      </div>
      {saveToFile && (
        <div className='space-y-4 pl-6'>
          <RadioGroup
            value={format}
            onValueChange={(value) => {
              if (value === 'txt' || value === 'csv' || value === 'md') {
                setFormat(value)
              }
            }}
            aria-label={t('Save redemption codes')}
            className='flex flex-wrap gap-x-5 gap-y-3'
          >
            {[
              { value: 'txt', label: t('Save as TXT') },
              { value: 'csv', label: t('Save as CSV') },
              { value: 'md', label: t('Save as Markdown') },
            ].map((option) => (
              <div key={option.value} className='flex items-center gap-2'>
                <RadioGroupItem
                  value={option.value}
                  id={`${id}-${option.value}`}
                />
                <Label htmlFor={`${id}-${option.value}`}>{option.label}</Label>
              </div>
            ))}
          </RadioGroup>
          <div className='flex flex-wrap gap-6'>
            <div className='flex items-center gap-2'>
              <Checkbox
                id={`${id}-name`}
                checked={includeName}
                onCheckedChange={setIncludeName}
              />
              <Label htmlFor={`${id}-name`}>{t('Include name')}</Label>
            </div>
            <div className='flex items-center gap-2'>
              <Checkbox
                id={`${id}-quota`}
                checked={includeQuota}
                onCheckedChange={setIncludeQuota}
              />
              <Label htmlFor={`${id}-quota`}>{t('Include quota')}</Label>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  )
}
