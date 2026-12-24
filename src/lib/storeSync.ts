import { supabase } from './supabase'
import { useHistoryStore, migrateHistoryState } from '../store/historyStore'
import { useOutcomeStore, migrateOutcomeState } from '../store/outcomeStore'
import { usePlanStore, migratePlanState } from '../store/planStore'
import { useProgramStore, migrateProgramState } from '../store/programStore'
import { useExerciseHistoryStore, migrateExerciseHistoryState } from '../store/exerciseHistoryStore'
import { migrateMobilityState, useMobilityStore } from '../store/mobilityStore'
import { useSettingsStore, migrateSettingsState } from '../store/settingsStore'
import { useSyncStatusStore, type SyncStatus } from '../store/syncStatusStore'
import { mergeStore, sameSnapshot, snapshotStore, type Snapshot, type StoreData } from './syncMerge'

type AnyStore = {
  getState: () => Record<string, unknown>
  setState: (state: Record<string, unknown>) => void
  subscribe: (listener: (state: Record<string, unknown>) => void) => () => void
}

type MigrateFn = (data: unknown) => unknown

export const STORES: { name: string; store: AnyStore; migrate?: MigrateFn }[] = [
  {
    name: 'wpt_history',
    store: useHistoryStore as unknown as AnyStore,
    // Always apply from version 0 — idempotent for already-migrated data.
    // Extras that already have `source` defined are unchanged; only
    // undefined-source entries get patched to 'history', preventing the Undo
    // handler from silently deleting user-added extras.
    migrate: (data) => migrateHistoryState(data, 0),
  },
  {
    name: 'wpt_outcomes',
    store: useOutcomeStore as unknown as AnyStore,
    // Backfills outcomes and progressionStates to their empty-object defaults
    // when cloud data predates one of those fields being added to the schema.
    migrate: (data) => migrateOutcomeState(data, 0),
  },
  {
    name: 'wpt_plans',
    store: usePlanStore as unknown as AnyStore,
    // Normalises legacy slot types (weightlifting → weights, long_run → run,
    // recovery_run → run, rest → other) and derives location / focus from
    // deprecated `tags` field.
    migrate: (data) => migratePlanState(data),
  },
  {
    name: 'wpt_program_vars',
    store: useProgramStore as unknown as AnyStore,
    // Backfills vars to its empty-object default when cloud data predates the
    // field or was saved by an older version before migrateProgramState existed.
    migrate: (data) => migrateProgramState(data, 0),
  },
  {
    name: 'wpt_exercise_history',
    store: useExerciseHistoryStore as unknown as AnyStore,
    // Backfills records to its empty-array default when cloud data predates the
    // field or was saved by an older version before migrateExerciseHistoryState existed.
    migrate: (data) => migrateExerciseHistoryState(data, 0),
  },
  {
    name: 'wpt_mobility',
    store: useMobilityStore as unknown as AnyStore,
    // Cloud data bypasses Zustand persist's migration hook, so run the full
    // mobility migration before hydrating the live store.
    migrate: (data) => migrateMobilityState(data, 0),
  },
  {
    name: 'wpt_settings',
    store: useSettingsStore as unknown as AnyStore,
    // Backfills any new settings fields that weren't present in older cloud
    // snapshots. The persist middleware only runs migrate() on localStorage
    // reads; direct setState (used here after cloud hydration) bypasses it,
    // so we run the same migration explicitly.
    migrate: (data) => migrateSettingsState(data, 0),
  },
]


export function serializeState(state: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(state).filter(([, v]) => typeof v !== 'function'),
  )
}

