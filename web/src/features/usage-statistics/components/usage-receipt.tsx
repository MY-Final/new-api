import { Download, ReceiptText } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { downloadImage } from '@/features/canvas/lib/history'
import { toIntlLocale } from '@/i18n/languages'
import dayjs from '@/lib/dayjs'
import {
  formatLogQuota,
  formatNumber,
  formatCompactNumber,
  formatPercent,
} from '@/lib/format'

import { drawReceipt, receiptGroups } from '../lib/usage-receipt'
import type { UserUsage } from '../types'

export function UsageReceipt({
  data,
  range,
}: {
  data?: UserUsage
  range?: { start: Date; end: Date }
}) {
  const { t, i18n } = useTranslation()
  const [image, setImage] = useState<string>()
  function preview() {
    if (!data?.group_model_quota) return
    const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
    const { summary } = data
    const groups = receiptGroups(
      data.group_model_quota,
      t('Other groups'),
      t('Other models')
    )
    const daily = range && dayjs(range.start).isSame(range.end, 'day')
    const dateFormat = locale?.startsWith('zh') ? 'YYYY年M月D日' : 'YYYY-MM-DD'
    const dates = range ? [dayjs(range.start), dayjs(range.end)] : []
    const fullDay =
      daily &&
      dates[0].format('HH:mm:ss') === '00:00:00' &&
      dates[1].format('HH:mm:ss') === '23:59:59'
    let period = t('All time')
    if (range) {
      period = fullDay
        ? dates[0].format(dateFormat)
        : dates.map((date) => date.format('YYYY-MM-DD HH:mm')).join(' – ')
    }
    try {
      setImage(
        drawReceipt({
          period,
          title: daily ? t('Daily AI bill') : t('AI usage bill'),
          via: t('Via KunRouter'),
          credit: t('Design inspired by the magpie usage plugin'),
          date: t('Date'),
          issued: t('Bill issued'),
          time: dayjs().format(`${dateFormat} HH:mm`),
          spending: t('Net API cost'),
          amount: formatLogQuota(summary.net_quota),
          stats: [
            [t('Requests'), formatNumber(summary.request_count, locale)],
            [t('Gross spending'), formatLogQuota(summary.consumed_quota)],
            [t('Refunded'), formatLogQuota(summary.refunded_quota)],
          ],
          metrics: [
            [
              t('Total Tokens'),
              formatCompactNumber(summary.total_tokens, locale),
            ],
            [t('Input'), formatCompactNumber(summary.input_tokens, locale)],
            [t('Output'), formatCompactNumber(summary.output_tokens, locale)],
            [
              t('Cache Hit Rate'),
              summary.input_tokens
                ? formatPercent(
                    (100 * summary.cache_read_tokens) / summary.input_tokens,
                    locale
                  )
                : '–',
            ],
          ],
          breakdown: `${t('Group')} / ${t('Model')}`,
          cost: t('Cost'),
          groups,
          ungrouped: t('Ungrouped'),
          unknown: t('Unknown'),
          note: t('Usage summary only. Not an invoice.'),
        })
      )
    } catch {
      toast.error(t('Failed to export'))
    }
  }
  return (
    <>
      <Button
        className='ml-auto'
        size='sm'
        disabled={!data?.group_model_quota}
        onClick={preview}
      >
        <ReceiptText />
        {t('Export card')}
      </Button>
      <Dialog
        open={!!image}
        onOpenChange={(open) => {
          if (!open) setImage(undefined)
        }}
        title={t('Export card')}
        contentClassName='sm:max-w-lg'
        footer={
          <Button
            onClick={async () => {
              if (
                image &&
                !(await downloadImage(
                  image,
                  `KunRouter-${dayjs().format('YYYYMMDD-HHmmss')}.png`
                ))
              ) {
                toast.error(t('Failed to export'))
              }
            }}
          >
            <Download />
            {t('Download')} PNG
          </Button>
        }
      >
        {image && (
          <img
            className='w-full rounded-lg'
            src={image}
            alt={t('AI usage bill')}
          />
        )}
      </Dialog>
    </>
  )
}
