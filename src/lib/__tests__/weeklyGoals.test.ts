import { describe, it, expect } from 'vitest'
import type { ExtraWorkoutEntry, HistoryEntry, WorkoutType } from '../../types'
import {
  countWeeks, daysLeftInWeek, goalForWeek, goalStatus, withGoal,
  type WeekCounts, type WeeklyGoal,
} from '../weeklyGoals'

const entry = (calendarDate: string, types?: WorkoutType[], over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: calendarDate, planId: 'p', calendarDate, planDayIndex: 0, action: 'complete', createdAt: '',
  ...(types ? { workout: { slots: types.map(type => ({ type, name: type })) } } : {}),
  ...over,
})
const extra = (calendarDate: string, workoutType: WorkoutType = 'other'): ExtraWorkoutEntry => ({
  id: calendarDate + workoutType, planId: '', calendarDate, workoutType, workoutName: 'x', createdAt: '',
})

const GOALS: WeeklyGoal[] = [{ from: '', workouts: 3, mobility: 3 }]
// Sundays
const JUN = ['2026-06-07', '2026-06-14', '2026-06-21', '2026-06-28']
const weeksOf = (counts: Record<string, number>) =>
  new Map<string, WeekCounts>(Object.entries(counts).map(([k, workouts]) => [k, { workouts, mobility: 0 }]))
const status = (counts: Record<string, number>, today: string, goals = GOALS) =>
  goalStatus(weeksOf(counts), goals, 'workouts', 0, today)

describe('countWeeks', () => {
  const TODAY = '2026-06-20'
  const week = (e: HistoryEntry[], x: ExtraWorkoutEntry[] = [], m: string[] = []) =>
    countWeeks(e, x, m, 0, TODAY).get('2026-06-14')

  it('counts plan days and extras as workouts, including two on one day', () => {
    expect(week([entry('2026-06-15', ['weights'])], [extra('2026-06-15'), extra('2026-06-16', 'run')]))
      .toEqual({ workouts: 3, mobility: 0 })
  })
  it('ignores skips, days off, rest days, duplicates and future dates', () => {
    expect(week([
      entry('2026-06-14', ['weights'], { action: 'skip' }),
      entry('2026-06-15', undefined, { action: 'day_off' }),
      entry('2026-06-16', ['rest']),
      entry('2026-06-17', ['weights']), entry('2026-06-17', ['weights'], { id: 'dup' }),
    ], [extra('2026-06-21')])).toEqual({ workouts: 1, mobility: 0 })
  })
  it('counts mobility in days, separately from workouts', () => {
    expect(week([entry('2026-06-15', ['mobility'])], [extra('2026-06-16', 'mobility')], ['2026-06-16', '2026-06-17']))
      .toEqual({ workouts: 0, mobility: 3 })
  })
  it('counts a lift + mobility day toward both', () => {
    expect(week([entry('2026-06-15', ['weights', 'mobility'])])).toEqual({ workouts: 1, mobility: 1 })
  })
  it('counts an old log with no snapshot as a workout', () => {
    expect(week([entry('2026-06-15')])).toEqual({ workouts: 1, mobility: 0 })
  })
  it('follows the week start setting', () => {
    const sunday = [extra('2026-06-14')]
    expect([...countWeeks([], sunday, [], 0, TODAY).keys()]).toEqual(['2026-06-14'])
    expect([...countWeeks([], sunday, [], 1, TODAY).keys()]).toEqual(['2026-06-08'])
  })
})

describe('goalStatus', () => {
  it("doesn't break the streak while this week is unfinished, and adds to it once hit", () => {
    expect(status({ [JUN[0]]: 3, [JUN[1]]: 4, [JUN[2]]: 1 }, '2026-06-22')).toMatchObject({ count: 1, target: 3, streak: 2 })
    expect(status({ [JUN[0]]: 3, [JUN[1]]: 4, [JUN[2]]: 3 }, '2026-06-22').streak).toBe(3)
  })
  it('forgives one missed week without counting it', () => {
    const s = status({ [JUN[0]]: 3, [JUN[1]]: 0, [JUN[2]]: 3 }, '2026-06-29')
    expect(s.streak).toBe(2)
    expect(s.metWeeks.has(JUN[1])).toBe(false)
  })
  it('reports when last week was the forgiven one', () => {
    expect(status({ [JUN[0]]: 3 }, '2026-06-15')).toMatchObject({ streak: 1, passUsedLastWeek: false })
    expect(status({ [JUN[0]]: 3 }, '2026-06-22')).toMatchObject({ streak: 1, passUsedLastWeek: true })
  })
  it('ends on two misses in a row, even across months', () => {
    expect(status({ [JUN[2]]: 3 }, '2026-07-13').streak).toBe(0)
  })
  it('ends on a second miss in the same month', () => {
    expect(status({ [JUN[0]]: 3, [JUN[1]]: 0, [JUN[2]]: 3, [JUN[3]]: 0 }, '2026-07-06')).toMatchObject({ streak: 0, best: 2 })
  })
  it('counts nothing when the goal is off', () => {
    expect(status({ [JUN[0]]: 3 }, '2026-06-15', [{ from: '', workouts: 0, mobility: 0 }])).toMatchObject({ streak: 0, target: 0 })
  })
  it('works with no history', () => {
    expect(status({}, '2026-06-15')).toMatchObject({ count: 0, streak: 0, best: 0 })
  })
})

describe('changing the goal', () => {
  it('keeps past weeks on the goal they were judged by', () => {
    const raised = withGoal(GOALS, { workouts: 5 }, '2026-06-17')
    expect(goalForWeek(raised, JUN[0]).workouts).toBe(3)
    expect(goalForWeek(raised, JUN[1])).toMatchObject({ workouts: 5, mobility: 3 })
    expect(status({ [JUN[0]]: 3, [JUN[1]]: 3 }, '2026-06-18', raised)).toMatchObject({ target: 5, streak: 1 })
  })
  it('replaces an earlier change made the same day', () => {
    const twice = withGoal(withGoal(GOALS, { workouts: 4 }, '2026-06-17'), { workouts: 5 }, '2026-06-17')
    expect(twice).toHaveLength(2)
  })
})

describe('daysLeftInWeek', () => {
  it('includes today', () => {
    expect(daysLeftInWeek('2026-06-14', 0)).toBe(7)
    expect(daysLeftInWeek('2026-06-14', 1)).toBe(1)
  })
})
