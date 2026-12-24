// ── Per-exercise progress: scoping, chart series, and set formatting ─────────
// Pure helpers (no React/store imports) so they are easy to unit test.

import { format, parseISO, subMonths, subYears } from 'date-fns'
import type { ExerciseSessionRecord, ExerciseSetRecord } from '../store/exerciseHistoryStore'
import { bestOneRepMax } from './equipment'

/** `maxReps` is the stand-in metric for exercises that have never been loaded. */
export type ProgressMetric = 'oneRepMax' | 'maxLoad' | 'volume' | 'maxReps'
export type ProgressRange = '3m' | '1y' | 'all'

export interface ProgressPoint {
  date: string // YYYY-MM-DD
  value: number
}

/** First date included in a range, or null when unbounded. */
export function rangeStart(range: ProgressRange, today: string): string | null {
  if (range === 'all') return null
  const now = parseISO(today)
  return format(range === '3m' ? subMonths(now, 3) : subYears(now, 1), 'yyyy-MM-dd')
}

/**
 * Same scoping as computePersonalRecords (plan filter, nothing after today), so the
 * detail view lists exactly the sessions its Personal Records row counted.
 */
export function scopeSessions(
  records: ExerciseSessionRecord[],
  planId: string | null,
  today: string,
): ExerciseSessionRecord[] {
  return records.filter(r => r.calendarDate <= today && (planId === null || r.planId === planId))
}

export function filterByRange(
  records: ExerciseSessionRecord[],
  range: ProgressRange,
  today: string,
): ExerciseSessionRecord[] {
  const start = rangeStart(range, today)
  return start === null ? records : records.filter(r => r.calendarDate >= start)
}

/** True if any session used weight. A logged load of 0 counts as bodyweight. */
export function hasLoadedSession(records: ExerciseSessionRecord[]): boolean {
  return records.some(r => r.maxLoad !== null && r.maxLoad > 0)
}

function metricValue(r: ExerciseSessionRecord, metric: ProgressMetric): number | null {
  const value = {
    oneRepMax: () => bestOneRepMax(r.sets),
    maxLoad: () => r.maxLoad,
    volume: () => r.totalVolume,
    maxReps: () => r.maxReps,
  }[metric]()
  return value !== null && value > 0 ? value : null
}

/**
 * Chart points, oldest first. Sessions with no value for the metric are left out rather
 * than plotted as 0. Sessions on the same day share one point: volume adds up, every
 * other metric takes the day's best.
 */
export function buildProgressSeries(
  records: ExerciseSessionRecord[],
  metric: ProgressMetric,
): ProgressPoint[] {
  const byDate = new Map<string, number>()
  for (const r of records) {
    const value = metricValue(r, metric)
    if (value === null) continue
    const prev = byDate.get(r.calendarDate)
    byDate.set(
      r.calendarDate,
      prev === undefined ? value : metric === 'volume' ? prev + value : Math.max(prev, value),
    )
  }
  return [...byDate]
    .map(([date, value]) => ({ date, value }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * Round, evenly spaced axis ticks that enclose every value (about 3–5 of them).
 * Steps are whole numbers and the axis never goes below 0.
 */
export function axisTicks(values: number[]): number[] {
  if (values.length === 0) return []
  let min = Math.min(...values)
  let max = Math.max(...values)
  if (min === max) {
    // Flat line: give it some room so it sits mid-chart.
    const pad = Math.max(1, max * 0.05)
    min = Math.max(0, min - pad)
    max += pad
  }
  const rough = (max - min) / 3
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const nice = [1, 2, 5, 10].find(m => m * magnitude >= rough - 1e-9) ?? 10
  const step = Math.max(1, nice * magnitude)
  const ticks: number[] = []
  for (let i = Math.floor(min / step); i <= Math.ceil(max / step); i++) ticks.push(i * step)
  return ticks
}

/** One completed set as "185 × 5", or "12 reps" when no weight was used. Null if nothing was recorded. */
export function formatSet(set: ExerciseSetRecord): string | null {
  const load = set.load !== null && set.load > 0 ? set.load : null
  if (load === null) return set.reps === null ? null : `${set.reps} rep${set.reps === 1 ? '' : 's'}`
  return `${load} × ${set.reps ?? '–'}`
}

/** Completed working sets (the ones the chart's numbers come from), formatted for display. */
export function sessionSetLabels(record: ExerciseSessionRecord): string[] {
  return record.sets
    .filter(s => s.completed && !s.isWarmup)
    .map(formatSet)
    .filter((label): label is string => label !== null)
}
