import { Ruler, Timer, Zap, Dumbbell, Waves, Trophy, Activity } from 'lucide-react'
import { formatPace, formatSwimPace } from '../../modules/workout-outcomes/types'
import type { WorkoutOutcome } from '../../modules/workout-outcomes/types'
import type { RunProgressionState } from '../../modules/run-adaptation/types'
import type { ExerciseSpec } from '../../types/program'
import { evaluateExerciseProgress } from '../../modules/workout-outcomes/exerciseProgress'

export function OutcomeMetrics({
  outcome,
  progressionState,
  prFlags,
  exerciseSpecs,
}: {
  outcome: WorkoutOutcome
  progressionState?: RunProgressionState | null
  prFlags?: { hasLoadPR: boolean; hasRepsPR: boolean }
  /** Planned exercises; enables the per-exercise progressing / holding line. */
  exerciseSpecs?: ExerciseSpec[]
}) {
  const workSets = outcome.weightsActual?.exercises
    ?.flatMap(ex => ex.sets)
    .filter(s => !s.isWarmup) ?? []
  const workSetsDone = workSets.filter(s => s.completed).length

  // Same judgement the progression rules use: only exercises with a rule, and
  // only when every working set was done.
  const loggedByName = new Map((outcome.weightsActual?.exercises ?? []).map(e => [e.exercise, e]))
  const progressing: string[] = []
  const holding: string[] = []
  for (const spec of exerciseSpecs ?? []) {
    if (!spec.progress) continue
    const result = evaluateExerciseProgress(spec, loggedByName.get(spec.exercise))
    if (result === 'hit') progressing.push(spec.exercise)
    else if (result === 'missed' || result === 'in_range') holding.push(spec.exercise)
  }

  const mobilityExercises = outcome.mobilityActual?.exercises ?? []
  const mobilitySets = mobilityExercises.flatMap(ex => ex.sets ?? [])
  const mobilitySetCount = mobilitySets.filter(s => s.completed).length
  const mobilityExerciseCount = mobilityExercises
    .filter(ex => (ex.sets ?? []).some(s => s.completed)).length

  return (
    <div className="space-y-1.5 py-1">
      {outcome.perceivedEffort != null && (
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-slate-500">Effort:</span>
          <div className="flex gap-0.5">
            {([1, 2, 3, 4, 5] as const).map(e => (
              <span key={e} className={`w-3 h-3 rounded-full ${
                e <= outcome.perceivedEffort!
                  ? e <= 2 ? 'bg-emerald-400' : e === 3 ? 'bg-yellow-400' : e === 4 ? 'bg-orange-400' : 'bg-red-400'
                  : 'bg-slate-600'
              }`} />
            ))}
          </div>
          <span className="text-xs text-slate-500">{outcome.perceivedEffort}/5</span>
        </div>
      )}

      {outcome.weightsActual && (
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-xs text-slate-400 flex items-center gap-1">
            <Dumbbell size={10} />
            {workSetsDone < workSets.length
              ? `${workSetsDone}/${workSets.length} sets`
              : `${workSetsDone} set${workSetsDone === 1 ? '' : 's'}`}
          </p>
          {(prFlags?.hasLoadPR || prFlags?.hasRepsPR) && (
            <span className="inline-flex items-center gap-0.5 text-xs font-medium text-yellow-400/90 bg-yellow-500/10 px-1.5 py-0.5 rounded">
              <Trophy size={9} />
              {prFlags.hasLoadPR && prFlags.hasRepsPR ? 'Load & reps PR' : prFlags.hasLoadPR ? 'Load PR' : 'Reps PR'}
            </span>
          )}
        </div>
      )}

      {progressing.length > 0 && (
        <p className="text-xs text-emerald-400">↑ Progressing: {progressing.join(', ')}</p>
      )}
      {holding.length > 0 && (
        <p className="text-xs text-slate-400">= Holding: {holding.join(', ')}</p>
      )}

      {outcome.runActual && (
        <div className="flex flex-wrap gap-3 text-xs text-slate-400">
          {outcome.runActual.actualDistanceMiles != null && (
            <span className="flex items-center gap-0.5"><Ruler size={10} /> {outcome.runActual.actualDistanceMiles} mi</span>
          )}
          {outcome.runActual.actualDurationMin != null && (
            <span className="flex items-center gap-0.5"><Timer size={10} /> {outcome.runActual.actualDurationMin} min</span>
          )}
          {outcome.runActual.averagePaceSecondsPerMile != null && (
            <span className="flex items-center gap-0.5"><Zap size={10} /> {formatPace(outcome.runActual.averagePaceSecondsPerMile)}</span>
          )}
        </div>
      )}

      {outcome.mobilityActual && (
        <p className="text-xs text-slate-400 flex items-center gap-1">
          <Activity size={10} /> {mobilityExerciseCount} exercise{mobilityExerciseCount === 1 ? '' : 's'} · {mobilitySetCount} set{mobilitySetCount === 1 ? '' : 's'}
        </p>
      )}

      {outcome.swimActual && (
        <div className="flex flex-wrap gap-3 text-xs text-slate-400">
          {outcome.swimActual.actualDistanceMeters != null && (
            <span className="flex items-center gap-0.5"><Waves size={10} /> {outcome.swimActual.actualDistanceMeters} m</span>
          )}
          {outcome.swimActual.actualDurationMin != null && (
            <span className="flex items-center gap-0.5"><Timer size={10} /> {outcome.swimActual.actualDurationMin} min</span>
          )}
          {outcome.swimActual.averagePaceSecondsPer100m != null && (
            <span className="flex items-center gap-0.5"><Zap size={10} /> {formatSwimPace(outcome.swimActual.averagePaceSecondsPer100m)}</span>
          )}
        </div>
      )}

      {outcome.progressionRecommendation?.action === 'progress' && (
        <p className="text-xs text-sky-300">↗ {outcome.progressionRecommendation.note}</p>
      )}

      {progressionState?.lastResult === 'progress' && progressionState.currentTargetDistanceMiles != null && (
        <p className="text-xs text-emerald-400">
          ↑ Progressed — next target: {progressionState.currentTargetDistanceMiles} mi
        </p>
      )}
      {progressionState?.lastResult === 'regress' && progressionState.currentTargetDistanceMiles != null && (
        <p className="text-xs text-amber-400">
          ↓ Adjusted down — next target: {progressionState.currentTargetDistanceMiles} mi
        </p>
      )}

      {!outcome.runActual && !outcome.swimActual && !outcome.mobilityActual && outcome.durationActualMin != null && (
        <p className="text-xs text-slate-500">{outcome.durationActualMin} min</p>
      )}
    </div>
  )
}
