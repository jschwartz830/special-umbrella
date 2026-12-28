import { useState } from 'react'
import { CheckCircle2, Dumbbell, Plus, Zap } from 'lucide-react'
import { useWeeklyGoals } from '../../hooks/useWeeklyGoals'
import type { GoalStatus } from '../../lib/weeklyGoals'
import { Modal } from '../shared/Modal'
import { WeeklyGoalSettings } from '../settings/WeeklyGoalSettings'

function GoalRow({ label, icon: Icon, status, daysLeft }: {
  label: string
  icon: typeof Dumbbell
  status: GoalStatus
  daysLeft: number
}) {
  const { count, target, streak, passUsedLastWeek } = status
  const met = count >= target
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Icon size={13} className={met ? 'text-emerald-400' : 'text-slate-400'} />
        <span className="text-sm text-slate-200">{label}</span>
        <span className="text-sm font-bold text-white tabular-nums">{count} of {target}</span>
        {met && <CheckCircle2 size={13} className="text-emerald-400" aria-label="Goal met" />}
        {streak > 0 && (
          <span className="ml-auto text-xs text-amber-300">🔥 {streak} week{streak === 1 ? '' : 's'}</span>
        )}
      </div>
      <div className="flex gap-1" aria-hidden="true">
        {Array.from({ length: target }, (_, i) => (
          <span key={i} className={`h-1.5 flex-1 rounded-full ${i < count ? (met ? 'bg-emerald-400' : 'bg-sky-400') : 'bg-slate-700'}`} />
        ))}
      </div>
      {!met && (
        <p className="text-xs text-slate-500">
          {target - count} to go · {daysLeft === 1 ? 'last day of the week' : `${daysLeft} days left`}
          {passUsedLastWeek && streak > 0 && ' · last week forgiven'}
        </p>
      )}
    </div>
  )
}

/** This week against the weekly goals. Tap to change them. */
export function TodayWeeklyGoal({ showMobility, onQuickLog }: { showMobility: boolean; onQuickLog: () => void }) {
  const { workouts, mobility, daysLeft } = useWeeklyGoals()
  const [editing, setEditing] = useState(false)
  const mobilityOn = mobility.target > 0 && (showMobility || mobility.count > 0)

  return (
    <section className="rounded-xl border border-slate-700/60 bg-slate-800/40 p-3 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Weekly goal</h2>
        <button
          onClick={onQuickLog}
          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 text-xs font-semibold transition-colors active:scale-[0.97]"
        >
          <Plus size={13} /> Quick log
        </button>
      </div>
      <button onClick={() => setEditing(true)} className="w-full text-left space-y-3" aria-label="Change weekly goals">
        {workouts.target > 0 && <GoalRow label="Workouts" icon={Dumbbell} status={workouts} daysLeft={daysLeft} />}
        {mobilityOn && <GoalRow label="Mobility" icon={Zap} status={mobility} daysLeft={daysLeft} />}
        {workouts.target === 0 && !mobilityOn && <p className="text-sm text-slate-400">No goal set. Tap to add one.</p>}
      </button>
      {editing && (
        <Modal title="Weekly goals" onClose={() => setEditing(false)}>
          <WeeklyGoalSettings />
        </Modal>
      )}
    </section>
  )
}
