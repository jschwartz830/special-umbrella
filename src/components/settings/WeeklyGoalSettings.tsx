import { Minus, Plus } from 'lucide-react'
import { useSettingsStore } from '../../store/settingsStore'
import { currentGoal, type GoalKind } from '../../lib/weeklyGoals'

const GOALS: { kind: GoalKind; label: string; hint: string; max: number }[] = [
  { kind: 'workouts', label: 'Workouts', hint: 'Lifts, runs, swims, walks, classes…', max: 14 },
  { kind: 'mobility', label: 'Mobility', hint: 'Days you do your routine', max: 7 },
]

/** Weekly targets, with one stepper per goal. Used in Settings and from the Today card. */
export function WeeklyGoalSettings() {
  const current = currentGoal(useSettingsStore(s => s.weeklyGoals))
  const setWeeklyGoal = useSettingsStore(s => s.setWeeklyGoal)

  return (
    <div className="space-y-3">
      {GOALS.map(({ kind, label, hint, max }) => {
        const value = current[kind]
        return (
          <div key={kind} className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-slate-200">{label}</p>
              <p className="text-xs text-slate-500">{hint}</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={`Lower ${label.toLowerCase()} goal`}
                disabled={value <= 0}
                onClick={() => setWeeklyGoal({ [kind]: value - 1 })}
                className="p-2.5 rounded-lg bg-slate-700 text-slate-200 hover:bg-slate-600 disabled:opacity-40"
              >
                <Minus size={16} />
              </button>
              <span className="w-10 text-center text-base font-semibold text-white tabular-nums">{value === 0 ? 'Off' : value}</span>
              <button
                type="button"
                aria-label={`Raise ${label.toLowerCase()} goal`}
                disabled={value >= max}
                onClick={() => setWeeklyGoal({ [kind]: value + 1 })}
                className="p-2.5 rounded-lg bg-slate-700 text-slate-200 hover:bg-slate-600 disabled:opacity-40"
              >
                <Plus size={16} />
              </button>
            </div>
          </div>
        )
      })}
      <p className="text-xs text-slate-500">
        Changes apply from this week, so past weeks keep their streak. One missed week a month is forgiven.
      </p>
    </div>
  )
}
