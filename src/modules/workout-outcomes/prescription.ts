import type { LoggedSetActual } from './types'
import { topOfRepRange, wentLighter } from './exerciseProgress'

/**
 * What the next session of a lift should ask for, given the last one.
 *
 * Shared by the live tracker (which pre-fills it) and the "Next time" card (which
 * announces it), so the two can never disagree.
 *
 * - Double progression: every set climbs one rep at a time toward the top of the range.
 *   Weight goes up, and reps reset, only once *all* sets reach the top. A set already
 *   at the top waits there for the others.
 * - Single progression: weight goes up once every set hits its target.
 */

export type RepTarget = number | string | null | undefined

export function parseRepRange(reps: RepTarget): { low: number; high: number } | null {
  if (typeof reps !== 'string') return null
  const m = reps.match(/^\s*(\d+)\s*[-–]\s*(\d+)\s*$/)
  return m ? { low: Number(m[1]), high: Number(m[2]) } : null
}

/** True when the user pressed "Suppress" on the lift, so its next session repeats this one. */
export function isHeld(sets: LoggedSetActual[] | undefined): boolean {
  return sets?.some(s => s.progressionHeld) ?? false
}

/** Every planned working set was done, at the prescribed weight, for the top of its rep range. */
export function earnedLoadIncrease(targets: RepTarget[], prev: LoggedSetActual[] | undefined): boolean {
  const work = (prev ?? []).filter(s => !s.isWarmup)
  if (work.length === 0 || work.length < targets.length || isHeld(work)) return false
  return work.every((s, i) => {
    if (!s.completed || wentLighter(s)) return false
    if (s.isTimed) return typeof s.targetReps !== 'number' || (s.actualReps ?? 0) >= s.targetReps
    const top = topOfRepRange(targets[Math.min(i, targets.length - 1)])
    return top != null && (s.actualReps ?? 0) >= top
  })
}

/** Double progression's rep target for one set. Non-range targets pass through unchanged. */
export function doubleProgressionReps(
  target: RepTarget,
  prev: LoggedSetActual | undefined,
  opts: { loadIncreased: boolean; hold?: boolean },
): number | string | null {
  const range = parseRepRange(target)
  if (!range) return target ?? null
  if (opts.loadIncreased || prev?.actualReps == null) return range.low
  const next = prev.actualReps + (opts.hold ? 0 : 1)
  return Math.max(range.low, Math.min(next, range.high))
}
