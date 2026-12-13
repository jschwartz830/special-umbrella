import type { ExerciseSpec, WarmupRampSpec } from '../../../types/program'
import type { LoggedSetActual } from '../../../modules/workout-outcomes/types'

export interface SetTrackState {
  setElapsedSeconds: number
  completed: boolean
  actualReps: number | null
  actualLoad: number | null
  targetReps: number | string | null
  targetLoad: string | null
  restSeconds: number | null
  actualRestSeconds: number | null
  resolvedLoadLbs: number | null
  isWarmup?: boolean
  /** True when the set is measured in seconds (duration-based) rather than reps. */
  isTimed?: boolean
  /** Barbell loading step from the previous set, per side ("+25s", "−10s, +35s"). */
  plateNote?: string
  /** The weight the note was planned for; the note hides once the weight is edited. */
  plateNoteLoad?: number | null
  /** The planned per-side stack for plateNoteLoad, so the Plates line matches the loading note. */
  platePerSide?: number[]
}

export interface ExerciseTrackState {
  exercise: string
  isWarmup: boolean
  sets: SetTrackState[]
  previousSets?: LoggedSetActual[]
  addedDuringWorkout?: boolean
  progressionMode?: string
  supersetGroupId?: string
  /** Rep-ladder position, e.g. "Ladder session 3/24 · max 5". */
  ladderStatus?: string
}


export function parseWarmupPercentages(warmup: ExerciseSpec['warmup']): number[] {
  if (!warmup) return []
  if (typeof warmup === 'string') {
    return warmup
      .split(/[/;,]+/)
      .map(part => part.trim().match(/(\d+(?:\.\d+)?)\s*%?/)?.[1])
      .filter((part): part is string => Boolean(part))
      .map(Number)
      .filter(n => Number.isFinite(n) && n > 0)
  }
  return warmup.percentages.filter(n => Number.isFinite(n) && n > 0)
}

export function warmupRampObject(warmup: ExerciseSpec['warmup']): WarmupRampSpec | null {
  return warmup && typeof warmup === 'object' ? warmup : null
}

export function warmupRepsForIndex(warmup: ExerciseSpec['warmup'], index: number): number | string {
  const explicit = warmupRampObject(warmup)?.reps?.[index]
  if (explicit != null) return explicit
  return [8, 5, 3, 2, 1][index] ?? 1
}


function parseRepRange(reps: number | string | null | undefined): { low: number; high: number } | null {
  if (reps == null || typeof reps === 'number') return null
  const m = reps.match(/^\s*(\d+)\s*[-–]\s*(\d+)\s*$/)
  if (!m) return null
  return { low: parseInt(m[1]), high: parseInt(m[2]) }
}

export function resolveDoubleProgressionTarget(
  reps: number | string | null | undefined,
  prevReps: number | null | undefined,
): number | string | null {
  if (reps == null) return null
  const range = parseRepRange(reps)
  if (!range) return typeof reps === 'string' ? reps : reps
  const { low, high } = range
  if (prevReps == null) return low
  if (prevReps >= high) return low
  return Math.min(prevReps + 1, high)
}

/**
 * Double progression: true when last session's set reached the top of the rep range,
 * so today's set resets to the bottom of the range and the load should go up a step.
 */
export function doubleProgressionLoadUp(
  reps: number | string | null | undefined,
  prevReps: number | null | undefined,
): boolean {
  const range = parseRepRange(reps)
  return range != null && prevReps != null && prevReps >= range.high
}

export function resolveActualReps(actualReps: number | null, targetReps: number | string | null): number | null {
  if (typeof actualReps === 'number') return actualReps
  if (typeof targetReps === 'number') return targetReps
  if (typeof targetReps !== 'string') return null

  const range = targetReps.match(/^\s*(\d+)\s*-\s*(\d+)\s*$/)
  if (range) {
    const low = Number(range[1])
    const high = Number(range[2])
    return Number.isFinite(high) ? Math.max(low, high) : null
  }

  const single = Number(targetReps.trim())
  return Number.isFinite(single) ? single : null
}
/**
 * True when a logged work set came in under its target reps. For a range
 * ("8-12") the bottom of the range is the bar. Warmups, timed sets, and sets
 * without a numeric target never count as missed.
 */
