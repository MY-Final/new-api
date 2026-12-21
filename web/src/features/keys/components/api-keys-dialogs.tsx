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
import { lazy, Suspense, useEffect } from 'react'

import { LoadingState } from '@/components/loading-state'
import { useStatus } from '@/hooks/use-status'

import { ApiKeyCreatedDialog } from './api-key-created-dialog'
import { ApiKeysDeleteDialog } from './api-keys-delete-dialog'
import { ApiKeysMutateDrawer } from './api-keys-mutate-drawer'
import { useApiKeys } from './api-keys-provider'
import { CCSwitchDialog } from './dialogs/cc-switch-dialog'
import { MagpieImportDialog } from './dialogs/magpie-import-dialog'

const QuickConnectDialog = lazy(async () => ({
  default: (await import('./dialogs/quick-connect-dialog')).QuickConnectDialog,
}))

export function ApiKeysDialogs() {
  const { open, setOpen, currentRow, resolvedKey, setCreatedKeys } =
    useApiKeys()
  const { status } = useStatus()
  const quickConnect = status?.quick_connect_enabled === true
  const connect = typeof open === 'object' && open?.type === 'quick-connect'
  useEffect(() => {
    if (status && !quickConnect && connect) setOpen(null)
  }, [status, quickConnect, connect, setOpen])

  return (
    <>
      <ApiKeysMutateDrawer
        open={open === 'create' || open === 'update'}
        onOpenChange={(isOpen) => !isOpen && setOpen(null)}
        currentRow={open === 'update' ? currentRow || undefined : undefined}
      />
      <ApiKeyCreatedDialog
        open={open === 'created'}
        onConnect={
          quickConnect
            ? (id) => {
                setCreatedKeys([])
                setOpen({ type: 'quick-connect', keyId: id })
              }
            : undefined
        }
        onOpenChange={(isOpen) => {
          if (isOpen) return
          // Drop the raw key from memory as soon as the dialog closes.
          setCreatedKeys([])
          setOpen(null)
        }}
      />
      {quickConnect && connect && (
        <Suspense fallback={<LoadingState inline />}>
          <QuickConnectDialog
            initialKeyId={open.keyId}
            onClose={() => setOpen(null)}
            onCreate={() => setOpen('create')}
          />
        </Suspense>
      )}
      <ApiKeysDeleteDialog />
      <CCSwitchDialog
        open={open === 'cc-switch'}
        onOpenChange={(isOpen) => !isOpen && setOpen(null)}
        tokenKey={resolvedKey}
      />
      <MagpieImportDialog
        open={open === 'magpie'}
        onOpenChange={(isOpen) => !isOpen && setOpen(null)}
        apiKeyName={currentRow?.name || ''}
        tokenKey={resolvedKey}
      />
    </>
  )
}
