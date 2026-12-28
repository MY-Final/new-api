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
import { useTranslation } from 'react-i18next'

import { Main } from '@/components/layout'
import { Badge } from '@/components/ui/badge'

import { SystemInstancesPanel } from './components/system-instances-panel'
import { SystemTasksPanel } from './components/system-tasks-panel'

export function SystemInfo() {
  const { t } = useTranslation()

  return (
    <Main>
      <div
        data-app-scroll-container='true'
        className='min-h-0 flex-1 overflow-auto px-3 py-4 sm:px-4 sm:py-6'
      >
        <div className='mx-auto w-full max-w-7xl space-y-5'>
          <header className='flex items-center gap-2'>
            <h2 className='truncate text-lg font-bold tracking-tight sm:text-xl'>
              {t('System Info')}
            </h2>
            <Badge variant='outline' className='shrink-0'>
              Root
            </Badge>
          </header>
          <SystemInstancesPanel />
          <SystemTasksPanel />
        </div>
      </div>
    </Main>
  )
}
