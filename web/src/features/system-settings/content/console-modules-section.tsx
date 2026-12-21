import { useTranslation } from 'react-i18next'

import { useStatus } from '@/hooks/use-status'

import { SettingsCard } from '../components/settings-card'
import { SettingsSwitchField } from '../components/settings-form-layout'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'
import type { ContentSettings } from '../types'

export function ConsoleModulesSection(props: { settings: ContentSettings }) {
  const { t } = useTranslation()
  const { status } = useStatus()
  const update = useUpdateOption()
  const modules = [
    {
      key: 'console_setting.quick_connect_enabled',
      label: t('Quick connect'),
      description: t(
        'Configure clients and test API keys from the overview and API Keys page.'
      ),
    },
    { key: 'console_setting.quick_actions_enabled', label: t('Quick actions') },
    { key: 'console_setting.setup_guide_enabled', label: t('Setup guide') },
    {
      key: 'console_setting.usage_summary_enabled',
      label: t('Usage at a glance'),
    },
    {
      key: 'console_setting.spending_overview_enabled',
      label: t('Personal spending'),
      description: t(
        'Show net spending, refunds, wallet estimates and daily budget alerts.'
      ),
    },
    {
      key: 'console_setting.free_quota_panel_enabled',
      label: t('Free quota'),
      description: t(
        'Show the daily allowance and schedule on the overview when the free group is enabled.'
      ),
    },
    {
      key: 'console_setting.service_activity_enabled',
      label: t('Service activity'),
      description: [
        t('Show group health and recent failed requests.'),
        status?.error_log_enabled === false &&
          t(
            'Error logging is disabled. Set ERROR_LOG_ENABLED=true to record failed requests.'
          ),
      ]
        .filter(Boolean)
        .join(' '),
    },
  ] as const

  return (
    <SettingsSection title={t('Console modules')}>
      <SettingsCard
        title={t('Overview')}
        description={t('Changes apply to all users immediately.')}
      >
        <div className='divide-y'>
          {modules.map((item) => (
            <SettingsSwitchField
              key={item.key}
              controlId={item.key}
              label={item.label}
              description={'description' in item ? item.description : undefined}
              checked={props.settings[item.key]}
              disabled={update.isPending}
              onCheckedChange={(value) =>
                update.mutate({ key: item.key, value })
              }
            />
          ))}
        </div>
      </SettingsCard>
    </SettingsSection>
  )
}
