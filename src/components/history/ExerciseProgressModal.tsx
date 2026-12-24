import { useState } from 'react'
import { format, parseISO } from 'date-fns'
import { useExerciseHistoryStore } from '../../store/exerciseHistoryStore'
import {
  buildProgressSeries,
  filterByRange,
  hasLoadedSession,
  scopeSessions,
  sessionSetLabels,
  type ProgressMetric,
  type ProgressRange,
} from '../../lib/exerciseProgress'
import { Modal } from '../shared/Modal'
import { ProgressChart } from './ProgressChart'

interface Props {
  exerciseName: string
  /** Plan the History page is filtered to, or null for all plans. */
  planId: string | null
  today: string
  onClose: () => void
}

const METRICS: Record<ProgressMetric, { label: string; unit: string }> = {
  oneRepMax: { label: 'Est. 1RM', unit: 'lb' },
  maxLoad: { label: 'Max weight', unit: 'lb' },
  volume: { label: 'Total volume', unit: 'lb' },
  maxReps: { label: 'Best reps', unit: 'reps' },
}

const METRIC_OPTIONS = (['oneRepMax', 'maxLoad', 'volume'] as const).map(value => ({
  value,
  label: METRICS[value].label,
}))

const RANGE_OPTIONS: { value: ProgressRange; label: string }[] = [
  { value: '3m', label: '3 months' },
  { value: '1y', label: '1 year' },
  { value: 'all', label: 'All' },
]

/** Detail view for one exercise: progress chart plus every past session. */
export function ExerciseProgressModal({ exerciseName, planId, today, onClose }: Props) {
  const { getByExerciseName } = useExerciseHistoryStore()
  const [loadMetric, setLoadMetric] = useState<(typeof METRIC_OPTIONS)[number]['value']>('oneRepMax')
  const [range, setRange] = useState<ProgressRange>('all')

  const allSessions = scopeSessions(getByExerciseName(exerciseName), planId, today)
  const sessions = filterByRange(allSessions, range, today)

  // Exercises that have never been loaded have no weight metrics, so chart reps instead.
  const loaded = hasLoadedSession(allSessions)
  const metric: ProgressMetric = loaded ? loadMetric : 'maxReps'
  const points = buildProgressSeries(sessions, metric)
  const { label, unit } = METRICS[metric]

  return (
    <Modal title={exerciseName} onClose={onClose}>
      {allSessions.length === 0 ? (
        <p className="py-10 text-center text-sm text-slate-400">No sessions logged yet.</p>
      ) : (
        // Minimum height keeps the sheet (and its buttons) from jumping when a range has few sessions.
        <div className="space-y-4 min-h-[70dvh]" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
          <div className="space-y-2">
            <Segmented label="Time range" options={RANGE_OPTIONS} value={range} onChange={setRange} />
            {loaded ? (
              <Segmented label="Metric" options={METRIC_OPTIONS} value={loadMetric} onChange={setLoadMetric} />
            ) : (
              <p className="text-xs text-slate-400">No weight logged, so this shows your best set by reps.</p>
            )}
          </div>

          {points.length > 0 ? (
            <div>
              <ProgressChart key={`${metric}-${range}`} points={points} label={label} unit={unit} decimals={metric === 'oneRepMax' ? 0 : 1} />
              {points.length === 1 && (
                <p className="mt-1 text-xs text-slate-400 text-center">A line appears once there are two dates to plot.</p>
              )}
            </div>
          ) : (
            <p className="py-10 text-center text-sm text-slate-400">
              {sessions.length === 0
                ? 'No sessions in this time range.'
                : metric === 'oneRepMax'
                  ? 'No 1RM estimate here. It needs a weighted set of 12 reps or fewer.'
                  : 'Nothing to chart in this time range.'}
            </p>
          )}

          {sessions.length > 0 && (
            <div>
              <div className="flex items-baseline justify-between px-1 pb-1">
                <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                  Sessions <span className="font-normal">({sessions.length})</span>
                </h3>
                {loaded && <span className="text-[10px] text-slate-400">lb × reps</span>}
              </div>
              <ul className="rounded-xl border border-slate-700/50 bg-slate-900/40 divide-y divide-slate-700/40">
                {[...sessions].reverse().map(s => {
                  const sets = sessionSetLabels(s)
                  return (
                    <li key={s.id} className="px-3 py-2">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-xs font-medium text-slate-200 whitespace-nowrap">
                          {format(parseISO(s.calendarDate), 'MMM d, yyyy')}
                        </span>
                        <span className="text-xs text-slate-400 truncate">{s.workoutName ?? 'Workout'}</span>
                      </div>
                      <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-slate-300 tabular-nums">
                        {sets.length > 0
                          ? sets.map((set, i) => <span key={i} className="whitespace-nowrap">{set}</span>)
                          : <span className="text-slate-400">No completed sets</span>}
                      </p>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}

function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-1 rounded-xl bg-slate-900/60 p-1">
      {options.map(o => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          aria-pressed={o.value === value}
          className={`flex-1 h-9 rounded-lg text-xs font-medium transition-colors ${
            o.value === value ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
