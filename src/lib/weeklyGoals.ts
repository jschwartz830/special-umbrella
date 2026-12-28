import { addDays, differenceInCalendarDays, format, parseISO, startOfWeek } from 'date-fns'
import type { ExtraWorkoutEntry, HistoryEntry } from '../types'

export type GoalKind = 'workouts' | 'mobility'

/** Weekly targets in force from a date on. A target of 0 turns that goal off. */
export interface WeeklyGoal {
  /** YYYY-MM-DD the targets took effect; '' = from the beginning. */
  from: string
  workouts: number
  mobility: number
}

export const DEFAULT_WEEKLY_GOALS: WeeklyGoal[] = [{ from: '', workouts: 3, mobility: 3 }]

export type WeekCounts = Record<GoalKind, number>

export interface GoalStatus {
  /** Done so far this week. */
  count: number
  target: number
  /** Weeks in a row the goal was hit. This week adds to it once hit, and doesn't break it before then. */
  streak: number
  best: number
  /** Last week fell short but the monthly pass kept the streak. */
  passUsedLastWeek: boolean
  /** Start dates of every week that hit its goal. */
  metWeeks: Set<string>
}

const iso = (d: Date) => format(d, 'yyyy-MM-dd')

export function weekStartOf(date: string, weekStartsOn: 0 | 1): string {
  return iso(startOfWeek(parseISO(date), { weekStartsOn }))
}

/** Days left in the week, today included. */
export function daysLeftInWeek(today: string, weekStartsOn: 0 | 1): number {
  return 7 - differenceInCalendarDays(parseISO(today), parseISO(weekStartOf(today, weekStartsOn)))
}

export function currentGoal(goals: WeeklyGoal[]): WeeklyGoal {
  return goals[goals.length - 1] ?? DEFAULT_WEEKLY_GOALS[0]
}

/** The targets for a week: the latest set by the end of it, so a change applies to the week it's made in. */
export function goalForWeek(goals: WeeklyGoal[], weekStart: string): WeeklyGoal {
  const weekEnd = iso(addDays(parseISO(weekStart), 6))
  return currentGoal(goals.filter(g => g.from <= weekEnd))
}

/** Change the targets from today on. Earlier weeks keep the targets they were judged by. */
export function withGoal(goals: WeeklyGoal[], patch: Partial<WeekCounts>, today: string): WeeklyGoal[] {
  const next = { ...currentGoal(goals), ...patch, from: today }
  return [...goals.filter(g => g.from < today), next]
}

/**
 * Sessions per week. Every completed plan day and extra workout is one workout.
 * Mobility is counted in days, from the routine or any logged mobility session;
 * a mobility-only session doesn't also count as a workout. Rest days count as neither.
 */
export function countWeeks(
  entries: HistoryEntry[],
  extras: ExtraWorkoutEntry[],
  mobilityDates: string[],
  weekStartsOn: 0 | 1,
  today: string,
): Map<string, WeekCounts> {
  const weeks = new Map<string, WeekCounts>()
  const mobilityDays = new Set(mobilityDates.filter(d => d <= today))
  const weekFor = (date: string) => {
    const key = weekStartOf(date, weekStartsOn)
    let week = weeks.get(key)
    if (!week) weeks.set(key, (week = { workouts: 0, mobility: 0 }))
    return week
  }

  // One entry per plan and day: imports can leave duplicates.
  const seen = new Set<string>()
  for (const e of entries) {
    const key = `${e.planId}|${e.calendarDate}`
    if (e.action !== 'complete' || e.calendarDate > today || seen.has(key)) continue
    seen.add(key)
    const slots = e.workout?.slots ?? []
    const active = slots.filter(s => s.type !== 'rest' && s.subtype !== 'rest')
    if (slots.length > 0 && active.length === 0) continue
    if (active.some(s => s.type === 'mobility')) mobilityDays.add(e.calendarDate)
    if (active.length === 0 || active.some(s => s.type !== 'mobility')) weekFor(e.calendarDate).workouts++
  }
  for (const e of extras) {
    if (e.calendarDate > today || e.workoutType === 'rest') continue
    if (e.workoutType === 'mobility') mobilityDays.add(e.calendarDate)
    else weekFor(e.calendarDate).workouts++
  }
  for (const d of mobilityDays) weekFor(d).mobility++
  return weeks
}

/**
 * This week's progress and the streak of weeks. One missed week per calendar
 * month is forgiven: it keeps the streak without adding to it. Two misses in a
 * row always end it.
 */
export function goalStatus(
  weeks: Map<string, WeekCounts>,
  goals: WeeklyGoal[],
  kind: GoalKind,
  weekStartsOn: 0 | 1,
  today: string,
): GoalStatus {
  const thisWeek = weekStartOf(today, weekStartsOn)
  const metWeeks = new Set<string>()
  const passMonths = new Set<string>()
  let streak = 0
  let best = 0
  let lastWasPass = false

  const first = [...weeks.keys()].sort()[0] ?? thisWeek
  for (let week = first; week <= thisWeek; week = iso(addDays(parseISO(week), 7))) {
    const target = goalForWeek(goals, week)[kind]
    // Weeks with the goal turned off neither add to the streak nor break it.
    if (target <= 0) continue
    if ((weeks.get(week)?.[kind] ?? 0) >= target) {
      metWeeks.add(week)
      best = Math.max(best, ++streak)
      if (week !== thisWeek) lastWasPass = false
    } else if (week !== thisWeek) {
      const month = week.slice(0, 7)
      if (streak > 0 && !lastWasPass && !passMonths.has(month)) {
        passMonths.add(month)
        lastWasPass = true
      } else {
        streak = 0
        lastWasPass = false
        passMonths.clear()
      }
    }
  }

  return {
    count: weeks.get(thisWeek)?.[kind] ?? 0,
    target: goalForWeek(goals, thisWeek)[kind],
    streak,
    best,
    passUsedLastWeek: lastWasPass,
    metWeeks,
  }
}
