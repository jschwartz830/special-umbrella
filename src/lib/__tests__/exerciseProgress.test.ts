import { describe, it, expect } from 'vitest'
import {
  axisTicks,
  buildProgressSeries,
  filterByRange,
  formatSet,
  hasLoadedSession,
  rangeStart,
  scopeSessions,
  sessionSetLabels,
} from '../exerciseProgress'
import type { ExerciseSessionRecord, ExerciseSetRecord } from '../../store/exerciseHistoryStore'

function set(load: number | null, reps: number | null, extra: Partial<ExerciseSetRecord> = {}): ExerciseSetRecord {
  return { load, reps, volume: load !== null && reps !== null ? load * reps : null, completed: true, ...extra }
}

function session(
  calendarDate: string,
  sets: ExerciseSetRecord[],
  extra: Partial<ExerciseSessionRecord> = {},
): ExerciseSessionRecord {
  const done = sets.filter(s => s.completed && !s.isWarmup)
  const nums = (pick: (s: ExerciseSetRecord) => number | null) =>
    done.map(pick).filter((n): n is number => n !== null)
  const volumes = nums(s => s.volume)
  const loads = nums(s => s.load)
  const reps = nums(s => s.reps)
  return {
    id: calendarDate,
    exerciseName: 'Bench Press',
    calendarDate,
    planId: 'plan-1',
    planName: 'Plan',
    workoutName: 'Push',
    workoutInstanceId: `plan-1_${calendarDate}`,
    sets,
    totalVolume: volumes.length ? volumes.reduce((a, b) => a + b, 0) : null,
    maxLoad: loads.length ? Math.max(...loads) : null,
    maxReps: reps.length ? Math.max(...reps) : null,
    createdAt: `${calendarDate}T12:00:00Z`,
    ...extra,
  }
}

const TODAY = '2026-06-15'
const dates = (records: ExerciseSessionRecord[]) => records.map(r => r.calendarDate)

describe('scopeSessions', () => {
  const records = [
    session('2026-06-01', [set(100, 5)]),
    session('2026-06-02', [set(100, 5)], { planId: 'plan-2' }),
    session('2026-06-15', [set(100, 5)]),
    session('2026-06-16', [set(100, 5)]),
  ]

  it('keeps every plan when unfiltered and drops future dates', () => {
    expect(dates(scopeSessions(records, null, TODAY))).toEqual(['2026-06-01', '2026-06-02', '2026-06-15'])
  })

  it('limits to the filtered plan', () => {
    expect(dates(scopeSessions(records, 'plan-2', TODAY))).toEqual(['2026-06-02'])
  })
})

describe('range filtering', () => {
  it('computes range starts', () => {
    expect(rangeStart('3m', TODAY)).toBe('2026-03-15')
    expect(rangeStart('1y', TODAY)).toBe('2025-06-15')
    expect(rangeStart('all', TODAY)).toBeNull()
  })

  it('clamps to the end of a shorter month', () => {
    expect(rangeStart('3m', '2026-05-31')).toBe('2026-02-28')
  })

  it('includes the start date itself and excludes the day before', () => {
    const records = ['2025-06-14', '2025-06-15', '2026-03-14', '2026-03-15'].map(d => session(d, []))
    expect(dates(filterByRange(records, '3m', TODAY))).toEqual(['2026-03-15'])
    expect(dates(filterByRange(records, '1y', TODAY))).toEqual(['2025-06-15', '2026-03-14', '2026-03-15'])
    expect(filterByRange(records, 'all', TODAY)).toHaveLength(4)
  })
})

