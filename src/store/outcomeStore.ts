import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ProgressionReceipt, WorkoutOutcome } from '../modules/workout-outcomes/types'
import { buildProgressionRecommendation } from '../modules/workout-outcomes/progression'
import type { RunProgressionState } from '../modules/run-adaptation/types'
import {
  evaluateRunProgression,
  applyRunProgressionDecision,
} from '../modules/run-adaptation/engine'
import type { WorkoutSlot } from '../types'
import { useProgramStore } from './programStore'
import { usePlanStore } from './planStore'
import { useHistoryStore } from './historyStore'
import { useExerciseHistoryStore } from './exerciseHistoryStore'
import { evaluateExerciseProgress } from '../modules/workout-outcomes/exerciseProgress'
import { parseWorkoutInstanceId } from '../lib/workoutInstanceId'
import { isLadderExercise, ladderKey, withAutoProgression, recordLadderResult, type LadderState } from '../modules/rep-ladder/ladder'
import { isRepSchemeExercise, repSchemeSteps, repSchemeSignature } from '../modules/rep-ladder/repScheme'

/** Resolve plan/workout name context and sync a weights outcome to exerciseHistoryStore. */
function syncExerciseHistory(outcome: WorkoutOutcome): void {
  if (!outcome.weightsActual?.exercises?.length) return
  const parsed = parseWorkoutInstanceId(outcome.workoutInstanceId)
  if (!parsed) return
  const { planId, calendarDate } = parsed

  const plan = usePlanStore.getState().plans[planId]
  const planName = plan?.name ?? null

  let workoutName: string | null = null
  if (plan) {
    const histEntry = useHistoryStore.getState().entries.find(
      e => e.planId === planId && e.calendarDate === calendarDate,
    )
    if (histEntry?.planDayIndex !== undefined) {
      workoutName = plan.days[histEntry.planDayIndex]?.label ?? null
    }
  }

  useExerciseHistoryStore.getState().upsertFromOutcome(outcome, { planName, workoutName })
}

/** Re-point (or with `to = null`, drop) a logged session in every ladder that counted it. */
function renameLadderHit(
  states: Record<string, LadderState>,
  from: string,
  to: string | null,
): Record<string, LadderState> {
  if (!Object.values(states).some(st => st.hits.includes(from))) return states
  return Object.fromEntries(Object.entries(states).map(([k, st]) => [
    k,
    st.hits.includes(from)
      ? { ...st, hits: st.hits.flatMap(id => id !== from ? [id] : to ? [to] : []) }
      : st,
  ]))
}

/**
 * Put program variables back to where they were before a workout was logged.
 * A variable that has moved since (a later session, a manual edit) is left alone;
 * those are returned so re-judging the workout can't touch them either.
 */
function revertVars(planId: string, receipt: ProgressionReceipt | undefined): Record<string, number> {
  const moved: Record<string, number> = {}
  if (!receipt?.vars) return moved
  const { before, after } = receipt.vars
  const current = useProgramStore.getState().getVars(planId)
  const restored: Record<string, number> = {}
  for (const [name, value] of Object.entries(after)) {
    if (!(name in current)) continue
    if (current[name] !== value) moved[name] = current[name]
    else if (name in before && before[name] !== value) restored[name] = before[name]
  }
  if (Object.keys(restored).length > 0) useProgramStore.getState().setVars(planId, restored)
  return moved
}

/** Run targets as they were before a workout, for groups nothing has updated since. */
function revertRuns(
  states: Record<string, RunProgressionState>,
  receipt: ProgressionReceipt | undefined,
): Record<string, RunProgressionState> {
  if (!receipt?.runs) return states
  const next = { ...states }
  for (const [groupId, { before, writtenAt }] of Object.entries(receipt.runs)) {
    if (next[groupId]?.updatedAt !== writtenAt) continue
    if (before) next[groupId] = before
    else delete next[groupId]
  }
  return next
}

interface OutcomeState {
  /** Keyed by workoutInstanceId = `${planId}_${calendarDate}` */
  outcomes: Record<string, WorkoutOutcome>
  /** Keyed by progressionGroupId */
  progressionStates: Record<string, RunProgressionState>
  /** Rep-ladder progress, keyed by ladderKey(planId, exercise) */
  ladderStates: Record<string, LadderState>

  setOutcome: (outcome: WorkoutOutcome) => void
  getOutcome: (workoutInstanceId: string) => WorkoutOutcome | null

