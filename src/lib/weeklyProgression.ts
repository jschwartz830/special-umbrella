// Pure helpers for the week-by-week progression editor (Plan.programMeta:
// weekly flag, per-week schedule values, deload weeks).

import type { PlanDay } from '../types'
import type { ProgramMeta, ProgressionRule } from '../types/program'

export type ScheduleValue = number | string
export const DEFAULT_DELOAD_MULTIPLIER = 0.6

/** `list` stretched/cut to `weeks` entries; short lists repeat their last value (as the engine does). */
export function normalizeSeries(list: ScheduleValue[], weeks: number): ScheduleValue[] {
  if (list.length === 0) return Array(weeks).fill('')
  return Array.from({ length: weeks }, (_, i) => list[Math.min(i, list.length - 1)])
}

export function isNumericSeries(list: ScheduleValue[]): boolean {
  return list.length > 0 && list.every(v => typeof v === 'number')
}

/** Even ramp from `start` to `end` over `weeks`, rounded to `step`. */
export function rampSeries(start: number, end: number, weeks: number, step = 1): number[] {
  if (weeks <= 1) return [start]
  return Array.from({ length: weeks }, (_, i) => {
    const raw = start + ((end - start) * i) / (weeks - 1)
    return Math.round(raw / step) * step
  })
}

/** `{key}` placeholders used anywhere in the plan's days, with the day labels using each. */
export function placeholderUsage(days: PlanDay[]): Map<string, string[]> {
  const usage = new Map<string, string[]>()
  const walk = (v: unknown, label: string) => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(/\{(\w+)\}/g)) {
        if (m[1] === 'week') continue
        const labels = usage.get(m[1]) ?? []
        if (!labels.includes(label)) labels.push(label)
        usage.set(m[1], labels)
      }
    } else if (Array.isArray(v)) v.forEach(x => walk(x, label))
    else if (v && typeof v === 'object') Object.values(v).forEach(x => walk(x, label))
  }
  for (const d of days) walk(d.slots, d.label)
  return usage
}

export function toggleWeek(weeks: number[], week: number): number[] {
  return weeks.includes(week) ? weeks.filter(w => w !== week) : [...weeks, week].sort((a, b) => a - b)
}

/** Every `n`th week (n, 2n, …) up to `total`. */
export function everyNthWeek(n: number, total: number): number[] {
  const out: number[] = []
  for (let w = n; w <= total; w += n) out.push(w)
  return out
}

/** Set deload weeks, dropping the deload block entirely when none remain. */
export function withDeloadWeeks(meta: ProgramMeta, weeks: number[]): ProgramMeta {
  const { deload, ...rest } = meta
  if (weeks.length === 0) return rest
  return { ...rest, deload: { ...deload, weeks } }
}

export function emptyMeta(): ProgramMeta {
  return { version: 1, vars: {} }
}

// ── Per-lift rule summaries ──────────────────────────────────────────────────

const CONDITION_TEXT: Record<string, string> = {
  all_reps: 'every set hits its reps',
  'all_reps and effort <= 3': 'every set hits its reps at moderate effort',
  'all_reps and effort <= 2': 'every set hits its reps easily',
  session_complete: 'the session is done',
}

/** Short plain-English description of a progression rule, e.g. "+5 to squat when every set hits its reps". */
export function describeRule(rule: ProgressionRule | undefined): string | null {
  if (!rule?.then) return null
  const m = rule.then.match(/^\s*(\w+)\s*([+-])=\s*([\d.]+)\s*$/)
  const action = m ? `${m[2] === '+' ? '+' : '−'}${m[3]} to ${m[1].replace(/_/g, ' ')}` : rule.then
  if (!rule.if) return action
  return `${action} when ${CONDITION_TEXT[rule.if.trim()] ?? rule.if}`
}
