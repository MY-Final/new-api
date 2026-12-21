import { formatLogQuota } from '@/lib/format'

import type { UserUsage } from '../types'

type Cost = { name: string; quota: number }

function rankedCosts<Item extends Cost>(items: Item[], other: Item) {
  items.sort(
    (left, right) =>
      right.quota - left.quota || left.name.localeCompare(right.name)
  )
  if (items.length <= 8) return items
  for (const item of items.splice(7)) other.quota += item.quota
  return [...items, other]
}

export function receiptGroups(
  costs: NonNullable<UserUsage['group_model_quota']>,
  otherGroups: string,
  otherModels: string
) {
  const groups = Object.entries(costs).map(([name, entries]) => {
    const models = Object.entries(entries).map(([model, quota]) => ({
      name: model,
      quota,
    }))
    return {
      name,
      quota: models.reduce((sum, model) => sum + model.quota, 0),
      models: rankedCosts(models, { name: otherModels, quota: 0 }),
    }
  })
  return rankedCosts(groups, { name: otherGroups, quota: 0, models: [] })
}

type Receipt = {
  period: string
  title: string
  via: string
  credit: string
  date: string
  issued: string
  time: string
  spending: string
  amount: string
  stats: [string, string][]
  metrics: [string, string][]
  breakdown: string
  cost: string
  groups: ReturnType<typeof receiptGroups>
  ungrouped: string
  unknown: string
  note: string
}

function drawPaper(pen: CanvasRenderingContext2D, height: number) {
  pen.fillStyle = '#efe9db'
  pen.fillRect(0, 0, 640, height)
  pen.strokeStyle = '#e4ddce'
  pen.lineWidth = 0.6
  pen.beginPath()
  for (let offset = -height; offset < 640; offset += 8) {
    pen.moveTo(offset, height)
    pen.lineTo(offset + height / 2, 0)
  }
  pen.stroke()
  pen.fillStyle = '#ac9b7b55'
  for (let dot = 0; dot < height * 4; dot++) {
    pen.fillRect(
      320 + 319 * Math.sin(dot * 129.73),
      height * (0.5 + 0.5 * Math.cos(dot * 1.137)),
      1.2,
      1.2
    )
  }
  pen.save()
  pen.shadowColor = '#51432f38'
  pen.shadowBlur = 32
  pen.shadowOffsetY = 12
  pen.fillStyle = '#f8f5ee'
  pen.beginPath()
  pen.moveTo(83, 83)
  pen.lineTo(558, 83)
  for (let tooth = 0; tooth < 43; tooth++) {
    const right = 558 - (tooth * 475) / 43
    pen.lineTo(right, height - 88)
    pen.lineTo(right - 5.5, height - 83)
  }
  pen.lineTo(83, height - 88)
  pen.closePath()
  pen.fill()
  pen.restore()
}

export function drawReceipt(data: Receipt) {
  const height =
    783 +
    data.groups.reduce((sum, group) => sum + 34 + group.models.length * 29, 0)
  const canvas = document.createElement('canvas')
  canvas.width = 1280
  canvas.height = height * 2
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas unavailable')
  const pen = context
  pen.scale(2, 2)
  pen.textBaseline = 'middle'
  drawPaper(pen, height)
  const ink = '#221f22',
    muted = '#77736e'
  function text(
    value: string,
    left: number,
    top: number,
    size: number,
    width: number,
    align: CanvasTextAlign,
    weight = 400,
    color = ink
  ) {
    pen.font = `${weight} ${size}px Consolas,'Microsoft YaHei',monospace`
    pen.fillStyle = color
    pen.textAlign = align
    pen.fillText(value, left, top, width)
  }
  function center(
    value: string,
    top: number,
    size: number,
    heavy = false,
    width = 414
  ) {
    pen.save()
    if (heavy) {
      pen.shadowColor = '#352d2938'
      pen.shadowBlur = 12
      pen.shadowOffsetY = 3
    }
    text(value, 320, top, size, width, 'center', heavy ? 700 : 400)
    const renderedWidth = Math.min(width, pen.measureText(value).width)
    pen.restore()
    return renderedWidth
  }
  function row(
    name: string,
    value: string,
    top: number,
    left = 115,
    size = 14,
    weight = 400,
    color = ink
  ) {
    pen.font = `${weight} ${size}px Consolas,'Microsoft YaHei',monospace`
    const width = Math.min(306, pen.measureText(value).width + 1)
    text(name, left, top, size, 526 - left - width - 14, 'left', weight, color)
    text(value, 526, top, size, width, 'right', weight, color)
  }
  function divider(top: number) {
    pen.strokeStyle = '#aaa69e'
    pen.lineWidth = 1
    pen.setLineDash([5, 5])
    pen.beginPath()
    pen.moveTo(127, top)
    pen.lineTo(514, top)
    pen.stroke()
  }
  center(data.title, 130, 32, true)
  center(data.via, 164, 13)
  row(data.date, data.period, 193)
  row(data.issued, data.time, 216)
  divider(238)
  pen.letterSpacing = '3px'
  center(data.spending, 260, 14)
  pen.letterSpacing = '0px'
  if (data.amount.includes('🥚')) {
    const amount = data.amount.replace('🥚', '').trim()
    const width = center(amount, 305, 60, true, 336)
    text('🥚', 320 - width / 2 - 8, 305, 28, 30, 'right')
  } else {
    center(data.amount, 305, 60, true)
  }
  center(data.note, 347, 12)
  divider(368)
  data.stats.forEach(([name, value], index) =>
    row(name, value, 390 + index * 23)
  )
  divider(457)
  row(data.breakdown, data.cost, 479, 115, 14, 400, muted)
  let top = 507
  data.groups.forEach((group, index) => {
    text(['◉', '▣', '✦', '●'][index % 4], 125, top, 16, 19, 'center', 700)
    row(
      group.name || data.ungrouped,
      formatLogQuota(group.quota),
      top,
      144,
      16,
      700
    )
    top += 32
    for (const model of group.models) {
      text('▫', 150, top, 17, 14, 'center', 700)
      row(model.name || data.unknown, formatLogQuota(model.quota), top, 164)
      top += 29
    }
    top += 2
  })
  divider(top - 8)
  data.metrics.forEach(([name, value], index) =>
    row(name, value, top + 14 + index * 23)
  )
  divider(top + 107)
  center('KunRouter', top + 132, 16, true)
  center(data.credit, top + 155, 12)
  return canvas.toDataURL('image/png')
}
