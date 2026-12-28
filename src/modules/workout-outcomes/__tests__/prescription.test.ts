import { describe, it, expect } from 'vitest'
import { doubleProgressionReps, earnedLoadIncrease } from '../prescription'
import { buildNextTargets, previewNextTarget } from '../nextTargets'
import { DEFAULT_EQUIPMENT } from '../../../lib/equipment'
import type { ExerciseSpec } from '../../../types/program'
import type { LoggedSetActual } from '../types'

const set = (actualReps: number, actualLoad: number | null = 100, patch: Partial<LoggedSetActual> = {}): LoggedSetActual =>
  ({ actualReps, actualLoad, completed: true, ...patch })

describe('earnedLoadIncrease', () => {
  const range = ['8-12', '8-12']
  it('needs every set at the top of the range', () => {
    expect(earnedLoadIncrease(range, [set(12), set(12)])).toBe(true)
    expect(earnedLoadIncrease(range, [set(12), set(11)])).toBe(false)
  })
  it('needs every planned set, at the prescribed weight, and not held', () => {
    expect(earnedLoadIncrease(range, [set(12)])).toBe(false)
    expect(earnedLoadIncrease(range, [set(12), set(12, 90, { prescribedLoad: 100 })])).toBe(false)
    expect(earnedLoadIncrease(range, [set(12), set(12, 100, { progressionHeld: true })])).toBe(false)
  })
  it('AMRAP without a number never earns weight by itself', () => {
    expect(earnedLoadIncrease(['AMRAP'], [set(20)])).toBe(false)
  })
})

describe('doubleProgressionReps', () => {
  it('a set at the top waits there for the others, then all reset together', () => {
    expect(doubleProgressionReps('8-12', set(12), { loadIncreased: false })).toBe(12)
    expect(doubleProgressionReps('8-12', set(10), { loadIncreased: false })).toBe(11)
    expect(doubleProgressionReps('8-12', set(12), { loadIncreased: true })).toBe(8)
  })
  it('stays inside the range, and repeats when held', () => {
    expect(doubleProgressionReps('8-12', set(4), { loadIncreased: false })).toBe(8)
    expect(doubleProgressionReps('8-12', set(10), { loadIncreased: false, hold: true })).toBe(10)
    expect(doubleProgressionReps('8-12', undefined, { loadIncreased: false })).toBe(8)
  })
})

describe('next targets use weights you can load', () => {
  const next = (spec: ExerciseSpec, sets: LoggedSetActual[], effort: number | null = null) => buildNextTargets({
    planId: 'p', workoutInstanceId: 'p_2026-01-01', slot: { id: 's', type: 'weights', name: 'x', exercises: [spec] },
    logged: [{ exercise: spec.exercise, sets }], varsBefore: {}, varsAfter: {}, ladderStates: {}, effort,
    equipment: DEFAULT_EQUIPMENT.home,
  })[0]
  const spec = (exercise: string): ExerciseSpec => ({ exercise, sets: 2, reps: '8-12', progressionType: 'double' })

  it('steps a landmine by one small plate and a cable by its stack', () => {
    expect(next(spec('Single Arm Landmine Press'), [set(12, 45), set(12, 45)])).toMatchObject({ load: 47.5, reps: '8' })
    expect(next(spec('Lat Pulldown'), [set(12, 100), set(12, 100)])).toMatchObject({ load: 110, reps: '8' })
  })
  it('keeps the reps when there is nothing heavier', () => {
    expect(next(spec('Dumbbell Row'), [set(12, 50), set(12, 50)])).toMatchObject({ load: 50, reps: '12', change: 'hold' })
  })
  it('one set at the top does not reset it', () => {
    expect(next(spec('Lat Pulldown'), [set(12, 100), set(10, 100)])).toMatchObject({ load: 100, reps: '12/11' })
  })
  it('an all-out session repeats', () => {
    expect(next(spec('Lat Pulldown'), [set(12, 100), set(12, 100)], 5)).toMatchObject({ load: 100, reps: '12', change: 'hold' })
  })
  it('bodyweight stays at the top until weight is added', () => {
    expect(next(spec('Pull-Ups'), [set(12, null), set(12, null)])).toMatchObject({ load: null, reps: '12', change: 'up' })
  })

  it('mid-workout preview applies the lift\'s own rule', () => {
    const squat: ExerciseSpec = { exercise: 'Barbell Squat', sets: 1, reps: 5, load: 'squat', progress: { if: 'all_reps', then: 'squat += 5' } }
    const vars = { squat: 155 }
    expect(previewNextTarget(squat, { exercise: 'Barbell Squat', sets: [set(5, 155)] }, { vars })).toMatchObject({ load: 160, change: 'up' })
    expect(previewNextTarget(squat, { exercise: 'Barbell Squat', sets: [set(4, 155)] }, { vars })).toMatchObject({ load: 155, change: 'hold' })
    expect(vars.squat).toBe(155)
  })
})