describe('buildProgressSeries', () => {
  it('returns no points for no sessions and one point for one session', () => {
    expect(buildProgressSeries([], 'oneRepMax')).toEqual([])
    expect(buildProgressSeries([session('2026-06-01', [set(200, 1)])], 'oneRepMax')).toEqual([
      { date: '2026-06-01', value: 200 },
    ])
  })

  it('reads each metric, oldest first', () => {
    const records = [session('2026-06-08', [set(110, 6)]), session('2026-06-01', [set(100, 6), set(100, 9)])]
    expect(buildProgressSeries(records, 'oneRepMax').map(p => Math.round(p.value))).toEqual([130, 132])
    expect(buildProgressSeries(records, 'maxLoad').map(p => p.value)).toEqual([100, 110])
    expect(buildProgressSeries(records, 'volume').map(p => p.value)).toEqual([1500, 660])
    expect(buildProgressSeries(records, 'maxReps').map(p => p.value)).toEqual([9, 6])
  })

  it('leaves sessions with only 13+ rep sets out of the 1RM series but keeps them elsewhere', () => {
    const records = [session('2026-06-01', [set(100, 5)]), session('2026-06-03', [set(60, 13)])]
    expect(buildProgressSeries(records, 'oneRepMax').map(p => p.date)).toEqual(['2026-06-01'])
    expect(buildProgressSeries(records, 'maxLoad')).toHaveLength(2)
  })

  it('has no weight points for bodyweight sessions, whether load is null or 0', () => {
    const records = [session('2026-06-01', [set(null, 10)]), session('2026-06-03', [set(0, 12)])]
    for (const metric of ['oneRepMax', 'maxLoad', 'volume'] as const) {
      expect(buildProgressSeries(records, metric)).toEqual([])
    }
    expect(buildProgressSeries(records, 'maxReps').map(p => p.value)).toEqual([10, 12])
  })

  it('merges sessions on the same day: volume adds, other metrics take the best', () => {
    const records = [session('2026-06-01', [set(100, 5)]), session('2026-06-01', [set(120, 3)])]
    expect(buildProgressSeries(records, 'volume')).toEqual([{ date: '2026-06-01', value: 860 }])
    expect(buildProgressSeries(records, 'maxLoad')).toEqual([{ date: '2026-06-01', value: 120 }])
  })
})

describe('hasLoadedSession', () => {
  it('is false for no sessions and for bodyweight-only sessions', () => {
    expect(hasLoadedSession([])).toBe(false)
    expect(hasLoadedSession([session('2026-06-01', [set(null, 10), set(0, 10)])])).toBe(false)
  })

  it('is true once any session has weight', () => {
    expect(hasLoadedSession([session('2026-06-01', [set(null, 10)]), session('2026-06-02', [set(25, 8)])])).toBe(true)
  })
})

describe('axisTicks', () => {
  it('returns nothing for no values', () => {
    expect(axisTicks([])).toEqual([])
  })

  it('uses round steps that enclose the data', () => {
    expect(axisTicks([183, 214])).toEqual([180, 200, 220])
    expect(axisTicks([2400, 5100])).toEqual([2000, 3000, 4000, 5000, 6000])
  })

  it('handles a flat or single value', () => {
    for (const value of [1, 5, 200, 12345]) {
      const ticks = axisTicks([value])
      expect(ticks.length).toBeGreaterThanOrEqual(2)
      expect(ticks.length).toBeLessThanOrEqual(6)
      expect(ticks[0]).toBeLessThanOrEqual(value)
      expect(ticks[ticks.length - 1]).toBeGreaterThan(value)
    }
  })

  it('never goes negative or uses fractional steps', () => {
    expect(axisTicks([1, 2])).toEqual([1, 2])
    expect(axisTicks([1, 90])[0]).toBe(0)
  })
})

describe('set formatting', () => {
  it('formats weighted, bodyweight and incomplete data', () => {
    expect(formatSet(set(185, 5))).toBe('185 × 5')
    expect(formatSet(set(52.5, 8))).toBe('52.5 × 8')
    expect(formatSet(set(null, 12))).toBe('12 reps')
    expect(formatSet(set(0, 1))).toBe('1 rep')
    expect(formatSet(set(185, null))).toBe('185 × –')
    expect(formatSet(set(null, null))).toBeNull()
  })

  it('lists completed working sets only', () => {
    const record = session('2026-06-01', [
      set(95, 8, { isWarmup: true }),
      set(185, 5),
      set(185, 4),
      set(185, 5, { completed: false }),
    ])
    expect(sessionSetLabels(record)).toEqual(['185 × 5', '185 × 4'])
  })
})
