import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { X, Pause, Play, ChevronDown, ChevronUp, Check, Trash2, Plus, ArrowLeftRight, Link2, Maximize2, List, Target, AlertTriangle, Volume2, VolumeX, GripVertical, ArrowUpDown, SkipForward } from 'lucide-react'
import type { WorkoutSlot, PlanDay } from '../../types'
import { useLandscapeAutoFocus } from '../../hooks/useLandscapeAutoFocus'
import { useDragReorder } from '../../hooks/useDragReorder'
import type { ExerciseSpec } from '../../types/program'
import type { LoggedExerciseActual, LoggedSetActual, WorkoutOutcome } from '../../modules/workout-outcomes/types'
import { deriveProgressionMode } from '../../modules/workout-outcomes/progressionMode'
import { doubleProgressionReps, earnedLoadIncrease, isHeld } from '../../modules/workout-outcomes/prescription'
import { previewNextTarget } from '../../modules/workout-outcomes/nextTargets'
import { withLadderTargets } from '../../modules/rep-ladder/ladder'
import { useOutcomeStore } from '../../store/outcomeStore'
import { resolveLoad, type EvalContext } from '../../lib/expressionEval'
import { usePlanStore } from '../../store/planStore'
import { useSettingsStore } from '../../store/settingsStore'
import { useExerciseHistoryStore } from '../../store/exerciseHistoryStore'
import { equipmentKindFor, generateWarmups, recentOneRepMax, snapToAchievable, stepAchievable, estimateOneRepMax, type EquipmentLocation } from '../../lib/equipment'
import { type SetTrackState, type ExerciseTrackState, activeDraftKey, timedTargetSecs, parseWarmupPercentages, warmupRampObject, warmupRepsForIndex, resolveActualReps, restAfterSet, matchingPreviousSet, type RestRules, findNextSet, fmt, parseRestSecs, parseNumericLoad, normalizeExerciseOrder, moveInOrder, initialExerciseOrder, pushExerciseToEnd, assignSupersetLabels, supersetLetterIndex } from './active/trackerHelpers'
import { NumberTextField, TimerCol } from './active/TrackerInputs'
import { findSupersetMisalignments, conformSuperset, type ConformOption } from './active/supersetAlignment'
import { applyPlatePlan, plateNoteFor, plateLineFor } from './active/platePlan'
import { type ExercisePickerMode, type PickerLibraryItem, ExercisePicker } from './active/ExercisePicker'
import { CATEGORY_LABELS, isBilateralExercise, MOBILITY_LIBRARY } from '../../lib/mobilityLibrary'
import { mobilityLibraryHoldSec } from '../../lib/mobilityAdapter'
import { primeAudio, playExerciseEndSound, playSwitchSidesSound, playSessionCompleteSound } from '../../lib/timerSounds'

const MOBILITY_PICKER_LIBRARY: PickerLibraryItem[] = MOBILITY_LIBRARY.map(ex => ({
  name: ex.name,
  detail: ex.categories.map(c => CATEGORY_LABELS[c]).join(', '),
}))

export interface WorkoutSessionMeta {
  startTime: string
  endTime: string
  pausePeriods: { start: string; end: string }[]
  totalElapsedSeconds: number
}

interface Props {
  planId: string
  workoutInstanceId: string
  planDay: PlanDay
  slot: WorkoutSlot
  programVars: Record<string, number>
  previousOutcome: WorkoutOutcome | null
  resumeOutcome?: WorkoutOutcome | null
  previousSetsByExercise?: Record<string, LoggedSetActual[]>
  minimized: boolean
  onMinimize: () => void
  onResume: () => void
  onCancel: () => void
  onComplete: (exercises: LoggedExerciseActual[], meta: WorkoutSessionMeta) => void
  /**
   * 'mobility' runs a mobility routine (see lib/mobilityAdapter): no load
   * column, no default rest, and timed holds count down, cue a side switch
   * halfway on bilateral exercises, and log themselves when time is up.
   */
  variant?: 'strength' | 'mobility'
  /** Mobility cue sounds (end-of-hold, switch sides, routine done). */
  soundEnabled?: boolean
  /** Shows a mute toggle in the header when provided. */
  onSoundEnabledChange?: (enabled: boolean) => void
  /**
   * Mobility: persists picker adds/swaps marked "Save to routine". `index` is
   * the position among the routine's own exercises (session additions skipped).
   */
  onSaveToRoutine?: {
    add: (name: string, index: number) => void
    replace: (index: number, name: string) => void
  }
}