// ─── Sync metadata ──────────────────────────────────────────────────────────
//
// Persisted per device so unsynced changes survive a closed tab or a killed
// PWA (iOS rarely fires beforeunload). For each store we remember:
//   dirty     — local has changes the cloud doesn't have yet
//   changedAt — when the most recent local change happened
//   cloudAt   — the cloud row's updated_at as of our last successful pull/push
//
// cloudAt is the version our local copy is based on. Writes are conditional on
// the cloud row still being at that version, so a device can never overwrite
// changes it hasn't seen; it pulls, merges item by item and tries again.
//
// The base snapshot (a hash per item as of cloudAt) lets that merge tell items
// added on another device apart from items deleted on this one.

const TABLE = 'workout_user_store_data'
const META_KEY = 'wpt_sync_meta'
const BASE_KEY_PREFIX = 'wpt_sync_base_'
const CONFLICT_BACKUP_KEY = 'wpt_sync_conflict_backup'

interface StoreMeta {
  dirty: boolean
  changedAt?: string
  cloudAt?: string
}

interface SyncMeta {
  userId?: string
  stores: Record<string, StoreMeta>
}

// Fallback when localStorage is unavailable (tests, private mode).
const memoryStorage = new Map<string, string>()

function readStorage(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key)
  } catch { /* blocked */ }
  return memoryStorage.get(key) ?? null
}

function writeStorage(key: string, value: string): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value)
      return true
    }
  } catch {
    return false
  }
  memoryStorage.set(key, value)
  return true
}

function readMeta(): SyncMeta {
  try {
    const raw = readStorage(META_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as SyncMeta
      if (parsed && typeof parsed === 'object' && parsed.stores) return parsed
    }
  } catch { /* corrupt — start fresh */ }
  return { stores: {} }
}

// Kept in memory because it describes *this tab's* copy of the data. Another tab
// may sync newer data and write newer metadata to the shared localStorage; if we
// adopted that, our stale copy would look up to date and overwrite the cloud.
let metaCache: SyncMeta | null = null
const baseCache = new Map<string, Snapshot | null>()

function loadMeta(): SyncMeta {
  metaCache ??= readMeta()
  return metaCache
}

function saveMeta(meta: SyncMeta): void {
  metaCache = meta
  writeStorage(META_KEY, JSON.stringify(meta))
}

function updateStoreMeta(name: string, patch: Partial<StoreMeta>): void {
  const meta = loadMeta()
  meta.stores[name] = { ...(meta.stores[name] ?? { dirty: false }), ...patch }
  // Only touch this store's entry on disk: it goes with the state this tab just persisted.
  const onDisk = readMeta()
  writeStorage(META_KEY, JSON.stringify({
    userId: meta.userId,
    stores: { ...onDisk.stores, [name]: meta.stores[name] },
  }))
}

/** Hashes of the store as of its `cloudAt`, or null if we don't have them. */
function loadBase(name: string): Snapshot | null {
  const cached = baseCache.get(name)
  if (cached !== undefined) return cached
  let base: Snapshot | null = null
  try {
    const raw = readStorage(BASE_KEY_PREFIX + name)
    const parsed = raw ? JSON.parse(raw) as { cloudAt?: string; items?: Snapshot } : null
    // A snapshot of any other version would make the merge infer wrong deletions.
    if (parsed?.items && parsed.cloudAt && parsed.cloudAt === loadMeta().stores[name]?.cloudAt) base = parsed.items
  } catch { /* corrupt — merge without a base */ }
  baseCache.set(name, base)
  return base
}

/** Record that the cloud holds `items` at version `cloudAt`, and that local is based on it. */
function setSyncedVersion(name: string, cloudAt: string | undefined, items: Snapshot | null, dirty: boolean): void {
  baseCache.set(name, items)
  updateStoreMeta(name, { cloudAt, dirty })
  writeStorage(BASE_KEY_PREFIX + name, JSON.stringify({ cloudAt, items }))
}

function parseTime(iso: string | undefined | null): number {
  if (!iso) return NaN
  return Date.parse(iso)
}

export interface ConflictBackup {
  savedAt: string
  stores: Record<string, unknown>
}

