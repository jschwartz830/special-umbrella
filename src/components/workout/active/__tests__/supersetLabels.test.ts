import { describe, it, expect } from 'vitest'
import { assignSupersetLabels, supersetLetter, supersetLetterIndex } from '../trackerHelpers'

describe('assignSupersetLabels', () => {
  it('labels unlabelled groups A, B, C in order', () => {
    expect(assignSupersetLabels(['x', 'y', 'x', 'z'], {})).toEqual({ x: 'A', y: 'B', z: 'C' })
  })

  it('keeps existing letters when a new group appears earlier in the list', () => {
    const labels = assignSupersetLabels(['new', 'a', 'b'], { a: 'A', b: 'B' })
    expect(labels).toEqual({ new: 'C', a: 'A', b: 'B' })
  })

  it('reuses a letter once its group is gone', () => {
    expect(assignSupersetLabels(['b', 'new'], { a: 'A', b: 'B' })).toEqual({ b: 'B', new: 'A' })
  })

  it('resolves duplicate stored letters', () => {
    expect(assignSupersetLabels(['a', 'b'], { a: 'A', b: 'A' })).toEqual({ a: 'A', b: 'B' })
  })
})

describe('supersetLetter', () => {
  it('round-trips with supersetLetterIndex', () => {
    for (const n of [0, 2, 25, 26, 27, 51, 52]) expect(supersetLetterIndex(supersetLetter(n))).toBe(n)
    expect(supersetLetter(26)).toBe('AA')
  })
})