export function missedTargetReps(set: Pick<SetTrackState, 'actualReps' | 'targetReps' | 'isWarmup' | 'isTimed'>): boolean {
  if (set.isWarmup || set.isTimed || set.actualReps == null) return false
  const target = typeof set.targetReps === 'number'
    ? set.targetReps
    : parseRepRange(set.targetReps)?.low ?? Number(set.targetReps?.trim())
  return Number.isFinite(target) && set.actualReps < target
}

/**
 * Planned length of a timed set in seconds: the (editable) actual value, else
 * the target. Null for rep sets or when no positive duration is set.
 */
export function timedTargetSecs(set: Pick<SetTrackState, 'isTimed' | 'actualReps' | 'targetReps'>): number | null {
  if (!set.isTimed) return null
  const secs = set.actualReps ?? (typeof set.targetReps === 'number' ? set.targetReps : null)
  return secs != null && secs > 0 ? secs : null
}

/** localStorage key for an in-progress tracker session's draft. */
export function activeDraftKey(workoutInstanceId: string): string {
  return `wpt_active_draft_${workoutInstanceId}`
}

/**
 * Progress in a saved tracker draft — exercises with every set logged, out of
 * all exercises — or null when there's no (readable) draft.
 */
export function readDraftProgress(workoutInstanceId: string): { doneExercises: number; totalExercises: number } | null {
  try {
    const raw = window.localStorage.getItem(activeDraftKey(workoutInstanceId))
    if (!raw) return null
    const exercises = (JSON.parse(raw) as { exercises?: Pick<ExerciseTrackState, 'sets'>[] }).exercises ?? []
    return {
      doneExercises: exercises.filter(ex => ex.sets.length > 0 && ex.sets.every(s => s.completed)).length,
      totalExercises: exercises.length,
    }
  } catch {
    return null
  }
}

export function fmt(s: number): string {
  const m = Math.floor(s / 60)
  return `${m}:${(s % 60).toString().padStart(2, '0')}`
}

