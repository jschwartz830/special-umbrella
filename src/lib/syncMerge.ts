/**
 * Item-level three-way merge for synced stores.
 *
 * Each store is one JSON blob in the cloud, so two devices that both changed
 * it would otherwise overwrite each other. Here a blob is split into items (one
 * history entry, one outcome, one setting, ...) and merged item by item against a
 * fingerprint of the last state both sides agreed on, which is what tells
 * "added on the other device" apart from "deleted on this one".
 */

export type StoreData = Record<string, unknown>

type FieldShape =
  /** Array whose items are identified by `key`. Items sharing a key merge as one unit. */
  | { kind: 'list'; key: (item: never) => string }
  /** Object keyed by id. `depth: 2` also merges the entries of each value separately. */
  | { kind: 'map'; depth?: 1 | 2 }

export interface MergeSpec {
  /** Fields not listed here are treated as a single value. */
  fields: Record<string, FieldShape>
  /** Restore cross-item invariants after a merge. */
  fixup?: (merged: StoreData) => StoreData
}

/** Item path → content hash. */
export type Snapshot = Record<string, string>

const byId = { kind: 'list', key: (item: { id: string }) => item.id } as const
const map = { kind: 'map' } as const

export const MERGE_SPECS: Record<string, MergeSpec> = {
  wpt_history: {
    fields: {
      // One rotation entry per plan per date, whatever its id.
      entries: { kind: 'list', key: (e: { planId: string; calendarDate: string }) => `${e.planId}__${e.calendarDate}` },
      overrides: byId,
      extraEntries: byId,
    },
  },
  wpt_outcomes: { fields: { outcomes: map, progressionStates: map, ladderStates: map } },
  wpt_plans: { fields: { plans: map }, fixup: reconcileActivePlan },
  wpt_program_vars: { fields: { vars: { kind: 'map', depth: 2 } } },
  wpt_exercise_history: {
    fields: {
      // Re-logging a workout regenerates all of its records with new ids.
      records: { kind: 'list', key: (r: { workoutInstanceId: string }) => r.workoutInstanceId },
    },
  },
  wpt_mobility: { fields: { completions: map, customTemplates: byId } },
  wpt_settings: {
    fields: { equipment: map, weeklyGoals: { kind: 'list', key: (g: { from: string }) => g.from } },
    fixup: sortWeeklyGoals,
  },
}

const NO_SPEC: MergeSpec = { fields: {} }

/** The last weekly goal is the current one, so merged goals must be back in date order. */
function sortWeeklyGoals(merged: StoreData): StoreData {
  if (!Array.isArray(merged.weeklyGoals)) return merged
  const goals = merged.weeklyGoals as { from: string }[]
  return { ...merged, weeklyGoals: [...goals].sort((a, b) => a.from.localeCompare(b.from)) }
}

/** Two devices may each have activated a different plan; only `activePlanId` may stay active. */
function reconcileActivePlan(merged: StoreData): StoreData {
  const plans = (merged.plans ?? {}) as Record<string, { status?: string }>
  const wanted = merged.activePlanId as string | null | undefined
  const activePlanId = wanted && plans[wanted] && plans[wanted].status !== 'archived' ? wanted : null
  return {
    ...merged,
    activePlanId,
    plans: Object.fromEntries(Object.entries(plans).map(([id, plan]) => {
      if (id === activePlanId) return [id, plan.status === 'active' ? plan : { ...plan, status: 'active' }]
      return [id, plan.status === 'active' ? { ...plan, status: 'inactive' } : plan]
    })),
  }
}

// ─── Hashing ────────────────────────────────────────────────────────────────

/** JSON with sorted keys: Postgres jsonb doesn't preserve key order. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  )
}

/** cyrb53: fast 53-bit non-cryptographic hash. */
function hash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

// ─── Items ──────────────────────────────────────────────────────────────────