export function ActiveWorkoutTracker({
  planId,
  workoutInstanceId,
  planDay,
  slot: rawSlot,
  programVars,
  previousOutcome,
  resumeOutcome,
  previousSetsByExercise,
  minimized,
  onMinimize,
  onResume,
  onCancel,
  onComplete,
  variant = 'strength',
  soundEnabled = true,
  onSoundEnabledChange,
  onSaveToRoutine,
}: Props) {
  const isMobility = variant === 'mobility'
  const draftStorageKey = activeDraftKey(workoutInstanceId)
  // Rep-ladder exercises get today's rung as concrete sets; everything else passes through.
  const ladderStates = useOutcomeStore(s => s.ladderStates)
  const slot = useMemo(
    () => withLadderTargets(rawSlot, planId, ladderStates, workoutInstanceId),
    [rawSlot, planId, ladderStates, workoutInstanceId],
  )
  const DRAFT_VERSION = 1
  const { startDelaySeconds, focusMode, setFocusMode, equipment, defaultEquipmentLocation, missedRepsExtraRestSeconds, supersetRestSeconds } = useSettingsStore()
  // Which gym's equipment applies: the workout's own location, else the user's default.
  const equipmentLocation: EquipmentLocation =
    slot.location === 'home' || slot.location === 'gym' ? slot.location : defaultEquipmentLocation
  const equipmentProfile = equipment[equipmentLocation]
  useLandscapeAutoFocus()
  const [showCancelConfirm, setShowCancelConfirm] = useState(false)
  const [exercisePicker, setExercisePicker] = useState<ExercisePickerMode | null>(null)
  const workoutStartRef = useRef(new Date().toISOString())
  const pausePeriodsRef = useRef<{ start: string; end?: string }[]>([])
  const pausedSetRef = useRef<{ exIdx: number; setIdx: number } | null>(null)

  const workoutRunRef = useRef(true)
  const activeSetRef = useRef<{ exIdx: number; setIdx: number } | null>(null)
  const restRunRef = useRef(false)
  const restElapsedRef = useRef<number | null>(null)
  const restTargetRef = useRef<number | null>(null)
  const restWarningAlertedRef = useRef(false)
  const restAlertedRef = useRef(false)
  const restOwnerRef = useRef<{ exIdx: number; setIdx: number } | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const scheduledRestNodesRef = useRef<OscillatorNode[]>([])
  const audioKeepaliveRef = useRef<OscillatorNode | null>(null)
  const wakeLockRef = useRef<WakeLockSentinel | null>(null)
  const workoutWallBaseRef = useRef<{ elapsed: number; time: number }>({ elapsed: 0, time: Date.now() })
  const restWallBaseRef = useRef<{ elapsed: number; time: number } | null>(null)
  // Wall-clock anchor for set-timer ticks. Offset half a second so 1s interval
  // ticks land mid-window and jitter never reads as 0 or 2 elapsed seconds.
  const setTickBaseRef = useRef(Date.now() - 500)
  const swipeRowRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const activeDragRef = useRef<{ key: string; startX: number; startY: number; startOffset: number; committed: boolean } | null>(null)

  const [workoutElapsed, setWorkoutElapsed] = useState(0)
  const [workoutRunning, setWorkoutRunning] = useState(true)
  const [activeSetTimer, setActiveSetTimer] = useState<{ exIdx: number; setIdx: number } | null>(null)
  const [restElapsed, setRestElapsed] = useState<number | null>(null)
  const [restTarget, setRestTarget] = useState<number | null>(null)
  const [restRunning, setRestRunning] = useState(false)
  const [timersExpanded, setTimersExpanded] = useState(false)
  const [focusedField, setFocusedField] = useState<{ exIdx: number; setIdx: number; type: 'reps' | 'weight' } | null>(null)
  const [keyboardBottom, setKeyboardBottom] = useState(0)
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [setTimerCountdown, setSetTimerCountdown] = useState<{ exIdx: number; setIdx: number; remaining: number } | null>(null)
  const [revealedSets, setRevealedSets] = useState<Set<string>>(() => new Set())
  const [supersetPicker, setSupersetPicker] = useState<number | null>(null) // exIdx being assigned
  // Superset mismatches the user chose to keep, keyed by group + set counts (a new mismatch shows again).
  const [keptMisalignments, setKeptMisalignments] = useState<Set<string>>(new Set())
  // Manually-picked focus target, set from the full exercise list (e.g. "start here"
  // instead of the plan's order). Falls back to the first incomplete set once this
  // exercise's own sets are all logged.
  const [manualFocusExIdx, setManualFocusExIdx] = useState<number | null>(null)
  // Mobility: brief "Switch sides" banner, and which set (`exIdx-setIdx`) already got the cue.
  const [showSwitchCue, setShowSwitchCue] = useState(false)
  const switchCuedRef = useRef<string | null>(null)
  const switchCueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Mobility moves straight on between sets unless the routine asks for rest.
  const defaultRestSeconds = isMobility ? 0 : 90
  const restRules: RestRules = {
    defaultSeconds: defaultRestSeconds,
    missedExtraSeconds: missedRepsExtraRestSeconds,
    supersetSeconds: isMobility ? null : supersetRestSeconds,
  }

  const hasVars = Object.keys(programVars).length > 0
  const evalCtx: EvalContext = { vars: programVars }

  // Lock background scroll while the full-screen tracker (including focus view) is open —
  // prevents the page behind it from scrolling when rapid taps land near the overlay edges.
  // Pinning body position (not just overflow) also stops mobile browsers from panning the
  // whole page to "reveal" a focused reps/weight field once the on-screen keyboard opens —
  // the keyboard toolbar already tracks the visual viewport to sit above the keyboard instead.
  useEffect(() => {
    if (minimized) return
    const scrollY = window.scrollY
    const original = {
      overflow: document.body.style.overflow,
      position: document.body.style.position,
      top: document.body.style.top,
      width: document.body.style.width,
    }
    document.body.style.overflow = 'hidden'
    document.body.style.position = 'fixed'
    document.body.style.top = `-${scrollY}px`
    document.body.style.width = '100%'
    return () => {
      document.body.style.overflow = original.overflow
      document.body.style.position = original.position
      document.body.style.top = original.top
      document.body.style.width = original.width
      window.scrollTo(0, scrollY)
    }
  }, [minimized])

  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = () => {
      const bottom = window.innerHeight - (vv.height + vv.offsetTop)
      setKeyboardBottom(Math.max(0, bottom))
    }
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [])

  // Set timer countdown tick: decrement once per second; when it hits 0, start the set timer
  useEffect(() => {
    if (!setTimerCountdown) return
    if (setTimerCountdown.remaining <= 0) {
      const { exIdx, setIdx } = setTimerCountdown
      setSetTimerCountdown(null)
      activeSetRef.current = { exIdx, setIdx }
      setActiveSetTimer({ exIdx, setIdx })
      // Play a "go" chirp — two ascending tones signal the start of the set
      const ctx = getAudioContext()
      if (ctx) {
        const now = ctx.currentTime + 0.02
        scheduleTone(ctx, 880, now, 0.08, 0.55, 'triangle')
        scheduleTone(ctx, 1174, now + 0.09, 0.1, 0.55, 'triangle')
      }
      return
    }
    const id = setTimeout(() => {
      setSetTimerCountdown(prev => prev ? { ...prev, remaining: prev.remaining - 1 } : null)
    }, 1000)
    return () => clearTimeout(id)
  }, [setTimerCountdown])

  const handleFieldFocus = useCallback((exIdx: number, setIdx: number, type: 'reps' | 'weight') => {
    if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current)
    setFocusedField({ exIdx, setIdx, type })
  }, [])

  const handleFieldBlur = useCallback(() => {
    blurTimeoutRef.current = setTimeout(() => setFocusedField(null), 200)
  }, [])

  /** Next/previous weight the equipment can load for an exercise (±5 lb for unconstrained lifts). */
  function steppedLoad(exerciseName: string, current: number | null, dir: 1 | -1): number {
    return stepAchievable(current ?? 0, dir, equipmentKindFor(exerciseName), equipmentProfile)
  }

  /** Size of the next weight jump for the focused weight field, e.g. 5 or 10 lb. */
  function weightStepLabel(dir: 1 | -1): string {
    if (!focusedField) return '5'
    const ex = exercises[focusedField.exIdx]
    const cur = ex?.sets[focusedField.setIdx]?.actualLoad ?? null
    const next = steppedLoad(ex?.exercise ?? '', cur, dir)
    const diff = Math.abs(next - (cur ?? 0))
    return String(Math.round(diff * 100) / 100 || 5)
  }

  function adjustFocusedField(delta: number) {
    if (!focusedField) return
    const { exIdx, setIdx, type } = focusedField
    const s = exercises[exIdx]?.sets[setIdx]
    if (!s) return
    if (type === 'weight') {
      updateSet(exIdx, setIdx, { actualLoad: steppedLoad(exercises[exIdx].exercise, s.actualLoad, delta < 0 ? -1 : 1) })
    } else {
      const next = Math.max(0, (s.actualReps ?? 0) + delta)
      updateSet(exIdx, setIdx, { actualReps: next })
    }
  }

  const [exercises, setExercises] = useState<ExerciseTrackState[]>(() => {
    const allExercises = [
      ...(slot.warmup ?? []).map(ex => ({ ...ex, __isWarmup: true as const })),
      ...(slot.exercises ?? []).map(ex => ({ ...ex, __isWarmup: false as const })),
    ]
    if (!allExercises.length) return []

    const exerciseHistory = useExerciseHistoryStore.getState().records
    const today = new Date().toISOString().slice(0, 10)

    return allExercises.map(ex => {
      const prevEx = previousSetsByExercise?.[ex.exercise]
        ?? previousOutcome?.weightsActual?.exercises?.find(e => e.exercise === ex.exercise)?.sets

      const progressionMode = ex.__isWarmup
        ? undefined
        : deriveProgressionMode(ex.progressionType, ex.progress != null)
      const isDouble = progressionMode === 'double'

      // Everything pre-filled below is snapped to weights this location's equipment can load.
      const kind = equipmentKindFor(ex.exercise)
      const snap = (v: number | null | undefined): number | null =>
        v != null && v > 0 ? snapToAchievable(v, kind, equipmentProfile) : (v ?? null)
      const isVarLoad = (load?: string | null): boolean =>
        hasVars && !!load && /[a-z_]/i.test(load.replace(/\s*(lbs?|kg)\s*$/i, ''))
      const resolveLbs = (load?: string | null): number | null => {
        const lbs = hasVars
          ? (resolveLoad(load ?? undefined, evalCtx) ?? parseNumericLoad(load))
          : parseNumericLoad(load)
        return lbs != null && lbs > 0 ? lbs : null
      }

      const workSpecs = Array.isArray(ex.sets) && ex.sets.length > 0
        ? ex.sets.map(sp => ({ load: sp.load ?? ex.load, reps: sp.reps ?? ex.reps }))
        : [{ load: ex.load, reps: ex.reps }]
      const workCount = Array.isArray(ex.sets) && ex.sets.length > 0
        ? ex.sets.length
        : (typeof ex.sets === 'number' ? ex.sets : 3)
      const historyOneRm = kind === 'none' ? null : recentOneRepMax(exerciseHistory, ex.exercise, today)

      // A warmup-section exercise with no weight filled in gets ~50% of its 1RM.
      const hasAnyLoad = workSpecs.some(sp => resolveLbs(sp.load) != null)
      const fallbackLoad = ex.__isWarmup && !hasAnyLoad && historyOneRm
        ? snap(historyOneRm * 0.5)
        : null

      // Prior-session sets for this exercise's working sets. New logs flag warmup sets;
      // older logs don't, so fall back to skipping as many leading sets as we have warmups.
      const prevHasFlags = prevEx?.some(sp => sp.isWarmup) ?? false
      const prevWork = prevHasFlags ? prevEx!.filter(sp => !sp.isWarmup) : null
      const prevWorkAt = (i: number): LoggedSetActual | undefined => {
        if (prevWork) return prevWork[i]
        if (!prevEx) return undefined
        const offset = prevEx.length >= workCount + warmupSets.length ? warmupSets.length : 0
        return prevEx[i + offset]
      }

      function buildSet(load?: string | null, reps?: number | string | null, rest?: string | null, workSetIndex?: number, duration?: string | null): SetTrackState {
        const validLoad = snap(resolveLbs(load)) ?? fallbackLoad
        // Timed set: no reps target, measured in seconds via `duration` ("45s", "1m").
        const timedSecs = reps == null && duration != null ? parseRestSecs(duration) : null
        const isTimed = timedSecs != null
        // For double progression, resolve a specific rep target from previous performance
        const effectiveReps = isDouble && workSetIndex != null
          ? doubleProgressionReps(reps, prevWorkAt(workSetIndex), {
              loadIncreased: loadIncreased(load, workSetIndex),
              hold: held || slot.isDeload || (allOut && !isVarLoad(load)),
            })
          : reps
        return {
          setElapsedSeconds: 0,
          completed: false,
          actualReps: isTimed ? timedSecs : (typeof effectiveReps === 'number' ? effectiveReps : null),
          actualLoad: validLoad,
          targetReps: isTimed ? timedSecs : (effectiveReps ?? null),
          targetLoad: load ?? null,
          restSeconds: parseRestSecs(rest),
          actualRestSeconds: null,
          resolvedLoadLbs: validLoad,
          ...(workSetIndex != null && isVarLoad(load) ? { prescribedLoad: validLoad } : {}),
          isTimed,
        }
      }

      // Warmups: an explicit ramp (percentages of the exercise load) wins; otherwise ramp up
      // from a % of estimated 1RM. `warmup: none` opts an exercise out.
      const warmupOff = typeof ex.warmup === 'string' && /^\s*(none|off|no)\s*$/i.test(ex.warmup)
      const rampPcts = parseWarmupPercentages(ex.warmup)
      let warmupSets: SetTrackState[] = []
      if (!ex.__isWarmup && !warmupOff) {
        if (rampPcts.length > 0 && ex.load) {
          warmupSets = rampPcts.map((pct, i) => buildSet(
            `${pct / 100} * (${ex.load})`,
            warmupRepsForIndex(ex.warmup, i),
            warmupRampObject(ex.warmup)?.rest ?? ex.rest,
          )).map(set => ({ ...set, isWarmup: true }))
            // Snapping can collapse neighbours onto the same weight (e.g. the empty bar).
            .filter((set, i, all) => i === 0 || set.resolvedLoadLbs == null || set.resolvedLoadLbs !== all[i - 1].resolvedLoadLbs)
        } else if (kind !== 'none') {
          const workingLoad = snap(Math.max(0, ...workSpecs.map(sp => resolveLbs(sp.load) ?? 0)))
          const firstReps = parseInt(String(workSpecs[0].reps ?? ''), 10)
          const impliedOneRm = workingLoad && Number.isFinite(firstReps) ? estimateOneRepMax(workingLoad, firstReps) : null
          const oneRm = Math.max(historyOneRm ?? 0, impliedOneRm ?? 0)
          if (workingLoad && oneRm > 0) {
            warmupSets = generateWarmups(kind, equipmentProfile, oneRm, workingLoad).map(w => ({
              ...buildSet(String(w.load), w.reps, '60s'),
              isWarmup: true,
            }))
          }
        }
      }

      // What last session earned. Read after the warmups above, which older logs are aligned by;
      // buildSet only uses it for working sets.
      const prevWorkSets = Array.from({ length: workCount }, (_, i) => prevWorkAt(i))
        .filter((s): s is LoggedSetActual => s != null)
      const held = isHeld(prevWorkSets)
      // An all-out session repeats before a carried-over weight moves. Program variables have their own rules.
      const allOut = prevWorkSets.some(s => s.maxEffort)
      // Weight goes up for the whole lift at once: every set has to have earned it.
      const earned = !slot.isDeload && !allOut && ex.progressionType != null
        && (progressionMode === 'single' || isDouble)
        && earnedLoadIncrease(Array.from({ length: workCount }, (_, i) => workSpecs[Math.min(i, workSpecs.length - 1)].reps), prevWorkSets)
      const prevTop = Math.max(0, ...prevWorkSets.map(s => s.actualLoad ?? 0))
      const nextUp = (load: number): number => stepAchievable(load, 1, kind, equipmentProfile)
      /** Is today heavier than last time? That's what sends double-progression reps back to the bottom. */
      const loadIncreased = (load: string | null | undefined, i: number): boolean => {
        // Bodyweight stays at the top of its range until weight is actually added.
        if (!isVarLoad(load)) return earned && prevTop > 0 && nextUp(prevTop) > prevTop
        const today = snap(resolveLbs(load))
        const last = prevWorkAt(i)?.actualLoad
        return today != null && last != null && last > 0 ? today > last : earned
      }

      // Last session's load for a work set, carried forward — one equipment step heavier
      // once the lift earned it. Sets added since last time copy the last one. If the
      // plan's own number was edited since, the plan wins.
      const carriedLoad = (i: number, planLoad?: string | null): number | null => {
        const prev = prevWorkAt(i) ?? prevWorkSets[prevWorkSets.length - 1]
        if (planLoad && prev?.targetLoad && planLoad !== prev.targetLoad) return null
        const load = snap(prev?.actualLoad)
        return load != null && load > 0 && earned ? nextUp(load) : load
      }

      let sets: SetTrackState[]
      if (Array.isArray(ex.sets) && ex.sets.length > 0) {
        const workSets = ex.sets.map((s, i) => {
          const base = buildSet(s.load ?? ex.load, s.reps ?? ex.reps, s.rest ?? ex.rest, i, s.duration ?? ex.duration)
          const prev = prevWorkAt(i)
          return {
            ...base,
            // Prefill today's numeric target (incl. the double-progression next step);
            // last session's reps only fill in when there's no numeric target.
            actualReps: base.actualReps ?? prev?.actualReps ?? null,
            // A program-variable load (e.g. `squat`) is the source of truth so progression shows
            // up; fixed or missing loads carry last session's weight forward.
            actualLoad: (isVarLoad(s.load ?? ex.load) ? base.resolvedLoadLbs : null) ?? carriedLoad(i, s.load ?? ex.load) ?? base.actualLoad,
          }
        })
        sets = applyPlatePlan([...warmupSets, ...workSets], kind, equipmentProfile)
      } else {
        const n = typeof ex.sets === 'number' ? ex.sets : 3
        const workSets = Array.from({ length: n }, (_, i) => {
          const base = buildSet(ex.load, ex.reps, ex.rest, i, ex.duration)
          const prev = prevWorkAt(i)
          return {
            ...base,
            actualReps: base.actualReps ?? prev?.actualReps ?? null,
            // A program-variable load (e.g. `squat`) is the source of truth so progression shows
            // up; fixed or missing loads carry last session's weight forward.
            actualLoad: (isVarLoad(ex.load) ? base.resolvedLoadLbs : null) ?? carriedLoad(i, ex.load) ?? base.actualLoad,
          }
        })
        sets = applyPlatePlan([...warmupSets, ...workSets], kind, equipmentProfile)
      }

      return {
        exercise: ex.exercise,
        isWarmup: ex.__isWarmup,
        sets,
        previousSets: prevEx,
        progressionMode,
        supersetGroupId: ex.supersetGroupId,
        ladderStatus: ex.ladderStatus,
      }
    })
  })

  // Display order (indices into `exercises`). Reordering during a session only
  // changes this, so timers, rest and other index-keyed state stay put.
  const [order, setOrder] = useState<number[]>(() => initialExerciseOrder(
    exercises.map(ex => ex.exercise),
    resumeOutcome?.weightsActual?.exercises?.map(e => e.exercise),
  ))
  const [reordering, setReordering] = useState(false)
  // Fixed letter per superset group, so creating or reordering groups never relabels others.
  const [supersetLabels, setSupersetLabels] = useState<Record<string, string>>(() => assignSupersetLabels(
    exercises.flatMap(ex => ex.supersetGroupId ? [ex.supersetGroupId] : []), {},
  ))
  // Keep the order a full permutation if exercises are added or a draft restores a different list.
  const displayOrder = order.length === exercises.length ? order : normalizeExerciseOrder(order, exercises.length)
  const moveExerciseInOrder = useCallback((from: number, to: number) => {
    setOrder(prev => moveInOrder(prev, from, to))
  }, [])
  const {
    dragIndex: dragOrderIdx,
    dropIndex: dropOrderIdx,
    startDrag: startOrderDrag,
    moveDrag: moveOrderDrag,
    endDrag: endOrderDrag,
  } = useDragReorder(moveExerciseInOrder)

  useEffect(() => {
    const raw = window.localStorage.getItem(draftStorageKey)
    if (!raw) {
      if (resumeOutcome?.weightsActual?.exercises?.length) {
        setExercises(prev => prev.map(ex => {
          const fromOutcome = resumeOutcome.weightsActual?.exercises?.find(e => e.exercise === ex.exercise)
          if (!fromOutcome) return ex
          return {
            ...ex,
            sets: ex.sets.map((set, i) => ({
              ...set,
              actualReps: fromOutcome.sets[i]?.actualReps ?? set.actualReps,
              actualLoad: fromOutcome.sets[i]?.actualLoad ?? set.actualLoad,
              completed: fromOutcome.sets[i]?.completed ?? set.completed,
              actualRestSeconds: fromOutcome.sets[i]?.actualRestSeconds ?? set.actualRestSeconds,
            })),
          }
        }))
      }
      if (resumeOutcome?.durationActualMin && resumeOutcome.durationActualMin > 0) {
        const secs = Math.round(resumeOutcome.durationActualMin * 60)
        setWorkoutElapsed(secs)
        workoutWallBaseRef.current = { elapsed: secs, time: Date.now() }
      }
      return
    }
    try {
      const draft = JSON.parse(raw) as {
        draftVersion?: number
        workoutStart?: string
        pausePeriods?: { start: string; end?: string }[]
        workoutElapsed?: number
        workoutRunning?: boolean
        restRemaining?: number | null
        restElapsed?: number | null
        restTarget?: number | null
        restRunning?: boolean
        restWarningAlerted?: boolean
        restAlerted?: boolean
        restOwner?: { exIdx: number; setIdx: number } | null
        activeSetTimer?: { exIdx: number; setIdx: number } | null
        exercises?: ExerciseTrackState[]
        order?: number[]
        supersetLabels?: Record<string, string>
      }
      if (draft.draftVersion !== undefined && draft.draftVersion !== DRAFT_VERSION) {
        window.localStorage.removeItem(draftStorageKey)
        return
      }
      if (draft.workoutStart) workoutStartRef.current = draft.workoutStart
      if (draft.pausePeriods) pausePeriodsRef.current = draft.pausePeriods
      if (typeof draft.workoutElapsed === 'number') setWorkoutElapsed(draft.workoutElapsed)
      if (typeof draft.workoutRunning === 'boolean') {
        setWorkoutRunning(draft.workoutRunning)
        workoutRunRef.current = draft.workoutRunning
      }
      if (typeof draft.restRunning === 'boolean') {
        setRestRunning(draft.restRunning)
        restRunRef.current = draft.restRunning
      }
      const restoredRestTarget = draft.restTarget ?? (
        draft.restRemaining != null ? draft.restRemaining : null
      )
      const restoredRestElapsed = draft.restElapsed ?? (
        draft.restRemaining != null && restoredRestTarget != null
          ? Math.max(0, restoredRestTarget - draft.restRemaining)
          : null
      )
      if (restoredRestElapsed != null) {
        setRestElapsed(restoredRestElapsed)
        restElapsedRef.current = restoredRestElapsed
      }
      if (restoredRestTarget != null) {
        setRestTarget(restoredRestTarget)
        restTargetRef.current = restoredRestTarget
      }
      if (draft.restOwner) restOwnerRef.current = draft.restOwner
      if (draft.activeSetTimer) {
        setActiveSetTimer(draft.activeSetTimer)
        activeSetRef.current = draft.activeSetTimer
      }
      if (draft.exercises?.length) {
        setExercises(draft.exercises)
        setOrder(normalizeExerciseOrder(draft.order, draft.exercises.length))
        if (draft.supersetLabels) setSupersetLabels(draft.supersetLabels)
      }
      // Re-schedule rest audio if rest was still running when draft was saved
      if (restRunRef.current && restoredRestElapsed != null && restoredRestTarget != null) {
        restWallBaseRef.current = { elapsed: restoredRestElapsed, time: Date.now() }
        const ctx = getAudioContext()
        if (ctx) {
          scheduleRestAudio(ctx, restoredRestTarget, restoredRestElapsed)
          startAudioKeepalive(ctx)
        }
        void acquireWakeLock()
      }
      if (typeof draft.workoutElapsed === 'number') {
        workoutWallBaseRef.current = { elapsed: draft.workoutElapsed, time: Date.now() }
      }
    } catch {
      window.localStorage.removeItem(draftStorageKey)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStorageKey])

  useEffect(() => {
    const draft = {
      draftVersion: DRAFT_VERSION,
      workoutStart: workoutStartRef.current,
      pausePeriods: pausePeriodsRef.current,
      workoutElapsed,
      workoutRunning,
      restElapsed,
      restTarget,
      restRunning,
      restWarningAlerted: restWarningAlertedRef.current,
      restAlerted: restAlertedRef.current,
      restOwner: restOwnerRef.current,
      activeSetTimer,
      exercises,
      order: displayOrder,
      supersetLabels,
    }
    window.localStorage.setItem(draftStorageKey, JSON.stringify(draft))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftStorageKey, workoutElapsed, workoutRunning, restElapsed, restTarget, restRunning, activeSetTimer, exercises, order, supersetLabels])

  function getAudioContext(): AudioContext | null {
    const AudioContextCtor = window.AudioContext
      ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioContextCtor) return null
    if (!audioContextRef.current) audioContextRef.current = new AudioContextCtor()
    if (audioContextRef.current.state === 'suspended') void audioContextRef.current.resume()
    return audioContextRef.current
  }

  function scheduleTone(
    ctx: AudioContext,
    frequency: number,
    startAt: number,
    duration: number,
    peakGain: number,
    type: OscillatorType = 'sine',
  ): OscillatorNode {
    const oscillator = ctx.createOscillator()
    const gain = ctx.createGain()
    oscillator.type = type
    oscillator.frequency.setValueAtTime(frequency, startAt)
    gain.gain.setValueAtTime(0.0001, startAt)
    gain.gain.exponentialRampToValueAtTime(peakGain, startAt + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration)
    oscillator.connect(gain).connect(ctx.destination)
    oscillator.start(startAt)
    oscillator.stop(startAt + duration + 0.03)
    return oscillator
  }

  function cancelScheduledRestAudio() {
    for (const node of scheduledRestNodesRef.current) {
      try { node.stop(0) } catch { /* already stopped */ }
    }
    scheduledRestNodesRef.current = []
  }

  // Keep an inaudible audio source playing for the duration of rest so iOS Safari
  // doesn't suspend the AudioContext when backgrounded — that's what lets pre-scheduled
  // rest end / wood-block tones still fire on time while the app is in the background.
  function startAudioKeepalive(ctx: AudioContext) {
    if (audioKeepaliveRef.current) return
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(440, ctx.currentTime)
    gain.gain.setValueAtTime(0.0001, ctx.currentTime)
    osc.connect(gain).connect(ctx.destination)
    osc.start()
    audioKeepaliveRef.current = osc
  }

  function stopAudioKeepalive() {
    const osc = audioKeepaliveRef.current
    if (!osc) return
    audioKeepaliveRef.current = null
    try { osc.stop() } catch { /* already stopped */ }
  }

  async function acquireWakeLock() {
    if (wakeLockRef.current) return
    if (typeof navigator === 'undefined' || !navigator.wakeLock) return
    try {
      const sentinel = await navigator.wakeLock.request('screen')
      sentinel.addEventListener('release', () => {
        if (wakeLockRef.current === sentinel) wakeLockRef.current = null
      })
      wakeLockRef.current = sentinel
    } catch { /* permission denied or unsupported */ }
  }

  function releaseWakeLock() {
    const sentinel = wakeLockRef.current
    if (!sentinel) return
    wakeLockRef.current = null
    void sentinel.release().catch(() => { /* ignore */ })
  }

  // Pre-schedule rest audio via AudioContext hardware clock so it fires even when backgrounded.
  // Flags are set to true so the per-second interval fallback never double-plays the same alert.
  // The visibility-change handler re-arms flags if the schedule may have been missed during suspension.
  function scheduleRestAudio(ctx: AudioContext, targetSeconds: number, fromElapsed: number) {
    cancelScheduledRestAudio()
    const nodes: OscillatorNode[] = []
    const base = ctx.currentTime + 0.05
    const remainingToWoodBlock = (targetSeconds - 15) - fromElapsed
    const remainingToEnd = targetSeconds - fromElapsed

    if (targetSeconds > 15 && remainingToWoodBlock > 0) {
      // Double wood-block hit: louder first strike + echo strike 0.2s later.
      const wb = base + remainingToWoodBlock
      nodes.push(scheduleTone(ctx, 880, wb, 0.06, 0.9, 'square'))
      nodes.push(scheduleTone(ctx, 660, wb + 0.005, 0.05, 0.6, 'triangle'))
      nodes.push(scheduleTone(ctx, 440, wb + 0.01, 0.05, 0.4, 'triangle'))
      nodes.push(scheduleTone(ctx, 880, wb + 0.22, 0.05, 0.6, 'square'))
      nodes.push(scheduleTone(ctx, 440, wb + 0.225, 0.04, 0.35, 'triangle'))
    }
    if (remainingToEnd > 0) {
      nodes.push(scheduleTone(ctx, 920, base + remainingToEnd, 0.2, 0.44, 'square'))
      nodes.push(scheduleTone(ctx, 1380, base + remainingToEnd, 0.05, 0.16, 'triangle'))
      nodes.push(scheduleTone(ctx, 1046.5, base + remainingToEnd + 0.24, 0.28, 0.32))
      nodes.push(scheduleTone(ctx, 1568, base + remainingToEnd + 0.40, 0.38, 0.28))
    }
    scheduledRestNodesRef.current = nodes

    restWarningAlertedRef.current = true
    restAlertedRef.current = true
  }

  // Fallback (fires only when AudioContext unavailable or pre-scheduling wasn't done)
  function maybeAlertForRest(elapsedSeconds: number) {
    const targetSeconds = restTargetRef.current
    if (targetSeconds == null) return
    if (targetSeconds > 15 && elapsedSeconds >= targetSeconds - 15 && !restWarningAlertedRef.current) {
      restWarningAlertedRef.current = true
      // wood block fallback
      const ctx = getAudioContext()
      if (ctx) {
        const now = ctx.currentTime + 0.02
        scheduleTone(ctx, 880, now, 0.06, 0.9, 'square')
        scheduleTone(ctx, 660, now + 0.005, 0.05, 0.6, 'triangle')
        scheduleTone(ctx, 440, now + 0.01, 0.05, 0.4, 'triangle')
        scheduleTone(ctx, 880, now + 0.22, 0.05, 0.6, 'square')
        scheduleTone(ctx, 440, now + 0.225, 0.04, 0.35, 'triangle')
      }
    }
    if (elapsedSeconds >= targetSeconds && !restAlertedRef.current) {
      restAlertedRef.current = true
      const ctx = getAudioContext()
      if (ctx) {
        const now = ctx.currentTime + 0.02
        scheduleTone(ctx, 920, now, 0.2, 0.44, 'square')
        scheduleTone(ctx, 1380, now, 0.05, 0.16, 'triangle')
        scheduleTone(ctx, 1046.5, now + 0.24, 0.28, 0.32)
        scheduleTone(ctx, 1568, now + 0.40, 0.38, 0.28)
      }
    }
  }

  function recordRestElapsed() {
    const owner = restOwnerRef.current
    const elapsed = restElapsedRef.current
    if (!owner || elapsed == null) return
    setExercises(prev => prev.map((ex, ei) => (
      ei !== owner.exIdx ? ex : {
        ...ex,
        sets: ex.sets.map((set, si) => (
          si !== owner.setIdx ? set : { ...set, actualRestSeconds: elapsed }
        )),
      }
    )))
  }

  function stopRest(recordElapsed = true) {
    cancelScheduledRestAudio()
    stopAudioKeepalive()
    releaseWakeLock()
    if (recordElapsed) recordRestElapsed()
    restRunRef.current = false
    setRestRunning(false)
    restElapsedRef.current = null
    restTargetRef.current = null
    restWarningAlertedRef.current = false
    restAlertedRef.current = false
    restOwnerRef.current = null
    restWallBaseRef.current = null
    setRestElapsed(null)
    setRestTarget(null)
  }

  useEffect(() => {
    const id = setInterval(() => {
      if (workoutRunRef.current) {
        // Compute from wall-clock base so missed ticks (backgrounded browser) self-correct
        const { elapsed: baseElapsed, time: baseTime } = workoutWallBaseRef.current
        setWorkoutElapsed(baseElapsed + Math.floor((Date.now() - baseTime) / 1000))
      }

      // Whole seconds since the last tick, from the wall clock, so a set timer
      // catches up after the browser throttles ticks in the background.
      const now = Date.now()
      const tickSecs = Math.max(0, Math.floor((now - setTickBaseRef.current) / 1000))
      setTickBaseRef.current += tickSecs * 1000
      const activeSet = activeSetRef.current
      if (workoutRunRef.current && !restRunRef.current && activeSet && tickSecs > 0) {
        setExercises(prev => prev.map((ex, ei) => (
          ei !== activeSet.exIdx ? ex : {
            ...ex,
            sets: ex.sets.map((set, si) => (
              si !== activeSet.setIdx ? set : { ...set, setElapsedSeconds: set.setElapsedSeconds + tickSecs }
            )),
          }
        )))
      }

      if (workoutRunRef.current && restRunRef.current && restWallBaseRef.current) {
        const { elapsed: baseElapsed, time: baseTime } = restWallBaseRef.current
        const next = baseElapsed + Math.floor((Date.now() - baseTime) / 1000)
        restElapsedRef.current = next
        setRestElapsed(next)
        maybeAlertForRest(next)
      }
    }, 1000)
    return () => clearInterval(id)
  }, [])

  // On resume from background/lock, reconcile timers against the system clock rather than
  // relying on throttled setInterval ticks. We do NOT reset the alert flags on hide —
  // scheduleRestAudio already set them to true and the audio keepalive keeps the AudioContext
  // alive so the pre-scheduled tones fire in the background. Resetting the flags would cause
  // the fallback to double-fire when the user tabs back in.
  useEffect(() => {
    const reconcileTimers = () => {
      if (workoutRunRef.current) {
        const { elapsed, time } = workoutWallBaseRef.current
        const actual = elapsed + Math.floor((Date.now() - time) / 1000)
        setWorkoutElapsed(actual)
        workoutWallBaseRef.current = { elapsed: actual, time: Date.now() }
      }
      if (restRunRef.current && restWallBaseRef.current) {
        const { elapsed, time } = restWallBaseRef.current
        const actual = elapsed + Math.floor((Date.now() - time) / 1000)
        restElapsedRef.current = actual
        restWallBaseRef.current = { elapsed: actual, time: Date.now() }
        setRestElapsed(actual)
        void acquireWakeLock()
      }
    }
    const onVisibility = () => {
      if (!document.hidden) reconcileTimers()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  // Release wake lock + tear down keepalive oscillator on unmount.
  useEffect(() => {
    return () => {
      stopAudioKeepalive()
      releaseWakeLock()
    }
  }, [])

  function startRest(seconds: number, owner: { exIdx: number; setIdx: number }) {
    stopRest()
    const ctx = getAudioContext()
    restElapsedRef.current = 0
    restTargetRef.current = seconds
    restOwnerRef.current = owner
    setRestElapsed(0)
    setRestTarget(seconds)
    restRunRef.current = true
    setRestRunning(true)
    activeSetRef.current = null
    setActiveSetTimer(null)
    restWallBaseRef.current = { elapsed: 0, time: Date.now() }
    if (ctx) {
      scheduleRestAudio(ctx, seconds, 0)
      startAudioKeepalive(ctx)
    }
    void acquireWakeLock()
  }

  function toggleWorkout(e?: React.MouseEvent) {
    e?.stopPropagation()
    if (workoutRunning) {
      pausePeriodsRef.current.push({ start: new Date().toISOString() })
      workoutRunRef.current = false
      setWorkoutRunning(false)
      pausedSetRef.current = activeSetRef.current
      activeSetRef.current = null
      setActiveSetTimer(null)
      restRunRef.current = false
      setRestRunning(false)
      cancelScheduledRestAudio()
      stopAudioKeepalive()
      releaseWakeLock()
      return
    }

    const periods = pausePeriodsRef.current
    const last = periods[periods.length - 1]
    if (last && !last.end) last.end = new Date().toISOString()
    workoutRunRef.current = true
    setWorkoutRunning(true)
    workoutWallBaseRef.current = { elapsed: workoutElapsed, time: Date.now() }

    if (restElapsedRef.current != null) {
      restRunRef.current = true
      setRestRunning(true)
      restWallBaseRef.current = { elapsed: restElapsedRef.current, time: Date.now() }
      const ctx = getAudioContext()
      if (ctx && restTargetRef.current != null) {
        scheduleRestAudio(ctx, restTargetRef.current, restElapsedRef.current)
        startAudioKeepalive(ctx)
      }
      void acquireWakeLock()
      return
    }

    if (pausedSetRef.current) {
      activeSetRef.current = pausedSetRef.current
      setActiveSetTimer(pausedSetRef.current)
      pausedSetRef.current = null
    }
  }

  function toggleRest(e: React.MouseEvent) {
    e.stopPropagation()
    if (restElapsedRef.current == null) return
    if (restRunning) {
      cancelScheduledRestAudio()
      stopAudioKeepalive()
      releaseWakeLock()
      restRunRef.current = false
      setRestRunning(false)
      restWallBaseRef.current = null
      recordRestElapsed()
      return
    }
    const ctx = getAudioContext()
    restRunRef.current = true
    setRestRunning(true)
    restWallBaseRef.current = { elapsed: restElapsedRef.current, time: Date.now() }
    if (ctx && restTargetRef.current != null) {
      scheduleRestAudio(ctx, restTargetRef.current, restElapsedRef.current)
      startAudioKeepalive(ctx)
    }
    void acquireWakeLock()
  }

  function resetRest(e: React.MouseEvent) {
    e.stopPropagation()
    stopRest()
  }

  function adjust(timer: 'workout' | 'rest', delta: number, e: React.MouseEvent) {
    e.stopPropagation()
    if (timer === 'workout') {
      setWorkoutElapsed(s => {
        const next = Math.max(0, s + delta)
        workoutWallBaseRef.current = { elapsed: next, time: Date.now() }
        return next
      })
      return
    }

    // Rest timer: adjust the TARGET duration, not elapsed time
    bumpRestTarget(delta)
  }

  /** Shift the live rest target by `delta` seconds. No-op (false) when no rest is active. */
  function bumpRestTarget(delta: number): boolean {
    if (restTargetRef.current == null) return false
    const next = Math.max(15, restTargetRef.current + delta)
    restTargetRef.current = next
    setRestTarget(next)
    if (restRunRef.current) {
      const ctx = getAudioContext()
      if (ctx) scheduleRestAudio(ctx, next, restElapsedRef.current ?? 0)
    }
    recordRestElapsed()
    return true
  }

  const SUPERSET_COLORS = ['amber', 'sky', 'purple', 'emerald', 'rose', 'orange'] as const
  type SupersetColor = typeof SUPERSET_COLORS[number]

  // Groups in use, in on-screen order, each with its fixed letter.
  const supersetGroups = useMemo(() => {
    const ids = displayOrder.flatMap(i => exercises[i]?.supersetGroupId ? [exercises[i].supersetGroupId!] : [])
    const labels = assignSupersetLabels(ids, supersetLabels)
    const map = new Map<string, { label: string; color: SupersetColor }>()
    for (const id of new Set(ids)) {
      map.set(id, { label: labels[id], color: SUPERSET_COLORS[supersetLetterIndex(labels[id]) % SUPERSET_COLORS.length] })
    }
    return map
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exercises, order, supersetLabels])

  const misalignments = useMemo(() => findSupersetMisalignments(exercises)
    .map(m => ({ ...m, key: `${m.groupId}:${m.warmups.join(',')}:${m.working.join(',')}` }))
    .filter(m => !keptMisalignments.has(m.key)), [exercises, keptMisalignments])

  function applyConform(groupId: string, option: ConformOption) {
    setExercises(prev => conformSuperset(prev, groupId, option, name => {
      const kind = equipmentKindFor(name)
      return lbs => snapToAchievable(lbs, kind, equipmentProfile)
    }))
  }

  function assignSuperset(exIdx: number, groupId: string | null) {
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : { ...ex, supersetGroupId: groupId ?? undefined }
    ))
    setSupersetPicker(null)
  }

  function createAndAssignSuperset(exIdx: number) {
    const newId = `ss_${Date.now()}`
    // Freeze the letters on screen now, then give the new group the lowest free one.
    const current = Object.fromEntries([...supersetGroups].map(([id, info]) => [id, info.label]))
    setSupersetLabels(assignSupersetLabels([...supersetGroups.keys(), newId], current))
    assignSuperset(exIdx, newId)
  }

  function getColorClasses(color: SupersetColor): { border: string; badge: string; text: string } {
    const map: Record<SupersetColor, { border: string; badge: string; text: string }> = {
      amber:   { border: 'border-amber-500/40',   badge: 'bg-amber-500/15 text-amber-300',   text: 'text-amber-300' },
      sky:     { border: 'border-sky-500/40',     badge: 'bg-sky-500/15 text-sky-300',       text: 'text-sky-300' },
      purple:  { border: 'border-purple-500/40',  badge: 'bg-purple-500/15 text-purple-300', text: 'text-purple-300' },
      emerald: { border: 'border-emerald-500/40', badge: 'bg-emerald-500/15 text-emerald-300', text: 'text-emerald-300' },
      rose:    { border: 'border-rose-500/40',    badge: 'bg-rose-500/15 text-rose-300',     text: 'text-rose-300' },
      orange:  { border: 'border-orange-500/40',  badge: 'bg-orange-500/15 text-orange-300', text: 'text-orange-300' },
    }
    return map[color]
  }

  function handleSetTimerToggle(exIdx: number, setIdx: number) {
    if (!workoutRunning || !isActiveSet(exIdx, setIdx)) return
    const set = exercises[exIdx]?.sets[setIdx]
    if (!set || set.completed) return

    if (restRunRef.current || restElapsedRef.current != null || restRunning) {
      stopRest()
    }

    // Tap again during countdown → cancel it
    if (setTimerCountdown?.exIdx === exIdx && setTimerCountdown?.setIdx === setIdx) {
      setSetTimerCountdown(null)
      return
    }

    const current = activeSetRef.current
    if (current && current.exIdx === exIdx && current.setIdx === setIdx) {
      activeSetRef.current = null
      setActiveSetTimer(null)
      return
    }

    // Clear any countdown for a different set
    setSetTimerCountdown(null)

    if (isMobility) {
      // Warm the cue AudioContext from this gesture so end/switch cues can fire on iOS.
      if (soundEnabled) primeAudio()
      const target = timedTargetSecs(set)
      if (target != null && set.setElapsedSeconds < target / 2) switchCuedRef.current = null
    }

    if (startDelaySeconds > 0) {
      setSetTimerCountdown({ exIdx, setIdx, remaining: startDelaySeconds })
    } else {
      activeSetRef.current = { exIdx, setIdx }
      setActiveSetTimer({ exIdx, setIdx })
      const ctx = getAudioContext()
      if (ctx) {
        const now = ctx.currentTime + 0.02
        scheduleTone(ctx, 880, now, 0.08, 0.55, 'triangle')
        scheduleTone(ctx, 1174, now + 0.09, 0.1, 0.55, 'triangle')
      }
    }
  }

  function handleSetComplete(exIdx: number, setIdx: number, opts?: { fromTimer?: boolean }) {
    const setToToggle = exercises[exIdx].sets[setIdx]
    const completing = !setToToggle.completed
    // A mobility hold logs how long it was actually held when its timer ran
    // (stopped early, or ran to the end); untimed check-offs keep the target.
    const heldSecs = isMobility && completing && setToToggle.isTimed && setToToggle.setElapsedSeconds > 0
      ? Math.min(setToToggle.setElapsedSeconds, timedTargetSecs(setToToggle) ?? setToToggle.setElapsedSeconds)
      : null

    setExercises(prev => prev.map((ex, ei) => (
      ei !== exIdx ? ex : {
        ...ex,
        sets: ex.sets.map((s, si) => (
          si !== setIdx ? s : {
            ...s,
            completed: completing,
            setElapsedSeconds: completing ? s.setElapsedSeconds : 0,
            actualRestSeconds: completing ? s.actualRestSeconds : null,
            actualReps: completing
              ? (heldSecs ?? resolveActualReps(s.actualReps, s.targetReps))
              // Undoing a mobility hold puts the planned duration back for a re-run.
              : (isMobility && s.isTimed && typeof s.targetReps === 'number' ? s.targetReps : s.actualReps),
          }
        )),
      }
    )))

    if (activeSetRef.current?.exIdx === exIdx && activeSetRef.current?.setIdx === setIdx) {
      activeSetRef.current = null
      setActiveSetTimer(null)
    }

    if (setTimerCountdown?.exIdx === exIdx && setTimerCountdown?.setIdx === setIdx) {
      setSetTimerCountdown(null)
    }

    if (!completing && restOwnerRef.current?.exIdx === exIdx && restOwnerRef.current?.setIdx === setIdx) {
      stopRest(false)
    }

    if (!completing && switchCuedRef.current === `${exIdx}-${setIdx}`) switchCuedRef.current = null

    if (completing) {
      if (isMobility && soundEnabled) {
        const allDone = exercises.every((ex, ei) => ex.sets.every((st, si) => st.completed || (ei === exIdx && si === setIdx)))
        if (allDone) playSessionCompleteSound()
        else if (opts?.fromTimer) playExerciseEndSound()
      }
      const restSecs = restAfterSet(exercises, exIdx, setIdx, restRules)
      if (restSecs > 0) startRest(restSecs, { exIdx, setIdx })
      else stopRest()
    }
  }

  // Mobility holds: cue a side switch halfway through bilateral exercises, and
  // log the set once its countdown runs out.
  useEffect(() => {
    if (!isMobility || !activeSetTimer) return
    const { exIdx, setIdx } = activeSetTimer
    const ex = exercises[exIdx]
    const s = ex?.sets[setIdx]
    if (!ex || !s || s.completed || !s.isTimed) return
    const target = timedTargetSecs(s)
    if (target == null) return
    if (s.setElapsedSeconds >= target) {
      handleSetComplete(exIdx, setIdx, { fromTimer: true })
      return
    }
    const key = `${exIdx}-${setIdx}`
    if (s.setElapsedSeconds >= target / 2 && switchCuedRef.current !== key && isBilateralExercise({ id: '', name: ex.exercise })) {
      switchCuedRef.current = key
      if (soundEnabled) playSwitchSidesSound()
      setShowSwitchCue(true)
      if (switchCueTimerRef.current) clearTimeout(switchCueTimerRef.current)
      switchCueTimerRef.current = setTimeout(() => setShowSwitchCue(false), 2200)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobility, activeSetTimer, exercises])

  useEffect(() => () => {
    if (switchCueTimerRef.current) clearTimeout(switchCueTimerRef.current)
  }, [])

  function updateSet(exIdx: number, setIdx: number, patch: Partial<SetTrackState>) {
    // Reps edited during this set's rest: add/remove the missed-reps extra so
    // the timer reflects the corrected count without discarding manual tweaks.
    const owner = restOwnerRef.current
    const before = exercises[exIdx]?.sets[setIdx]
    if (before && 'actualReps' in patch && owner?.exIdx === exIdx && owner.setIdx === setIdx) {
      const edited = exercises.map((ex, ei) => ei !== exIdx ? ex : {
        ...ex, sets: ex.sets.map((s, si) => si !== setIdx ? s : { ...s, ...patch }),
      })
      const delta = restAfterSet(edited, exIdx, setIdx, restRules) - restAfterSet(exercises, exIdx, setIdx, restRules)
      if (delta !== 0) bumpRestTarget(delta)
    }
    setExercises(prev => prev.map((ex, ei) => (
      ei !== exIdx ? ex : {
        ...ex,
        sets: ex.sets.map((s, si) => si !== setIdx ? s : { ...s, ...patch }),
      }
    )))
  }

  function addSet(exIdx: number) {
    setExercises(prev => prev.map((ex, ei) => {
      if (ei !== exIdx) return ex
      const lastSet = ex.sets[ex.sets.length - 1]
      const newSet: SetTrackState = {
        setElapsedSeconds: 0,
        completed: false,
        actualReps: lastSet?.actualReps ?? null,
        actualLoad: lastSet?.actualLoad ?? null,
        targetReps: lastSet?.targetReps ?? null,
        targetLoad: lastSet?.targetLoad ?? null,
        restSeconds: lastSet?.restSeconds ?? null,
        actualRestSeconds: null,
        resolvedLoadLbs: lastSet?.resolvedLoadLbs ?? null,
        ...(lastSet?.isWarmup ? {} : { prescribedLoad: lastSet?.prescribedLoad }),
        ...(lastSet?.isTimed ? { isTimed: true } : {}),
      }
      return { ...ex, sets: [...ex.sets, newSet] }
    }))
  }

  function deleteSet(exIdx: number, setIdx: number) {
    // Rows are keyed by set index, so after the delete the next set reuses this
    // row's DOM node. Clear the swipe offset (set imperatively) and any revealed
    // state for this exercise, or the next set shows up shifted left.
    const prefix = `${exIdx}-`
    swipeRowRefs.current.forEach((el, k) => {
      if (k.startsWith(prefix)) { el.style.transition = ''; el.style.transform = '' }
    })
    setRevealedSets(prev => new Set([...prev].filter(k => !k.startsWith(prefix))))
    // Clear active set timer if it pointed at or after the deleted index
    const active = activeSetRef.current
    if (active && active.exIdx === exIdx && active.setIdx >= setIdx) {
      activeSetRef.current = null
      setActiveSetTimer(null)
    }
    setExercises(prev => prev.map((ex, ei) => {
      if (ei !== exIdx) return ex
      const newSets = ex.sets.filter((_, si) => si !== setIdx)
      return { ...ex, sets: newSets }
    }))
  }

  /** What this session earned, once its working sets are done: "Next time: 155 × 6 (+5 lb, …)". */
  function getProgressionPreview(ex: ExerciseTrackState): string | null {
    if (ex.isWarmup || ex.addedDuringWorkout || !ex.progressionMode || ex.ladderStatus) return null
    const work = ex.sets.filter(s => !s.isWarmup)
    if (work.length === 0 || !work.every(s => s.completed)) return null
    const spec = slot.exercises?.find(e => e.exercise === ex.exercise)
    if (!spec) return null
    const next = previewNextTarget(spec, toLogged(ex), { vars: programVars, equipment: equipmentProfile, isDeload: slot.isDeload })
    if (next.change !== 'up') return null
    const what = [next.load != null ? `${next.load} lb` : null, next.reps].filter(Boolean).join(' × ')
    return `${what} (${next.detail})`
  }

  function toLogged(ex: ExerciseTrackState): LoggedExerciseActual {
    return {
      exercise: ex.exercise,
      progressionMode: (ex.progressionMode as LoggedExerciseActual['progressionMode']) ?? 'single',
      sets: ex.sets.map(s => ({
        targetReps: s.targetReps,
        targetLoad: s.targetLoad,
        actualReps: resolveActualReps(s.actualReps, s.targetReps),
        actualLoad: s.actualLoad,
        completed: s.completed,
        restSeconds: s.restSeconds,
        actualRestSeconds: s.actualRestSeconds,
        ...(s.isWarmup ? { isWarmup: true } : {}),
        ...(s.isTimed ? { isTimed: true } : {}),
        ...(s.prescribedLoad != null ? { prescribedLoad: s.prescribedLoad } : {}),
        ...(ex.progressionHeld ? { progressionHeld: true } : {}),
      })),
    }
  }

  function handleSwipeStart(e: React.PointerEvent<HTMLDivElement>, key: string, exIdx: number, setIdx: number) {
    if (exercises[exIdx]?.sets[setIdx]?.completed) return
    const startOffset = revealedSets.has(key) ? 60 : 0
    activeDragRef.current = { key, startX: e.clientX, startY: e.clientY, startOffset, committed: false }
  }

  function handleSwipeMove(e: React.PointerEvent<HTMLDivElement>, key: string) {
    const drag = activeDragRef.current
    if (!drag || drag.key !== key) return
    const dx = drag.startX - e.clientX
    const dy = drag.startY - e.clientY
    if (!drag.committed) {
      if (Math.abs(dx) < 8) return
      if (Math.abs(dy) > Math.abs(dx)) { activeDragRef.current = null; return }
      drag.committed = true
      // Capture only once it's a swipe: capturing on press would swallow mouse clicks on the row's buttons.
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    const offset = Math.max(0, Math.min(70, drag.startOffset + dx))
    const el = swipeRowRefs.current.get(key)
    if (el) el.style.transform = `translateX(-${offset}px)`
  }

  function handleSwipeEnd(e: React.PointerEvent<HTMLDivElement>, key: string) {
    const drag = activeDragRef.current
    activeDragRef.current = null
    if (!drag || drag.key !== key) return
    const dx = drag.startX - e.clientX
    const offset = Math.max(0, Math.min(70, drag.startOffset + dx))
    const shouldReveal = offset > 30
    const el = swipeRowRefs.current.get(key)
    if (el) {
      el.style.transition = 'transform 0.2s ease-out'
      el.style.transform = shouldReveal ? 'translateX(-60px)' : 'translateX(0px)'
      setTimeout(() => { if (el) el.style.transition = '' }, 220)
    }
    setRevealedSets(prev => {
      const n = new Set(prev)
      if (shouldReveal) n.add(key); else n.delete(key)
      return n
    })
  }

  function handleSwipeCancel(key: string) {
    activeDragRef.current = null
    const el = swipeRowRefs.current.get(key)
    if (el) {
      el.style.transition = 'transform 0.2s ease-out'
      el.style.transform = 'translateX(0px)'
      setTimeout(() => { if (el) el.style.transition = '' }, 220)
    }
    setRevealedSets(prev => { const n = new Set(prev); n.delete(key); return n })
  }

  function addExercise(name: string, insertAt: number) {
    // Mobility: one timed hold at the library's default length.
    const mobilityHold = isMobility ? mobilityLibraryHoldSec(name) : null
    const newEx: ExerciseTrackState = {
      exercise: name,
      isWarmup: false,
      addedDuringWorkout: true,
      sets: mobilityHold != null ? [{
        setElapsedSeconds: 0,
        completed: false,
        actualReps: mobilityHold,
        actualLoad: null,
        targetReps: mobilityHold,
        targetLoad: null,
        restSeconds: null,
        actualRestSeconds: null,
        resolvedLoadLbs: null,
        isTimed: true,
      }] : Array.from({ length: 3 }, () => ({
        setElapsedSeconds: 0,
        completed: false,
        actualReps: null,
        actualLoad: null,
        targetReps: null,
        targetLoad: null,
        restSeconds: 90,
        actualRestSeconds: null,
        resolvedLoadLbs: null,
      })),
    }
    // Append so existing indices (timers, rest owner) stay valid; place it in the display order.
    const newIdx = exercises.length
    setExercises(prev => [...prev, newEx])
    setOrder(() => {
      const next = [...displayOrder]
      next.splice(insertAt, 0, newIdx)
      return next
    })
    setExercisePicker(null)
  }

  function saveExerciseToTemplate(name: string, insertAt: number) {
    const plan = usePlanStore.getState().plans[planId]
    if (!plan) return
    const dayIdx = plan.days.findIndex(d => d.id === planDay.id)
    if (dayIdx === -1) return
    const slotIdx = plan.days[dayIdx].slots.findIndex(s => s.id === slot.id)
    if (slotIdx === -1) return
    const targetSlot = plan.days[dayIdx].slots[slotIdx]
    // Insertion position among the plan's work exercises shown before the chosen spot
    const workExInsertAt = displayOrder.slice(0, insertAt)
      .filter(i => !exercises[i].isWarmup && !exercises[i].addedDuringWorkout).length
    const currentExercises = targetSlot.exercises ?? []
    const newEx: ExerciseSpec = { exercise: name, sets: 3 }
    const newExercises = [
      ...currentExercises.slice(0, workExInsertAt),
      newEx,
      ...currentExercises.slice(workExInsertAt),
    ]
    const newDays = plan.days.map((d, di) =>
      di !== dayIdx ? d : {
        ...d,
        slots: d.slots.map((s, si) =>
          si !== slotIdx ? s : { ...s, exercises: newExercises }
        ),
      }
    )
    usePlanStore.getState().updatePlan(planId, { days: newDays })
  }

  function replaceExerciseInTemplate(exIdx: number, name: string) {
    const plan = usePlanStore.getState().plans[planId]
    if (!plan) return
    const dayIdx = plan.days.findIndex(d => d.id === planDay.id)
    if (dayIdx === -1) return
    const slotIdx = plan.days[dayIdx].slots.findIndex(s => s.id === slot.id)
    if (slotIdx === -1) return
    const targetSlot = plan.days[dayIdx].slots[slotIdx]
    const exToReplace = exercises[exIdx]
    if (!exToReplace) return
    let newSlot = { ...targetSlot }
    if (exToReplace.isWarmup) {
      const warmupIdx = exercises.slice(0, exIdx + 1).filter(ex => ex.isWarmup).length - 1
      const newWarmup = (targetSlot.warmup ?? []).map((ex, i) =>
        i === warmupIdx ? { ...ex, exercise: name } : ex
      )
      newSlot = { ...newSlot, warmup: newWarmup }
    } else {
      const workExIdx = exercises.slice(0, exIdx + 1).filter(ex => !ex.isWarmup).length - 1
      const newExercises = (targetSlot.exercises ?? []).map((ex, i) =>
        i === workExIdx ? { ...ex, exercise: name } : ex
      )
      newSlot = { ...newSlot, exercises: newExercises }
    }
    const newDays = plan.days.map((d, di) =>
      di !== dayIdx ? d : {
        ...d,
        slots: d.slots.map((s, si) =>
          si !== slotIdx ? s : newSlot
        ),
      }
    )
    usePlanStore.getState().updatePlan(planId, { days: newDays })
  }

  function replaceExercise(exIdx: number, name: string) {
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : { ...ex, exercise: name, previousSets: undefined }
    ))
    setExercisePicker(null)
  }

  /** Position among the exercises that came from the routine (not added this session). */
  function routineIndex(exIdx: number): number {
    return exercises.slice(0, exIdx).filter(ex => !ex.addedDuringWorkout).length
  }

  /** Routine position for an insert at display position `insertAt`. */
  function routineInsertIndex(insertAt: number): number {
    return displayOrder.slice(0, insertAt).filter(i => !exercises[i].addedDuringWorkout).length
  }

  function handlePickerSelect(name: string, insertAt: number, saveToTemplate: boolean) {
    if (!exercisePicker) return
    if (exercisePicker.mode === 'add') {
      if (saveToTemplate) {
        if (isMobility) onSaveToRoutine?.add(name, routineInsertIndex(insertAt))
        else saveExerciseToTemplate(name, insertAt)
      }
      addExercise(name, insertAt)
    } else {
      if (saveToTemplate) {
        if (isMobility) onSaveToRoutine?.replace(routineIndex(exercisePicker.exIdx), name)
        else replaceExerciseInTemplate(exercisePicker.exIdx, name)
      }
      replaceExercise(exercisePicker.exIdx, name)
    }
  }

  /** Set clock: elapsed time, or for mobility holds the time left. */
  function setClock(s: SetTrackState): string {
    const target = isMobility ? timedTargetSecs(s) : null
    return fmt(target != null ? Math.max(0, target - s.setElapsedSeconds) : s.setElapsedSeconds)
  }

  function setTimerDisplay(exIdx: number, setIdx: number): string {
    return setClock(exercises[exIdx].sets[setIdx])
  }

  function isActiveSet(exIdx: number, setIdx: number): boolean {
    return exercises[exIdx].sets.slice(0, setIdx).every(p => p.completed)
      && !exercises[exIdx].sets[setIdx].completed
  }

  const activeSetTrack = activeSetTimer ? exercises[activeSetTimer.exIdx]?.sets[activeSetTimer.setIdx] : undefined
  const activeSetValue = activeSetTrack ? setClock(activeSetTrack) : '—'

  function previousSetDisplay(ex: ExerciseTrackState, setIdx: number): string {
    const previous = matchingPreviousSet(ex.sets, setIdx, ex.previousSets)
    if (previous?.actualReps == null) return '-'
    if (previous.isTimed) return `${previous.actualReps}s`
    return previous.actualLoad ? `${previous.actualReps} x ${previous.actualLoad}lb` : `${previous.actualReps} reps`
  }

  // ── Focus mode ────────────────────────────────────────────────────────────
  // A single-set view driven by the same timer/logging handlers as the list.

  /**
   * The set focus mode should show next: the first incomplete set of the
   * manually-picked exercise (if one was chosen from the full list and still
   * has sets left), otherwise the first incomplete set anywhere in the workout.
   */
  function findCurrentSet(): { exIdx: number; setIdx: number } | null {
    const focusPos = manualFocusExIdx == null ? null : displayOrder.indexOf(manualFocusExIdx)
    const next = findNextSet(displayOrder.map(i => exercises[i]), focusPos != null && focusPos >= 0 ? focusPos : null)
    return next && { exIdx: displayOrder[next.exIdx], setIdx: next.setIdx }
  }

  // +15 / −15 in the focus-view corners bump rest time: the live target while
  // resting, otherwise the planned rest of the set you're about to perform.
  function focusAdjustRest(delta: number, cur: { exIdx: number; setIdx: number } | null) {
    if (bumpRestTarget(delta)) return
    if (!cur) return
    const s = exercises[cur.exIdx]?.sets[cur.setIdx]
    if (!s) return
    updateSet(cur.exIdx, cur.setIdx, { restSeconds: Math.max(15, (s.restSeconds ?? defaultRestSeconds) + delta) })
  }

  function targetLabel(s: SetTrackState): string {
    const reps = s.targetReps
    const load = s.resolvedLoadLbs != null && s.resolvedLoadLbs > 0 ? s.resolvedLoadLbs : parseNumericLoad(s.targetLoad)
    const repsPart = reps != null ? `${reps}${s.isTimed ? 's' : ''}` : (s.isTimed ? '—s' : '—')
    const loadPart = load != null ? ` × ${load} lb` : ''
    return `${repsPart}${loadPart}`
  }

  function handleDone() {
    const endTime = new Date().toISOString()
    const periods = pausePeriodsRef.current
    const last = periods[periods.length - 1]
    if (last && !last.end) last.end = endTime

    const activeRestOwner = restOwnerRef.current
    const activeRestElapsed = restElapsedRef.current
    const finalExercises = exercises.map((ex, exIdx) => ({
      ...ex,
      sets: ex.sets.map((s, setIdx) => ({
        ...s,
        actualRestSeconds: activeRestOwner?.exIdx === exIdx
          && activeRestOwner.setIdx === setIdx
          && activeRestElapsed != null
          ? activeRestElapsed
          : s.actualRestSeconds,
      })),
    }))

    const loggedByIdx = finalExercises.map(toLogged)
    // Log in the order the user arranged (and likely performed) the exercises.
    const result = displayOrder.map(i => loggedByIdx[i])

    onComplete(result, {
      startTime: workoutStartRef.current,
      endTime,
      pausePeriods: pausePeriodsRef.current.filter(p => p.end) as { start: string; end: string }[],
      totalElapsedSeconds: workoutElapsed,
    })
    window.localStorage.removeItem(draftStorageKey)
  }

  if (minimized) {
    return (
      <div className="fixed bottom-[72px] inset-x-0 z-50 px-4 pb-2">
        <button
          onClick={onResume}
          className="w-full flex items-center gap-3 px-4 py-3 bg-slate-800 border border-slate-600 rounded-2xl shadow-2xl active:scale-[0.98] transition-transform"
        >
          <div className="w-2 h-2 rounded-full bg-sky-400 animate-pulse flex-shrink-0" />
          <div className="flex-1 min-w-0 text-left">
            <p className="text-sm font-semibold text-white truncate">{slot.name}</p>
            <p className="text-xs text-slate-400">Workout in progress — tap to resume</p>
          </div>
          <span className="font-mono text-sky-300 text-sm flex-shrink-0">{fmt(workoutElapsed)}</span>
          <ChevronUp size={16} className="text-slate-400 flex-shrink-0" />
        </button>
      </div>
    )
  }

  const switchCueBanner = showSwitchCue && (
    <div className="fixed inset-x-0 top-1/3 z-[65] flex justify-center pointer-events-none" role="status">
      <div className="flex items-center gap-2 px-5 py-3 rounded-2xl bg-violet-500/90 text-white text-lg font-bold shadow-2xl">
        <ArrowLeftRight size={20} />
        Switch sides
      </div>
    </div>
  )

  if (focusMode && exercises.length > 0) {
    const cur = findCurrentSet()
    const curEx = cur ? exercises[cur.exIdx] : null
    const curSet = cur ? curEx!.sets[cur.setIdx] : null

    const isCountingDown = cur != null && setTimerCountdown?.exIdx === cur.exIdx && setTimerCountdown?.setIdx === cur.setIdx
    const setRunning = cur != null && activeSetTimer?.exIdx === cur.exIdx && activeSetTimer?.setIdx === cur.setIdx
    const performing = isCountingDown || setRunning
    const resting = !performing && restElapsed != null

    const curWorkNumber = cur && curSet && !curSet.isWarmup
      ? curEx!.sets.slice(0, cur.setIdx + 1).filter(s => !s.isWarmup).length
      : null
    const totalWork = curEx ? curEx.sets.filter(s => !s.isWarmup).length : 0
    const repStep = curSet?.isTimed ? 5 : 1
    const unitLabel = curSet?.isTimed ? 'Secs' : 'Reps'

    const buttonLabel = !cur
      ? 'Log Workout'
      : performing ? 'Log Set'
      : resting ? 'Start Next Set'
      : 'Start Set'

    const onButton = () => {
      if (!cur) { handleDone(); return }
      if (performing) handleSetComplete(cur.exIdx, cur.setIdx)
      else handleSetTimerToggle(cur.exIdx, cur.setIdx)
    }

    const restOver = restTarget != null && restElapsed != null && restElapsed >= restTarget

    // "Do later": push the current exercise (with its superset partners) to the
    // end of the order, e.g. when its equipment is taken. Only offered between
    // sets and when something else is still left to do.
    const curGroup = curEx?.supersetGroupId
    const canDoLater = cur != null && !performing && exercises.some((ex, i) =>
      i !== cur.exIdx && !(curGroup && ex.supersetGroupId === curGroup) && ex.sets.some(st => !st.completed))
    const doLater = () => {
      if (!cur) return
      setOrder(prev => pushExerciseToEnd(normalizeExerciseOrder(prev, exercises.length), exercises, cur.exIdx))
      setManualFocusExIdx(null)
    }

    return (
      <div className="fixed inset-0 z-50 bg-slate-900 flex flex-col">
        {switchCueBanner}
        {/* Header */}
        <div
          className="flex-shrink-0 flex items-center gap-3 px-4 pb-3 ls:pb-2 border-b border-slate-800"
          style={{
            paddingTop: 'max(env(safe-area-inset-top), 12px)',
            paddingLeft: 'max(env(safe-area-inset-left), 16px)',
            paddingRight: 'max(env(safe-area-inset-right), 16px)',
          }}
        >
          <button
            onClick={onMinimize}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            title="Minimize workout"
          >
            <X size={18} />
          </button>
          <div className="flex-1 min-w-0">
            <h1 className="text-sm font-bold text-white truncate">{planDay.label}</h1>
            <p className="text-xs text-slate-500 truncate">{slot.name}</p>
          </div>
          {onSoundEnabledChange && (
            <button
              onClick={() => onSoundEnabledChange(!soundEnabled)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-sky-300 hover:bg-slate-800 transition-colors"
              title={soundEnabled ? 'Mute cues' : 'Unmute cues'}
              aria-label={soundEnabled ? 'Mute timer cues' : 'Unmute timer cues'}
            >
              {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>
          )}
          <button
            onClick={() => setFocusMode(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-sky-300 hover:bg-slate-800 transition-colors"
            title="Exit focus mode"
          >
            <List size={16} />
          </button>
          <button
            onClick={() => toggleWorkout()}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
              workoutRunning
                ? 'border-sky-500/50 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                : 'border-orange-500/50 bg-orange-500/10 text-orange-300 hover:bg-orange-500/20'
            }`}
          >
            {workoutRunning ? <Pause size={12} /> : <Play size={12} />}
            <span className="font-mono">{fmt(workoutElapsed)}</span>
          </button>
        </div>

        {!cur || !curSet || !curEx ? (
          /* All sets logged */
          <div className="flex-1 flex flex-col items-center justify-center px-6 gap-6">
            <div className="text-center space-y-1">
              <Check size={40} className="text-emerald-400 mx-auto" />
              <p className="text-lg font-semibold text-white">All sets logged</p>
              <p className="text-sm text-slate-500">Nice work — log the workout to finish.</p>
            </div>
            <button
              onClick={handleDone}
              className="w-full max-w-sm py-4 bg-sky-500 hover:bg-sky-600 text-white rounded-2xl font-semibold text-base transition-colors active:scale-[0.98]"
            >
              Log Workout
            </button>
          </div>
        ) : (
          // Portrait: stacked. Landscape phone (ls): exercise name across the top,
          // timer/action button on the left, set data on the right.
          <div
            className="flex-1 flex flex-col px-5 pt-4 pb-[max(calc(env(safe-area-inset-bottom)+8px),24px)] overflow-y-auto ls:grid ls:grid-cols-[auto_minmax(0,1fr)] ls:grid-rows-[auto_minmax(0,1fr)] ls:gap-x-6 ls:gap-y-2 ls:pt-2 ls:pb-[max(env(safe-area-inset-bottom),12px)]"
            style={{
              paddingLeft: 'max(env(safe-area-inset-left), 20px)',
              paddingRight: 'max(env(safe-area-inset-right), 20px)',
            }}
          >
            {/* Exercise + set position */}
            <div className="text-center ls:col-span-2">
              <p className="text-xl ls:text-lg font-bold text-white leading-tight">{curEx.exercise}</p>
              <p className="text-xs text-slate-500 mt-1 uppercase tracking-wider font-medium">
                {curSet.isWarmup
                  ? 'Warmup set'
                  : `Set ${curWorkNumber} of ${totalWork}`}
              </p>
              {canDoLater && (
                <button
                  onClick={doLater}
                  className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-slate-700 bg-slate-800/60 text-xs font-medium text-slate-300 active:bg-slate-700 transition-colors"
                  title="Equipment busy? Move this exercise to the end"
                >
                  <SkipForward size={12} />
                  Do later
                </button>
              )}
            </div>

            {/* Set data: last / target + entry */}
            <div className="ls:col-start-2 ls:row-start-2 ls:flex ls:flex-col ls:justify-center ls:min-h-0">
            {/* Last / Target */}
            <div className={`grid ${isMobility ? 'grid-cols-1' : 'grid-cols-2'} gap-3 mt-5 ls:mt-0`}>
              {!isMobility && (
              <div className="rounded-xl border border-slate-700/60 bg-slate-800/40 px-3 py-2.5 text-center">
                <p className="text-[10px] text-slate-500 uppercase tracking-wider font-semibold">Last</p>
                <p className="text-sm text-slate-200 font-medium mt-1">{previousSetDisplay(curEx, cur.setIdx)}</p>
              </div>
              )}
              <div className="rounded-xl border border-slate-700/60 bg-slate-800/40 px-3 py-2.5 text-center">
                <p className="text-[10px] text-slate-500 uppercase tracking-wider font-semibold">Target</p>
                <p className="text-sm text-sky-200 font-medium mt-1">{targetLabel(curSet)}</p>
                {!isMobility && plateNoteFor(curSet) && (
                  <p className="text-xs text-orange-300/80 mt-0.5">{plateNoteFor(curSet)}</p>
                )}
              </div>
            </div>

            {/* Data entry for current set */}
            <div className={`grid ${isMobility ? 'grid-cols-1' : 'grid-cols-2'} gap-3 mt-3`}>
              <div className="rounded-xl border border-slate-700 bg-slate-800/60 px-3 py-3 ls:px-2 ls:py-2">
                <p className="text-[10px] text-slate-500 uppercase tracking-wider font-semibold text-center mb-2">{unitLabel}</p>
                <div className="flex items-center gap-2 ls:gap-1">
                  <button
                    onClick={() => updateSet(cur.exIdx, cur.setIdx, { actualReps: Math.max(0, (curSet.actualReps ?? 0) - repStep) })}
                    className="w-9 h-9 ls:w-8 ls:h-8 flex-shrink-0 rounded-lg bg-slate-700 text-slate-200 text-lg font-semibold active:bg-slate-600"
                  >−</button>
                  <NumberTextField
                    inputMode="numeric"
                    value={curSet.actualReps}
                    onChange={v => updateSet(cur.exIdx, cur.setIdx, { actualReps: v })}
                    placeholder={String(curSet.targetReps ?? (curSet.isTimed ? 'secs' : 'reps'))}
                    className="flex-1 min-w-0 bg-transparent text-2xl ls:text-xl font-bold text-white text-center focus:outline-none"
                  />
                  <button
                    onClick={() => updateSet(cur.exIdx, cur.setIdx, { actualReps: (curSet.actualReps ?? 0) + repStep })}
                    className="w-9 h-9 ls:w-8 ls:h-8 flex-shrink-0 rounded-lg bg-slate-700 text-slate-200 text-lg font-semibold active:bg-slate-600"
                  >+</button>
                </div>
              </div>
              {!isMobility && (
              <div className="rounded-xl border border-slate-700 bg-slate-800/60 px-3 py-3 ls:px-2 ls:py-2">
                <p className="text-[10px] text-slate-500 uppercase tracking-wider font-semibold text-center mb-2">Lbs</p>
                <div className="flex items-center gap-2 ls:gap-1">
                  <button
                    onClick={() => updateSet(cur.exIdx, cur.setIdx, { actualLoad: steppedLoad(curEx!.exercise, curSet.actualLoad, -1) })}
                    className="w-9 h-9 ls:w-8 ls:h-8 flex-shrink-0 rounded-lg bg-slate-700 text-slate-200 text-lg font-semibold active:bg-slate-600"
                  >−</button>
                  <NumberTextField
                    inputMode="decimal"
                    value={curSet.actualLoad}
                    onChange={v => updateSet(cur.exIdx, cur.setIdx, { actualLoad: v })}
                    placeholder={
                      curSet.resolvedLoadLbs != null && curSet.resolvedLoadLbs > 0
                        ? String(curSet.resolvedLoadLbs)
                        : (curSet.targetLoad ?? 'lbs')
                    }
                    className="flex-1 min-w-0 bg-transparent text-2xl ls:text-xl font-bold text-white text-center focus:outline-none"
                  />
                  <button
                    onClick={() => updateSet(cur.exIdx, cur.setIdx, { actualLoad: steppedLoad(curEx!.exercise, curSet.actualLoad, 1) })}
                    className="w-9 h-9 ls:w-8 ls:h-8 flex-shrink-0 rounded-lg bg-slate-700 text-slate-200 text-lg font-semibold active:bg-slate-600"
                  >+</button>
                </div>
              </div>
              )}
            </div>
            {!isMobility && (() => {
              const line = plateLineFor(curSet, equipmentKindFor(curEx.exercise), equipmentProfile)
              return line && (
                <p className="mt-2 text-center text-xs text-slate-400 font-medium tabular-nums">{line}</p>
              )
            })()}

            </div>

            {/* Timer: big action button + rest adjusters. In landscape the rest
                adjusters stack beside the button so it can use the full column height. */}
            <div className="flex-1 min-h-0 flex flex-col ls:col-start-1 ls:row-start-2 ls:flex-row ls:items-center ls:justify-center ls:gap-3">
            {/* Big center action button. In portrait it sizes to the space left
                after the set data (plate math etc.) so the rest adjusters stay on screen. */}
            <div className="flex-1 min-h-[180px] flex flex-col items-center justify-center py-4 ls:flex-none ls:min-h-0 ls:py-0">
              <div className="flex-1 min-h-0 w-full flex items-center justify-center [container-type:size] ls:flex-none ls:w-auto ls:[container-type:normal]">
              <button
                onClick={onButton}
                disabled={!workoutRunning}
                className={`w-[min(300px,100cqw,100cqh)] aspect-square flex-shrink-0 ls:w-[min(calc(100dvh-180px),240px)] rounded-full flex flex-col items-center justify-center gap-2 font-bold shadow-xl transition-transform active:scale-[0.97] disabled:opacity-40 ${
                  performing
                    ? 'bg-emerald-500 hover:bg-emerald-600 text-white'
                    : 'bg-sky-500 hover:bg-sky-600 text-white'
                }`}
              >
                <span className="text-2xl ls:text-xl">{buttonLabel}</span>
                {isCountingDown ? (
                  <span className="text-4xl font-mono font-bold text-sky-100">{setTimerCountdown!.remaining}</span>
                ) : setRunning ? (
                  <span className="text-4xl font-mono font-bold text-amber-200">{setClock(curSet)}</span>
                ) : resting ? (
                  <span className={`text-4xl font-mono font-bold ${restOver ? 'text-red-200' : 'text-emerald-100'}`}>{fmt(restElapsed!)}</span>
                ) : null}
              </button>
              </div>

              {resting && (
                <p className="mt-3 ls:mt-2 text-xs text-slate-500">Target {restTarget != null ? fmt(restTarget) : '—'}</p>
              )}
              {!workoutRunning && (
                <p className="mt-3 ls:mt-2 text-xs text-orange-300 text-center">Workout paused — tap the timer to resume</p>
              )}
            </div>

            {/* Corner rest adjusters */}
            <div className="flex items-center justify-between ls:flex-col-reverse ls:gap-3">
              <button
                onClick={() => focusAdjustRest(-15, cur)}
                className="flex flex-col items-center px-5 py-2.5 rounded-xl border border-slate-700 bg-slate-800/60 text-slate-200 active:bg-slate-700 transition-colors"
              >
                <span className="text-lg font-bold leading-none">−15</span>
                <span className="text-[9px] text-slate-500 uppercase tracking-wider mt-0.5">Rest</span>
              </button>
              <button
                onClick={() => focusAdjustRest(15, cur)}
                className="flex flex-col items-center px-5 py-2.5 rounded-xl border border-slate-700 bg-slate-800/60 text-slate-200 active:bg-slate-700 transition-colors"
              >
                <span className="text-lg font-bold leading-none">+15</span>
                <span className="text-[9px] text-slate-500 uppercase tracking-wider mt-0.5">Rest</span>
              </button>
            </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  // Portrait: header, timers, exercise list, Done stacked. Landscape phone (ls):
  // timers + Done pinned in a left column, exercise list scrolls on the right.
  return (
    <>
    <div
      className="fixed inset-0 z-50 bg-slate-900 flex flex-col ls:grid ls:grid-cols-[300px_minmax(0,1fr)] ls:grid-rows-[auto_auto_minmax(0,1fr)]"
      style={{ paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' }}
    >
      <div className="flex-shrink-0 flex items-center gap-3 px-4 pb-3 ls:pb-2 border-b border-slate-800 ls:col-span-2" style={{ paddingTop: 'max(env(safe-area-inset-top), 12px)' }}>
        <button
          onClick={onMinimize}
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          title="Minimize workout"
        >
          <X size={18} />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-sm font-bold text-white truncate">{planDay.label}</h1>
          <p className="text-xs text-slate-500 truncate">{slot.name}</p>
        </div>
        {onSoundEnabledChange && (
          <button
            onClick={() => onSoundEnabledChange(!soundEnabled)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-sky-300 hover:bg-slate-800 transition-colors"
            title={soundEnabled ? 'Mute cues' : 'Unmute cues'}
            aria-label={soundEnabled ? 'Mute timer cues' : 'Unmute timer cues'}
          >
            {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
        )}
        {exercises.length > 0 && (
          <button
            onClick={() => setFocusMode(true)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-sky-300 hover:bg-slate-800 transition-colors"
            title="Focus mode"
          >
            <Maximize2 size={16} />
          </button>
        )}
        <button
          onClick={() => setShowCancelConfirm(true)}
          className="p-1.5 rounded-lg text-slate-500 hover:text-red-400 hover:bg-red-500/10 transition-colors"
          title="Cancel workout"
        >
          <Trash2 size={16} />
        </button>
        <button
          onClick={() => toggleWorkout()}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
            workoutRunning
              ? 'border-sky-500/50 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
              : 'border-orange-500/50 bg-orange-500/10 text-orange-300 hover:bg-orange-500/20'
          }`}
        >
          {workoutRunning ? <Pause size={12} /> : <Play size={12} />}
          <span className="font-mono">{fmt(workoutElapsed)}</span>
        </button>
      </div>

      <div
        className="flex-shrink-0 mx-4 mt-3 border border-slate-700 rounded-xl bg-slate-800/60 cursor-pointer select-none ls:col-start-1 ls:row-start-2 ls:mr-0"
        onClick={() => setTimersExpanded(v => !v)}
      >
        <div className="grid grid-cols-3 divide-x divide-slate-700/60 py-2.5">
          {/* Active Set — display-only counter, equal width with Workout and Rest */}
          <div className="flex flex-col items-center gap-1.5 px-2">
            <p className="text-[9px] text-slate-500 uppercase tracking-wider font-semibold">Active Set</p>
            <p className="text-lg font-mono font-bold leading-none text-amber-200">{activeSetValue}</p>
            {/* spacer matches the h-6 button row in TimerCol so all three columns are equal height */}
            <div className="h-6" />
            {timersExpanded && <div className="h-[22px]" />}
          </div>
          <TimerCol
            label="Workout"
            value={fmt(workoutElapsed)}
            running={workoutRunning}
            colorClass="text-sky-300"
            expanded={timersExpanded}
            onToggle={e => { e.stopPropagation(); toggleWorkout(e) }}
            onReset={e => { e.stopPropagation(); setWorkoutElapsed(0) }}
            onAdjust={(d, e) => adjust('workout', d, e)}
          />
          <TimerCol
            label="Rest"
            value={restElapsed != null ? fmt(restElapsed) : '—'}
            targetValue={restTarget != null ? fmt(restTarget) : undefined}
            running={restRunning}
            disabled={restElapsed == null}
            colorClass={restElapsed != null
              ? (restTarget != null && restElapsed >= restTarget ? 'text-red-400' : 'text-emerald-300')
              : 'text-slate-600'}
            expanded={timersExpanded}
            onToggle={toggleRest}
            onReset={resetRest}
            onAdjust={(d, e) => adjust('rest', d, e)}
          />
        </div>
        <div className="pb-1 flex justify-center text-slate-600">
          {timersExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pt-3 pb-28 space-y-3 ls:col-start-2 ls:row-start-2 ls:row-span-2 ls:min-h-0 ls:pb-6">
        {exercises.length === 0 ? (
          <div className="text-center py-10 space-y-1">
            <p className="text-sm text-slate-400">Timer is running.</p>
            <p className="text-xs text-slate-600">No tracked exercises for this workout type.</p>
            <p className="text-xs text-slate-600 mt-2">Tap "Done — Log Workout" when finished.</p>
          </div>
        ) : reordering ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <p className="text-xs text-slate-400">Drag or use the arrows to change the order.</p>
              <button
                onClick={() => setReordering(false)}
                className="px-3 py-1 rounded-lg bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold transition-colors"
              >
                Done
              </button>
            </div>
            {displayOrder.map((exIdx, pos) => {
              const ex = exercises[exIdx]
              const ssInfo = ex.supersetGroupId ? supersetGroups.get(ex.supersetGroupId) : undefined
              const ssColors = ssInfo ? getColorClasses(ssInfo.color) : null
              const doneSets = ex.sets.filter(s => s.completed).length
              return (
                <div
                  key={exIdx}
                  data-reorder-index={pos}
                  className={`relative flex items-center gap-2 rounded-xl border bg-slate-800/60 px-2 py-2 transition-all ${
                    dragOrderIdx === pos ? 'border-sky-500/50 opacity-60 scale-[0.99]' : ssColors ? ssColors.border : 'border-slate-700'
                  }`}
                >
                  {dragOrderIdx !== null && dropOrderIdx === pos && dropOrderIdx !== dragOrderIdx && (
                    <div aria-hidden="true" className={`pointer-events-none absolute left-2 right-2 z-10 h-1 rounded-full bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.8)] ${dropOrderIdx < dragOrderIdx ? '-top-[4px]' : '-bottom-[4px]'}`} />
                  )}
                  <button
                    type="button"
                    aria-label={`Drag to reorder ${ex.exercise}`}
                    className="flex min-h-9 min-w-8 touch-none select-none items-center justify-center rounded-md focus:outline-none focus:ring-2 focus:ring-sky-500/70"
                    onPointerDown={event => startOrderDrag(pos, event)}
                    onPointerMove={moveOrderDrag}
                    onPointerUp={endOrderDrag}
                    onPointerCancel={endOrderDrag}
                  >
                    <GripVertical size={16} className="cursor-grab text-slate-500 active:cursor-grabbing" />
                  </button>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-white truncate">{ex.exercise}</p>
                    <p className="text-[10px] text-slate-500 truncate">
                      {doneSets}/{ex.sets.length} sets done
                      {ssInfo && <span className={ssColors!.text}> · Superset {ssInfo.label}</span>}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => moveExerciseInOrder(pos, pos - 1)}
                    disabled={pos === 0}
                    aria-label={`Move ${ex.exercise} up`}
                    className="p-1.5 rounded text-slate-400 hover:text-white hover:bg-slate-700 disabled:opacity-30 disabled:hover:bg-transparent"
                  >
                    <ChevronUp size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveExerciseInOrder(pos, pos + 1)}
                    disabled={pos === displayOrder.length - 1}
                    aria-label={`Move ${ex.exercise} down`}
                    className="p-1.5 rounded text-slate-400 hover:text-white hover:bg-slate-700 disabled:opacity-30 disabled:hover:bg-transparent"
                  >
                    <ChevronDown size={16} />
                  </button>
                </div>
              )
            })}
          </div>
        ) : (
          displayOrder.map(exIdx => {
            const ex = exercises[exIdx]
            const ssInfo = ex.supersetGroupId ? supersetGroups.get(ex.supersetGroupId) : undefined
            const ssColors = ssInfo ? getColorClasses(ssInfo.color) : null
            const isTimedExercise = ex.sets.some(s => s.isTimed)
            const misaligned = misalignments.find(m => m.members[0] === exIdx)
            return (
            <div key={ex.exercise + exIdx} className={`bg-slate-800/60 rounded-xl p-3 space-y-2 border ${ssColors ? ssColors.border : 'border-transparent'}`}>
              {ssInfo && (
                <div className={`flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider ${ssColors!.text}`}>
                  <Link2 size={10} />
                  <span>Superset {ssInfo.label}</span>
                </div>
              )}
              {misaligned && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 space-y-1.5">
                  <div className="flex items-start gap-1.5">
                    <AlertTriangle size={12} className="text-amber-400 mt-0.5 flex-shrink-0" />
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-xs font-semibold text-amber-300">Superset sets don't line up</p>
                      {misaligned.summary.map(line => (
                        <p key={line} className="text-[11px] text-amber-200/70">{line}</p>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {misaligned.options.map(opt => (
                      <button
                        key={`${opt.part}-${opt.target}`}
                        onClick={() => applyConform(misaligned.groupId, opt)}
                        className="px-2 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-[11px] font-medium text-amber-200 transition-colors"
                      >
                        {opt.label}
                      </button>
                    ))}
                    <button
                      onClick={() => setKeptMisalignments(prev => new Set(prev).add(misaligned.key))}
                      className="px-2 py-1 rounded-md bg-slate-700 hover:bg-slate-600 text-[11px] font-medium text-slate-300 transition-colors"
                    >
                      Keep as is
                    </button>
                  </div>
                </div>
              )}
              <div className="flex items-center justify-between min-w-0">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-white leading-tight truncate">{ex.exercise}</p>
                  {ex.ladderStatus && <p className="text-[10px] text-sky-400 mt-0.5 truncate">{ex.ladderStatus}</p>}
                </div>
                <div className="flex items-center gap-1 flex-shrink-0 ml-2">
                  {!isMobility && (
                  <button
                    onClick={() => setSupersetPicker(supersetPicker === exIdx ? null : exIdx)}
                    className={`p-1 rounded transition-colors ${ssInfo ? ssColors!.text + ' hover:bg-slate-700' : 'text-slate-600 hover:text-slate-300 hover:bg-slate-700'}`}
                    title="Superset group"
                  >
                    <Link2 size={13} />
                  </button>
                  )}
                  <button
                    onClick={() => setExercisePicker({ mode: 'replace', exIdx })}
                    className="p-1 rounded text-slate-600 hover:text-slate-300 hover:bg-slate-700 transition-colors"
                    title="Replace exercise"
                  >
                    <ArrowLeftRight size={13} />
                  </button>
                  <button
                    onClick={() => { setManualFocusExIdx(exIdx); setFocusMode(true) }}
                    className={`p-1 rounded transition-colors ${manualFocusExIdx === exIdx ? 'text-sky-400' : 'text-slate-600 hover:text-slate-300 hover:bg-slate-700'}`}
                    title="Start focus mode on this exercise"
                  >
                    <Target size={13} />
                  </button>
                </div>
              </div>
              {supersetPicker === exIdx && (
                <div className="rounded-lg border border-slate-700 bg-slate-800 p-2 space-y-1">
                  <p className="text-[10px] text-slate-500 uppercase tracking-wider font-semibold px-1 mb-1.5">Superset group</p>
                  {ex.supersetGroupId && (
                    <button
                      onClick={() => assignSuperset(exIdx, null)}
                      className="w-full text-left px-2 py-1.5 rounded text-xs text-red-400 hover:bg-red-500/10 transition-colors"
                    >
                      Remove from group
                    </button>
                  )}
                  {Array.from(supersetGroups.entries())
                    .filter(([id]) => id !== ex.supersetGroupId)
                    .sort(([, a], [, b]) => supersetLetterIndex(a.label) - supersetLetterIndex(b.label))
                    .map(([id, info]) => {
                      const c = getColorClasses(info.color)
                      return (
                        <button
                          key={id}
                          onClick={() => assignSuperset(exIdx, id)}
                          className={`w-full text-left px-2 py-1.5 rounded text-xs ${c.badge} hover:opacity-80 transition-opacity`}
                        >
                          Add to Superset {info.label}
                        </button>
                      )
                    })
                  }
                  <button
                    onClick={() => createAndAssignSuperset(exIdx)}
                    className="w-full text-left px-2 py-1.5 rounded text-xs text-slate-300 hover:bg-slate-700 transition-colors border border-dashed border-slate-600"
                  >
                    + New superset group
                  </button>
                </div>
              )}

              <div className="grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1 text-[9px] text-slate-600 uppercase tracking-wide px-0.5">
                <span className="col-span-1 text-center">#</span>
                {!isMobility && <span className="col-span-3 text-center">Prev</span>}
                <span className={`${isMobility ? 'col-span-6' : 'col-span-3'} text-center`}>{isTimedExercise ? 'Secs' : 'Reps'}</span>
                {!isMobility && <span className="col-span-3 text-center">Lbs</span>}
                <span className={`${isMobility ? 'col-span-4' : 'col-span-2'} text-center`}>{isMobility && isTimedExercise ? 'Left' : 'Time'}</span>
                <span className={`${isMobility ? 'col-span-2' : 'col-span-1'} text-center`}>✓</span>
              </div>

              {ex.sets.map((s, setIdx) => {
                const active = isActiveSet(exIdx, setIdx)
                const timerRunning = activeSetTimer?.exIdx === exIdx && activeSetTimer?.setIdx === setIdx
                const isCountingDown = setTimerCountdown?.exIdx === exIdx && setTimerCountdown?.setIdx === setIdx
                const swipeKey = `${exIdx}-${setIdx}`
                // Number working sets relative to other working sets only (exclude warmups from count)
                const workingSetNumber = s.isWarmup ? null
                  : ex.sets.slice(0, setIdx + 1).filter(ps => !ps.isWarmup).length
                return (
                  <div key={setIdx} className="relative overflow-hidden rounded" style={{ touchAction: 'pan-y' }}>
                    {/* Trash button revealed only when swiped */}
                    {revealedSets.has(swipeKey) && (
                      <div className="absolute inset-y-0 right-0 flex items-center justify-center w-14 bg-red-500/20">
                        <button
                          onClick={() => deleteSet(exIdx, setIdx)}
                          className="flex items-center justify-center w-10 h-7 rounded bg-red-500/80 text-white hover:bg-red-500 transition-colors"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    )}
                    {/* Swipeable row */}
                    <div
                      ref={el => { if (el) swipeRowRefs.current.set(swipeKey, el); else swipeRowRefs.current.delete(swipeKey) }}
                      className={`grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1 items-center transition-opacity bg-slate-800/60 ${s.completed ? 'opacity-60' : ''}`}
                      onPointerDown={e => handleSwipeStart(e, swipeKey, exIdx, setIdx)}
                      onPointerMove={e => handleSwipeMove(e, swipeKey)}
                      onPointerUp={e => handleSwipeEnd(e, swipeKey)}
                      onPointerCancel={() => handleSwipeCancel(swipeKey)}
                    >
                    <span className="col-span-1 text-center text-slate-400 text-xs font-medium">
                      {ex.isWarmup || s.isWarmup ? (
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-orange-500/20 text-orange-300 font-bold">W</span>
                      ) : (
                        workingSetNumber
                      )}
                    </span>
                    {!isMobility && (
                    <span className="col-span-3 text-center text-slate-500 text-[10px]">
                      {previousSetDisplay(ex, setIdx)}
                    </span>
                    )}
                    <NumberTextField
                      inputMode="numeric"
                      value={s.actualReps}
                      onChange={v => updateSet(exIdx, setIdx, { actualReps: v })}
                      onFocusField={() => handleFieldFocus(exIdx, setIdx, 'reps')}
                      onBlurField={handleFieldBlur}
                      placeholder={String(s.targetReps ?? (s.isTimed ? 'secs' : 'reps'))}
                      className={`${isMobility ? 'col-span-6' : 'col-span-3'} bg-slate-700 border border-slate-600 rounded px-1.5 py-1 text-xs text-slate-100 text-center`}
                    />
                    {!isMobility && (
                    <NumberTextField
                      inputMode="decimal"
                      value={s.actualLoad}
                      onChange={v => updateSet(exIdx, setIdx, { actualLoad: v })}
                      onFocusField={() => handleFieldFocus(exIdx, setIdx, 'weight')}
                      onBlurField={handleFieldBlur}
                      placeholder={
                        s.resolvedLoadLbs != null && s.resolvedLoadLbs > 0
                          ? String(s.resolvedLoadLbs)
                          : (s.targetLoad ?? 'lbs')
                      }
                      className="col-span-3 bg-slate-700 border border-slate-600 rounded px-1.5 py-1 text-xs text-slate-100 text-center"
                    />
                    )}
                    <button
                      onClick={() => handleSetTimerToggle(exIdx, setIdx)}
                      disabled={!active || s.completed || !workoutRunning}
                      className={`${isMobility ? 'col-span-4' : 'col-span-2'} h-7 flex items-center justify-center gap-1 rounded border font-mono text-[10px] transition-colors ${
                        isCountingDown
                          ? 'bg-sky-500/20 border-sky-500/50 text-sky-200'
                          : timerRunning
                            ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                            : 'bg-slate-700 border-slate-600 text-slate-300'
                      } disabled:opacity-40 disabled:cursor-not-allowed`}
                    >
                      {isCountingDown
                        ? <span className="font-bold">{setTimerCountdown!.remaining}</span>
                        : <>{timerRunning ? <Pause size={10} /> : <Play size={10} />}<span>{setTimerDisplay(exIdx, setIdx)}</span></>
                      }
                    </button>
                    <button
                      onClick={() => handleSetComplete(exIdx, setIdx)}
                      className={`${isMobility ? 'col-span-2' : 'col-span-1'} h-7 flex items-center justify-center rounded border transition-colors ${
                        s.completed
                          ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                          : 'bg-slate-700 border-slate-600 text-slate-400 hover:text-white'
                      }`}
                    >
                      <Check size={11} />
                    </button>
                    </div>
                    {!s.completed && !isMobility && (() => {
                      const line = plateLineFor(s, equipmentKindFor(ex.exercise), equipmentProfile)
                      const note = plateNoteFor(s)
                      return (line || note) && (
                        <p className="pl-[7.7%] pt-0.5 text-[10px] text-slate-400 tabular-nums">
                          {line}
                          {line && note && ' · '}
                          {note && <span className="text-orange-300/80">{note}</span>}
                        </p>
                      )
                    })()}
                  </div>
                )
              })}

              {/* Progression preview banner */}
              {(() => {
                const preview = ex.progressionHeld ? 'Held — same as today' : getProgressionPreview(ex)
                if (!preview) return null
                return (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 space-y-1">
                    <p className="text-[10px] font-semibold text-emerald-400 uppercase tracking-wider">Next time</p>
                    <p className="text-xs text-emerald-300 font-mono">{preview}</p>
                    <button
                      onClick={() => setExercises(prev => prev.map((e, ei) => ei !== exIdx ? e : { ...e, progressionHeld: !e.progressionHeld }))}
                      className="mt-1 text-[10px] text-slate-400 underline underline-offset-2 hover:text-slate-200 transition-colors"
                    >
                      {ex.progressionHeld ? 'Undo hold' : 'Hold here'}
                    </button>
                  </div>
                )
              })()}

              <button
                onClick={() => addSet(exIdx)}
                className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-dashed border-slate-700 text-slate-600 text-xs hover:text-slate-300 hover:border-slate-500 transition-colors"
              >
                <Plus size={11} />
                Add set
              </button>
            </div>
            )
          })
        )}

        {!reordering && (
          <div className="flex gap-2">
            <button
              onClick={() => setExercisePicker({ mode: 'add' })}
              className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl border border-dashed border-slate-700 text-slate-500 text-sm hover:text-slate-200 hover:border-slate-500 transition-colors"
            >
              <Plus size={14} />
              Add exercise
            </button>
            {exercises.length > 1 && (
              <button
                onClick={() => { setSupersetPicker(null); setReordering(true) }}
                className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl border border-dashed border-slate-700 text-slate-500 text-sm hover:text-slate-200 hover:border-slate-500 transition-colors"
              >
                <ArrowUpDown size={14} />
                Reorder
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex-shrink-0 px-4 pt-3 pb-[max(calc(env(safe-area-inset-bottom)+8px),24px)] border-t border-slate-800 bg-slate-900 ls:col-start-1 ls:row-start-3 ls:self-end ls:border-t-0 ls:pr-0 ls:pb-[max(calc(env(safe-area-inset-bottom)+8px),16px)]">
        <button
          onClick={handleDone}
          className="w-full py-3.5 bg-sky-500 hover:bg-sky-600 text-white rounded-xl font-semibold text-sm transition-colors active:scale-[0.98]"
        >
          Done — Log Workout
        </button>
      </div>
    </div>

    {switchCueBanner}

    {focusedField && (
      <div
        className="fixed left-0 right-0 z-[55] flex gap-3 px-4 py-2 bg-slate-800/95 border-t border-slate-700 backdrop-blur-sm"
        style={{ bottom: keyboardBottom }}
      >
        {focusedField.type === 'weight' ? (
          <>
            <button
              onPointerDown={e => e.preventDefault()}
              onClick={() => adjustFocusedField(-5)}
              className="flex-1 py-2.5 bg-slate-700 border border-slate-600 rounded-xl text-slate-200 text-sm font-semibold active:bg-slate-500 transition-colors"
            >
              −{weightStepLabel(-1)} lbs
            </button>
            <button
              onPointerDown={e => e.preventDefault()}
              onClick={() => adjustFocusedField(5)}
              className="flex-1 py-2.5 bg-slate-700 border border-slate-600 rounded-xl text-slate-200 text-sm font-semibold active:bg-slate-500 transition-colors"
            >
              +{weightStepLabel(1)} lbs
            </button>
          </>
        ) : (
          <>
            <button
              onPointerDown={e => e.preventDefault()}
              onClick={() => adjustFocusedField(-1)}
              className="flex-1 py-2.5 bg-slate-700 border border-slate-600 rounded-xl text-slate-200 text-xl font-semibold active:bg-slate-500 transition-colors"
            >
              −
            </button>
            <button
              onPointerDown={e => e.preventDefault()}
              onClick={() => adjustFocusedField(1)}
              className="flex-1 py-2.5 bg-slate-700 border border-slate-600 rounded-xl text-slate-200 text-xl font-semibold active:bg-slate-500 transition-colors"
            >
              +
            </button>
          </>
        )}
      </div>
    )}

    {showCancelConfirm && (
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 px-6">
        <div className="bg-slate-800 border border-slate-700 rounded-2xl p-6 w-full max-w-sm space-y-4 shadow-2xl">
          <div className="flex items-start gap-3">
            <Trash2 size={18} className="text-red-400 flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-white font-semibold">Cancel workout?</p>
              <p className="text-sm text-slate-400 mt-1">Your in-progress session won't be saved.</p>
            </div>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => setShowCancelConfirm(false)}
              className="flex-1 py-3 rounded-xl bg-slate-700 hover:bg-slate-600 text-white font-semibold text-sm transition-colors"
            >
              Keep going
            </button>
            <button
              onClick={() => {
                window.localStorage.removeItem(draftStorageKey)
                onCancel()
              }}
              className="flex-1 py-3 rounded-xl bg-red-500 hover:bg-red-600 text-white font-semibold text-sm transition-colors"
            >
              Cancel workout
            </button>
          </div>
        </div>
      </div>
    )}

    {exercisePicker && (
      <ExercisePicker
        mode={exercisePicker.mode}
        exerciseNames={displayOrder.map(i => exercises[i].exercise)}
        canSaveToTemplate={
          (!isMobility || !!onSaveToRoutine) && (
            exercisePicker.mode !== 'replace' ||
            !exercises[exercisePicker.exIdx]?.addedDuringWorkout
          )
        }
        saveToTemplateLabel={isMobility ? 'Save to routine' : undefined}
        library={isMobility ? MOBILITY_PICKER_LIBRARY : undefined}
        onSelect={handlePickerSelect}
        onClose={() => setExercisePicker(null)}
      />
    )}
    </>
  )
}
