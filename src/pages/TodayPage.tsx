import { useState, useMemo, useRef } from 'react'
import { planDayForDate, programWeekForDate, weeklyChecklist, REST_DAY_INDEX } from '../engine/programWeeks'
import { withDeloadWeeks } from '../lib/weeklyProgression'
import { TodayWeeklyChecklist } from '../components/today/TodayWeeklyChecklist'
import { usePlanStore } from '../store/planStore'
import { useNavigate } from 'react-router-dom'
import { format, parseISO, differenceInCalendarDays } from 'date-fns'
import {
  Coffee,
  Shuffle,
  Pencil,
  RotateCcw,
  PlusCircle,
  Copy,
  Check,
} from 'lucide-react'
import { useActivePlan } from '../hooks/useActivePlan'
import { usePlanActions } from '../hooks/usePlanActions'
import { useExpiryDismiss } from '../hooks/useExpiryDismiss'
import { useStallNudgeDismiss } from '../hooks/useStallNudgeDismiss'
import { useStreakMilestoneDismiss } from '../hooks/useStreakMilestoneDismiss'
import { useToday } from '../hooks/useToday'
import { useHistoryStore } from '../store/historyStore'
import { useOutcomeStore, makeWorkoutInstanceId, makeExtraWorkoutInstanceId } from '../store/outcomeStore'
import { useProgramStore } from '../store/programStore'
import { WorkoutDayCard } from '../components/workout/WorkoutDayCard'
import { OutcomeModal } from '../components/workout/OutcomeModal'
import { ActiveWorkoutTracker } from '../components/workout/ActiveWorkoutTracker'
import type { WorkoutSessionMeta } from '../components/workout/ActiveWorkoutTracker'
import { CardioWorkoutTracker } from '../components/workout/CardioWorkoutTracker'
import { EmptyState } from '../components/shared/EmptyState'
import { completionStateToAction } from '../modules/workout-outcomes/types'
import { generateRunAdaptationNote, generateDifficultySpacingWarning } from '../modules/recommendation/explanation'
import { isRunType } from '../modules/workout-metadata/types'
import { isPlanExpired } from '../engine/rotationEngine'
import { computeHistoryStats, getUnloggedPastDates, countTotalUnloggedDays, computePlanProgress, countPlanDayCompletions, computePlanStreak, computeConsecutiveSkips, computeLoggedRate, computeRotationCycleProgress, computeWorkoutCompletionRate, computeAverageWorkoutsPerWeek, computeRotationPlanRemaining, buildPRFlagsMap } from '../lib/historyStats'
import type { WorkoutCompletionRate } from '../lib/historyStats'
import type { ResolvedDay, ExtraWorkoutEntry, WorkoutSlot } from '../types'
import type { WorkoutOutcome, LoggedExerciseActual, MobilityWorkoutActual } from '../modules/workout-outcomes/types'
import { extraToPlanDay, NO_PLAN_ID } from '../lib/planDayUtils'
import { useMobilityStore } from '../store/mobilityStore'
import {
  mobilityRoutineToSlot,
  trackedToMobilityActual,
  trackedToMobilityProgress,
  insertRoutineExercise,
  replaceRoutineExercise,
  mobilityCompletionToResumeOutcome,
  mobilityCompletionState,
} from '../lib/mobilityAdapter'
import { readDraftProgress } from '../components/workout/active/trackerHelpers'
import type { MobilityRoutineExercise } from '../lib/mobilityLibrary'
import { formatWorkoutForClipboard } from '../lib/shareWorkout'
import { findPreviousSessionForPlanDay, buildLastSessionSummary } from '../lib/sessionSummary'
import { useExerciseHistoryStore } from '../store/exerciseHistoryStore'
import { parseWorkoutInstanceId } from '../lib/workoutInstanceId'
import { outcomeSortKey } from '../lib/outcomeSortKey'
import { findPreviousSetsByExercise } from '../lib/previousSetsHelper'
import { TodayBanners } from '../components/today/TodayBanners'
import { TodayUpcomingList } from '../components/today/TodayUpcomingList'
import { TodayCompletedSection } from '../components/today/TodayCompletedSection'
import { TodayHabitSummary } from '../components/today/TodayHabitSummary'
import { TodayMobilitySection } from '../components/today/TodayMobilitySection'
import { TodayPendingCard } from '../components/today/TodayPendingCard'
import { TodayAdHocWorkout } from '../components/today/TodayAdHocWorkout'
import { TodayPlanProgressModal } from '../components/today/TodayPlanProgressModal'
import { TodayCatchupModal } from '../components/today/TodayCatchupModal'
import { TodayRotationModals } from '../components/today/TodayRotationModals'
import { TodayPRBanner } from '../components/today/TodayPRBanner'
import { TodayNextTargetsCard } from '../components/today/TodayNextTargetsCard'
import { useSettingsStore } from '../store/settingsStore'
import { buildNextTargets, type NextTarget } from '../modules/workout-outcomes/nextTargets'
import { TodayNextSegmentModal } from '../components/today/TodayNextSegmentModal'
import { TodayUpcomingLogModal } from '../components/today/TodayUpcomingLogModal'
import { SwipeToDelete } from '../components/shared/SwipeToDelete'
import { WORKOUT_META } from '../lib/constants'
import { estimateRunDurationMin } from '../lib/estimateRunDuration'
import { workoutSegments, nextSegment, remainingSegments, isSegmentLogged } from '../lib/workoutSegments'
import type { SegmentKind, WorkoutSegment } from '../lib/workoutSegments'

/** Find the most recent outcome with weights data for this plan (excluding today). */
function findPreviousWeightsOutcome(
  planId: string,
  currentDate: string,
  outcomes: Record<string, WorkoutOutcome>,
): WorkoutOutcome | null {
  const prefix = planId + '_'
  let best: WorkoutOutcome | null = null
  for (const outcome of Object.values(outcomes)) {
    if (!outcome.workoutInstanceId.startsWith(prefix)) continue
    const rest = outcome.workoutInstanceId.slice(prefix.length)
    if (rest.startsWith(currentDate)) continue
    if (!outcome.weightsActual?.exercises?.length) continue
    if (!best || outcomeSortKey(outcome) > outcomeSortKey(best)) best = outcome
  }
  return best
}


