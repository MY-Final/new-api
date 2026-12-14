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
import {
  CrownIcon,
  Wallet01Icon,
  Wrench01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import { Badge } from '@/components/ui/badge'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { formatMultiplier } from '@/features/subscriptions/lib/format'
import { toIntlLocale } from '@/i18n/languages'
import { formatLogQuota, formatQuotaPrecise } from '@/lib/format'

import { hasToolSurcharge } from '../lib/format'
import type { LogOtherData } from '../types'

interface LogCostDisplayProps {
  quota: number
  other: LogOtherData | null
  isAdmin?: boolean
  showBillingSource?: boolean
}

function ToolSurchargeMarker() {
  const { t } = useTranslation()
  const label = t('Includes tool-call surcharge')

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge
            variant='warning'
            className='h-5 min-w-5 cursor-help gap-0 rounded-full px-1'
            role='img'
            aria-label={label}
            tabIndex={0}
            data-tool-surcharge-indicator='true'
          >
            <HugeiconsIcon
              icon={Wrench01Icon}
              strokeWidth={2}
              aria-hidden='true'
            />
            <span
              className='text-[9px] leading-none font-bold'
              aria-hidden='true'
            >
              +
            </span>
          </Badge>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function LogCostDisplay(props: LogCostDisplayProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const isSubscription = props.other?.billing_source === 'subscription'
  const showToolSurcharge = hasToolSurcharge(props.other)
  const detail = props.isAdmin ? props.other?.admin_info?.billing_detail : null
  const sourceLabels = {
    sub2api: 'Sub2API',
    channel: t('Channel'),
    subscription: t('Subscription'),
  }
  const quota = isSubscription
    ? (props.other?.subscription_consumed ?? props.quota)
    : props.quota
  const charge = formatLogQuota(quota)
  const estimated =
    detail?.upstream_cost_quota != null
      ? formatLogQuota(detail.upstream_cost_quota)
      : undefined
  let source: string | undefined

  // A log billed to a subscription always names its funding source: that
  // subscription may have expired since, and the viewer may hold no active
  // plan today. Only the wallet marker is contextual and follows
  // showBillingSource.
  if (isSubscription) {
    source = t('Subscription')
  } else if (
    props.showBillingSource &&
    props.other?.billing_source === 'wallet'
  ) {
    source = t('Wallet')
  }

  return (
    <TooltipProvider>
      <div className='inline-flex w-fit items-center gap-1.5'>
        <StatusBadge
          type='badge'
          variant='neutral'
          size='lg'
          copyable={false}
          className='border-border/80 bg-muted/60 text-foreground h-auto min-h-6 rounded-md border py-1 font-semibold tabular-nums'
        >
          {source ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    className='inline-flex shrink-0 cursor-help items-center'
                    role='img'
                    aria-label={source}
                    tabIndex={0}
                  >
                    <HugeiconsIcon
                      icon={isSubscription ? CrownIcon : Wallet01Icon}
                      className='size-3.5'
                      strokeWidth={2}
                      aria-hidden='true'
                    />
                  </span>
                }
              />
              <TooltipContent>{source}</TooltipContent>
            </Tooltip>
          ) : null}
          {detail ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    role='group'
                    tabIndex={0}
                    className='grid cursor-help justify-items-start gap-0.5'
                    aria-label={
                      estimated
                        ? `${t('User charge')} ${charge}, ${t('Estimated upstream cost')} ${estimated}`
                        : `${t('User charge')} ${charge}`
                    }
                  >
                    <span className='whitespace-nowrap text-emerald-700 dark:text-emerald-400'>
                      {charge}
                    </span>
                    {estimated && (
                      <span className='text-xs leading-none font-medium whitespace-nowrap text-amber-700 dark:text-amber-400'>
                        {estimated}
                      </span>
                    )}
                  </span>
                }
              />
              <TooltipContent className='grid grid-cols-[auto_auto] gap-x-4 gap-y-1 tabular-nums'>
                <span>{t('Original cost')}</span>
                <span>{formatQuotaPrecise(detail.original_quota)}</span>
                {props.other?.group_ratio != null && (
                  <>
                    <span>{t('Group Ratio')}</span>
                    <span>
                      {formatMultiplier(props.other.group_ratio, locale)}
                    </span>
                  </>
                )}
                <span>{t('User charge')}</span>
                <span>{formatQuotaPrecise(quota)}</span>
                {detail.upstream_cost_quota != null && (
                  <>
                    <span>{t('Cost source')}</span>
                    <span>
                      {detail.cost_source && sourceLabels[detail.cost_source]}
                    </span>
                    {detail.resolved_rate_multiplier != null && (
                      <>
                        <span>{t('Base multiplier')}</span>
                        <span>
                          {formatMultiplier(
                            detail.resolved_rate_multiplier,
                            locale
                          )}
                        </span>
                      </>
                    )}
                    {detail.upstream_cost_ratio != null && (
                      <>
                        <span>{t('Upstream cost ratio')}</span>
                        <span>
                          {formatMultiplier(detail.upstream_cost_ratio, locale)}
                        </span>
                      </>
                    )}
                    <span>{t('Estimated upstream cost')}</span>
                    <span>
                      {formatQuotaPrecise(detail.upstream_cost_quota)}
                    </span>
                  </>
                )}
              </TooltipContent>
            </Tooltip>
          ) : (
            <span className='whitespace-nowrap'>{charge}</span>
          )}
        </StatusBadge>
        {showToolSurcharge ? <ToolSurchargeMarker /> : null}
      </div>
    </TooltipProvider>
  )
}
