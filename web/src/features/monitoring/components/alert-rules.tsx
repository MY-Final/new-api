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
import { Bell } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { handleServerError } from '@/lib/handle-server-error'

import type { Rules } from './operations'

export function AlertRules(props: {
  rules: Rules
  save: (rules: Rules) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const labels = {
    sla: 'SLA < (%)',
    cpu: 'CPU ≥ (%)',
    memory: `${t('Memory')} ≥ (%)`,
    ttft: 'TTFT P99 ≥ (ms)',
  }
  return (
    <Dialog
      title={t('Alert rules')}
      open={open}
      onOpenChange={setOpen}
      contentClassName='sm:max-w-md'
      description={t(
        'Show warnings on this dashboard. Thresholds are saved in this browser.'
      )}
      trigger={
        <Button size='sm' variant='outline'>
          <Bell />
          {t('Alert rules')}
        </Button>
      }
    >
      <form
        className='space-y-3'
        onSubmit={(event) => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          try {
            props.save({
              sla: Number(values.get('sla')),
              cpu: Number(values.get('cpu')),
              memory: Number(values.get('memory')),
              ttft: Number(values.get('ttft')),
            })
            setOpen(false)
          } catch (error) {
            handleServerError(error)
          }
        }}
      >
        {(Object.keys(labels) as (keyof Rules)[]).map((key) => (
          <Label key={key} className='flex items-center justify-between'>
            {labels[key]}
            <Input
              className='w-28'
              name={key}
              type='number'
              required
              defaultValue={props.rules[key]}
              min={key === 'ttft' ? 1 : 0}
              max={key === 'ttft' ? undefined : 100}
              step='any'
            />
          </Label>
        ))}
        <Button type='submit' className='w-full'>
          {t('Save')}
        </Button>
      </form>
    </Dialog>
  )
}
