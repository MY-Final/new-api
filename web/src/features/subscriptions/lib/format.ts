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
import type { TFunction } from 'i18next'

import dayjs from '@/lib/dayjs'

import type { SubscriptionPlan } from '../types'

export function renewalPolicyLabel(
  policy: SubscriptionPlan['renewal_policy'],
  t: TFunction
): string {
  if (policy === 'queue') return t('Queue next term')
  if (policy === 'immediate') return t('Restart immediately')
  return t('Extend and reset quota')
}

export function renewalPolicyDescription(
  policy: SubscriptionPlan['renewal_policy'],
  t: TFunction
): string {
  if (policy === 'queue') {
    return t(
      'The next term starts when this plan expires or its non-resetting quota runs out. Temporary limits do not start a new term.'
    )
  }
  if (policy === 'immediate') {
    return t(
      'Renewing restarts this plan immediately. Unused time and quota do not carry over.'
    )
  }
  return t('Renewing extends the expiry date and resets the quota immediately.')
}

export function formatDuration(
  plan: Partial<SubscriptionPlan>,
  t: TFunction
): string {
  const unit = plan?.duration_unit || 'month'
  const value = plan?.duration_value || 1
  const unitLabels: Record<string, string> = {
    year: t('years'),
    month: t('months'),
    day: t('days'),
    hour: t('hours'),
    custom: t('Custom (seconds)'),
  }
  if (unit === 'custom') {
    const seconds = plan?.custom_seconds || 0
    if (seconds >= 86400) return `${Math.floor(seconds / 86400)} ${t('days')}`
    if (seconds >= 3600) return `${Math.floor(seconds / 3600)} ${t('hours')}`
    return `${seconds} ${t('seconds')}`
  }
  return `${value} ${unitLabels[unit] || unit}`
}

export function formatResetPeriod(
  plan: Partial<SubscriptionPlan>,
  t: TFunction
): string {
  const period = plan?.quota_reset_period || 'never'
  if (period === 'daily') return t('Daily')
  if (period === 'weekly') return t('Weekly')
  if (period === 'monthly') return t('Monthly')
  if (period === 'custom') {
    const seconds = Number(plan?.quota_reset_custom_seconds || 0)
    if (seconds >= 86400) return `${Math.floor(seconds / 86400)} ${t('days')}`
    if (seconds >= 3600) return `${Math.floor(seconds / 3600)} ${t('hours')}`
    if (seconds >= 60) return `${Math.floor(seconds / 60)} ${t('minutes')}`
    return `${seconds} ${t('seconds')}`
  }
  return t('No Reset')
}

export function formatTimestamp(ts: number): string {
  if (!ts) return '-'
  return dayjs(ts * 1000).format('YYYY-MM-DD HH:mm:ss')
}

export function subscriptionSourceLabel(
  source: string | undefined,
  t: TFunction
): string {
  switch (source) {
    case 'admin':
      return t('Admin grant')
    case 'order':
      return t('Order purchase')
    case 'balance':
      return t('Balance purchase')
    default:
      return source || '-'
  }
}

export function formatPlanPrice(
  amount: number,
  currency: string,
  locale?: Intl.LocalesArgument
): string {
  const currencyCode = currency?.trim().toUpperCase() || 'CNY'
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currencyCode,
      maximumFractionDigits: 2,
    }).format(Number(amount || 0))
  } catch {
    return `${currencyCode} ${Number(amount || 0).toFixed(2)}`
  }
}

export function formatWindowDuration(seconds: number, t: TFunction): string {
  if (seconds >= 86400 && seconds % 86400 === 0) {
    return `${seconds / 86400} ${t('days')}`
  }
  if (seconds >= 3600 && seconds % 3600 === 0) {
    return `${seconds / 3600} ${t('hours')}`
  }
  if (seconds >= 60 && seconds % 60 === 0) {
    return `${seconds / 60} ${t('minutes')}`
  }
  return `${seconds} ${t('seconds')}`
}

export function formatMultiplier(
  ratio: number,
  locale?: Intl.LocalesArgument
): string {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(ratio)}×`
}

export function estimatePlanEndTime(
  plan: Partial<SubscriptionPlan>,
  start: dayjs.ConfigType = Date.now()
): string | null {
  const base = dayjs(start)
  if (!base.isValid()) return null

  const unit = plan?.duration_unit || 'month'
  const value = Number(plan?.duration_value || 1)
  switch (unit) {
    case 'year':
      return base.add(value, 'year').format('YYYY-MM-DD HH:mm')
    case 'month':
      return base.add(value, 'month').format('YYYY-MM-DD HH:mm')
    case 'day':
      return base.add(value * 24, 'hour').format('YYYY-MM-DD HH:mm')
    case 'hour':
      return base.add(value, 'hour').format('YYYY-MM-DD HH:mm')
    case 'custom': {
      const seconds = Number(plan?.custom_seconds || 0)
      if (seconds <= 0) return null
      return base.add(seconds, 'second').format('YYYY-MM-DD HH:mm')
    }
    default:
      return null
  }
}