  setProgressionState: (state: RunProgressionState) => void
  getProgressionState: (progressionGroupId: string) => RunProgressionState | null

  /**
   * Log an outcome and evaluate progression (runs, rep ladders, program rules)
   * for the slot — or every slot of a multi-part plan day. Logging the same
   * workout again (an edit, or finishing it later) replaces its earlier effect.
   */
  logOutcomeWithProgression: (outcome: WorkoutOutcome, slot: WorkoutSlot | WorkoutSlot[]) => void

  /**
   * Patch the notes field on an existing outcome record.
   * Called by the history editor so outcome.notes stays in sync with HistoryEntry.notes.
   * No-op when no outcome exists for the given instanceId.
   */
  updateOutcomeNotes: (workoutInstanceId: string, notes: string) => void

  /** Remove a single outcome by instanceId — used when a history entry is undone/deleted. */
  removeOutcome: (workoutInstanceId: string) => void

  /** Remove all outcomes associated with a plan (called when plan is cleared) */
  clearPlanOutcomes: (planId: string) => void

  /** Bulk import — replaces any existing outcome for a given workoutInstanceId. */
  importOutcomes: (incoming: WorkoutOutcome[]) => void

  /** Move an outcome record to a new instanceId key (for date changes). */
  moveOutcome: (oldInstanceId: string, newInstanceId: string) => void

  /** Remove progression states for the given group IDs (called on plan delete). */
  removeProgressionStates: (groupIds: string[]) => void

  /** Remove rep-ladder progress for a plan (called on plan delete). */
  clearPlanLadders: (planId: string) => void
}

/** @internal Exported only for unit testing. */
export function migrateOutcomeState(persisted: unknown, _fromVersion: number): OutcomeState {
  const s = (persisted ?? {}) as Partial<OutcomeState>
  return {
    ...s,
    outcomes: s.outcomes ?? {},
    progressionStates: s.progressionStates ?? {},
    ladderStates: s.ladderStates ?? {},
  } as OutcomeState
}

