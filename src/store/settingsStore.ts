import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { format } from 'date-fns'
import { DEFAULT_WEEKLY_GOALS, withGoal, type WeekCounts, type WeeklyGoal } from '../lib/weeklyGoals'
import { DEFAULT_EQUIPMENT, type EquipmentLocation, type EquipmentProfile } from '../lib/equipment'

interface SettingsState {
  startDelaySeconds: number
  setStartDelay: (s: number) => void
  autoAdvanceSegments: boolean
  setAutoAdvanceSegments: (enabled: boolean) => void
  /** When on, the active workout tracker opens in single-set focus mode. */
  focusMode: boolean
  setFocusMode: (enabled: boolean) => void
  /** Extra rest added after a work set that falls short of its target reps (0 = off). */
  missedRepsExtraRestSeconds: number
  setMissedRepsExtraRest: (s: number) => void
  /** Changeover between superset exercises before the full rest; null = full rest after every set. */
  supersetRestSeconds: number | null
  setSupersetRest: (s: number | null) => void
  /** Calendar week start day: 0 = Sunday (US default), 1 = Monday (ISO/international). */
  weekStartsOn: 0 | 1
  setWeekStartsOn: (day: 0 | 1) => void
  /** Weekly targets over time, oldest first; the last one is current. */
  weeklyGoals: WeeklyGoal[]
  setWeeklyGoal: (patch: Partial<WeekCounts>) => void
  /** Equipment available at each location; drives which weights are offered/pre-filled. */
  equipment: Record<EquipmentLocation, EquipmentProfile>
  setEquipment: (location: EquipmentLocation, patch: Partial<EquipmentProfile>) => void
  /** Profile used for workouts that don't specify a location. */
  defaultEquipmentLocation: EquipmentLocation
  setDefaultEquipmentLocation: (location: EquipmentLocation) => void
  /** Equipment for a workout's location, or the default one when it doesn't name home or gym. */
  equipmentFor: (location?: string | null) => EquipmentProfile
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      startDelaySeconds: 0,
      setStartDelay: (s) => set({ startDelaySeconds: s }),
      autoAdvanceSegments: true,
      setAutoAdvanceSegments: (enabled) => set({ autoAdvanceSegments: enabled }),
      focusMode: false,
      setFocusMode: (enabled) => set({ focusMode: enabled }),
      missedRepsExtraRestSeconds: 30,
      setMissedRepsExtraRest: (s) => set({ missedRepsExtraRestSeconds: s }),
      supersetRestSeconds: 15,
      setSupersetRest: (s) => set({ supersetRestSeconds: s }),
      weekStartsOn: 0,
      setWeekStartsOn: (day) => set({ weekStartsOn: day }),
      weeklyGoals: DEFAULT_WEEKLY_GOALS,
      setWeeklyGoal: (patch) => set({ weeklyGoals: withGoal(get().weeklyGoals, patch, format(new Date(), 'yyyy-MM-dd')) }),
      equipment: DEFAULT_EQUIPMENT,
      setEquipment: (location, patch) => set({
        equipment: { ...get().equipment, [location]: { ...get().equipment[location], ...patch } },
      }),
      defaultEquipmentLocation: 'gym',
      setDefaultEquipmentLocation: (location) => set({ defaultEquipmentLocation: location }),
      equipmentFor: (location) => get().equipment[location === 'home' || location === 'gym' ? location : get().defaultEquipmentLocation],
    }),
    {
      name: 'wpt_settings',
      version: 3,
      migrate: migrateSettingsState,
    },
  ),
)

/** @internal Exported only for unit testing. */
export function migrateSettingsState(persisted: unknown, _fromVersion: number): SettingsState {
  const s = (persisted ?? {}) as Partial<SettingsState>
  return {
    ...s,
    startDelaySeconds: s.startDelaySeconds ?? 0,
    autoAdvanceSegments: s.autoAdvanceSegments ?? true,
    focusMode: s.focusMode ?? false,
    missedRepsExtraRestSeconds: s.missedRepsExtraRestSeconds ?? 30,
    supersetRestSeconds: s.supersetRestSeconds === undefined ? 15 : s.supersetRestSeconds,
    weekStartsOn: s.weekStartsOn ?? 0,
    weeklyGoals: s.weeklyGoals?.length ? s.weeklyGoals : DEFAULT_WEEKLY_GOALS,
    equipment: {
      home: { ...DEFAULT_EQUIPMENT.home, ...s.equipment?.home },
      gym: { ...DEFAULT_EQUIPMENT.gym, ...s.equipment?.gym },
    },
    defaultEquipmentLocation: s.defaultEquipmentLocation ?? 'gym',
  } as SettingsState
}
