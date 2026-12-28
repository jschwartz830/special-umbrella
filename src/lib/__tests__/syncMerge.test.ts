import { describe, it, expect, vi } from 'vitest'

// storeSync is only imported for its store list; the real client needs a
// WebSocket global that Node 20 (used in CI) doesn't have.
vi.mock('../supabase', () => ({ supabase: {} }))

import { MERGE_SPECS, mergeStore, snapshotStore, sameSnapshot, type StoreData } from '../syncMerge'
import { STORES, serializeState } from '../storeSync'

const history = (extras: unknown[], entries: unknown[] = []): StoreData => ({ entries, overrides: [], extraEntries: extras })
const extra = (id: string, notes = '', createdAt = '2026-01-01T00:00:00Z') => ({ id, notes, createdAt })

function merge(name: string, base: StoreData | null, local: StoreData, cloud: StoreData, prefer: 'local' | 'cloud' = 'local') {
  return mergeStore(name, base && snapshotStore(name, base), local, cloud, prefer)
}

describe('snapshotStore', () => {
  it('ignores object key order and undefined fields (jsonb keeps neither)', () => {
    const a = snapshotStore('wpt_plans', { plans: { p: { name: 'A', days: [{ id: 1, tags: undefined }] } }, activePlanId: null })
    const b = snapshotStore('wpt_plans', { activePlanId: null, plans: { p: { days: [{ id: 1 }], name: 'A' } } })
    expect(sameSnapshot(a, b)).toBe(true)
  })

  it('detects changed, added and removed items', () => {
    const base = snapshotStore('wpt_history', history([extra('a')]))
    for (const other of [[extra('a', 'edited')], [extra('a'), extra('b')], []]) {
      expect(sameSnapshot(base, snapshotStore('wpt_history', history(other)))).toBe(false)
    }
  })
})

