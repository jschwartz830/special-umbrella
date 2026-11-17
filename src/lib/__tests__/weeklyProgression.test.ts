import { describe, it, expect } from 'vitest'
import { dump } from 'js-yaml'
import {
  describeRule, everyNthWeek, normalizeSeries, placeholderUsage, rampSeries, toggleWeek, withDeloadWeeks,
} from '../weeklyProgression'
import { parseYamlProgram } from '../../engine/programParser'
import type { PlanDay } from '../../types'

describe('series helpers', () => {
  it('normalizes to the plan length, repeating the last value', () => {
    expect(normalizeSeries([10, 12], 4)).toEqual([10, 12, 12, 12])
    expect(normalizeSeries([1, 2, 3, 4, 5], 3)).toEqual([1, 2, 3])
  })
  it('ramps evenly with rounding', () => {
    expect(rampSeries(20, 42, 12)).toEqual([20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42])
    expect(rampSeries(10, 15, 3, 0.5)).toEqual([10, 12.5, 15])
  })
})

describe('deload helpers', () => {
  it('toggles weeks in order', () => {
    expect(toggleWeek([4, 8], 8)).toEqual([4])
    expect(toggleWeek([8], 4)).toEqual([4, 8])
  })
  it('every nth week', () => {
    expect(everyNthWeek(4, 12)).toEqual([4, 8, 12])
  })
  it('drops the deload block when no weeks remain, keeping the rest of the meta', () => {
    const meta = { version: 1 as const, vars: { squat: 155 }, weekly: true, deload: { weeks: [4], setsMultiplier: 0.6 } }
    expect(withDeloadWeeks(meta, [])).toEqual({ version: 1, vars: { squat: 155 }, weekly: true })
    expect(withDeloadWeeks(meta, [8]).deload).toEqual({ weeks: [8], setsMultiplier: 0.6 })
  })
})

describe('placeholderUsage', () => {
  it('maps {keys} to the days using them, ignoring {week}', () => {
    const days = [
      { id: 'a', label: 'Tue', slots: [{ id: 's', type: 'run', name: 'Run {run_tue} min (wk {week})' }] },
      { id: 'b', label: 'Sun', slots: [{ id: 't', type: 'run', name: 'Long', segments: [{ duration: '{run_sun}m' }] }] },
    ] as unknown as PlanDay[]
    expect(Object.fromEntries(placeholderUsage(days))).toEqual({ run_tue: ['Tue'], run_sun: ['Sun'] })
  })
})

describe('describeRule', () => {
  it('reads simple increments', () => {
    expect(describeRule({ if: 'all_reps', then: 'db_row += 5' })).toBe('+5 to db row when every set hits its reps')
    expect(describeRule({ then: 'x = 3' })).toBe('x = 3')
    expect(describeRule(undefined)).toBeNull()
  })
})

describe('YAML round trip of week-by-week settings', () => {
  it('keeps weekly, schedule and deload through dump → parse', () => {
    const yaml = dump({
      name: 'P', duration: { type: 'weeks', value: 4 }, weekly: true,
      schedule: { run: [10, 12, 14, 10] }, deload: { weeks: [4], setsMultiplier: undefined },
      vars: { squat: 100 },
      days: [{ label: 'Mon', allowedDays: ['mon'], optional: undefined, slots: [{ type: 'run', name: 'Run {run}' }] }],
    })
    const { plan, errors } = parseYamlProgram(yaml)
    expect(errors).toEqual([])
    expect(plan.programMeta).toMatchObject({ weekly: true, schedule: { run: [10, 12, 14, 10] }, deload: { weeks: [4] } })
    expect(plan.days[0].allowedDays).toEqual(['mon'])
  })
})