export function parseRestSecs(rest?: string | null): number | null {
  if (!rest) return null
  const s = rest.trim().toLowerCase()
  if (s.endsWith('m')) return Math.round(Number(s.slice(0, -1)) * 60)
  if (s.endsWith('s')) return Number(s.slice(0, -1))
  const n = Number(s)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function parseNumericLoad(load?: string | null): number | null {
  if (!load) return null
  const m = load.match(/(\d+(\.\d+)?)/)
  return m ? Number(m[1]) : null
}

export function parseInputNumber(v: string): number | null {
  if (!v.trim()) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * The set to do next: the first unfinished set, or the first unfinished set of
 * `focusExIdx` when one is focused. Supersets alternate — warmups first, then
 * working sets. Within a group, while any member has warmups left, the member
 * with the fewest finished warmups goes next (A-w1 → B-w1 → A-w2 → B-w2); after
 * that, the member with the fewest finished working sets (A1 → B1 → A2 → B2).
 * Ties go to plan order.
 */
export function findNextSet(
  exercises: Pick<ExerciseTrackState, 'sets' | 'supersetGroupId'>[],
  focusExIdx: number | null = null,
): { exIdx: number; setIdx: number } | null {
  const nextIn = (ei: number) => exercises[ei].sets.findIndex(s => !s.completed)
  const nextWarmupIn = (ei: number) => exercises[ei].sets.findIndex(s => !s.completed && s.isWarmup)
  const done = (ei: number, warmup: boolean) =>
    exercises[ei].sets.filter(s => s.completed && !!s.isWarmup === warmup).length

  let start = focusExIdx != null && exercises[focusExIdx] && nextIn(focusExIdx) !== -1 ? focusExIdx : -1
  if (start === -1) start = exercises.findIndex((_, ei) => nextIn(ei) !== -1)
  if (start === -1) return null

  const groupId = exercises[start].supersetGroupId
  if (!groupId) return { exIdx: start, setIdx: nextIn(start) }

  const members = exercises.map((_, ei) => ei).filter(ei => exercises[ei].supersetGroupId === groupId)
  const pick = (candidates: number[], warmup: boolean) => candidates.reduce((best, ei) =>
    done(ei, warmup) < done(best, warmup) || (done(ei, warmup) === done(best, warmup) && ei < best) ? ei : best)

  // Warmups for every member come before anyone's working sets.
  const warming = members.filter(ei => nextWarmupIn(ei) !== -1)
  if (warming.length > 0) {
    const ei = pick(warming, true)
    return { exIdx: ei, setIdx: nextWarmupIn(ei) }
  }
  const working = members.filter(ei => nextIn(ei) !== -1)
  const ei = pick(working, false)
  return { exIdx: ei, setIdx: nextIn(ei) }
}

/**
 * Display order for the live tracker: a permutation of exercise indices.
 * The exercises array itself never moves, so timers, rest owners and other
 * state keyed by exercise index stay valid while the user reorders the list.
 */
export function normalizeExerciseOrder(order: unknown, length: number): number[] {
  const seen = new Set<number>()
  const result: number[] = []
  if (Array.isArray(order)) {
    for (const i of order) {
      if (Number.isInteger(i) && i >= 0 && i < length && !seen.has(i)) {
        seen.add(i)
        result.push(i)
      }
    }
  }
  for (let i = 0; i < length; i++) if (!seen.has(i)) result.push(i)
  return result
}

/** Moves the entry at display position `from` to display position `to`. */
export function moveInOrder(order: number[], from: number, to: number): number[] {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) return order
  const next = [...order]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}

/**
 * Pushes an exercise (and its superset partners, so the group stays together)
 * to the end of the display order, keeping their relative order. Used to skip
 * an exercise for now, e.g. when its equipment is taken.
 */
export function pushExerciseToEnd(
  order: number[],
  exercises: Pick<ExerciseTrackState, 'supersetGroupId'>[],
  exIdx: number,
): number[] {
  const groupId = exercises[exIdx]?.supersetGroupId
  const moving = (i: number) => i === exIdx || (!!groupId && exercises[i]?.supersetGroupId === groupId)
  return [...order.filter(i => !moving(i)), ...order.filter(moving)]
}

/**
 * Initial display order: the plan's order, or, when resuming a logged
 * workout, the order the exercises were logged in (unknown names keep
 * their plan position after the logged ones).
 */
export function initialExerciseOrder(names: string[], loggedNames?: string[]): number[] {
  const identity = names.map((_, i) => i)
  if (!loggedNames?.length) return identity
  const rank = (name: string) => {
    const r = loggedNames.indexOf(name)
    return r === -1 ? loggedNames.length : r
  }
  return identity.sort((a, b) => rank(names[a]) - rank(names[b]) || a - b)
}

/**
 * Stable superset letters. Groups keep the letter they were given; groups
 * without one (in the order given) take the lowest letter not in use.
 * Letters are never derived from list position alone, so creating a group
 * above existing ones can't relabel them.
 */
export function assignSupersetLabels(groupIds: string[], existing: Record<string, string>): Record<string, string> {
  const ids = [...new Set(groupIds)]
  const result: Record<string, string> = {}
  const used = new Set<string>()
  for (const id of ids) {
    const label = existing[id]
    if (label && !used.has(label)) {
      result[id] = label
      used.add(label)
    }
  }
  for (const id of ids) {
    if (result[id]) continue
    let n = 0
    while (used.has(supersetLetter(n))) n++
    result[id] = supersetLetter(n)
    used.add(result[id])
  }
  return result
}

/** 0 → A, 25 → Z, 26 → AA. */
export function supersetLetter(n: number): string {
  return n < 26 ? String.fromCharCode(65 + n) : supersetLetter(Math.floor(n / 26) - 1) + String.fromCharCode(65 + (n % 26))
}

/** Index of a superset letter (A → 0), for picking its color. */
export function supersetLetterIndex(label: string): number {
  return [...label].reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1
}