export const useOutcomeStore = create<OutcomeState>()(
  persist(
    (set, get) => ({
      outcomes: {},
      progressionStates: {},
      ladderStates: {},

      setOutcome(outcome) {
        set(s => ({
          outcomes: { ...s.outcomes, [outcome.workoutInstanceId]: outcome },
        }))
        syncExerciseHistory(outcome)
      },

      getOutcome(workoutInstanceId) {
        return get().outcomes[workoutInstanceId] ?? null
      },

      setProgressionState(state) {
        set(s => ({
          progressionStates: {
            ...s.progressionStates,
            [state.progressionGroupId]: state,
          },
        }))
      },

      getProgressionState(progressionGroupId) {
        return get().progressionStates[progressionGroupId] ?? null
      },

      logOutcomeWithProgression(outcome, slotOrSlots) {
        // A plan day can hold several slots (run → lifts → mobility); each one's
        // progression is judged against the same combined outcome.
        const slots = Array.isArray(slotOrSlots) ? slotOrSlots : [slotOrSlots]

        const planId = parseWorkoutInstanceId(outcome.workoutInstanceId)?.planId

        // 0. Logged before? Take back what it changed, then judge it afresh. Workouts
        // logged before receipts existed already progressed, so they don't again.
        const earlier = get().outcomes[outcome.workoutInstanceId]
        const earlierReceipt = earlier?.progressionReceipt
        const alreadyApplied = earlier != null && earlierReceipt == null
          && (earlier.completionState === 'completed' || earlier.completionState === 'partially_completed')
        const movedVars = planId ? revertVars(planId, earlierReceipt) : {}
        if (earlierReceipt?.runs) set(s => ({ progressionStates: revertRuns(s.progressionStates, earlierReceipt) }))
        const receipt: ProgressionReceipt = {}
        const saveReceipt = () => set(s => {
          const saved = s.outcomes[outcome.workoutInstanceId]
          return saved ? { outcomes: { ...s.outcomes, [outcome.workoutInstanceId]: { ...saved, progressionReceipt: receipt } } } : s
        })

        // 1. Attach an outcome-level progression recommendation and persist
        let recommendation: WorkoutOutcome['progressionRecommendation'] = null
        for (const slot of slots) {
          recommendation = buildProgressionRecommendation(slot, outcome)
          if (recommendation) break
        }
        get().setOutcome({
          ...outcome,
          progressionRecommendation: recommendation,
          ...(slots.some(s => s.isDeload && s.exercises?.length) ? { isDeload: true } : {}),
        })

        // 2. Evaluate legacy run progression (runConfig-based).
        // Wrapped in try/catch: a bug in the progression engine must never
        // prevent the outcome from being persisted or the modal from closing.
        for (const slot of slots) {
          const groupId = slot.runConfig?.progressionGroupId
          if (!slot.runConfig?.progressionEligible || !groupId || alreadyApplied) continue
          // Edited after a later run already moved this target: leave it alone.
          if (earlierReceipt?.runs?.[groupId]
            && get().progressionStates[groupId]?.updatedAt !== earlierReceipt.runs[groupId].before?.updatedAt) {
            receipt.runs = { ...receipt.runs, [groupId]: earlierReceipt.runs[groupId] }
            continue
          }
          try {
            const prevState = get().progressionStates[groupId] ?? null
            const decision = evaluateRunProgression(slot, outcome, prevState)
            if (decision.action !== 'none') {
              const nextState = applyRunProgressionDecision(
                outcome.workoutInstanceId,
                groupId,
                decision,
                prevState,
              )
              get().setProgressionState(nextState)
              receipt.runs = { ...receipt.runs, [groupId]: { before: prevState, writtenAt: nextState.updatedAt } }
            }
          } catch (err) {
            console.error('[outcomeStore] run-progression evaluation failed (outcome already saved):', err)
          }
        }

        if (!planId) { if (!alreadyApplied) saveReceipt(); return }

        const loggedByName = new Map((outcome.weightsActual?.exercises ?? []).map(e => [e.exercise, e]))

        // 3. Rep ladders / rep schemes: a session where every set hit its target advances
        // one step; a miss repeats it. Judged against the targets this session was given.
        // Deload weeks neither advance nor count as a miss.
        const ladders = slots.filter(s => !s.isDeload).flatMap(s => s.exercises ?? []).filter(ex =>
          (isLadderExercise(ex) || isRepSchemeExercise(ex)) && ex.deloadSets == null)
        if (ladders.length > 0) {
          try {
            const next = { ...get().ladderStates }
            for (const ex of ladders) {
              const key = ladderKey(planId, ex.exercise)
              const cycleId = isLadderExercise(ex) ? ex.ladderMax : repSchemeSignature(repSchemeSteps(ex))
              const target = withAutoProgression(ex, planId, next, outcome.workoutInstanceId)
              const result = evaluateExerciseProgress(target, loggedByName.get(ex.exercise))
              if (result === 'incomplete') continue
              next[key] = recordLadderResult(next[key], cycleId, outcome.workoutInstanceId, result === 'hit')
            }
            set({ ladderStates: next })
          } catch (err) {
            console.error('[outcomeStore] rep-ladder evaluation failed (outcome already saved):', err)
          }
        }

        // 4. Evaluate program-level progression rules (YAML-imported plans)

        const programStore = useProgramStore.getState()
        const currentVars = programStore.getVars(planId)
        if (alreadyApplied) return
        if (Object.keys(currentVars).length === 0) { saveReceipt(); return } // not a program plan

        const ctxBase = {
          effort: outcome.perceivedEffort ?? null,
          // Slot rules (runs/swims): the session counts, but only progresses when it
          // went as planned. Exercise rules override this from their own sets below.
          all_reps: outcome.completionState === 'completed'
            && outcome.runActual?.completedAsPlanned !== false
            && outcome.swimActual?.completedAsPlanned !== false,
          // deferred maps to day_off (no workout performed) — exclude alongside skipped/planned
          session_complete:
            outcome.completionState !== 'skipped' &&
            outcome.completionState !== 'planned' &&
            outcome.completionState !== 'deferred',
        }

        for (const slot of slots) {
          // 4a. Slot-level progression (run slots)
          // Wrapped in try/catch: a malformed YAML progression rule must never
          // prevent the outcome from being persisted.
          if (slot.slotProgress) {
            try {
              programStore.applyProgressionRule(planId, slot.slotProgress, ctxBase)
            } catch (err) {
              console.error('[outcomeStore] slot-level progression rule failed (outcome already saved):', err)
            }
          }

          // 4b. Per-exercise progression (weights slots). Each exercise is judged on its own
          // sets: skipped/unfinished exercises hold, and `all_reps` means every working set
          // reached the top of its rep range — not merely that the workout was completed.
          // Deload weeks never progress (program deloads also strip the rules).
          if (slot.exercises && !slot.isDeload) {
            for (const ex of slot.exercises) {
              if (ex.progress) {
                const result = evaluateExerciseProgress(ex, loggedByName.get(ex.exercise))
                if (result === 'incomplete') continue
                // Mid-range reps are double progression working, not a failure to back off from.
                const rule = result === 'in_range' ? { ...ex.progress, else: undefined } : ex.progress
                try {
                  programStore.applyProgressionRule(planId, rule, { ...ctxBase, all_reps: result === 'hit' })
                } catch (err) {
                  console.error('[outcomeStore] exercise progression rule failed (outcome already saved):', err)
                }
              }
            }
          }
        }

        if (Object.keys(movedVars).length > 0) programStore.setVars(planId, movedVars)
        const before = { ...currentVars }
        const after = { ...programStore.getVars(planId) }
        for (const name of Object.keys(movedVars)) {
          before[name] = earlierReceipt?.vars?.before[name] ?? before[name]
          after[name] = earlierReceipt?.vars?.after[name] ?? after[name]
        }
        receipt.vars = { before, after }
        saveReceipt()
      },

      updateOutcomeNotes(workoutInstanceId, notes) {
        set(s => {
          const existing = s.outcomes[workoutInstanceId]
          if (!existing) return s
          return {
            outcomes: {
              ...s.outcomes,
              [workoutInstanceId]: { ...existing, notes: notes || null },
            },
          }
        })
      },

      removeOutcome(workoutInstanceId) {
        const receipt = get().outcomes[workoutInstanceId]?.progressionReceipt
        const planId = parseWorkoutInstanceId(workoutInstanceId)?.planId
        if (planId) revertVars(planId, receipt)
        set(s => {
          if (!(workoutInstanceId in s.outcomes)) return s
          const { [workoutInstanceId]: _removed, ...rest } = s.outcomes
          return {
            outcomes: rest,
            ladderStates: renameLadderHit(s.ladderStates, workoutInstanceId, null),
            progressionStates: revertRuns(s.progressionStates, receipt),
          }
        })
        useExerciseHistoryStore.getState().removeByWorkoutInstance(workoutInstanceId)
      },

      clearPlanOutcomes(planId) {
        set(s => ({
          outcomes: Object.fromEntries(
            Object.entries(s.outcomes).filter(
              ([k]) => parseWorkoutInstanceId(k)?.planId !== planId,
            ),
          ),
        }))
        useExerciseHistoryStore.getState().clearByPlanId(planId)
      },

      importOutcomes(incoming) {
        if (incoming.length === 0) return
        // Last-writer-wins per workoutInstanceId. Unlike historyStore.importEntries
        // (which compares createdAt), outcomes are keyed by instanceId and do not
        // carry a reliable timestamp for ordering — the instanceId IS the identity.
        set(s => {
          const next = { ...s.outcomes }
          for (const o of incoming) next[o.workoutInstanceId] = o
          return { outcomes: next }
        })
        // Use syncExerciseHistory so imported outcomes carry the same
        // planName/workoutName context that live-logged outcomes do.
        for (const o of incoming) syncExerciseHistory(o)
      },

      moveOutcome(oldInstanceId, newInstanceId) {
        set(s => {
          const existing = s.outcomes[oldInstanceId]
          if (!existing) return s
          const { [oldInstanceId]: _removed, ...rest } = s.outcomes
          return {
            outcomes: {
              ...rest,
              [newInstanceId]: { ...existing, workoutInstanceId: newInstanceId },
            },
            ladderStates: renameLadderHit(s.ladderStates, oldInstanceId, newInstanceId),
          }
        })
        useExerciseHistoryStore.getState().moveByWorkoutInstance(oldInstanceId, newInstanceId)
      },

      removeProgressionStates(groupIds) {
        if (groupIds.length === 0) return
        set(s => {
          const ids = new Set(groupIds)
          return {
            progressionStates: Object.fromEntries(
              Object.entries(s.progressionStates).filter(([k]) => !ids.has(k)),
            ),
          }
        })
      },

      clearPlanLadders(planId) {
        set(s => ({
          ladderStates: Object.fromEntries(
            Object.entries(s.ladderStates).filter(([k]) => !k.startsWith(`${planId}::`)),
          ),
        }))
      },
    }),
    {
      name: 'wpt_outcomes',
      version: 1,
      migrate: migrateOutcomeState,
    },
  ),
)

// Re-export ID constructors from their canonical location so callers that
// import from outcomeStore continue to work without changes.
export { makeWorkoutInstanceId, makeExtraWorkoutInstanceId } from '../lib/workoutInstanceId'
