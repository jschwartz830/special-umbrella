import { CheckCircle2, Play, Plus, RotateCcw, Settings2, Zap } from 'lucide-react'
import type { MobilityCompletion, MobilityExercise } from '../../store/mobilityStore'
import { totalTimedSec } from '../../lib/mobilityLibrary'
import type { GoalStatus } from '../../lib/weeklyGoals'
import { MobilityRoutineSwitcher } from './MobilityRoutineSwitcher'

interface TodayMobilitySectionProps {
  mobilityRoutine: MobilityExercise[]
  mobilityCompletion: MobilityCompletion | null
  mobilityInProgress: boolean
  /** This week against the mobility goal. */
  goal: GoalStatus
  /** Exercises fully logged in today's in-progress session. */
  mobilityDraftDoneCount: number
  onUndoCompletion: () => void
  onOpenTracker: () => void
  onResumeCompletion: () => void
  onNavigate: () => void
}

export function TodayMobilitySection({
  mobilityRoutine,
  mobilityCompletion,
  mobilityInProgress,
  goal,
  mobilityDraftDoneCount,
  onUndoCompletion,
  onOpenTracker,
  onResumeCompletion,
  onNavigate,
}: TodayMobilitySectionProps) {
  const remainingCount = mobilityCompletion
    ? mobilityRoutine.filter(ex => !mobilityCompletion.completedExerciseIds.includes(ex.id)).length
    : 0
  // Exercises added mid-session aren't part of the routine, so count against it.
  const doneCount = mobilityRoutine.length - remainingCount
  const goalNote = goal.target === 0 ? null
    : goal.count >= goal.target ? 'weekly goal met'
    : `${goal.target - goal.count} to go this week`
  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
          <Zap size={11} /> Mobility
        </h2>
        {mobilityRoutine.length > 0 && (
          <button
            onClick={onNavigate}
            className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-300 transition-colors"
          >
            <Settings2 size={12} /> Manage
          </button>
        )}
      </div>
      {mobilityRoutine.length === 0 ? (
        <button
          onClick={onNavigate}
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border border-dashed border-slate-700/60 text-slate-600 hover:text-slate-400 hover:border-slate-600 transition-colors text-xs"
        >
          <Plus size={13} />
          Set up a mobility routine
        </button>
      ) : mobilityCompletion ? (
        <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-teal-500/12 border border-teal-500/30">
          <CheckCircle2 size={14} className="text-teal-400 flex-shrink-0" />
          {remainingCount > 0 ? (
            <button
              onClick={onResumeCompletion}
              className="flex-1 min-w-0 text-left"
            >
              <p className="text-sm text-teal-200 font-medium">Mobility done</p>
              <p className="text-xs text-teal-300/60 mt-0.5">
                {mobilityCompletion.durationMin} min ·{' '}
                {doneCount}/{mobilityRoutine.length} exercises ·{' '}
                tap to finish {remainingCount} more
              </p>
            </button>
          ) : (
            <div className="flex-1 min-w-0">
              <p className="text-sm text-teal-200 font-medium">Mobility done</p>
              <p className="text-xs text-teal-300/60 mt-0.5">
                {mobilityCompletion.durationMin} min ·{' '}
                {doneCount}/{mobilityRoutine.length} exercises
              </p>
            </div>
          )}
          {remainingCount > 0 && (
            <button
              onClick={onResumeCompletion}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-600 text-white font-semibold text-xs transition-colors active:scale-[0.98] flex-shrink-0"
            >
              <Play size={13} /> Continue
            </button>
          )}
          <button
            onClick={onUndoCompletion}
            className="text-teal-400/50 hover:text-teal-200 transition-colors flex-shrink-0"
            aria-label="Undo mobility log"
          >
            <RotateCcw size={13} />
          </button>
        </div>
      ) : mobilityInProgress ? (
        <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-sky-500/12 border border-sky-500/30">
          <div className="w-2 h-2 rounded-full bg-sky-400 animate-pulse flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-sky-200 font-medium">Mobility in progress</p>
            <p className="text-xs text-sky-300/60 mt-0.5">
              {Math.min(mobilityDraftDoneCount, mobilityRoutine.length)}/{mobilityRoutine.length} exercises done — pick up anytime
            </p>
          </div>
          <button
            onClick={onOpenTracker}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-600 text-white font-semibold text-xs transition-colors active:scale-[0.98] flex-shrink-0"
          >
            <Play size={13} /> Continue
          </button>
        </div>
      ) : (
        <button
          onClick={onOpenTracker}
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-slate-800/60 border border-slate-700/60 hover:bg-slate-800 transition-colors active:scale-[0.99]"
        >
          <Zap size={14} className="text-teal-400 flex-shrink-0" />
          <div className="flex-1 min-w-0 text-left">
            <p className="text-sm text-slate-300 font-medium">Mobility routine</p>
            <p className="text-xs text-slate-500 mt-0.5">
              {mobilityRoutine.length} exercise{mobilityRoutine.length === 1 ? '' : 's'} · ~{Math.ceil(mobilityRoutine.reduce((s, e) => s + totalTimedSec(e.sets), 0) / 60)} min{goalNote && ` · ${goalNote}`}
            </p>
          </div>
          <Play size={14} className="text-slate-500 flex-shrink-0" />
        </button>
      )}
      {/* Pick which routine to run — only before today's session has started */}
      {mobilityRoutine.length > 0 && !mobilityCompletion && !mobilityInProgress && <MobilityRoutineSwitcher />}
    </section>
  )
}