/** The losing side of the most recent sync conflict, if one was saved. */
export function getConflictBackup(): ConflictBackup | null {
  try {
    const raw = readStorage(CONFLICT_BACKUP_KEY)
    return raw ? (JSON.parse(raw) as ConflictBackup) : null
  } catch {
    return null
  }
}

export function clearConflictBackup(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(CONFLICT_BACKUP_KEY)
  } catch { /* blocked */ }
  memoryStorage.delete(CONFLICT_BACKUP_KEY)
  useSyncStatusStore.setState({ conflictBackupAt: null })
}

/**
 * When a whole-store conflict forces us to discard one side, keep a copy of
 * the discarded data so it can be downloaded from Settings and re-imported.
 */
function saveConflictBackup(name: string, data: unknown): void {
  const existing = getConflictBackup()
  const savedAt = new Date().toISOString()
  const backup: ConflictBackup = {
    savedAt,
    stores: { ...(existing?.stores ?? {}), [name]: data },
  }
  if (writeStorage(CONFLICT_BACKUP_KEY, JSON.stringify(backup))) {
    useSyncStatusStore.setState({ conflictBackupAt: savedAt })
  } else {
    console.error('[storeSync] could not save conflict backup for', name)
  }
}

// ─── Module state ───────────────────────────────────────────────────────────

/** True while cloud data is being applied, so it isn't marked as a local change. */
let hydrating = false
/** True once a pull has succeeded this session; pushes wait for it. */
let reconciled = false
/** Bumped on every local change, so a push only clears `dirty` if nothing changed meanwhile. */
const changeSeq = new Map<string, number>()
/**
 * The last write per store whose response we never got. If the cloud turns out to
 * be at that version, the write landed and is our own, not another device's.
 */
const unconfirmedPush = new Map<string, { cloudAt: string; items: Snapshot }>()
let retryTimer: ReturnType<typeof setTimeout> | undefined
let retryAttempt = 0
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000]

