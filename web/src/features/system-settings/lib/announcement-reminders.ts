export type Reminder = {
  start: number
  hours: number
  end: number
  unread: boolean
}

export function nextReminder(plan: Reminder, now: number) {
  if (plan.start > now) return plan.start
  if (!plan.hours) return 0
  const step = plan.hours * 3600
  const next = plan.start + (Math.floor((now - plan.start) / step) + 1) * step
  return plan.end && next > plan.end ? 0 : next
}
