/**
 * Data-loss regressions with more than one device on the account, run against a
 * fake cloud table that enforces the same conditional writes as Postgres.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('zustand/middleware', () => ({ persist: (fn: unknown) => fn }))

interface Row { store_name: string; data: Record<string, unknown>; updated_at: string }

const cloud = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  /** Runs just before the next pull's response is delivered. */
  onPull: null as null | (() => void),
  /** Apply the next write but report a network failure. */
  loseNextResponse: false,
  offline: false,
}))

vi.mock('../supabase', () => {
  const rows = cloud.rows as Map<string, Row>
  const respond = (row: Row) => {
    // jsonb round trip: a deep copy, with undefined fields gone.
    rows.set(row.store_name, JSON.parse(JSON.stringify(row)) as Row)
    if (cloud.loseNextResponse) {
      cloud.loseNextResponse = false
      throw new Error('connection lost')
    }
    return { data: [{ updated_at: row.updated_at }], error: null }
  }
  return {
    supabase: {
      auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) },
      from: () => ({
        select: () => ({
          eq: async () => {
            if (cloud.offline) return { data: null, error: { message: 'offline' } }
            const data = JSON.parse(JSON.stringify([...rows.values()])) as Row[]
            cloud.onPull?.()
            cloud.onPull = null
            return { data, error: null }
          },
        }),
        insert: (row: Row) => ({
          select: async () => {
            if (cloud.offline) return { data: null, error: { message: 'offline' } }
            if (rows.has(row.store_name)) return { data: null, error: { code: '23505', message: 'duplicate key' } }
            return respond(row)
          },
        }),
        update: (patch: Omit<Row, 'store_name'>) => {
          const where: Record<string, string> = {}
          const chain = {
            eq: (column: string, value: string) => { where[column] = value; return chain },
            select: async () => {
              if (cloud.offline) return { data: null, error: { message: 'offline' } }
              const row = rows.get(where.store_name)
              if (!row || row.updated_at !== where.updated_at) return { data: [], error: null }
              return respond({ ...row, ...patch })
            },
          }
          return chain
        },
      }),
    },
  }
})

import { syncOnLogin, subscribeStores, getConflictBackup, __resetSyncStateForTests } from '../storeSync'
import { useHistoryStore } from '../../store/historyStore'
import { useSyncStatusStore } from '../../store/syncStatusStore'
import type { ExtraWorkoutEntry } from '../../types'

const extra = (id: string) => ({ id, source: 'history', createdAt: '2026-01-01T00:00:00Z' }) as ExtraWorkoutEntry

const localIds = () => useHistoryStore.getState().extraEntries.map(e => e.id).sort()
const cloudRow = () => cloud.rows.get('wpt_history') as Row
const cloudIds = () => (cloudRow().data.extraEntries as ExtraWorkoutEntry[]).map(e => e.id).sort()

const logHere = (id: string) => useHistoryStore.setState(s => ({ extraEntries: [...s.extraEntries, extra(id)] }))
const deleteHere = (id: string) => useHistoryStore.getState().removeExtraEntry(id)

/** Another device syncs a change. `clockSkewMs` shifts the time it stamps on the row. */
function otherDevice(change: (extras: ExtraWorkoutEntry[]) => ExtraWorkoutEntry[], clockSkewMs = 0) {
  const row = cloudRow()
  cloud.rows.set('wpt_history', {
    ...row,
    data: { ...row.data, extraEntries: change(row.data.extraEntries as ExtraWorkoutEntry[]) },
    updated_at: new Date(Date.now() + clockSkewMs).toISOString(),
  })
}

let storage: Map<string, string>
let listeners: Record<string, () => void>
let unsubscribe: () => void

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-10T00:00:00Z'))
  listeners = {}
  vi.stubGlobal('window', {
    addEventListener: (type: string, cb: () => void) => { listeners[type] = cb },
    removeEventListener: () => {},
  })
  storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) },
  })
  __resetSyncStateForTests()
  cloud.rows.clear()
  cloud.onPull = null
  cloud.loseNextResponse = false
  cloud.offline = false
  useHistoryStore.setState({ entries: [], overrides: [], extraEntries: [extra('base')] })

  unsubscribe = subscribeStores()
  await syncOnLogin()
  await vi.advanceTimersByTimeAsync(5000)
})