/** Test-only: reset module state between tests. */
export function __resetSyncStateForTests(): void {
  hydrating = false
  reconciled = false
  changeSeq.clear()
  unconfirmedPush.clear()
  metaCache = null
  baseCache.clear()
  if (retryTimer !== undefined) clearTimeout(retryTimer)
  retryTimer = undefined
  retryAttempt = 0
  syncQueue = Promise.resolve()
  memoryStorage.clear()
  useSyncStatusStore.setState({ status: 'idle', lastSyncedAt: null, lastError: null, conflictBackupAt: null })
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

function setStatus(status: SyncStatus, lastError: string | null = null): void {
  useSyncStatusStore.setState(
    status === 'synced'
      ? { status, lastError: null, lastSyncedAt: new Date().toISOString() }
      : { status, lastError },
  )
}

type StoreEntry = (typeof STORES)[number]

function dirtyStores(): StoreEntry[] {
  const { stores } = loadMeta()
  return STORES.filter(({ name }) => stores[name]?.dirty)
}

function anyDirty(): boolean {
  return dirtyStores().length > 0
}

function setFailureStatus(message: string): void {
  setStatus(isOffline() ? 'offline' : 'error', message)
}

async function getUserId(): Promise<string | null> {
  // getSession() reads the locally cached session, so it works offline;
  // getUser() makes a network round-trip and returns null when offline,
  // which used to make pushes silently no-op.
  const { data: { session } } = await supabase.auth.getSession()
  return session?.user?.id ?? null
}

type SyncResult = 'ok' | 'conflict' | 'failed'

function combineResults(results: SyncResult[]): SyncResult {
  if (results.includes('failed')) return 'failed'
  return results.includes('conflict') ? 'conflict' : 'ok'
}

/** Current-schema form of a store's data, so local and cloud copies hash alike. */
function normalize(entry: StoreEntry, data: unknown): StoreData {
  return (entry.migrate ? entry.migrate(data) : data) as StoreData
}

/** A timestamp that is always later than the version it replaces, even if this clock is slow. */
function nextVersion(previous: string | undefined): string {
  const prev = parseTime(previous)
  return new Date(Number.isNaN(prev) ? Date.now() : Math.max(Date.now(), prev + 1)).toISOString()
}

const UNIQUE_VIOLATION = '23505'

/**
 * Write the store's current state, but only if the cloud row is still the version
 * we last saw. Returns 'conflict' (and forces a pull) if it isn't. Never throws.
 */
async function pushStore(entry: StoreEntry): Promise<SyncResult> {
  const { name } = entry
  let attempt: { cloudAt: string; items: Snapshot } | undefined
  /** The write may or may not have landed: remember it, and pull to find out before writing again. */
  const fail = (message: string): SyncResult => {
    console.error('[storeSync] pushStore failed for', name, ':', message)
    if (attempt) {
      unconfirmedPush.set(name, attempt)
      reconciled = false
    }
    setFailureStatus(message)
    return 'failed'
  }
  try {
    const userId = await getUserId()
    if (!userId) return 'failed'

    const seqAtStart = changeSeq.get(name) ?? 0
    const data = serializeState(entry.store.getState())
    const items = snapshotStore(name, normalize(entry, data))
    const known = loadMeta().stores[name]?.cloudAt
    const updatedAt = nextVersion(known)
    attempt = { cloudAt: updatedAt, items }

    const { data: written, error } = known
      ? await supabase.from(TABLE)
        .update({ data, updated_at: updatedAt })
        .eq('user_id', userId)
        .eq('store_name', name)
        .eq('updated_at', known)
        .select('updated_at')
      : await supabase.from(TABLE)
        .insert({ user_id: userId, store_name: name, data, updated_at: updatedAt })
        .select('updated_at')

    if (error && error.code !== UNIQUE_VIOLATION) return fail(error.message)
    if (error || !written || written.length === 0) {
      reconciled = false
      return 'conflict'
    }

    const editedMeanwhile = (changeSeq.get(name) ?? 0) !== seqAtStart
    setSyncedVersion(name, (written[0] as { updated_at: string }).updated_at, items, editedMeanwhile)
    return 'ok'
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err))
  }
}

function scheduleRetry(): void {
  if (retryTimer !== undefined) return
  const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)]
  retryAttempt++
  retryTimer = setTimeout(() => {
    retryTimer = undefined
    void syncNow()
  }, delay)
}

function cancelRetry(): void {
  if (retryTimer !== undefined) clearTimeout(retryTimer)
  retryTimer = undefined
}

/** Push every store flagged dirty. */
async function pushDirtyStores(): Promise<SyncResult> {
  return combineResults(await Promise.all(dirtyStores().map(pushStore)))
}

function applyToStore(entry: StoreEntry, data: StoreData): void {
  hydrating = true
  try {
    entry.store.setState(data)
  } finally {
    hydrating = false
  }
  changeSeq.set(entry.name, (changeSeq.get(entry.name) ?? 0) + 1)
}

interface CloudRow {
  store_name: string
  data: unknown
  updated_at?: string | null
}

