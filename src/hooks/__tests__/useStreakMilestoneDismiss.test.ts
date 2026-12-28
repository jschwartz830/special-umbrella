import { describe, it, expect } from 'vitest'
import { getActiveStreakMilestone, STREAK_MILESTONES } from '../useStreakMilestoneDismiss'

describe('getActiveStreakMilestone', () => {
  it('returns null before two weeks', () => {
    expect(getActiveStreakMilestone(0)).toBe(null)
    expect(getActiveStreakMilestone(1)).toBe(null)
  })

  it('returns the highest milestone reached, not the next one', () => {
    expect(getActiveStreakMilestone(3)).toBe(2)
    expect(getActiveStreakMilestone(10)).toBe(8)
    expect(getActiveStreakMilestone(25)).toBe(12)
    expect(getActiveStreakMilestone(999)).toBe(52)
  })

  it('covers all milestones in STREAK_MILESTONES', () => {
    for (const m of STREAK_MILESTONES) {
      expect(getActiveStreakMilestone(m)).toBe(m)
    }
  })
})
