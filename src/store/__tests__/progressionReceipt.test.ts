/** Editing a logged workout re-judges it, and undoing it puts the numbers back. */
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('zustand/middleware', () => ({ persist: (fn: unknown) => fn }))

import { useOutcomeStore, makeWorkoutInstanceId } from '../outcomeStore'
import { useProgramStore } from '../programStore'
import type { WorkoutSlot } from '../../types'

const slot: WorkoutSlot = {
  id: 's', type: 'weights', name: 'A',
  exercises: [{ exercise: 'Squat', sets: 1, reps: 5, load: 'squat', progress: { if: 'all_reps', then: 'squat += 5', else: 'squat = squat * 0.9' } }],
}
const run: WorkoutSlot = {
  id: 'r', type: 'run', name: 'Run',
  runConfig: { progressionEligible: true, progressionGroupId: 'g', targetDistanceMiles: 3, defaultStepMiles: 0.5 },
} as WorkoutSlot
const D1 = makeWorkoutInstanceId('p', '2026-10-20')
const D2 = makeWorkoutInstanceId('p', '2026-10-22')
const store = () => useOutcomeStore.getState()
const squat = () => useProgramStore.getState().getVars('p').squat
const log = (id: string, reps: number) => store().logOutcomeWithProgression({
  workoutInstanceId: id, completionState: 'completed',
  weightsActual: { exercises: [{ exercise: 'Squat', sets: [{ actualReps: reps, completed: true }] }] },
}, slot)
const logRun = (id: string, miles: number) => store().logOutcomeWithProgression({
  workoutInstanceId: id, completionState: 'completed', runActual: { actualDistanceMiles: miles },
}, run)

beforeEach(() => {
  useOutcomeStore.setState({ outcomes: {}, progressionStates: {}, ladderStates: {} })
  useProgramStore.setState({ vars: { p: { squat: 100, bench: 50 } } })
})

describe('progression receipts', () => {
  it('saving an edit does not progress twice', () => {
    log(D1, 5); log(D1, 5); log(D1, 5)
    expect(squat()).toBe(105)
  })

  it('correcting the reps re-judges the session', () => {
    log(D1, 5); log(D1, 3)
    expect(squat()).toBe(90)
    log(D1, 5)
    expect(squat()).toBe(105)
  })

  it('undo puts the weight back', () => {
    log(D1, 5)
    store().removeOutcome(D1)
    expect(squat()).toBe(100)
  })

  it('follows the workout to a new date', () => {
    log(D1, 5)
    store().moveOutcome(D1, D2)
    log(D2, 5)
    expect(squat()).toBe(105)
  })

  it('an old session cannot disturb progress made since, however often it is edited', () => {
    log(D1, 5); log(D2, 5)
    log(D1, 3); log(D1, 5)
    expect(squat()).toBe(110)
    store().removeOutcome(D1)
    expect(squat()).toBe(110)
  })

  it('leaves a weight set by hand alone', () => {
    log(D1, 5)
    useProgramStore.getState().setVars('p', { squat: 135 })
    log(D1, 3)
    expect(squat()).toBe(135)
  })

  it('workouts logged before receipts existed do not progress again', () => {
    useOutcomeStore.setState({ outcomes: { [D1]: { workoutInstanceId: D1, completionState: 'completed' } } })
    log(D1, 5)
    expect(squat()).toBe(100)
  })

  it('covers run targets too', () => {
    const miles = () => store().progressionStates.g?.currentTargetDistanceMiles
    logRun(D1, 3); logRun(D1, 3)
    expect(miles()).toBe(3.5)
    store().removeOutcome(D1)
    expect(miles()).toBeUndefined()
  })
})