interface Item {
  path: string[]
  /** For list fields, every array element sharing the key. */
  value: unknown
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function toItems(spec: MergeSpec, data: StoreData): Map<string, Item> {
  const items = new Map<string, Item>()
  const add = (path: string[], value: unknown) => {
    if (value !== undefined) items.set(JSON.stringify(path), { path, value })
  }
  for (const [field, value] of Object.entries(data)) {
    const shape = spec.fields[field]
    if (shape?.kind === 'list') {
      if (!Array.isArray(value)) continue // malformed: nothing to keep
      const groups = new Map<string, unknown[]>()
      for (const el of value) {
        const key = String(shape.key(el as never))
        const group = groups.get(key)
        if (group) group.push(el)
        else groups.set(key, [el])
      }
      groups.forEach((group, key) => add([field, key], group))
    } else if (shape?.kind === 'map') {
      if (!isObject(value)) continue
      for (const [key, entry] of Object.entries(value)) {
        if (shape.depth === 2 && isObject(entry) && Object.keys(entry).length > 0) {
          for (const [subKey, sub] of Object.entries(entry)) add([field, key, subKey], sub)
        } else {
          add([field, key], entry)
        }
      }
    } else {
      add([field], value)
    }
  }
  return items
}

function createdTime(item: unknown): string {
  const t = item as { createdAt?: string; appliedAt?: string } | null
  return t?.createdAt ?? t?.appliedAt ?? ''
}

function fromItems(spec: MergeSpec, items: Item[], fieldNames: Set<string>): StoreData {
  const data: StoreData = {}
  // Emit containers even when empty, so applying the result clears deleted items.
  for (const field of fieldNames) {
    const kind = spec.fields[field]?.kind
    if (kind === 'list') data[field] = []
    else if (kind === 'map') data[field] = {}
  }
  for (const { path: [field, key, subKey], value } of items) {
    if (key === undefined) {
      data[field] = value
    } else if (spec.fields[field].kind === 'list') {
      (data[field] as unknown[]).push(...(value as unknown[]))
    } else if (subKey === undefined) {
      (data[field] as Record<string, unknown>)[key] ??= value
    } else {
      const outer = data[field] as Record<string, Record<string, unknown>>
      outer[key] = { ...outer[key], [subKey]: value }
    }
  }
  for (const [field, shape] of Object.entries(spec.fields)) {
    // Stores append as things are logged; keep merged lists in that order.
    if (shape.kind === 'list' && data[field]) {
      (data[field] as unknown[]).sort((a, b) => createdTime(a).localeCompare(createdTime(b)))
    }
  }
  return data
}

// ─── Public API ─────────────────────────────────────────────────────────────

export function snapshotStore(name: string, data: StoreData): Snapshot {
  const snapshot: Snapshot = {}
  toItems(MERGE_SPECS[name] ?? NO_SPEC, data).forEach((item, path) => {
    snapshot[path] = hash(canonicalJson(item.value))
  })
  return snapshot
}

export function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => a[k] === b[k])
}

export interface MergeResult {
  data: StoreData
  /** True when both sides changed the same item differently and one version was dropped. */
  conflict: boolean
}

/**
 * Merge two versions of a store. `base` is the last state both sides shared, or
 * null if unknown, in which case nothing is treated as deleted.
 *
 * An item changed on one side only takes that change. If one side edited an item
 * the other deleted, the edit is kept. If both edited it, `prefer` wins.
 */
export function mergeStore(
  name: string,
  base: Snapshot | null,
  local: StoreData,
  cloud: StoreData,
  prefer: 'local' | 'cloud',
): MergeResult {
  const spec = MERGE_SPECS[name] ?? NO_SPEC
  const localItems = toItems(spec, local)
  const cloudItems = toItems(spec, cloud)
  const localHash = snapshotStore(name, local)
  const cloudHash = snapshotStore(name, cloud)

  const kept: Item[] = []
  let conflict = false
  for (const path of new Set([...localItems.keys(), ...cloudItems.keys()])) {
    const l = localItems.get(path)
    const c = cloudItems.get(path)
    let winner: Item | undefined
    if (localHash[path] === cloudHash[path]) winner = l
    else if (base && localHash[path] === base[path]) winner = c
    else if (base && cloudHash[path] === base[path]) winner = l
    else if (!l || !c) winner = l ?? c
    else {
      conflict = true
      winner = prefer === 'local' ? l : c
    }
    if (winner) kept.push(winner)
  }

  const merged = fromItems(spec, kept, new Set([...Object.keys(local), ...Object.keys(cloud)]))
  return { data: spec.fixup ? spec.fixup(merged) : merged, conflict }
}