/** Bring one store in line with its cloud row, leaving it dirty if it needs pushing. */
function reconcileStore(entry: StoreEntry, row: CloudRow): void {
  const { name } = entry
  const cloudAt = row.updated_at ?? undefined
  const cloudTime = parseTime(cloudAt)

  // Our own write whose confirmation got lost: not another device's change.
  const own = unconfirmedPush.get(name)
  unconfirmedPush.delete(name)
  if (own && parseTime(own.cloudAt) === cloudTime) {
    setSyncedVersion(name, cloudAt, own.items, loadMeta().stores[name]?.dirty ?? false)
  }

  const meta = loadMeta().stores[name] ?? { dirty: false }
  const base = loadBase(name)
  // Unknown timestamps (NaN) count as changed. Any difference counts, not just a
  // later time: the other device's clock may be behind ours.
  const cloudChanged = cloudTime !== parseTime(meta.cloudAt)
  if (!cloudChanged && base) return

  // Migrate before use so cloud data stored by an older app version is in the
  // current schema — the persist middleware only runs migrate() on localStorage
  // reads, not direct setState.
  const cloud = normalize(entry, row.data)
  const cloudItems = snapshotStore(name, cloud)
  const local = normalize(entry, serializeState(entry.store.getState()))

  if (!cloudChanged) {
    // First sync since snapshots were introduced. Any difference from the version
    // we last synced is a local edit, including ones older builds failed to flag.
    const dirty = meta.dirty || !sameSnapshot(cloudItems, snapshotStore(name, local))
    setSyncedVersion(name, cloudAt, cloudItems, dirty)
    return
  }

  if (!meta.dirty) {
    applyToStore(entry, cloud)
    setSyncedVersion(name, cloudAt, cloudItems, false)
    return
  }

  // Both sides changed. Items only one side touched merge cleanly; where both
  // changed the same item the newer write wins and the other copy is saved.
  const prefer = parseTime(meta.changedAt) > cloudTime ? 'local' : 'cloud'
  const merged = mergeStore(name, base, local, cloud, prefer)
  if (merged.conflict) saveConflictBackup(name, prefer === 'local' ? row.data : local)
  applyToStore(entry, merged.data)
  setSyncedVersion(name, cloudAt, cloudItems, !sameSnapshot(cloudItems, snapshotStore(name, merged.data)))
}

/** Pull cloud rows, reconcile each store with its row, then push what's left over. */
async function reconcile(): Promise<SyncResult> {
  let rows: CloudRow[]
  let userId: string | null
  try {
    userId = await getUserId()
    if (!userId) return 'failed'
    setStatus('syncing')
    const { data, error: fetchError } = await supabase
      .from(TABLE)
      .select('store_name, data, updated_at')
      .eq('user_id', userId)
    if (fetchError) {
      console.error('[storeSync] reconcile fetch failed:', fetchError.message)
      setFailureStatus(fetchError.message)
      return 'failed'
    }
    rows = data ?? []
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[storeSync] reconcile fetch threw:', message)
    setFailureStatus(message)
    return 'failed'
  }

  // Metadata from a different account says nothing about this one.
  const meta = loadMeta()
  // Unowned metadata (written before the first successful pull) is adopted.
  if (meta.userId !== userId) {
    if (meta.userId !== undefined) {
      baseCache.clear()
      unconfirmedPush.clear()
    }
    saveMeta(meta.userId === undefined ? { ...meta, userId } : { userId, stores: {} })
  }

  for (const entry of STORES) {
    const row = rows.find(r => r.store_name === entry.name)
    if (row?.data && typeof row.data === 'object') {
      reconcileStore(entry, row)
      continue
    }
    // Nothing usable in the cloud. On first-ever login (no rows at all) every
    // store goes up as the initial backup; otherwise only unsynced changes do.
    const dirty = rows.length === 0 || (loadMeta().stores[entry.name]?.dirty ?? false)
    setSyncedVersion(entry.name, row?.updated_at ?? undefined, null, dirty)
  }

  reconciled = true
  return pushDirtyStores()
}

/** Runs are serialised so two reconciles never race each other. */
let syncQueue: Promise<void> = Promise.resolve()

/**
 * Reconcile if we haven't yet this session, otherwise push anything dirty.
 * Sets the status indicator and schedules a retry on failure.
 */
function syncNow(): Promise<void> {
  syncQueue = syncQueue.then(runSync, runSync)
  return syncQueue
}

/** Pull-merge-push rounds before backing off when another device keeps writing. */
const MAX_CONFLICT_ROUNDS = 4