afterEach(() => {
  unsubscribe()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('sync with a second device', () => {
  it('does not overwrite a workout logged on another device while this one is open', async () => {
    otherDevice(e => [...e, extra('theirs')])
    await vi.advanceTimersByTimeAsync(5000)
    logHere('mine')
    await vi.advanceTimersByTimeAsync(2000)

    expect(cloudIds()).toEqual(['base', 'mine', 'theirs'])
    expect(localIds()).toEqual(['base', 'mine', 'theirs'])
    expect(getConflictBackup()).toBeNull()
    expect(useSyncStatusStore.getState().status).toBe('synced')
  })

  it('merges rather than overwrites when reconnecting after offline edits', async () => {
    cloud.offline = true
    logHere('mine')
    await vi.advanceTimersByTimeAsync(2000)
    otherDevice(e => [...e, extra('theirs')])
    cloud.offline = false
    listeners.online()
    await vi.advanceTimersByTimeAsync(0)

    expect(cloudIds()).toEqual(['base', 'mine', 'theirs'])
    expect(localIds()).toEqual(['base', 'mine', 'theirs'])
  })

  it('keeps an edit made while the launch pull is in flight', async () => {
    otherDevice(e => [...e, extra('theirs')])
    cloud.onPull = () => logHere('early')
    await syncOnLogin()

    expect(localIds()).toEqual(['base', 'early', 'theirs'])
    expect(cloudIds()).toEqual(['base', 'early', 'theirs'])
  })

  it('notices another device whose clock runs behind', async () => {
    otherDevice(e => [...e, extra('theirs')], -60 * 60_000)
    logHere('mine')
    await vi.advanceTimersByTimeAsync(2000)

    expect(cloudIds()).toEqual(['base', 'mine', 'theirs'])
  })

  it('merges a write that lands between our pull and our push', async () => {
    otherDevice(e => [...e, extra('theirs-1')])
    cloud.onPull = () => {
      vi.setSystemTime(Date.now() + 1000)
      otherDevice(e => [...e, extra('theirs-2')])
    }
    logHere('mine')
    await vi.advanceTimersByTimeAsync(2000)

    expect(cloudIds()).toEqual(['base', 'mine', 'theirs-1', 'theirs-2'])
    expect(localIds()).toEqual(['base', 'mine', 'theirs-1', 'theirs-2'])
  })

  it('syncs deletions both ways without resurrecting anything', async () => {
    logHere('second')
    await vi.advanceTimersByTimeAsync(2000)
    otherDevice(e => e.filter(x => x.id !== 'base'))
    await vi.advanceTimersByTimeAsync(1000)
    deleteHere('second')
    await vi.advanceTimersByTimeAsync(2000)

    expect(cloudIds()).toEqual([])
    expect(localIds()).toEqual([])
  })

  it('does not resurrect a deleted workout when the write that added it was never confirmed', async () => {
    cloud.loseNextResponse = true
    logHere('mine')
    await vi.advanceTimersByTimeAsync(1500)
    expect(cloudIds()).toEqual(['base', 'mine'])
    deleteHere('mine')
    await vi.advanceTimersByTimeAsync(10_000)

    expect(cloudIds()).toEqual(['base'])
    expect(localIds()).toEqual(['base'])
    expect(getConflictBackup()).toBeNull()
  })

  it('remembers offline additions and deletions across an app restart', async () => {
    cloud.offline = true
    deleteHere('base')
    logHere('mine')
    await vi.advanceTimersByTimeAsync(2000)
    unsubscribe()
    __resetSyncStateForTests() // in-memory sync state is gone; localStorage survives

    otherDevice(e => [...e, extra('theirs')])
    cloud.offline = false
    unsubscribe = subscribeStores()
    await syncOnLogin()

    expect(cloudIds()).toEqual(['mine', 'theirs'])
    expect(localIds()).toEqual(['mine', 'theirs'])
  })

  it('does not overwrite changes synced by another tab sharing localStorage', async () => {
    otherDevice(e => [...e, extra('other-tab')])
    const meta = JSON.parse(storage.get('wpt_sync_meta')!)
    meta.stores.wpt_history = { dirty: false, cloudAt: cloudRow().updated_at }
    storage.set('wpt_sync_meta', JSON.stringify(meta))
    logHere('mine')
    await vi.advanceTimersByTimeAsync(2000)

    expect(cloudIds()).toEqual(['base', 'mine', 'other-tab'])
  })
})
