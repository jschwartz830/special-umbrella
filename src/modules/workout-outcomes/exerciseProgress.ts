import type { ExerciseSpec } from '../../types/program'
import type { LoggedExerciseActual, LoggedSetActual } from './types'

/**
 * How one exercise went, for its progression rule:
 * - 'hit'        every working set completed at the top of its rep range → rule's `then`
 * - 'in_range'   some sets short of the top, but all inside the range   → hold (`else` doesn't fire)
 * - 'missed'     a set fell below its range, or was done lighter         → rule's `else`
 * - 'incomplete' exercise skipped, held, or not all working sets done    → no rule fires
 */
export type ExerciseProgressResult = 'hit' | 'in_range' | 'missed' | 'incomplete'

/** Top of a rep target: "8-12" → 12, "5+" → 5, 5 → 5. Null when there's no rep number (AMRAP, timed). */
export function topOfRepRange(reps: number | string | null | undefined): number | null {
  if (typeof reps === 'number') return Number.isFinite(reps) ? reps : null
  if (typeof reps !== 'string') return null
  const nums = reps.match(/\d+/g)
  return nums ? Math.max(...nums.map(Number)) : null
}

/** Lifted less than the program asked for: the reps don't count as earning the next jump. */
export function wentLighter(s: LoggedSetActual): boolean {
  return s.prescribedLoad != null && s.actualLoad != null && s.actualLoad < s.prescribedLoad
}

/** Bottom of a rep target: "8-12" → 8. For a single number it equals the top. */
function bottomOfRepRange(reps: number | string | null | undefined): number | null {
  if (typeof reps === 'number') return Number.isFinite(reps) ? reps : null
  const nums = reps?.match(/\d+/g)
  return nums ? Math.min(...nums.map(Number)) : null
}

export function evaluateExerciseProgress(
  spec: ExerciseSpec,
  logged: LoggedExerciseActual | undefined,
): ExerciseProgressResult {
  const work = (logged?.sets ?? []).filter(s => !s.isWarmup)
  if (work.length === 0 || !work.every(s => s.completed) || work.some(s => s.progressionHeld)) return 'incomplete'
  const setSpecs = Array.isArray(spec.sets) ? spec.sets : []
  const reaches = (bound: typeof topOfRepRange) => work.every((s, i) => {
    const target = setSpecs.length > 0
      ? (setSpecs[Math.min(i, setSpecs.length - 1)].reps ?? spec.reps)
      : spec.reps
    const min = bound(target)
    return min == null || (s.actualReps ?? 0) >= min
  })
  if (work.some(wentLighter)) return 'missed'
  if (reaches(topOfRepRange)) return 'hit'
  return reaches(bottomOfRepRange) ? 'in_range' : 'missed'
}
