/** Renders the real tracker, so what it pre-fills (and that it renders at all) is covered. */
import { describe, it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('zustand/middleware', () => ({ persist: (fn: unknown) => fn }))

import { ActiveWorkoutTracker } from '../ActiveWorkoutTracker'
import type { WorkoutSlot } from '../../../types'
import type { ExerciseSpec } from '../../../types/program'
import type { LoggedSetActual } from '../../../modules/workout-outcomes/types'

const done = (actualReps: number, actualLoad: number | null, patch: Partial<LoggedSetActual> = {}): LoggedSetActual =>
  ({ actualReps, actualLoad, completed: true, ...patch })

/** The [reps, weight] pre-filled in each set row. */
function prefill(spec: ExerciseSpec, prev: LoggedSetActual[], opts: { vars?: Record<string, number>; isDeload?: boolean } = {}) {
  const slot: WorkoutSlot = { id: 's', type: 'weights', name: 'Lift', location: 'home', isDeload: opts.isDeload, exercises: [{ warmup: 'none', ...spec }] }
  const html = renderToStaticMarkup(
    <ActiveWorkoutTracker
      planId="p" workoutInstanceId="p_2026-12-28" planDay={{ id: 'd', label: 'Day', slots: [slot] }} slot={slot}
      programVars={opts.vars ?? {}} previousOutcome={null} previousSetsByExercise={{ [spec.exercise]: prev }}
      minimized={false} onMinimize={() => {}} onResume={() => {}} onCancel={() => {}} onComplete={() => {}}
    />,
  )
  const values = [...html.matchAll(/<input[^>]*>/g)].map(m => m[0].match(/value="([^"]*)"/)?.[1] ?? '')
  return values.flatMap((v, i) => i % 2 === 0 ? [`${v}x${values[i + 1]}`] : [])
}

const dbl = (exercise: string, patch: Partial<ExerciseSpec> = {}): ExerciseSpec =>
  ({ exercise, sets: 2, reps: '8-12', progressionType: 'double', ...patch })

describe('tracker prefill', () => {
  it('landmine: every set at the top → one small plate heavier, reps reset', () => {
    expect(prefill(dbl('Single Arm Landmine Press'), [done(12, 55), done(12, 55)])).toEqual(['8x57.5', '8x57.5'])
  })
  it('one set at the top waits for the other', () => {
    expect(prefill(dbl('Lat Pulldown'), [done(12, 100), done(10, 100)])).toEqual(['12x100', '11x100'])
  })
  it('single progression carries the earned jump into the next session', () => {
    const spec: ExerciseSpec = { exercise: 'Lat Pulldown', sets: 1, reps: 10, progressionType: 'single' }
    expect(prefill(spec, [done(10, 100)])).toEqual(['10x110'])
    expect(prefill(spec, [done(9, 100)])).toEqual(['10x100'])
  })
  it('held, all-out and deload sessions repeat', () => {
    expect(prefill(dbl('Lat Pulldown', { sets: 1 }), [done(12, 100, { progressionHeld: true })])).toEqual(['12x100'])
    expect(prefill(dbl('Lat Pulldown', { sets: 1 }), [done(12, 100, { maxEffort: true })])).toEqual(['12x100'])
    expect(prefill(dbl('Lat Pulldown', { sets: 1 }), [done(12, 100)], { isDeload: true })).toEqual(['12x100'])
  })
  it('program variable: reps reset only when the weight really went up', () => {
    const spec = dbl('Barbell Squat', { sets: 1, load: 'squat' })
    expect(prefill(spec, [done(12, 155)], { vars: { squat: 160 } })).toEqual(['8x160'])
    expect(prefill(spec, [done(12, 155)], { vars: { squat: 155 } })).toEqual(['12x155'])
  })
  it("the plan's weight wins after it was edited", () => {
    const spec: ExerciseSpec = { exercise: 'Lat Pulldown', sets: 1, reps: 10, load: '80lb' }
    expect(prefill(spec, [done(10, 100, { targetLoad: '100lb' })])).toEqual(['10x80'])
    expect(prefill(spec, [done(10, 100, { targetLoad: '80lb' })])).toEqual(['10x100'])
  })
})