describe('mergeStore', () => {
  it('keeps additions from both sides in logged order', () => {
    const base = history([extra('a')])
    const { data, conflict } = merge('wpt_history', base,
      history([extra('a'), extra('mine', '', '2026-01-03T00:00:00Z')]),
      history([extra('a'), extra('theirs', '', '2026-01-02T00:00:00Z')]))
    expect((data.extraEntries as { id: string }[]).map(e => e.id)).toEqual(['a', 'theirs', 'mine'])
    expect(conflict).toBe(false)
  })

  it('applies deletions from either side', () => {
    const base = history([extra('a'), extra('b'), extra('c')])
    const { data } = merge('wpt_history', base, history([extra('b'), extra('c')]), history([extra('a'), extra('b')]))
    expect((data.extraEntries as { id: string }[]).map(e => e.id)).toEqual(['b'])
  })

  it('emits empty containers so that deleting the last item sticks', () => {
    const { data } = merge('wpt_history', history([extra('a')]), history([]), history([extra('a')]))
    expect(data.extraEntries).toEqual([])
  })

  it('keeps an edit over a deletion', () => {
    const base = history([extra('a')])
    const edited = history([extra('a', 'edited')])
    expect(merge('wpt_history', base, edited, history([])).data.extraEntries).toEqual([extra('a', 'edited')])
    expect(merge('wpt_history', base, history([]), edited).data.extraEntries).toEqual([extra('a', 'edited')])
  })

  it('deletes nothing when the base is unknown', () => {
    const { data } = merge('wpt_history', null, history([extra('a')]), history([extra('b')]))
    expect(data.extraEntries).toHaveLength(2)
  })

  it('flags a conflict only when both sides changed the same item differently', () => {
    const base = history([extra('a')])
    const mine = history([extra('a', 'mine')])
    const theirs = history([extra('a', 'theirs')])
    expect(merge('wpt_history', base, mine, theirs, 'local')).toMatchObject({ conflict: true, data: { extraEntries: [{ notes: 'mine' }] } })
    expect(merge('wpt_history', base, mine, theirs, 'cloud')).toMatchObject({ conflict: true, data: { extraEntries: [{ notes: 'theirs' }] } })
    expect(merge('wpt_history', base, mine, mine).conflict).toBe(false)
  })

  it('never yields two rotation entries for the same plan and date', () => {
    const entry = (id: string) => ({ id, planId: 'p', calendarDate: '2026-01-01', createdAt: id })
    const { data, conflict } = merge('wpt_history', history([]), history([], [entry('1')]), history([], [entry('2')]))
    expect(data.entries).toEqual([entry('1')])
    expect(conflict).toBe(true)
  })

  it('treats a workout\'s exercise records as one unit, so re-logging does not double them', () => {
    const rec = (id: string) => ({ id, workoutInstanceId: 'w1', exerciseName: 'Squat' })
    const { data } = merge('wpt_exercise_history', { records: [rec('old')] },
      { records: [rec('m1'), rec('m2')] }, { records: [rec('t1'), rec('t2')] }, 'cloud')
    expect(data.records).toEqual([rec('t1'), rec('t2')])
  })

  it('merges progression of different lifts within one plan', () => {
    const { data, conflict } = merge('wpt_program_vars',
      { vars: { p: { squat: 100, bench: 80 }, empty: {} } },
      { vars: { p: { squat: 105, bench: 80 }, empty: {} } },
      { vars: { p: { squat: 100, bench: 85 }, empty: {} } })
    expect(data).toEqual({ vars: { p: { squat: 105, bench: 85 }, empty: {} } })
    expect(conflict).toBe(false)
  })

  it('leaves exactly one active plan when each device activated a different one', () => {
    const state = (a: string, b: string, activePlanId: string | null) => ({ plans: { a: { status: a }, b: { status: b } }, activePlanId })
    const base = state('inactive', 'inactive', null)
    const mine = state('active', 'inactive', 'a')
    const theirs = state('inactive', 'active', 'b')
    expect(merge('wpt_plans', base, mine, theirs, 'local').data).toEqual(mine)
    expect(merge('wpt_plans', base, mine, theirs, 'cloud').data).toEqual(theirs)
  })

  it('clears activePlanId when the other device deleted that plan', () => {
    const { data } = merge('wpt_plans', { plans: { a: { status: 'active' } }, activePlanId: 'a' },
      { plans: { a: { status: 'active' }, b: { status: 'inactive' } }, activePlanId: 'a' },
      { plans: {}, activePlanId: null })
    expect(data).toEqual({ plans: { b: { status: 'inactive' } }, activePlanId: null })
  })

  it('merges settings field by field', () => {
    const { data } = merge('wpt_settings', { focusMode: false, weekStartsOn: 0 },
      { focusMode: true, weekStartsOn: 0 }, { focusMode: false, weekStartsOn: 1 })
    expect(data).toEqual({ focusMode: true, weekStartsOn: 1 })
  })

  it('keeps weekly goal changes from both devices, newest last', () => {
    const goal = (from: string, workouts: number) => ({ from, workouts, mobility: 3 })
    const start = goal('', 3)
    const { data } = merge('wpt_settings', { weeklyGoals: [start] },
      { weeklyGoals: [start, goal('2026-06-20', 5)] }, { weeklyGoals: [start, goal('2026-06-10', 4)] })
    expect(data.weeklyGoals).toEqual([start, goal('2026-06-10', 4), goal('2026-06-20', 5)])
  })

  it('has a spec covering every collection of every synced store', () => {
    for (const { name, store } of STORES) {
      for (const [field, value] of Object.entries(serializeState(store.getState()))) {
        const isCollection = typeof value === 'object' && value !== null
        // The mobility routine is one ordered list the user arranges by hand.
        if (!isCollection || `${name}.${field}` === 'wpt_mobility.routine') continue
        expect(MERGE_SPECS[name].fields[field], `${name}.${field}`).toBeDefined()
      }
    }
  })
})