async function runSync(): Promise<void> {
  let result: SyncResult = 'conflict'
  for (let round = 0; result === 'conflict' && round < MAX_CONFLICT_ROUNDS; round++) {
    result = reconciled ? await pushDirtyStores() : await reconcile()
  }
  if (result === 'ok') {
    retryAttempt = 0
    cancelRetry()
    // Still dirty only if an edit landed mid-push; its debounce timer will push it.
    setStatus(anyDirty() ? 'pending' : 'synced')
    return
  }
  const { status, lastError } = useSyncStatusStore.getState()
  if (status !== 'offline' && status !== 'error') setFailureStatus(lastError ?? 'Sync incomplete')
  scheduleRetry()
}

/**
 * Called on login, after subscribeStores() so that edits made while the first
 * pull is in flight are tracked and merged rather than overwritten.
 */
export function syncOnLogin(): Promise<void> {
  reconciled = false
  return syncNow()
}

const FOREGROUND_RECONCILE_MIN_MS = 30_000

/** Subscribe to all stores, debounce-push changes, and keep in step with the cloud. */
export function subscribeStores(): () => void {
  const unsubscribers: (() => void)[] = []
  // Track pending debounced timeouts so we can flush them on page hide/unload.
  const pendingByStore = new Map<string, ReturnType<typeof setTimeout>>()
  let lastReconcileAt = Date.now()
  let active = true

  for (const { name, store } of STORES) {
    const unsub = store.subscribe(() => {
      if (hydrating) return
      // Mark dirty synchronously so the change is remembered even if the
      // page dies before the debounced push fires.
      changeSeq.set(name, (changeSeq.get(name) ?? 0) + 1)
      updateStoreMeta(name, { dirty: true, changedAt: new Date().toISOString() })
      if (useSyncStatusStore.getState().status !== 'offline') setStatus('pending')

      const prev = pendingByStore.get(name)
      if (prev !== undefined) clearTimeout(prev)
      pendingByStore.set(
        name,
        setTimeout(() => {
          pendingByStore.delete(name)
          void syncNow()
        }, 1500),
      )
    })

    unsubscribers.push(unsub)
  }

  /** Push pending changes immediately (page hidden/unloading, back online). */
  function flushPending(): Promise<unknown> {
    if (!active) return Promise.resolve()
    if (pendingByStore.size === 0 && !anyDirty()) return Promise.resolve()
    pendingByStore.forEach(id => clearTimeout(id))
    pendingByStore.clear()
    return syncNow()
  }
  const handleHide = () => { void flushPending() }

  function handleVisibility() {
    if (typeof document === 'undefined') return
    if (document.visibilityState === 'hidden') {
      void flushPending()
    } else if (Date.now() - lastReconcileAt >= FOREGROUND_RECONCILE_MIN_MS) {
      // Back in the foreground: pick up changes made on other devices.
      lastReconcileAt = Date.now()
      void pullFresh()
    }
  }

  async function pullFresh() {
    if (!active) return
    // Pull first: the merge keeps unsynced local changes and pushes them after.
    reconciled = false
    await syncNow()
  }

  function handleOnline() {
    lastReconcileAt = Date.now()
    void pullFresh()
  }

  // beforeunload is unreliable on iOS/PWAs; pagehide and visibilitychange
  // are the events that actually fire when the app is backgrounded or closed.
  window.addEventListener('beforeunload', handleHide)
  window.addEventListener('pagehide', handleHide)
  window.addEventListener('online', handleOnline)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', handleVisibility)

  // Anything left dirty from a previous session (e.g. app killed offline)
  // goes up now rather than waiting for the next edit.
  if (anyDirty()) void syncNow()

  return () => {
    active = false
    unsubscribers.forEach(u => u())
    window.removeEventListener('beforeunload', handleHide)
    window.removeEventListener('pagehide', handleHide)
    window.removeEventListener('online', handleOnline)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', handleVisibility)
    pendingByStore.forEach(id => clearTimeout(id))
    pendingByStore.clear()
    cancelRetry()
  }
}