export function TodayPage() {
  const navigate = useNavigate()
  const { plan, todayResolved, upcoming, planEntries } = useActivePlan()
  const updatePlan = usePlanStore(s => s.updatePlan)
  const actions = usePlanActions(plan?.id ?? null)
  const logAction = useHistoryStore(s => s.logAction)
  const removeEntry = useHistoryStore(s => s.removeEntry)
  const updateEntryDate = useHistoryStore(s => s.updateEntryDate)
  const addExtraEntry = useHistoryStore(s => s.addExtraEntry)
  const updateExtraEntryDate = useHistoryStore(s => s.updateExtraEntryDate)
  const removeExtraEntry = useHistoryStore(s => s.removeExtraEntry)
  const markDaysAsOff = useHistoryStore(s => s.markDaysAsOff)
  const removeLastOverrideByType = useHistoryStore(s => s.removeLastOverrideByType)
  const allEntries = useHistoryStore(s => s.entries)
  const extraEntries = useHistoryStore(s => s.extraEntries)
  const allOverrides = useHistoryStore(s => s.overrides)
  const logOutcomeWithProgression = useOutcomeStore(s => s.logOutcomeWithProgression)
  const getOutcome = useOutcomeStore(s => s.getOutcome)
  const getProgressionState = useOutcomeStore(s => s.getProgressionState)
  const removeOutcome = useOutcomeStore(s => s.removeOutcome)
  const moveOutcome = useOutcomeStore(s => s.moveOutcome)
  const today = useToday()
  const { isDismissed: expiryBannerDismissed, dismiss: dismissExpiryBanner } = useExpiryDismiss(plan?.id ?? null)
  const { isDismissed: stallNudgeDismissed, dismiss: dismissStallNudge } = useStallNudgeDismiss(plan?.id ?? null)

  const allOutcomes = useOutcomeStore(s => s.outcomes)
  const programVarsMap = useProgramStore(s => s.vars)
  const planProgramVars = useMemo(
    () => (plan ? (programVarsMap[plan.id] ?? {}) : {}),
    [plan, programVarsMap],
  )
  const previousWeightsOutcome = useMemo(
    () => (plan ? findPreviousWeightsOutcome(plan.id, today, allOutcomes) : null),
    [plan, today, allOutcomes],
  )
  const previousSetsByExercise = useMemo(
    () => (plan ? findPreviousSetsByExercise(plan.id, today, allOutcomes) : {}),
    [plan, today, allOutcomes],
  )

  // Build all-time max load per exercise for post-workout PR banner detection.
  const exerciseRecords = useExerciseHistoryStore(s => s.records)
  const maxLoadByExercise = useMemo(() => {
    const map: Record<string, number> = {}
    for (const r of exerciseRecords) {
      for (const s of r.sets) {
        if (s.load !== null && s.completed) {
          map[r.exerciseName] = Math.max(map[r.exerciseName] ?? 0, s.load)
        }
      }
    }
    return map
  }, [exerciseRecords])

  // Pre-computed PR flags per workout instance — uses strict-greater-than against
  // prior sessions, so "Last session" hints show "· PB" only when the session
  // actually set an all-time record, not every time the load matches the max.
  const prFlagsMap = useMemo(() => buildPRFlagsMap(exerciseRecords), [exerciseRecords])

  // Memoize plan-scoped extras so internal useMemos only re-run when needed.
  const activePlanId = plan?.id ?? null
  const planExtras = useMemo(
    () => extraEntries.filter(e => e.planId === activePlanId),
    [extraEntries, activePlanId],
  )

  const [showOutcomeModal, setShowOutcomeModal] = useState(false)
  const [showAddWorkout, setShowAddWorkout] = useState(false)
  const [showAddFromPlan, setShowAddFromPlan] = useState(false)
  const [showOverride, setShowOverride] = useState(false)
  const [newPRs, setNewPRs] = useState<string[] | null>(null)
  const [nextTargets, setNextTargets] = useState<NextTarget[] | null>(null)
  const [workoutCopied, setWorkoutCopied] = useState(false)
  const [showJump, setShowJump] = useState(false)
  const [showCatchupConfirm, setShowCatchupConfirm] = useState(false)
  const [addFromPlanIdx, setAddFromPlanIdx] = useState<number | null>(null)
  const [loggingUpcoming, setLoggingUpcoming] = useState<{ rd: ResolvedDay; extraId?: string } | null>(null)
  const [showUpcomingOutcome, setShowUpcomingOutcome] = useState(false)
  const [upcomingLogError, setUpcomingLogError] = useState<string | null>(null)
  // After the primary double-day workout is confirmed, we open a second
  // OutcomeModal for the bonus. State carries the bonus's ResolvedDay plus the
  // ExtraWorkoutEntry id assigned when it was persisted.
  const [bonusOutcome, setBonusOutcome] = useState<{ rd: ResolvedDay; extraId: string } | null>(null)
  const [editingExtra, setEditingExtra] = useState<ExtraWorkoutEntry | null>(null)
  // Track IDs of double-day extras created in this session so the Undo handler
  // can remove them even when they were backdated to a different calendarDate.
  const sessionExtrasRef = useRef<Set<string>>(new Set())

  // True only when the OutcomeModal was opened via "Edit" on an existing outcome.
  // Prevents PR detection from firing again when the user re-saves the same workout.
  const isEditingOutcomeRef = useRef(false)

  // Active workout tracker state: hidden | open | minimized
  const [activeWorkoutState, setActiveWorkoutState] = useState<'hidden' | 'open' | 'minimized'>('hidden')
  // Exercises tracked during active session — used to pre-fill OutcomeModal
  const [activeTrackedExercises, setActiveTrackedExercises] = useState<LoggedExerciseActual[] | null>(null)
  const [activeTrackedDurationMin, setActiveTrackedDurationMin] = useState<number | null>(null)
  // Cardio phase state: shown after weights (or as standalone for run-only days)
  const [cardioState, setCardioState] = useState<'hidden' | 'open' | 'minimized'>('hidden')
  const [cardioTrackedDurationMin, setCardioTrackedDurationMin] = useState<number | null>(null)
  // Multi-segment days (e.g. run → mobility): segments finished this session, and
  // the one offered next when a segment ends — start it now or log and do it later.
  const [sessionDoneKinds, setSessionDoneKinds] = useState<SegmentKind[]>([])
  const [nextSegmentPrompt, setNextSegmentPrompt] = useState<{ doneKind: SegmentKind; next: WorkoutSegment } | null>(null)
  const [mobilityTracked, setMobilityTracked] = useState<{ actual: MobilityWorkoutActual; durationMin: number } | null>(null)
  // Mobility state
  const mobilityCompletions = useMobilityStore(s => s.completions)
  const mobilityCompletion = mobilityCompletions[today] ?? null
  const mobilityRoutine = useMobilityStore(s => s.routine)
  const removeMobilityCompletion = useMobilityStore(s => s.removeCompletion)
  const mobilityLogCompletion = useMobilityStore(s => s.logCompletion)
  const setMobilityRoutine = useMobilityStore(s => s.setRoutine)
  const mobilitySoundEnabled = useMobilityStore(s => s.soundEnabled)
  const mobilitySetSoundEnabled = useMobilityStore(s => s.setSoundEnabled)
  const [mobilityState, setMobilityState] = useState<'hidden' | 'open' | 'minimized'>('hidden')
  // Set when reopening an already-logged routine to finish the rest: seeds the
  // tracker with the logged progress.
  const [mobilityResumeOutcome, setMobilityResumeOutcome] = useState<WorkoutOutcome | null>(null)
  // The daily routine runs on the shared tracker, which keeps an in-progress
  // draft per day — so it can be finished bit by bit throughout the day.
  const mobilityInstanceId = `mobility_${today}`
  const mobilitySlotInstanceId = `${plan ? makeWorkoutInstanceId(plan.id, today) : today}_mobility`
  // Scheduled `mobility` slot inside today's plan day — distinct from the
  // standalone global Daily Mobility Routine above.
  const [mobilitySlotState, setMobilitySlotState] = useState<'hidden' | 'open' | 'minimized'>('hidden')
  // Ad hoc workout — start-modal trigger and tracker-active flag; full state lives in TodayAdHocWorkout
  const [adHocOpenRequest, setAdHocOpenRequest] = useState(false)
  const [adHocActive, setAdHocActive] = useState(false)
  // A draft left by a closed/minimized tracker — today's card offers
  // "Continue" instead of starting the whole routine over.
  const mobilityDraft = mobilityCompletion ? null : readDraftProgress(mobilityInstanceId)
  const mobilityInProgress = mobilityDraft != null

  // Progress ring detail modal
  const [showPlanProgressModal, setShowPlanProgressModal] = useState(false)

  // Mobility dates count toward streak — completing mobility on a day keeps the streak alive.
  // Computed here (before the early-return guard below) since the milestone hook — a
  // Rules-of-Hooks requirement — must be called unconditionally on every render.
  const mobilityDateSet = useMemo(() => new Set(Object.keys(mobilityCompletions)), [mobilityCompletions])
  // Global (not plan-scoped) so switching the active plan doesn't reset the streak — a
  // completed workout counts toward it regardless of which plan was active that day.
  const earlyPlanStreak = useMemo(
    () => (plan ? computePlanStreak(null, allEntries, extraEntries, today, mobilityDateSet) : 0),
    [plan, allEntries, extraEntries, today, mobilityDateSet],
  )
  const { isDismissed: streakMilestoneDismissed, dismiss: dismissStreakMilestone, milestone: streakMilestone } =
    useStreakMilestoneDismiss(earlyPlanStreak)

  // Every workout logged today shows as completed, whichever plan (or none) it belongs to.
  const todayExtras = extraEntries
    .filter(e => e.calendarDate === today)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  function handleDeleteExtra(extra: ExtraWorkoutEntry) {
    removeOutcome(makeExtraWorkoutInstanceId(extra.planId, extra.calendarDate, extra.id))
    removeExtraEntry(extra.id)
    if (extra.advancedRotation ?? (extra.source === 'double_day')) removeLastOverrideByType(extra.planId, 'advance')
  }

  // Edit outcome for a completed extra workout
  const editExtraModal = editingExtra && (() => {
    const extraPlanId = editingExtra.planId
    const extraInstanceId = makeExtraWorkoutInstanceId(extraPlanId, today, editingExtra.id)
    return (
      <OutcomeModal
        planId={extraPlanId}
        calendarDate={today}
        planDay={extraToPlanDay(editingExtra)}
        workoutInstanceId={extraInstanceId}
        existingOutcome={getOutcome(extraInstanceId)}
        onConfirm={(outcome) => {
          const slot = extraToPlanDay(editingExtra).slots[0]
          const completedDate = outcome.completedAt
            ? format(new Date(outcome.completedAt), 'yyyy-MM-dd')
            : today
          let extraOutcome = { ...outcome, workoutInstanceId: extraInstanceId }
          if (completedDate !== today) {
            updateExtraEntryDate(editingExtra.id, completedDate)
            const nextId = makeExtraWorkoutInstanceId(extraPlanId, completedDate, editingExtra.id)
            moveOutcome(extraInstanceId, nextId)
            extraOutcome = { ...extraOutcome, workoutInstanceId: nextId }
          }
          if (slot) {
            logOutcomeWithProgression(extraOutcome, slot)
          } else {
            useOutcomeStore.getState().setOutcome(extraOutcome)
          }
          setEditingExtra(null)
        }}
        onClose={() => setEditingExtra(null)}
      />
    )
  })()

  if (!plan || !todayResolved) {
    return (
      <div className="px-4 pt-safe">
        <div className="pt-12">
          <EmptyState
            title="No active plan"
            description="Activate a plan for scheduled workouts, or log a one-off workout now."
            action={
              <div className="flex gap-2 justify-center">
                <button
                  onClick={() => navigate('/plans')}
                  className="px-4 py-2 bg-sky-500 hover:bg-sky-600 text-white rounded-xl text-sm font-semibold"
                >
                  Go to Plans
                </button>
                <button
                  onClick={() => setAdHocOpenRequest(true)}
                  disabled={adHocActive}
                  className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-xl text-sm font-semibold disabled:opacity-50"
                >
                  Log a workout
                </button>
              </div>
            }
          />
        </div>
        {/* Workouts don't need a plan: log ad hoc ones standalone */}
        <TodayAdHocWorkout
          planId={NO_PLAN_ID}
          today={today}
          addExtraEntry={addExtraEntry}
          removeExtraEntry={removeExtraEntry}
          openRequested={adHocOpenRequest}
          onOpenConsumed={() => setAdHocOpenRequest(false)}
          onActiveChange={setAdHocActive}
        />
        <div className="pb-24">
          <TodayCompletedSection
            todayExtras={todayExtras}
            onEditOutcome={() => {}}
            onEditExtra={setEditingExtra}
            onDeleteExtra={handleDeleteExtra}
          />
        </div>
        {editExtraModal}
      </div>
    )
  }

  const isPending = todayResolved.status === 'today_pending'
  const isResolved = !isPending
  const planExpired = isPlanExpired(plan, planEntries, today)
  const instanceId = makeWorkoutInstanceId(plan.id, today)
  const existingOutcome = getOutcome(instanceId)

  // The workout actually logged for today may differ from `todayResolved.planDay`
  // after a double-day advance — the rotation pointer has moved on, but the
  // primary entry still refers to the original day. Prefer the history entry's
  // planDayIndex so the displayed/edited workout matches what was logged.
  const primaryPlanDayIndex = todayResolved.historyEntry?.planDayIndex ?? todayResolved.planDayIndex
  const primaryPlanDay = planDayForDate(plan, primaryPlanDayIndex, today) ?? todayResolved.planDay

  // Resolve run adaptation note for today's workout.
  // Use primaryPlanDay (the day actually logged) rather than todayResolved.planDay
  // which points to the advanced-to day after a double-day advance — showing guidance
  // for the wrong workout in that case.
  const todayRunSlot = primaryPlanDay.slots.find(s => isRunType(s.type))
  const todayProgressionState = todayRunSlot?.runConfig?.progressionGroupId
    ? getProgressionState(todayRunSlot.runConfig.progressionGroupId)
    : null
  const todayAdaptationNote = todayRunSlot
    ? generateRunAdaptationNote(todayRunSlot, todayProgressionState)
    : null

  // Difficulty spacing warning (today vs tomorrow) — suppressed when an extra workout is queued.
  // Use primaryPlanDay so after a double-day advance the warning reflects the day actually
  // logged, not the advanced-to rotation day.
  const extraIsNextInPlan = addFromPlanIdx !== null && addFromPlanIdx === upcoming[0]?.planDayIndex
  const tomorrowSlot = upcoming[extraIsNextInPlan ? 1 : 0]?.planDay?.slots[0]
  const spacingWarning = addFromPlanIdx === null && generateDifficultySpacingWarning(
    primaryPlanDay.slots[0]?.difficulty,
    tomorrowSlot?.difficulty,
  )

  // Stats for the compact habit row — global (all plans), same reasoning as
  // earlyPlanStreak above: a completed workout counts regardless of active plan.
  const stats = computeHistoryStats(allEntries, extraEntries, today)
  // Same computation as earlyPlanStreak above (mobility dates included) — reuse it
  // rather than recomputing now that both use the same inputs.
  const planStreak = earlyPlanStreak
  const consecutiveSkips = computeConsecutiveSkips(plan.id, planEntries, planExtras, today)

  // Collect recent past days with no entry — used to show the stall nudge.
  // Weekly programs drop last week's unfinished sessions, so only this week's gaps matter.
  const weekInfo = programWeekForDate(plan, today)
  const checklist = weeklyChecklist(plan, planEntries, extraEntries, today)
  // Weekly programs can have nothing suggested today (week done, or only other-day sessions left)
  const isWeeklyRest = !!checklist && todayResolved.planDayIndex === REST_DAY_INDEX
  // "Do later" needs a tomorrow in the same program week to swap with
  const canDoLater = !!checklist && !isWeeklyRest && !!weekInfo &&
    differenceInCalendarDays(parseISO(today), parseISO(weekInfo.weekStart)) < 6
  const deferredToday = allOverrides.find(o =>
    o.planId === plan.id && o.type === 'defer' && o.targetDayIndex != null &&
    format(new Date(o.appliedAt), 'yyyy-MM-dd') === today)
  const nagFrom = weekInfo && weekInfo.weekStart > plan.startDate ? weekInfo.weekStart : plan.startDate
  const unloggedDates = getUnloggedPastDates(plan.id, planEntries, nagFrom, today, 14)
  const totalUnlogged = countTotalUnloggedDays(plan.id, planEntries, nagFrom, today)
  const olderUnloggedCount = Math.max(0, totalUnlogged - unloggedDates.length)

  // Plain computations, not useMemo: everything below the `!plan` early
  // return runs only when a plan is active, so hooks here would change the
  // hook count (and crash) when a plan is activated or removed in place.
  const loggedRate = computeLoggedRate(plan.id, planEntries, plan.startDate, today)
  const workoutCompletionRate: WorkoutCompletionRate = computeWorkoutCompletionRate(plan.id, planEntries, today)
  const avgWorkoutsPerWeek = computeAverageWorkoutsPerWeek(plan.id, planEntries, planExtras, plan.startDate, today)

  const weekProgress = plan.duration.type === 'weeks'
    ? computePlanProgress(plan, planEntries, today)
    : null

  // For rotations plans: use continuous progress (workouts logged / total workouts in plan)
  // rather than discrete full-rotation count, so the ring fills smoothly.
  const rotationTotalWorkouts = plan.duration.type === 'rotations' && plan.duration.value > 1
    ? plan.days.length * plan.duration.value
    : 0
  const rotationLoggedCount = rotationTotalWorkouts > 0
    ? new Set(planEntries.filter(e => e.action === 'complete' || e.action === 'skip').map(e => e.calendarDate)).size
    : 0

  // Cycle progress for rotation-duration plans (null for weeks-duration plans)
  const cycleProgress = plan.duration.type === 'rotations'
    ? computeRotationCycleProgress(plan, planEntries, today)
    : null

  // Remaining workouts for rotation plans — shown in the Plan Progress modal
  const rotationPlanRemaining = plan.duration.type === 'rotations'
    ? computeRotationPlanRemaining(plan, planEntries, today)
    : null

  // Plan completion percentage for the ring visual
  const planCompletionPercent = weekProgress !== null && weekProgress.total > 0
    ? Math.round((weekProgress.completed / weekProgress.total) * 100)
    : rotationTotalWorkouts > 0
    ? Math.min(Math.round((rotationLoggedCount / rotationTotalWorkouts) * 100), 100)
    : loggedRate ?? 0

  // Previous-session summary — shown inside today's compact card when pending.
  const prevSessionOutcome = isPending
    ? findPreviousSessionForPlanDay(plan.id, primaryPlanDayIndex, today, planEntries, allOutcomes)
    : null
  const lastSessionSummary = prevSessionOutcome ? buildLastSessionSummary(prevSessionOutcome, prFlagsMap) : null

  const prevSessionDate = prevSessionOutcome
    ? parseWorkoutInstanceId(prevSessionOutcome.workoutInstanceId)?.calendarDate ?? null
    : null
  const prevSessionDaysAgo: number | null = prevSessionDate
    ? (d => d > 0 ? d : null)(differenceInCalendarDays(parseISO(today), parseISO(prevSessionDate)))
    : null

  const todaySessionCount = isPending
    ? countPlanDayCompletions(plan.id, primaryPlanDayIndex, planEntries, today)
    : undefined

  const upcomingSessionCounts: Record<string, number> = Object.fromEntries(
    upcoming.map(rd => [
      rd.calendarDate,
      countPlanDayCompletions(plan.id, rd.planDayIndex, planEntries),
    ]),
  )

  // Last-session summaries for upcoming cards (one line each, e.g. "Squat 135 lb · 3×8")
  const upcomingSessionSummaries: Record<string, string | null> = Object.fromEntries(
    upcoming.map(rd => {
      const outcome = findPreviousSessionForPlanDay(plan.id, rd.planDayIndex, today, planEntries, allOutcomes)
      return [rd.calendarDate, outcome ? buildLastSessionSummary(outcome, prFlagsMap) : null]
    }),
  )

  // Exercise count and meta for the compact workout card
  const primarySlot = primaryPlanDay.slots[0]
  const primarySlotMeta = primarySlot ? WORKOUT_META[primarySlot.type] : null
  const totalExercises = primaryPlanDay.slots.reduce(
    (sum, slot) => sum + (slot.exercises?.length ?? 0),
    0,
  )

  // Estimated workout duration for the compact card
  const estimatedDurationMin: number | null = (() => {
    if (!primarySlot) return null
    if (isRunType(primarySlot.type)) return estimateRunDurationMin(primarySlot, planProgramVars)
    if (primarySlot.targetTime != null) return primarySlot.targetTime
    if ((primarySlot.exercises?.length ?? 0) > 0) return null
    return null
  })()

  const daySegments = workoutSegments(primaryPlanDay)
  // Finishing a deferred segment on an already-logged day builds on what's logged.
  const loggedBase = isPending ? null : existingOutcome
  const remainingDaySegments = todayResolved.status === 'today_complete'
    ? remainingSegments(primaryPlanDay, existingOutcome)
    : []
  const mobilitySlot = daySegments.find(s => s.kind === 'mobility')?.slot
  const sessionTrackedMin =
    (activeTrackedDurationMin ?? 0) + (cardioTrackedDurationMin ?? 0) + (mobilityTracked?.durationMin ?? 0)
  const otherDoneThisSession = sessionDoneKinds.includes('other')
  const hasSessionData = !!(activeTrackedExercises || cardioTrackedDurationMin !== null || mobilityTracked || otherDoneThisSession)

  function startSegment(kind: SegmentKind) {
    if (kind === 'cardio') setCardioState('open')
    else if (kind === 'mobility') setMobilitySlotState('open')
    // Done off the app (a class, swim…): starting it from a prompt means marking it done.
    else if (kind === 'other') finishSegment('other')
    else setActiveWorkoutState('open')
  }

  function openSessionOutcome() {
    setNextSegmentPrompt(null)
    // Topping up a logged day saves as an edit, so PRs aren't announced twice.
    if (loggedBase) isEditingOutcomeRef.current = true
    setShowOutcomeModal(true)
  }

  function finishSegment(kind: SegmentKind) {
    const done = [...sessionDoneKinds, kind]
    setSessionDoneKinds(done)
    const loggedKinds = loggedBase
      ? daySegments.filter(s => isSegmentLogged(s.kind, loggedBase)).map(s => s.kind)
      : []
    const next = nextSegment(primaryPlanDay, [...done, ...loggedKinds])
    if (next) setNextSegmentPrompt({ doneKind: kind, next })
    else openSessionOutcome()
  }

  function resetSession() {
    setActiveTrackedExercises(null)
    setActiveTrackedDurationMin(null)
    setCardioTrackedDurationMin(null)
    setMobilityTracked(null)
    setSessionDoneKinds([])
  }

  /** A tracker closed without finishing — still log anything done earlier in the session. */
  function handleSegmentAbandoned() {
    if (sessionDoneKinds.length > 0) openSessionOutcome()
  }

  function handleActiveWorkoutComplete(exercises: LoggedExerciseActual[], meta: WorkoutSessionMeta) {
    const elapsedMin = Math.round(meta.totalElapsedSeconds / 60) || null
    setActiveTrackedExercises(exercises)
    setActiveTrackedDurationMin(elapsedMin)
    setActiveWorkoutState('hidden')
    // With no lifts on the day, the general tracker was timing the untracked part (e.g. a swim).
    const trackedKind: SegmentKind = !daySegments.some(s => s.kind === 'weights') && daySegments.some(s => s.kind === 'other')
      ? 'other'
      : 'weights'
    finishSegment(trackedKind)
  }

  function handleCardioComplete(durationMin: number) {
    setCardioTrackedDurationMin(durationMin)
    setCardioState('hidden')
    finishSegment('cardio')
  }

  function handleCardioCancel() {
    setCardioState('hidden')
    // A pending run-only day still offers manual logging, as before.
    if (isPending || sessionDoneKinds.length > 0) openSessionOutcome()
  }

  function handleMobilitySlotComplete(slot: WorkoutSlot, logged: LoggedExerciseActual[], meta: WorkoutSessionMeta) {
    const exercises = slot.mobilityExercises ?? []
    const mobilityActual = trackedToMobilityActual(logged)
    const { completedExerciseIds } = trackedToMobilityProgress(logged, exercises)
    const completedAt = meta.endTime
    const durationMin = Math.max(1, Math.round(meta.totalElapsedSeconds / 60))
    setMobilitySlotState('hidden')
    // Part of a multi-segment day — fold into the combined session outcome.
    if (daySegments.length > 1 || sessionDoneKinds.length > 0 || loggedBase) {
      setMobilityTracked({ actual: mobilityActual, durationMin })
      finishSegment('mobility')
      return
    }

    const completionState = mobilityCompletionState(exercises, completedExerciseIds)

    const outcome: WorkoutOutcome = {
      workoutInstanceId: makeWorkoutInstanceId(plan!.id, today),
      completionState,
      completedAt,
      durationActualMin: durationMin,
      mobilityActual,
    }
    logAction(plan!.id, today, primaryPlanDayIndex, completionStateToAction(completionState))
    logOutcomeWithProgression(outcome, slot)
  }

  // Reopen a day that's already been logged so the remaining exercises can be
  // finished — seeds the tracker from the logged completion.
  function handleResumeMobilityCompletion() {
    if (mobilityCompletion) {
      setMobilityResumeOutcome(mobilityCompletionToResumeOutcome(mobilityCompletion, mobilityRoutine, mobilityInstanceId))
    }
    setMobilityState('open')
  }

  function handleMobilityRoutineComplete(logged: LoggedExerciseActual[], meta: WorkoutSessionMeta) {
    const { completedExerciseIds, completedSets } = trackedToMobilityProgress(logged, mobilityRoutine)
    mobilityLogCompletion(today, {
      completedAt: meta.endTime,
      durationMin: Math.max(1, Math.round(meta.totalElapsedSeconds / 60)),
      completedExerciseIds,
      completedSets,
    })
    setMobilityState('hidden')
    setMobilityResumeOutcome(null)
  }

  /** Applies a picker "Save to routine" to today's scheduled mobility slot in the plan. */
  function updateMobilitySlotRoutine(edit: (routine: MobilityRoutineExercise[]) => MobilityRoutineExercise[]) {
    if (!plan || !mobilitySlot) return
    const live = usePlanStore.getState().plans[plan.id]
    if (!live) return
    usePlanStore.getState().updatePlan(plan.id, {
      days: live.days.map(d => d.id !== primaryPlanDay.id ? d : {
        ...d,
        slots: d.slots.map(sl => sl.id !== mobilitySlot.id ? sl : { ...sl, mobilityExercises: edit(sl.mobilityExercises ?? []) }),
      }),
    })
  }

  function handleOutcomeConfirm(outcome: WorkoutOutcome) {
    const isEditing = isEditingOutcomeRef.current
    isEditingOutcomeRef.current = false
    const sessionHadLifts = activeTrackedExercises != null

    resetSession()

    const preWorkoutMaxLoad = { ...maxLoadByExercise }

    const completedDate = outcome.completedAt
      ? format(new Date(outcome.completedAt), 'yyyy-MM-dd')
      : today
    const action = completionStateToAction(outcome.completionState)
    logAction(plan!.id, today, primaryPlanDayIndex, action, outcome.notes ?? undefined)

    if (completedDate !== today) {
      const storeEntries = useHistoryStore.getState().entries
      const todayEntry = storeEntries.find(e => e.planId === plan!.id && e.calendarDate === today)
      if (todayEntry) {
        const destEntry = storeEntries.find(
          e => e.planId === plan!.id && e.calendarDate === completedDate,
        )
        // Only move the entry when the destination date is free. If something
        // is already logged there, leave both entries in place to avoid silently
        // deleting a previously-logged workout, skip, or day-off.
        if (!destEntry) {
          updateEntryDate(todayEntry.id, completedDate)
          // Only remap the outcome when the entry actually moved; if the move
          // was blocked (destEntry exists) both stay at today so they stay in sync.
          removeOutcome(makeWorkoutInstanceId(plan!.id, completedDate))
          moveOutcome(makeWorkoutInstanceId(plan!.id, today), makeWorkoutInstanceId(plan!.id, completedDate))
          outcome = { ...outcome, workoutInstanceId: makeWorkoutInstanceId(plan!.id, completedDate) }
        }
      }
    }

    if (primaryPlanDay.slots.length > 0) {
      logOutcomeWithProgression(outcome, primaryPlanDay.slots)
    } else {
      useOutcomeStore.getState().setOutcome(outcome)
    }

    // Each lift's target for next time, read after this session's progression ran.
    const liftsSlot = primaryPlanDay.slots.find(s => (s.exercises?.length ?? 0) > 0)
    const liftedToday = outcome.weightsActual?.exercises?.some(ex => ex.sets.some(st => st.completed && !st.isWarmup))
    if (liftsSlot && liftedToday && (!isEditing || sessionHadLifts)) {
      try {
        const targets = buildNextTargets({
          planId: plan!.id,
          workoutInstanceId: outcome.workoutInstanceId,
          slot: liftsSlot,
          logged: outcome.weightsActual!.exercises,
          // From the receipt, so an edited workout compares with before it was first logged.
          varsBefore: useOutcomeStore.getState().outcomes[outcome.workoutInstanceId]?.progressionReceipt?.vars?.before
            ?? useProgramStore.getState().getVars(plan!.id),
          varsAfter: useProgramStore.getState().getVars(plan!.id),
          ladderStates: useOutcomeStore.getState().ladderStates,
          effort: outcome.perceivedEffort ?? null,
          equipment: useSettingsStore.getState().equipmentFor(liftsSlot.location),
        })
        setNextTargets(targets.length > 0 ? targets : null)
      } catch (err) {
        console.error('[TodayPage] next-target summary failed (outcome already saved):', err)
      }
    }

    if (!isEditing && outcome.weightsActual?.exercises?.length) {
      const prs = outcome.weightsActual.exercises.flatMap(ex => {
        const prevMax = preWorkoutMaxLoad[ex.exercise] ?? 0
        const todayMax = (ex.sets ?? [])
          .filter(s => s.actualLoad != null && s.completed)
          .reduce((m, s) => Math.max(m, s.actualLoad!), 0)
        return todayMax > 0 && todayMax > prevMax ? [ex.exercise] : []
      })
      if (prs.length > 0) setNewPRs(prs)
    }

    if (addFromPlanIdx !== null && plan!.days[addFromPlanIdx]) {
      const selectedPlanDay = plan!.days[addFromPlanIdx]
      const selectedSlot = selectedPlanDay.slots[0]
      const willAdvance = upcoming[0]?.planDayIndex === addFromPlanIdx
      const extraId = addExtraEntry({
        planId: plan!.id,
        calendarDate: today,
        workoutType: selectedSlot?.type ?? 'other',
        workoutName: selectedPlanDay.label,
        planDayIndex: addFromPlanIdx,
        source: 'double_day',
        advancedRotation: willAdvance,
      })
      sessionExtrasRef.current.add(extraId)
      if (willAdvance) {
        actions.advance()
        setBonusOutcome({ rd: upcoming[0], extraId })
      } else {
        setBonusOutcome({
          rd: { calendarDate: today, planDayIndex: addFromPlanIdx, planDay: selectedPlanDay, status: 'future' },
          extraId,
        })
      }
    }

    setAddFromPlanIdx(null)
    setShowOutcomeModal(false)
  }

  function handleBonusOutcomeConfirm(outcome: WorkoutOutcome) {
    if (!bonusOutcome) return
    const completedDate = outcome.completedAt
      ? format(new Date(outcome.completedAt), 'yyyy-MM-dd')
      : today
    if (completedDate !== today) {
      updateExtraEntryDate(bonusOutcome.extraId, completedDate)
      const oldId = makeExtraWorkoutInstanceId(plan!.id, today, bonusOutcome.extraId)
      const nextId = makeExtraWorkoutInstanceId(plan!.id, completedDate, bonusOutcome.extraId)
      moveOutcome(oldId, nextId)
      outcome = { ...outcome, workoutInstanceId: nextId }
    }
    const slots = bonusOutcome.rd.planDay.slots
    if (slots.length > 0) {
      logOutcomeWithProgression(outcome, slots)
    } else {
      useOutcomeStore.getState().setOutcome(outcome)
    }
    setBonusOutcome(null)
  }

  function handleBonusOutcomeDismiss() {
    setBonusOutcome(null)
  }

  function handleSkip() {
    if (!todayResolved) return
    actions.skip(todayResolved.planDayIndex)
  }

  function handleCopyWorkout() {
    const dateLabel = format(parseISO(today), 'EEE, MMM d')
    const text = formatWorkoutForClipboard(primaryPlanDay, plan!.name, dateLabel)
    navigator.clipboard.writeText(text).then(() => {
      setWorkoutCopied(true)
      setTimeout(() => setWorkoutCopied(false), 2000)
    }).catch(() => {
      // Clipboard access denied — silently no-op
    })
  }

  function handleEditOutcome() {
    isEditingOutcomeRef.current = true
    setShowOutcomeModal(true)
  }

  function handleUpcomingLog(rd: ResolvedDay, action: 'complete' | 'skip' | 'day_off') {
    const logDate = action === 'complete' ? today : rd.calendarDate
    if (action === 'complete' && logDate === today && isResolved) {
      const bonusSlot = rd.planDay.slots[0]
      const extraId = addExtraEntry({
        planId: plan!.id,
        calendarDate: today,
        workoutType: bonusSlot?.type ?? 'other',
        workoutName: rd.planDay.label,
        planDayIndex: rd.planDayIndex,
        source: 'double_day',
        advancedRotation: true,
      })
      sessionExtrasRef.current.add(extraId)
      actions.advance()
      setUpcomingLogError(null)
      setLoggingUpcoming({ rd, extraId })
      setShowUpcomingOutcome(true)
      return
    }
    setUpcomingLogError(null)
    logAction(plan!.id, logDate, rd.planDayIndex, action)
    if (action === 'complete') {
      setLoggingUpcoming({ rd })
      setShowUpcomingOutcome(true)
    } else {
      setLoggingUpcoming(null)
    }
  }

  function handleUpcomingOutcomeConfirm(outcome: WorkoutOutcome) {
    if (!loggingUpcoming) return
    const slots = loggingUpcoming.rd.planDay.slots
    const instanceId = loggingUpcoming.extraId
      ? makeExtraWorkoutInstanceId(plan!.id, today, loggingUpcoming.extraId)
      : undefined
    const outcomeWithId = instanceId ? { ...outcome, workoutInstanceId: instanceId } : outcome
    const completedDate = outcomeWithId.completedAt
      ? format(new Date(outcomeWithId.completedAt), 'yyyy-MM-dd')
      : today
    const finalOutcome = { ...outcomeWithId }
    if (instanceId && loggingUpcoming.extraId && completedDate !== today) {
      updateExtraEntryDate(loggingUpcoming.extraId, completedDate)
      const nextId = makeExtraWorkoutInstanceId(plan!.id, completedDate, loggingUpcoming.extraId)
      moveOutcome(instanceId, nextId)
      finalOutcome.workoutInstanceId = nextId
    }
    if (slots.length > 0) {
      logOutcomeWithProgression(finalOutcome, slots)
    } else {
      useOutcomeStore.getState().setOutcome(finalOutcome)
    }
    setShowUpcomingOutcome(false)
    setLoggingUpcoming(null)
  }

  const showStallNudge = !planExpired && !stallNudgeDismissed && (unloggedDates.length > 0 || olderUnloggedCount > 0)

  return (
    <div className="px-4 pt-safe space-y-4">
      {/* Header — date + plan name */}
      <div className="pt-6 pb-1">
        <p className="text-xs text-slate-500 uppercase tracking-widest font-medium">
          {new Date(today + 'T00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
        </p>
        <h1 className="text-xl font-bold text-white mt-0.5 leading-snug">{plan.name}</h1>
        {weekInfo && (
          <div className="flex items-center gap-2 mt-1 text-xs">
            <span className={weekInfo.paused ? 'text-amber-400' : 'text-slate-400'}>
              {weekInfo.paused
                ? 'Paused this week'
                : `Week ${Math.min(weekInfo.week, weekInfo.totalWeeks)} of ${weekInfo.totalWeeks}${weekInfo.deload ? ' · Deload' : ''}`}
            </span>
            <button
              onClick={() => {
                const paused = plan.pausedWeeks ?? []
                updatePlan(plan.id, {
                  pausedWeeks: weekInfo.paused
                    ? paused.filter(d => d !== weekInfo.weekStart)
                    : [...paused, weekInfo.weekStart],
                })
              }}
              className="text-sky-400 hover:text-sky-300"
            >
              {weekInfo.paused ? 'Resume' : 'Pause this week'}
            </button>
            {weekInfo.deload && !weekInfo.paused && plan.programMeta && (
              <button
                onClick={() => {
                  if (!window.confirm(`Make week ${weekInfo.week} a normal week? Full sets and weight increases come back.`)) return
                  const weeks = (plan.programMeta!.deload?.weeks ?? []).filter(w => w !== weekInfo.week)
                  updatePlan(plan.id, { programMeta: withDeloadWeeks(plan.programMeta!, weeks) })
                }}
                className="text-yellow-400 hover:text-yellow-300"
              >
                Skip deload
              </button>
            )}
            <button onClick={() => navigate(`/plans/${plan.id}/edit?progression=1`)} className="text-slate-500 hover:text-slate-300">
              Weeks…
            </button>
          </div>
        )}
      </div>

      {/* Compact habit summary row — streak · total workouts · plan % ring */}
      <TodayHabitSummary
        planStreak={planStreak}
        totalCompleted={stats.totalCompleted}
        cycleProgress={cycleProgress}
        planCompletionPercent={planCompletionPercent}
        onOpenProgressModal={() => setShowPlanProgressModal(true)}
      />

      <TodayBanners
        planExpired={planExpired}
        expiryBannerDismissed={expiryBannerDismissed}
        planDurationValue={plan.duration.value}
        planDurationType={plan.duration.type}
        onNavigateToPlans={() => navigate('/plans')}
        onDismissExpiry={dismissExpiryBanner}
        showStallNudge={showStallNudge}
        unloggedCount={unloggedDates.length + olderUnloggedCount}
        hasUnloggedToday={unloggedDates.length > 0}
        onOpenCatchup={() => setShowCatchupConfirm(true)}
        onNavigateToCalendar={() => navigate('/calendar')}
        onDismissStall={dismissStallNudge}
        consecutiveSkips={consecutiveSkips}
        streakMilestone={streakMilestone}
        streakMilestoneDismissed={streakMilestoneDismissed}
        onDismissStreakMilestone={dismissStreakMilestone}
        todayAdaptationNote={todayAdaptationNote}
        spacingWarning={spacingWarning || null}
      />

      <TodayCompletedSection
        status={todayResolved.status}
        primaryPlanDay={primaryPlanDay}
        todayExtras={todayExtras}
        onEditOutcome={handleEditOutcome}
        onEditExtra={setEditingExtra}
        onDeleteExtra={handleDeleteExtra}
        remainingSegments={
          activeWorkoutState === 'hidden' && cardioState === 'hidden' && mobilitySlotState === 'hidden'
            && !showOutcomeModal && !nextSegmentPrompt
            ? remainingDaySegments
            : []
        }
        onStartSegment={startSegment}
      />

      {/* Personal record celebration */}
      {newPRs && <TodayPRBanner newPRs={newPRs} onDismiss={() => setNewPRs(null)} />}

      {/* Next-session targets after a lifting session */}
      {nextTargets && <TodayNextTargetsCard targets={nextTargets} onDismiss={() => setNextTargets(null)} />}

      {/* Today's workout — compact card */}
      {todayResolved.status === 'today_day_off' ? (
        <div className="w-full rounded-xl border border-slate-700 bg-slate-800/80 p-4 flex items-center gap-3">
          <Coffee size={22} className="text-slate-500 flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold text-slate-400">Rest Day</p>
            <p className="text-xs text-slate-600 mt-0.5">
              {deferredToday && plan.days[deferredToday.targetDayIndex!]
                ? `${plan.days[deferredToday.targetDayIndex!].label} moved — it's back after tomorrow's session`
                : 'No workout logged — rotation continues tomorrow'}
            </p>
          </div>
        </div>
      ) : isPending && isWeeklyRest ? (
        <div className="w-full rounded-xl border border-slate-700 bg-slate-800/80 p-4 flex items-center gap-3">
          <Coffee size={22} className="text-slate-500 flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold text-slate-300">
              {checklist!.every(i => i.status !== 'pending') ? 'Week complete' : 'Nothing scheduled today'}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {checklist!.every(i => i.status !== 'pending')
                ? 'Rest, or log an extra workout.'
                : 'What\'s left this week is set for other days — pick one below to do it anyway.'}
            </p>
          </div>
        </div>
      ) : isPending ? (
        <TodayPendingCard
          planId={plan.id}
          primaryPlanDay={primaryPlanDay}
          primarySlotMeta={primarySlotMeta}
          totalExercises={totalExercises}
          estimatedDurationMin={estimatedDurationMin}
          todaySessionCount={todaySessionCount}
          activeWorkoutHidden={activeWorkoutState === 'hidden'}
          onStartWorkout={() => {
            // Start with the first tracked part (an untracked class is offered after it).
            // A day with nothing trackable (e.g. a swim) uses the general tracker.
            const first = daySegments.find(s => s.kind !== 'other')
            startSegment(first ? first.kind : 'weights')
          }}
          lastSessionSummary={lastSessionSummary}
          prevSessionOutcome={prevSessionOutcome}
          prevSessionDaysAgo={prevSessionDaysAgo}
          todayRunSlot={todayRunSlot ?? null}
        />
      ) : (
        <WorkoutDayCard resolved={todayResolved} planId={plan?.id} isToday sessionCount={todaySessionCount} />
      )}

      {checklist && (
        <TodayWeeklyChecklist
          items={checklist}
          todayIndex={todayResolved.planDayIndex}
          todayLogged={!isPending}
          onPick={actions.jumpTo}
        />
      )}

      {/* Added plan workout preview */}
      {addFromPlanIdx !== null && plan.days[addFromPlanIdx] && (
        <div>
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <PlusCircle size={11} /> Also today
          </p>
          <SwipeToDelete onDelete={() => setAddFromPlanIdx(null)}>
            <WorkoutDayCard
              resolved={{ calendarDate: today, planDayIndex: addFromPlanIdx, planDay: planDayForDate(plan, addFromPlanIdx, today), status: 'future' }}
              planId={plan?.id}
            />
          </SwipeToDelete>
        </div>
      )}

      {/* Secondary workout-management actions */}
      {isPending && activeWorkoutState === 'hidden' && (
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowAddWorkout(true)}
            className="flex-1 flex items-center justify-center px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-600 text-xs font-medium transition-colors active:scale-[0.97]"
          >
            Add Workout
          </button>
          <button
            onClick={() => setShowJump(true)}
            className="flex-1 flex items-center justify-center px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-600 text-xs font-medium transition-colors active:scale-[0.97]"
          >
            Change Workout
          </button>
          {canDoLater && (
            <button
              onClick={() => actions.doLater(todayResolved.planDayIndex)}
              title="Rest today; this session comes back after tomorrow's"
              className="flex-1 flex items-center justify-center px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-600 text-xs font-medium transition-colors active:scale-[0.97]"
            >
              Do Later
            </button>
          )}
          <button
            onClick={handleCopyWorkout}
            aria-label="Copy workout to clipboard"
            title="Copy workout"
            className={`flex items-center justify-center px-3 py-1.5 rounded-lg border transition-colors active:scale-[0.97] ${
              workoutCopied
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-600'
            }`}
          >
            {workoutCopied ? <Check size={13} /> : <Copy size={13} />}
          </button>
        </div>
      )}

      {/* Resolved actions */}
      {isResolved && (
        <div className="flex gap-2">
          <button
            onClick={handleEditOutcome}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-slate-400 hover:text-slate-200 text-xs font-medium transition-colors"
          >
            <Pencil size={13} /> Edit outcome
          </button>
          <button
            onClick={() => {
              removeEntry(plan.id, today)
              removeOutcome(makeWorkoutInstanceId(plan.id, today))
              let removedDoubleDay = false
              for (const ex of extraEntries) {
                if (
                  ex.planId === plan.id &&
                  (ex.calendarDate === today || sessionExtrasRef.current.has(ex.id)) &&
                  ex.source !== 'history'
                ) {
                  // Use ex.calendarDate (not today) — the extra may have been
                  // backdated via the bonus outcome modal, moving both the entry
                  // and its outcome key to a different date.
                  removeOutcome(makeExtraWorkoutInstanceId(plan.id, ex.calendarDate, ex.id))
                  removeExtraEntry(ex.id)
                  if (ex.advancedRotation ?? (ex.source === 'double_day')) removedDoubleDay = true
                }
              }
              sessionExtrasRef.current = new Set()
              if (removedDoubleDay) removeLastOverrideByType(plan.id, 'advance')
              setNewPRs(null)
            }}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-slate-400 hover:text-red-400 text-xs font-medium transition-colors"
          >
            <RotateCcw size={13} /> Undo
          </button>
          <button
            onClick={() => setShowOverride(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-slate-400 hover:text-slate-200 text-xs font-medium transition-colors"
          >
            <Shuffle size={13} /> Override
          </button>
        </div>
      )}

      {/* Mobility section */}
      <TodayMobilitySection
        mobilityRoutine={mobilityRoutine}
        mobilityCompletion={mobilityCompletion}
        mobilityInProgress={mobilityInProgress}
        mobilityDraftDoneCount={mobilityDraft?.doneExercises ?? 0}
        onUndoCompletion={() => removeMobilityCompletion(today)}
        onOpenTracker={() => setMobilityState('open')}
        onResumeCompletion={handleResumeMobilityCompletion}
        onNavigate={() => navigate('/mobility')}
      />

      {/* Upcoming */}
      <TodayUpcomingList
        upcoming={upcoming}
        extraIsNextInPlan={extraIsNextInPlan}
        planId={plan?.id}
        getProgressionState={getProgressionState}
        upcomingSessionCounts={upcomingSessionCounts}
        upcomingSessionSummaries={upcomingSessionSummaries}
        onSelectUpcoming={(rd) => setLoggingUpcoming({ rd })}
      />

      {/* Outcome modal */}
      {showOutcomeModal && (
        <OutcomeModal
          planId={plan.id}
          calendarDate={today}
          planDay={primaryPlanDay}
          previousSetsByExercise={previousSetsByExercise}
          isFromActiveWorkout={hasSessionData}
          existingOutcome={
            hasSessionData
              ? {
                  workoutInstanceId: makeWorkoutInstanceId(plan.id, today),
                  completionState: loggedBase?.completionState ?? 'completed',
                  completedAt: loggedBase?.completedAt ?? new Date().toISOString(),
                  durationActualMin: (loggedBase?.durationActualMin ?? 0) + sessionTrackedMin || null,
                  perceivedEffort: loggedBase?.perceivedEffort ?? null,
                  notes: loggedBase?.notes ?? null,
                  runActual: cardioTrackedDurationMin !== null
                    ? { ...loggedBase?.runActual, actualDurationMin: cardioTrackedDurationMin }
                    : loggedBase?.runActual ?? null,
                  swimActual: loggedBase?.swimActual ?? null,
                  weightsActual: activeTrackedExercises
                    ? { exercises: activeTrackedExercises }
                    : loggedBase?.weightsActual ?? null,
                  mobilityActual: mobilityTracked?.actual ?? loggedBase?.mobilityActual ?? null,
                  otherSegmentDone: otherDoneThisSession || loggedBase?.otherSegmentDone || null,
                }
              : existingOutcome
          }
          onConfirm={handleOutcomeConfirm}
          onClose={() => {
            setShowOutcomeModal(false)
            isEditingOutcomeRef.current = false
            resetSession()
          }}
        />
      )}

      {/* Active workout tracker — kept mounted while open or minimized so timers keep running */}
      {activeWorkoutState !== 'hidden' && plan && todayResolved && (() => {
        const slot = daySegments.find(s => s.kind === 'weights')?.slot ?? primaryPlanDay.slots[0]
        if (!slot) return null
        return (
          <ActiveWorkoutTracker
            planId={plan.id}
            workoutInstanceId={makeWorkoutInstanceId(plan.id, today)}
            planDay={primaryPlanDay}
            slot={slot}
            programVars={planProgramVars}
            previousOutcome={previousWeightsOutcome}
            resumeOutcome={existingOutcome}
            previousSetsByExercise={previousSetsByExercise}
            minimized={activeWorkoutState === 'minimized'}
            onMinimize={() => setActiveWorkoutState('minimized')}
            onResume={() => setActiveWorkoutState('open')}
            onCancel={() => {
              setActiveWorkoutState('hidden')
              handleSegmentAbandoned()
            }}
            onComplete={handleActiveWorkoutComplete}
          />
        )
      })()}

      {/* Next segment — after one part of a multi-part day, start the next or log and do it later */}
      {nextSegmentPrompt && (
        <TodayNextSegmentModal
          doneKind={nextSegmentPrompt.doneKind}
          next={nextSegmentPrompt.next}
          programVars={planProgramVars}
          sessionDurationMin={sessionTrackedMin || null}
          onStart={() => {
            setNextSegmentPrompt(null)
            startSegment(nextSegmentPrompt.next.kind)
          }}
          onLater={openSessionOutcome}
        />
      )}

      {/* Cardio workout tracker */}
      {cardioState !== 'hidden' && (() => {
        const runSlot = primaryPlanDay.slots.find(s => isRunType(s.type))
        if (!runSlot) return null
        return (
          <CardioWorkoutTracker
            slot={runSlot}
            programVars={planProgramVars}
            minimized={cardioState === 'minimized'}
            onMinimize={() => setCardioState('minimized')}
            onResume={() => setCardioState('open')}
            onComplete={handleCardioComplete}
            onCancel={handleCardioCancel}
          />
        )
      })()}

      {/* Ad hoc workout — manages its own start-modal/tracker/outcome flow */}
      <TodayAdHocWorkout
        planId={plan.id}
        today={today}
        addExtraEntry={addExtraEntry}
        removeExtraEntry={removeExtraEntry}
        openRequested={adHocOpenRequest}
        onOpenConsumed={() => setAdHocOpenRequest(false)}
        onActiveChange={setAdHocActive}
      />

      {/* Daily mobility routine — runs on the shared tracker. Minimizing or
          reloading keeps a per-day draft so it can be finished bit by bit. */}
      {mobilityState !== 'hidden' && (() => {
        const slot = mobilityRoutineToSlot(mobilityRoutine, { id: 'daily-mobility', name: 'Daily Routine' })
        return (
          <ActiveWorkoutTracker
            variant="mobility"
            planId={plan.id}
            workoutInstanceId={mobilityInstanceId}
            planDay={{ id: 'daily-mobility', label: 'Daily Mobility', slots: [slot] }}
            slot={slot}
            programVars={{}}
            previousOutcome={null}
            resumeOutcome={mobilityResumeOutcome}
            minimized={mobilityState === 'minimized'}
            onMinimize={() => setMobilityState('minimized')}
            onResume={() => setMobilityState('open')}
            onCancel={() => {
              setMobilityState('hidden')
              setMobilityResumeOutcome(null)
            }}
            onComplete={handleMobilityRoutineComplete}
            soundEnabled={mobilitySoundEnabled}
            onSoundEnabledChange={mobilitySetSoundEnabled}
            onSaveToRoutine={{
              add: (name, index) => setMobilityRoutine(insertRoutineExercise(useMobilityStore.getState().routine, name, index)),
              replace: (index, name) => setMobilityRoutine(replaceRoutineExercise(useMobilityStore.getState().routine, index, name)),
            }}
          />
        )
      })()}

      {/* Scheduled mobility slot — a `mobility` slot inside today's plan day,
          as opposed to the standalone daily routine above */}
      {mobilitySlotState !== 'hidden' && mobilitySlot && (() => {
        const slot = mobilityRoutineToSlot(mobilitySlot.mobilityExercises, { id: mobilitySlot.id, name: mobilitySlot.name || 'Mobility' })
        return (
          <ActiveWorkoutTracker
            variant="mobility"
            planId={plan.id}
            workoutInstanceId={mobilitySlotInstanceId}
            planDay={primaryPlanDay}
            slot={slot}
            programVars={{}}
            previousOutcome={null}
            minimized={mobilitySlotState === 'minimized'}
            onMinimize={() => setMobilitySlotState('minimized')}
            onResume={() => setMobilitySlotState('open')}
            onCancel={() => {
              setMobilitySlotState('hidden')
              handleSegmentAbandoned()
            }}
            onComplete={(logged, meta) => handleMobilitySlotComplete(mobilitySlot, logged, meta)}
            soundEnabled={mobilitySoundEnabled}
            onSoundEnabledChange={mobilitySetSoundEnabled}
            onSaveToRoutine={{
              add: (name, index) => updateMobilitySlotRoutine(r => insertRoutineExercise(r, name, index)),
              replace: (index, name) => updateMobilitySlotRoutine(r => replaceRoutineExercise(r, index, name)),
            }}
          />
        )
      })()}

      {/* Plan progress detail — opened by tapping the ring in the habit summary row */}
      {showPlanProgressModal && (
        <TodayPlanProgressModal
          totalCompleted={stats.totalCompleted}
          planCompletionPercent={planCompletionPercent}
          planStreak={planStreak}
          longestStreak={stats.longestStreak}
          weekProgress={weekProgress}
          cycleProgress={cycleProgress}
          planDurationType={plan.duration.type}
          planDurationValue={plan.duration.value}
          loggedRate={loggedRate}
          workoutCompletionRate={workoutCompletionRate}
          consecutiveSkips={consecutiveSkips}
          avgWorkoutsPerWeek={avgWorkoutsPerWeek}
          rotationPlanRemaining={rotationPlanRemaining}
          onClose={() => setShowPlanProgressModal(false)}
        />
      )}

      {editExtraModal}

      {/* Log upcoming workout modal */}
      {loggingUpcoming && !showUpcomingOutcome && (
        <TodayUpcomingLogModal
          resolvedDay={loggingUpcoming.rd}
          error={upcomingLogError}
          onLog={(action) => handleUpcomingLog(loggingUpcoming.rd, action)}
          onClose={() => { setLoggingUpcoming(null); setUpcomingLogError(null) }}
        />
      )}

      {/* Outcome modal for upcoming workout */}
      {loggingUpcoming && showUpcomingOutcome && (() => {
        const outcomeDate = loggingUpcoming.rd.historyEntry ? loggingUpcoming.rd.calendarDate : today
        const workoutInstanceId = loggingUpcoming.extraId
          ? makeExtraWorkoutInstanceId(plan.id, today, loggingUpcoming.extraId)
          : makeWorkoutInstanceId(plan.id, outcomeDate)
        return (
          <OutcomeModal
            planId={plan.id}
            calendarDate={outcomeDate}
            planDay={loggingUpcoming.rd.planDay}
            workoutInstanceId={workoutInstanceId}
            existingOutcome={getOutcome(workoutInstanceId)}
            onConfirm={handleUpcomingOutcomeConfirm}
            onClose={() => { setShowUpcomingOutcome(false); setLoggingUpcoming(null) }}
          />
        )
      })()}

      {/* Outcome modal for the double-day bonus workout */}
      {bonusOutcome && (
        <OutcomeModal
          planId={plan.id}
          calendarDate={today}
          planDay={bonusOutcome.rd.planDay}
          workoutInstanceId={makeExtraWorkoutInstanceId(plan.id, today, bonusOutcome.extraId)}
          existingOutcome={getOutcome(makeExtraWorkoutInstanceId(plan.id, today, bonusOutcome.extraId))}
          previousSetsByExercise={previousSetsByExercise}
          onConfirm={handleBonusOutcomeConfirm}
          onClose={handleBonusOutcomeDismiss}
        />
      )}

      {/* Catch-up confirmation modal */}
      {showCatchupConfirm && (
        <TodayCatchupModal
          unloggedDates={unloggedDates}
          onConfirm={() => {
            markDaysAsOff(plan!.id, unloggedDates)
            setShowCatchupConfirm(false)
          }}
          onClose={() => setShowCatchupConfirm(false)}
        />
      )}

      <TodayRotationModals
        showOverride={showOverride}
        onCloseOverride={() => setShowOverride(false)}
        onAdvance={() => { actions.advance(); setShowOverride(false) }}
        onGoBack={() => { actions.goBack(); setShowOverride(false) }}
        onGoToJump={() => { setShowOverride(false); setShowJump(true) }}
        onSkipToday={() => { handleSkip(); setShowOverride(false) }}
        isPending={isPending}
        showJump={showJump}
        onCloseJump={() => setShowJump(false)}
        onJumpTo={(idx) => { actions.jumpTo(idx); setShowJump(false) }}
        showAddWorkout={showAddWorkout}
        onCloseAddWorkout={() => setShowAddWorkout(false)}
        onGoToAddFromPlan={() => { setShowAddWorkout(false); setShowAddFromPlan(true) }}
        canAddAdHoc={!adHocActive}
        onOpenAdHoc={() => {
          setAdHocOpenRequest(true)
          setShowAddWorkout(false)
        }}
        showAddFromPlan={showAddFromPlan}
        onCloseAddFromPlan={() => setShowAddFromPlan(false)}
        addFromPlanIdx={addFromPlanIdx}
        onSelectFromPlan={(idx) => { setAddFromPlanIdx(idx); setShowAddFromPlan(false) }}
        planDays={plan.days}
        currentPlanDayIndex={todayResolved.planDayIndex}
      />
    </div>
  )
}
