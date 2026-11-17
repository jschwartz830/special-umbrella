import { describe, it, expect } from 'vitest'
import { exerciseLine } from '../WeekBoard'

describe('exerciseLine', () => {
  it('formats sets, reps and a resolved load', () => {
    expect(exerciseLine({ exercise: 'Squat', sets: 3, reps: '6-8', load: 'squat' }, { squat: 155 })).toBe('3×6-8 · 155lb')
  })
  it('caps sets on deload and skips unresolved loads', () => {
    expect(exerciseLine({ exercise: 'X', sets: 3, reps: 5, load: 'nope', deloadSets: 2 }, {})).toBe('2×5')
  })
  it('reads per-set specs, ignoring warmups', () => {
    expect(exerciseLine({ exercise: 'X', sets: [{ reps: 5, isWarmup: true }, { reps: 8, load: '100' }, { reps: 8 }] }, {})).toBe('2×8 · 100lb')
  })
})
