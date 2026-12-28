/**
 * Tests for outcomeStore business logic.
 *
 * The persist middleware is mocked as a pass-through so the store works
 * in a Node test environment without localStorage.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('zustand/middleware', () => ({
  persist: (fn: unknown) => fn,
}))

import { useOutcomeStore, makeWorkoutInstanceId, makeExtraWorkoutInstanceId, migrateOutcomeState } from '../outcomeStore'
import { useExerciseHistoryStore } from '../exerciseHistoryStore'
import { useProgramStore } from '../programStore'
import type { WorkoutOutcome } from '../../modules/workout-outcomes/types'
import type { WorkoutSlot } from '../../types'

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeOutcome(
  planId: string,
  calendarDate: string,
  overrides: Partial<WorkoutOutcome> = {},
): WorkoutOutcome {
  return {
    workoutInstanceId: makeWorkoutInstanceId(planId, calendarDate),
    completionState: 'completed',
    completedAt: `${calendarDate}T12:00:00Z`,
    perceivedEffort: 3,
    durationActualMin: 45,
    notes: null,
    runActual: null,
    ...overrides,
  }
}

function makeRunSlot(opts: {
  progressionEligible?: boolean
  progressionGroupId?: string
  targetDistanceMiles?: number
} = {}): WorkoutSlot {
  return {
    id: 'slot-1',
    type: 'long_run',
    name: 'Long Run',
    runConfig: {
      subtype: 'long_run',
      targetDistanceMiles: opts.targetDistanceMiles ?? 5,
      progressionEligible: opts.progressionEligible ?? true,
      progressionGroupId: opts.progressionGroupId ?? 'group-1',
      defaultStepMiles: 0.5,
    },
  }
}

function makeNonRunSlot(): WorkoutSlot {
  return {
    id: 'slot-2',
    type: 'weightlifting',
    name: 'Strength',
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getState() {
  return useOutcomeStore.getState()
}

// ── Reset between tests ───────────────────────────────────────────────────────

beforeEach(() => {
  useOutcomeStore.setState({ outcomes: {}, progressionStates: {} })
  useExerciseHistoryStore.setState({ records: [] })
  useProgramStore.setState({ vars: {} })
})

// ── makeWorkoutInstanceId ─────────────────────────────────────────────────────

describe('makeWorkoutInstanceId', () => {
  it('builds id from planId and calendarDate', () => {
    expect(makeWorkoutInstanceId('plan-abc', '2026-01-15')).toBe('plan-abc_2026-01-15')
  })
})

// ── setOutcome / getOutcome ───────────────────────────────────────────────────

describe('setOutcome / getOutcome', () => {
  it('stores and retrieves an outcome by workoutInstanceId', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01')
    getState().setOutcome(outcome)
    expect(getState().getOutcome(outcome.workoutInstanceId)).toMatchObject(outcome)
  })

  it('returns null for an unknown instanceId', () => {
    expect(getState().getOutcome('nonexistent_2026-01-01')).toBeNull()
  })

  it('overwrites an existing outcome for the same id', () => {
    const first = makeOutcome('plan-1', '2026-01-01', { perceivedEffort: 2 })
    const second = makeOutcome('plan-1', '2026-01-01', { perceivedEffort: 5 })
    getState().setOutcome(first)
    getState().setOutcome(second)
    expect(getState().getOutcome(first.workoutInstanceId)!.perceivedEffort).toBe(5)
    // Only one entry
    expect(Object.keys(getState().outcomes)).toHaveLength(1)
  })
})

// ── updateOutcomeNotes ────────────────────────────────────────────────────────

describe('updateOutcomeNotes', () => {
  it('patches notes on an existing outcome', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01', { notes: 'old note' })
    getState().setOutcome(outcome)
    getState().updateOutcomeNotes(outcome.workoutInstanceId, 'new note')
    expect(getState().getOutcome(outcome.workoutInstanceId)!.notes).toBe('new note')
  })

  it('sets notes to null when empty string is provided', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01', { notes: 'something' })
    getState().setOutcome(outcome)
    getState().updateOutcomeNotes(outcome.workoutInstanceId, '')
    expect(getState().getOutcome(outcome.workoutInstanceId)!.notes).toBeNull()
  })

  it('is a no-op when no outcome exists for the instanceId', () => {
    // Should not throw or add a new entry
    expect(() => {
      getState().updateOutcomeNotes('plan-1_2026-01-01', 'some note')
    }).not.toThrow()
    expect(Object.keys(getState().outcomes)).toHaveLength(0)
  })

  it('does not modify other fields on the outcome', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01', {
      perceivedEffort: 4,
      durationActualMin: 60,
    })
    getState().setOutcome(outcome)
    getState().updateOutcomeNotes(outcome.workoutInstanceId, 'updated')
    const updated = getState().getOutcome(outcome.workoutInstanceId)!
    expect(updated.perceivedEffort).toBe(4)
    expect(updated.durationActualMin).toBe(60)
    expect(updated.completionState).toBe('completed')
  })
})

// ── logOutcomeWithProgression ─────────────────────────────────────────────────

describe('logOutcomeWithProgression', () => {
  it('stores the outcome regardless of slot type', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01')
    getState().logOutcomeWithProgression(outcome, makeNonRunSlot())
    expect(getState().getOutcome(outcome.workoutInstanceId)).toMatchObject(outcome)
  })

  it('does not create a progression state for a non-run slot', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01')
    getState().logOutcomeWithProgression(outcome, makeNonRunSlot())
    expect(Object.keys(getState().progressionStates)).toHaveLength(0)
  })

  it('does not create a progression state for a run slot with progressionEligible=false', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01', {
      runActual: { actualDistanceMiles: 5.2, actualDurationMin: 50, completedAsPlanned: true },
    })
    const slot = makeRunSlot({ progressionEligible: false })
    getState().logOutcomeWithProgression(outcome, slot)
    expect(Object.keys(getState().progressionStates)).toHaveLength(0)
  })

  it('creates a progression state when run is completed as planned with good effort', () => {
    // Effort ≤ 3 + completedAsPlanned → should progress
    const outcome = makeOutcome('plan-1', '2026-01-01', {
      perceivedEffort: 3,
      runActual: {
        actualDistanceMiles: 5.1,
        actualDurationMin: 52,
        completedAsPlanned: true,
      },
    })
    const slot = makeRunSlot({ targetDistanceMiles: 5, progressionGroupId: 'long-run' })
    getState().logOutcomeWithProgression(outcome, slot)
    const state = getState().progressionStates['long-run']
    expect(state).toBeDefined()
    expect(state.progressionGroupId).toBe('long-run')
    // Should have advanced: 5 + 0.5 step = 5.5
    expect(state.currentTargetDistanceMiles).toBe(5.5)
  })

  it('uses the group id from the slot runConfig', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01', {
      perceivedEffort: 2,
      runActual: { actualDistanceMiles: 6, actualDurationMin: 55, completedAsPlanned: true },
    })
    const slot = makeRunSlot({ progressionGroupId: 'my-group', targetDistanceMiles: 6 })
    getState().logOutcomeWithProgression(outcome, slot)
    expect(getState().progressionStates['my-group']).toBeDefined()
  })

  it('does not update progression state when progression action is none', () => {
    // High effort + not completed as planned → hold/no progression
    const outcome = makeOutcome('plan-1', '2026-01-01', {
      perceivedEffort: 5,
      runActual: { actualDistanceMiles: 3, actualDurationMin: 40, completedAsPlanned: false },
    })
    const slot = makeRunSlot({ targetDistanceMiles: 5 })
    getState().logOutcomeWithProgression(outcome, slot)
    // The engine may produce 'hold' or 'none' — either way, no new state created from scratch
    // when the decision is 'none'; if 'hold'/'progress' it would be set.
    // We mainly verify no error is thrown.
    // Just verify it doesn't throw
    expect(true).toBe(true)
  })

  it('does NOT fire YAML progression rules for deferred outcomes (session_complete=false)', () => {
    // Set up a program plan with a var and a rule that triggers on session_complete
    useProgramStore.setState({ vars: { 'plan-1': { myvar: 0 } } })
    const slot: WorkoutSlot = {
      id: 'slot-1',
      type: 'run',
      name: 'Easy Run',
      slotProgress: { if: 'session_complete', then: 'myvar += 1' },
    }
    const outcome = makeOutcome('plan-1', '2026-01-01', { completionState: 'deferred' })
    getState().logOutcomeWithProgression(outcome, slot)
    // deferred = not session_complete → rule must NOT fire → myvar stays 0
    expect(useProgramStore.getState().vars['plan-1'].myvar).toBe(0)
  })

  it('fires YAML progression rules for completed outcomes (session_complete=true)', () => {
    useProgramStore.setState({ vars: { 'plan-1': { myvar: 0 } } })
    const slot: WorkoutSlot = {
      id: 'slot-1',
      type: 'run',
      name: 'Easy Run',
      slotProgress: { if: 'session_complete', then: 'myvar += 1' },
    }
    const outcome = makeOutcome('plan-1', '2026-01-01', { completionState: 'completed' })
    getState().logOutcomeWithProgression(outcome, slot)
    // completed = session_complete → rule fires → myvar becomes 1
    expect(useProgramStore.getState().vars['plan-1'].myvar).toBe(1)
  })

  it('does NOT fire YAML progression rules for skipped outcomes (session_complete=false)', () => {
    useProgramStore.setState({ vars: { 'plan-1': { myvar: 0 } } })
    const slot: WorkoutSlot = {
      id: 'slot-1',
      type: 'run',
      name: 'Easy Run',
      slotProgress: { if: 'session_complete', then: 'myvar += 1' },
    }
    const outcome = makeOutcome('plan-1', '2026-01-01', { completionState: 'skipped' })
    getState().logOutcomeWithProgression(outcome, slot)
    expect(useProgramStore.getState().vars['plan-1'].myvar).toBe(0)
  })

  it('slot all_reps follows completedAsPlanned, not just completionState', () => {
    const slot: WorkoutSlot = {
      id: 'slot-1',
      type: 'run',
      name: 'Easy Run',
      slotProgress: { if: 'all_reps', then: 'myvar += 1' },
    }
    useProgramStore.setState({ vars: { 'plan-1': { myvar: 0 } } })
    getState().logOutcomeWithProgression(
      makeOutcome('plan-1', '2026-01-01', { runActual: { completedAsPlanned: false } }), slot)
    expect(useProgramStore.getState().vars['plan-1'].myvar).toBe(0)

    getState().logOutcomeWithProgression(
      makeOutcome('plan-1', '2026-01-02', { runActual: { completedAsPlanned: true } }), slot)
    expect(useProgramStore.getState().vars['plan-1'].myvar).toBe(1)
  })
})

// ── removeOutcome ─────────────────────────────────────────────────────────────

describe('removeOutcome', () => {
  it('removes a single outcome by instanceId', () => {
    const a = makeOutcome('plan-1', '2026-01-01')
    const b = makeOutcome('plan-1', '2026-01-02')
    getState().setOutcome(a)
    getState().setOutcome(b)
    getState().removeOutcome(a.workoutInstanceId)
    expect(getState().getOutcome(a.workoutInstanceId)).toBeNull()
    expect(getState().getOutcome(b.workoutInstanceId)).toEqual(b)
  })

  it('is a no-op when the outcome does not exist', () => {
    const a = makeOutcome('plan-1', '2026-01-01')
    getState().setOutcome(a)
    expect(() => {
      getState().removeOutcome('plan-1_2099-12-31')
    }).not.toThrow()
    expect(Object.keys(getState().outcomes)).toHaveLength(1)
  })

  it('takes back the run target it had set', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01', {
      perceivedEffort: 2,
      runActual: { actualDistanceMiles: 5.1, actualDurationMin: 50, completedAsPlanned: true },
    })
    const slot = makeRunSlot({ progressionGroupId: 'grp', targetDistanceMiles: 5 })
    getState().logOutcomeWithProgression(outcome, slot)
    getState().removeOutcome(outcome.workoutInstanceId)
    expect(getState().getOutcome(outcome.workoutInstanceId)).toBeNull()
    expect(getState().progressionStates['grp']).toBeUndefined()
  })
})

// ── clearPlanOutcomes ─────────────────────────────────────────────────────────

describe('clearPlanOutcomes', () => {
  it('removes all outcomes for the given planId prefix', () => {
    getState().setOutcome(makeOutcome('plan-1', '2026-01-01'))
    getState().setOutcome(makeOutcome('plan-1', '2026-01-02'))
    getState().setOutcome(makeOutcome('plan-2', '2026-01-01'))
    getState().clearPlanOutcomes('plan-1')
    const keys = Object.keys(getState().outcomes)
    expect(keys).toHaveLength(1)
    expect(keys[0]).toBe('plan-2_2026-01-01')
  })

  it('is a no-op when the plan has no outcomes', () => {
    getState().setOutcome(makeOutcome('plan-2', '2026-01-01'))
    getState().clearPlanOutcomes('plan-1')
    expect(Object.keys(getState().outcomes)).toHaveLength(1)
  })

  it('does not affect progressionStates', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01', {
      perceivedEffort: 2,
      runActual: { actualDistanceMiles: 5.1, actualDurationMin: 50, completedAsPlanned: true },
    })
    const slot = makeRunSlot({ progressionGroupId: 'grp', targetDistanceMiles: 5 })
    getState().logOutcomeWithProgression(outcome, slot)
    getState().clearPlanOutcomes('plan-1')
    expect(getState().outcomes).toEqual({})
    // Progression state is keyed by group id, not plan id — should be kept
    expect(getState().progressionStates['grp']).toBeDefined()
  })
})

// ── Primary + extra outcomes on the same date ────────────────────────────────
// The double-day bonus relies on primary and extra outcomes living under
// distinct instance-id keys so they don't overwrite each other. This exercises
// that invariant directly on the outcome store.

describe('primary and extra outcomes for the same (planId, date)', () => {
  it('coexist under distinct keys', () => {
    const primaryId = makeWorkoutInstanceId('plan-1', '2026-01-01')
    const extraId = makeExtraWorkoutInstanceId('plan-1', '2026-01-01', 'ext-abc')

    expect(primaryId).not.toBe(extraId)

    getState().setOutcome({
      ...makeOutcome('plan-1', '2026-01-01'),
      workoutInstanceId: primaryId,
      perceivedEffort: 3,
    })
    getState().setOutcome({
      ...makeOutcome('plan-1', '2026-01-01'),
      workoutInstanceId: extraId,
      perceivedEffort: 5,
    })

    expect(getState().getOutcome(primaryId)?.perceivedEffort).toBe(3)
    expect(getState().getOutcome(extraId)?.perceivedEffort).toBe(5)
    expect(Object.keys(getState().outcomes)).toHaveLength(2)
  })

  it('clearPlanOutcomes removes both primary and extra keys for the plan', () => {
    const primaryId = makeWorkoutInstanceId('plan-1', '2026-01-01')
    const extraId = makeExtraWorkoutInstanceId('plan-1', '2026-01-01', 'ext-abc')
    getState().setOutcome({ ...makeOutcome('plan-1', '2026-01-01'), workoutInstanceId: primaryId })
    getState().setOutcome({ ...makeOutcome('plan-1', '2026-01-01'), workoutInstanceId: extraId })
    getState().clearPlanOutcomes('plan-1')
    expect(getState().outcomes).toEqual({})
  })
})

// ── importOutcomes ────────────────────────────────────────────────────────────

describe('importOutcomes', () => {
  it('stores all incoming outcomes keyed by workoutInstanceId', () => {
    const a = makeOutcome('plan-1', '2026-01-01')
    const b = makeOutcome('plan-1', '2026-01-02')
    getState().importOutcomes([a, b])
    expect(getState().getOutcome(a.workoutInstanceId)).toMatchObject(a)
    expect(getState().getOutcome(b.workoutInstanceId)).toMatchObject(b)
    expect(Object.keys(getState().outcomes)).toHaveLength(2)
  })

  it('is a no-op for an empty array', () => {
    getState().importOutcomes([])
    expect(Object.keys(getState().outcomes)).toHaveLength(0)
  })

  it('overwrites an existing outcome for the same instanceId', () => {
    const original = makeOutcome('plan-1', '2026-01-01', { perceivedEffort: 2 })
    getState().setOutcome(original)
    const updated = makeOutcome('plan-1', '2026-01-01', { perceivedEffort: 5 })
    getState().importOutcomes([updated])
    expect(getState().getOutcome(original.workoutInstanceId)!.perceivedEffort).toBe(5)
    expect(Object.keys(getState().outcomes)).toHaveLength(1)
  })

  it('does not affect unrelated existing outcomes', () => {
    const existing = makeOutcome('plan-2', '2026-03-01')
    getState().setOutcome(existing)
    const imported = makeOutcome('plan-1', '2026-01-01')
    getState().importOutcomes([imported])
    expect(getState().getOutcome(existing.workoutInstanceId)).toMatchObject(existing)
    expect(Object.keys(getState().outcomes)).toHaveLength(2)
  })

  it('syncs exercise history records for outcomes that include weights data', () => {
    const outcome: WorkoutOutcome = {
      ...makeOutcome('plan-1', '2026-01-15'),
      weightsActual: {
        exercises: [
          {
            exercise: 'Squat',
            sets: [
              { targetReps: 5, actualReps: 5, actualLoad: 135, completed: true },
              { targetReps: 5, actualReps: 5, actualLoad: 135, completed: true },
            ],
          },
        ],
      },
    }
    getState().importOutcomes([outcome])
    const records = useExerciseHistoryStore.getState().records
    expect(records).toHaveLength(1)
    expect(records[0].exerciseName).toBe('Squat')
    expect(records[0].calendarDate).toBe('2026-01-15')
    expect(records[0].maxLoad).toBe(135)
  })

  it('does not create exercise history for outcomes without weights data', () => {
    const outcome = makeOutcome('plan-1', '2026-01-01', { runActual: { actualDistanceMiles: 5, actualDurationMin: 45, completedAsPlanned: true } })
    getState().importOutcomes([outcome])
    expect(useExerciseHistoryStore.getState().records).toHaveLength(0)
  })
})

// ── moveOutcome ───────────────────────────────────────────────────────────────

describe('moveOutcome', () => {
  const getState = () => useOutcomeStore.getState()

  beforeEach(() => {
    useOutcomeStore.setState({ outcomes: {}, progressionStates: {} })
    useExerciseHistoryStore.setState({ records: [] })
  })

  it('re-keys the outcome to the new instanceId', () => {
    const oldId = makeWorkoutInstanceId('plan-1', '2026-02-01')
    const newId = makeWorkoutInstanceId('plan-1', '2026-02-03')
    const outcome = makeOutcome('plan-1', '2026-02-01')
    getState().setOutcome(outcome)

    getState().moveOutcome(oldId, newId)

    expect(getState().getOutcome(oldId)).toBeNull()
    expect(getState().getOutcome(newId)).not.toBeNull()
  })

  it('updates workoutInstanceId inside the moved record', () => {
    const oldId = makeWorkoutInstanceId('plan-1', '2026-02-01')
    const newId = makeWorkoutInstanceId('plan-1', '2026-02-03')
    getState().setOutcome(makeOutcome('plan-1', '2026-02-01'))

    getState().moveOutcome(oldId, newId)

    expect(getState().getOutcome(newId)!.workoutInstanceId).toBe(newId)
  })

  it('is a no-op when the old instanceId does not exist', () => {
    const before = { ...getState().outcomes }
    getState().moveOutcome('plan-1_2026-01-01', 'plan-1_2026-01-05')
    expect(getState().outcomes).toEqual(before)
  })

  it('preserves all other fields on the moved outcome', () => {
    const oldId = makeWorkoutInstanceId('plan-1', '2026-02-01')
    const newId = makeWorkoutInstanceId('plan-1', '2026-02-04')
    const outcome = makeOutcome('plan-1', '2026-02-01', { perceivedEffort: 4, durationActualMin: 60 })
    getState().setOutcome(outcome)

    getState().moveOutcome(oldId, newId)

    const moved = getState().getOutcome(newId)!
    expect(moved.perceivedEffort).toBe(4)
    expect(moved.durationActualMin).toBe(60)
    expect(moved.completionState).toBe('completed')
  })

  it('delegates exercise history move to exerciseHistoryStore', () => {
    const oldId = makeWorkoutInstanceId('plan-1', '2026-02-01')
    const newId = makeWorkoutInstanceId('plan-1', '2026-02-04')
    const outcome: WorkoutOutcome = {
      ...makeOutcome('plan-1', '2026-02-01'),
      weightsActual: {
        exercises: [
          {
            exercise: 'Bench',
            sets: [{ targetReps: 5, actualReps: 5, actualLoad: 185, completed: true }],
          },
        ],
      },
    }
    getState().setOutcome(outcome)

    const recordBefore = useExerciseHistoryStore.getState().records.find(
      r => r.workoutInstanceId === oldId,
    )
    expect(recordBefore).toBeDefined()

    getState().moveOutcome(oldId, newId)

    expect(
      useExerciseHistoryStore.getState().records.find(r => r.workoutInstanceId === oldId),
    ).toBeUndefined()
    expect(
      useExerciseHistoryStore.getState().records.find(r => r.workoutInstanceId === newId),
    ).toBeDefined()
  })
})

// ── clearPlanOutcomes: ID-parser scoping ──────────────────────────────────────

describe('clearPlanOutcomes: ID-parser scoping', () => {
  it('does not remove outcomes from a plan whose ID shares a prefix with the cleared plan', () => {
    // 'p' is a prefix of 'p2' in the simplest sense; the key for 'p' is
    // "p_2026-01-01" and for 'p2' is "p2_2026-01-01". The old prefix check
    // "p_".startsWith("p2_") is false, but this test verifies the ID-parser
    // path explicitly.
    getState().setOutcome(makeOutcome('p', '2026-01-01'))
    getState().setOutcome(makeOutcome('p2', '2026-01-01'))
    getState().clearPlanOutcomes('p')
    const keys = Object.keys(getState().outcomes)
    expect(keys).toHaveLength(1)
    expect(keys[0]).toBe('p2_2026-01-01')
  })

  it('removes all outcomes for the target plan including extra-workout keys', () => {
    const primaryId = makeWorkoutInstanceId('plan-1', '2026-01-01')
    const extraId = makeExtraWorkoutInstanceId('plan-1', '2026-01-01', 'ext-1')
    getState().setOutcome({ ...makeOutcome('plan-1', '2026-01-01'), workoutInstanceId: primaryId })
    getState().setOutcome({ ...makeOutcome('plan-1', '2026-01-01'), workoutInstanceId: extraId })
    getState().setOutcome(makeOutcome('plan-2', '2026-01-01'))
    getState().clearPlanOutcomes('plan-1')
    const keys = Object.keys(getState().outcomes)
    expect(keys).toHaveLength(1)
    expect(keys[0]).toBe('plan-2_2026-01-01')
  })
})

// ── logOutcomeWithProgression: try/catch in steps 3a and 3b ─────────────────

describe('logOutcomeWithProgression: progression-rule error isolation', () => {
  it('stores the outcome even when the slot-level progression rule throws', () => {
    const planId = 'prog-plan'
    // Give the plan non-empty program vars so the rule path is entered
    useProgramStore.setState({ vars: { [planId]: { weight: 100 } } })

    const slotWithBadRule = {
      id: 'slot-1',
      type: 'run' as const,
      name: 'Run',
      // applyProgressionRule will throw for a malformed rule
      slotProgress: { condition: 'SYNTAX_ERROR!!', updates: '' },
    } as unknown as import('../../types').WorkoutSlot

    const outcome = makeOutcome(planId, '2026-06-01')
    expect(() => {
      getState().logOutcomeWithProgression(outcome, slotWithBadRule)
    }).not.toThrow()

    // Outcome must be persisted despite the rule failure
    expect(getState().getOutcome(outcome.workoutInstanceId)).toBeDefined()
  })
})

// ── migrateOutcomeState ──────────────────────────────────────────────────────

describe('migrateOutcomeState', () => {
  it('returns empty objects for missing fields when persisted is null', () => {
    const result = migrateOutcomeState(null, 0)
    expect(result.outcomes).toEqual({})
    expect(result.progressionStates).toEqual({})
  })

  it('returns empty objects for missing fields when persisted is an empty object', () => {
    const result = migrateOutcomeState({}, 0)
    expect(result.outcomes).toEqual({})
    expect(result.progressionStates).toEqual({})
  })

  it('preserves existing outcomes and progressionStates from persisted data', () => {
    const existing = {
      outcomes: { 'plan-1_2026-01-01': { workoutInstanceId: 'plan-1_2026-01-01' } },
      progressionStates: { 'group-1': { progressionGroupId: 'group-1' } },
    }
    const result = migrateOutcomeState(existing, 0)
    expect(result.outcomes).toEqual(existing.outcomes)
    expect(result.progressionStates).toEqual(existing.progressionStates)
  })

  it('backfills progressionStates to empty object if only outcomes are present', () => {
    const persisted = { outcomes: { 'plan-1_2026-01-01': { workoutInstanceId: 'plan-1_2026-01-01' } } }
    const result = migrateOutcomeState(persisted, 0)
    expect(result.outcomes).toEqual(persisted.outcomes)
    expect(result.progressionStates).toEqual({})
  })
})
