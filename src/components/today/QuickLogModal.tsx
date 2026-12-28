import { useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Modal } from '../shared/Modal'
import { useHistoryStore } from '../../store/historyStore'
import { useOutcomeStore, makeExtraWorkoutInstanceId } from '../../store/outcomeStore'
import type { WorkoutType } from '../../types'

const ACTIVITIES: { name: string; emoji: string; type: WorkoutType }[] = [
  { name: 'Walk', emoji: '🚶', type: 'other' },
  { name: 'Bike', emoji: '🚴', type: 'other' },
  { name: 'Hike', emoji: '🥾', type: 'other' },
  { name: 'Run', emoji: '🏃', type: 'run' },
  { name: 'Swim', emoji: '🏊', type: 'swim' },
  { name: 'Yoga', emoji: '🧘', type: 'yoga' },
  { name: 'Class', emoji: '🤸', type: 'other' },
  { name: 'Sport', emoji: '🏀', type: 'other' },
  { name: 'Other', emoji: '✨', type: 'other' },
]

const MINUTES = [15, 20, 30, 45, 60, 90]

interface Props {
  planId: string
  today: string
  onClose: () => void
}

/** Log something already done in two taps: what, then how long. */
export function QuickLogModal({ planId, today, onClose }: Props) {
  const [activity, setActivity] = useState<typeof ACTIVITIES[number] | null>(null)
  const [custom, setCustom] = useState('')
  const customMin = Math.round(Number(custom))

  function log(minutes: number) {
    if (!activity) return
    const extraId = useHistoryStore.getState().addExtraEntry({
      planId,
      calendarDate: today,
      workoutType: activity.type,
      workoutName: activity.name === 'Other' ? 'Activity' : activity.name,
      source: 'history',
    })
    useOutcomeStore.getState().setOutcome({
      workoutInstanceId: makeExtraWorkoutInstanceId(planId, today, extraId),
      completionState: 'completed',
      completedAt: new Date().toISOString(),
      durationActualMin: minutes,
    })
    onClose()
  }

  const tile = 'rounded-xl border border-slate-700 bg-slate-900/50 text-slate-200 hover:border-sky-500/60 transition-colors active:scale-[0.97]'

  return (
    <Modal title={activity ? `${activity.name}: how long?` : 'What did you do?'} onClose={onClose}>
      {!activity ? (
        <div className="grid grid-cols-3 gap-2">
          {ACTIVITIES.map(a => (
            <button key={a.name} onClick={() => setActivity(a)} className={`${tile} py-3 flex flex-col items-center gap-1`}>
              <span className="text-xl leading-none" aria-hidden="true">{a.emoji}</span>
              <span className="text-xs font-medium">{a.name}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            {MINUTES.map(m => (
              <button key={m} onClick={() => log(m)} className={`${tile} py-4 text-sm font-semibold`}>{m} min</button>
            ))}
          </div>
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (customMin > 0) log(customMin) }}>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={1440}
              placeholder="Other minutes"
              aria-label="Other minutes"
              value={custom}
              onChange={e => setCustom(e.target.value)}
              className="flex-1 min-w-0 bg-slate-900/50 border border-slate-700 rounded-lg px-3 py-2.5 text-base text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
            <button
              type="submit"
              disabled={!(customMin > 0)}
              className="px-4 rounded-lg bg-sky-500 text-white text-sm font-semibold disabled:opacity-40"
            >
              Log
            </button>
          </form>
          <button onClick={() => setActivity(null)} className="flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200 py-1">
            <ArrowLeft size={13} /> Change activity
          </button>
        </div>
      )}
    </Modal>
  )
}
