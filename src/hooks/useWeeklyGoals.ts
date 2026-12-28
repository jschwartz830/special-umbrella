import { useMemo } from 'react'
import { useHistoryStore } from '../store/historyStore'
import { useMobilityStore } from '../store/mobilityStore'
import { useSettingsStore } from '../store/settingsStore'
import { countWeeks, daysLeftInWeek, goalStatus } from '../lib/weeklyGoals'
import { useToday } from './useToday'

/** Weekly goal progress across every plan, so switching plans doesn't reset it. */
export function useWeeklyGoals() {
  const today = useToday()
  const entries = useHistoryStore(s => s.entries)
  const extras = useHistoryStore(s => s.extraEntries)
  const completions = useMobilityStore(s => s.completions)
  const weekStartsOn = useSettingsStore(s => s.weekStartsOn)
  const goals = useSettingsStore(s => s.weeklyGoals)

  return useMemo(() => {
    const weeks = countWeeks(entries, extras, Object.keys(completions), weekStartsOn, today)
    return {
      workouts: goalStatus(weeks, goals, 'workouts', weekStartsOn, today),
      mobility: goalStatus(weeks, goals, 'mobility', weekStartsOn, today),
      daysLeft: daysLeftInWeek(today, weekStartsOn),
    }
  }, [entries, extras, completions, weekStartsOn, goals, today])
}
