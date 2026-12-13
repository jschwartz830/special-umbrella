import { describe, it, expect } from 'vitest'
import { normalizeExerciseOrder, moveInOrder, initialExerciseOrder, pushExerciseToEnd } from '../trackerHelpers'

describe('normalizeExerciseOrder', () => {
  it('keeps a valid permutation', () => {
    expect(normalizeExerciseOrder([2, 0, 1], 3)).toEqual([2, 0, 1])
  })

  it('drops bad entries and appends missing indices', () => {
    expect(normalizeExerciseOrder([1, 1, 7, -1, 'x', 0], 4)).toEqual([1, 0, 2, 3])
  })

  it('falls back to identity for non-arrays', () => {
    expect(normalizeExerciseOrder(undefined, 3)).toEqual([0, 1, 2])
  })
})

describe('moveInOrder', () => {
  it('moves an entry down', () => {
    expect(moveInOrder([0, 1, 2, 3], 0, 2)).toEqual([1, 2, 0, 3])
  })

  it('moves an entry up', () => {
    expect(moveInOrder([0, 1, 2, 3], 3, 1)).toEqual([0, 3, 1, 2])
  })

  it('ignores out-of-range moves', () => {
    const order = [0, 1]
    expect(moveInOrder(order, 0, 5)).toBe(order)
    expect(moveInOrder(order, 1, 1)).toBe(order)
  })
})

describe('initialExerciseOrder', () => {
  it('uses plan order without a logged workout', () => {
    expect(initialExerciseOrder(['A', 'B', 'C'])).toEqual([0, 1, 2])
  })

  it('follows the logged order, keeping unknown names in plan order at the end', () => {
    expect(initialExerciseOrder(['A', 'B', 'C', 'D'], ['C', 'A'])).toEqual([2, 0, 1, 3])
  })
})

describe('pushExerciseToEnd', () => {
  it('moves a lone exercise to the end', () => {
    expect(pushExerciseToEnd([0, 1, 2, 3], [{}, {}, {}, {}], 1)).toEqual([0, 2, 3, 1])
  })

  it('moves the whole superset group, keeping its order', () => {
    const ex = [{}, { supersetGroupId: 'g' }, { supersetGroupId: 'g' }, {}]
    expect(pushExerciseToEnd([2, 1, 0, 3], ex, 1)).toEqual([0, 3, 2, 1])
  })

  it('is a no-op for the last exercise', () => {
    expect(pushExerciseToEnd([0, 1, 2], [{}, {}, {}], 2)).toEqual([0, 1, 2])
  })
})
