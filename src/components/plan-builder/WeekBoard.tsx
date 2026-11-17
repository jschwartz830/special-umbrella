import { useEffect, useMemo, useRef } from 'react'
import type { PlanDay, WorkoutSlot } from '../../types'
import type { ExerciseSpec, ProgramMeta } from '../../types/program'
import { materializeDay } from '../../engine/programWeeks'
import { resolveLoad } from '../../lib/expressionEval'

interface Props {
  days: PlanDay[]
  meta: ProgramMeta
  weeks: number
  currentWeek: number | null
  /** Current lift values (programStore over the plan's starting vars). */
  vars: Record<string, number>
}

function loadText(load: string | undefined, vars: Record<string, number>): string {
  if (!load) return ''
  const t = load.trim()
  if (/^(bw|bodyweight)$/i.test(t)) return 'BW'
  const v = resolveLoad(t, { vars })
  return v != null && v > 0 ? `${v}lb` : ''
}

/** "3×8-10 · 130lb" for one exercise as it applies that week. */
export function exerciseLine(ex: ExerciseSpec, vars: Record<string, number>): string {
  const setList = Array.isArray(ex.sets) ? ex.sets.filter(s => !s.isWarmup) : null
  let sets = setList ? setList.length : typeof ex.sets === 'number' ? ex.sets : 3
  if (ex.deloadSets != null) sets = Math.min(sets, ex.deloadSets)
  const reps = ex.reps ?? setList?.[0]?.reps ?? setList?.[0]?.duration ?? ex.duration ?? ''
  const load = loadText(ex.load ?? setList?.[0]?.load, vars)
  return [`${sets}×${reps}`, load].filter(Boolean).join(' · ')
}

function slotLine(slot: WorkoutSlot): string {
  const bits: string[] = []
  const mins = slot.durationMin ?? slot.targetDuration ?? slot.targetTime
  if (mins) bits.push(`${mins} min`)
  const segs = (slot.segments ?? []).map(s => [s.reps && `${s.reps}×`, s.duration ?? s.distance].filter(Boolean).join('')).filter(Boolean)
  if (segs.length) bits.push(segs.join(' + '))
  return bits.join(' · ')
}

interface Row { key: string; name: string; detail: string }
interface DayView { label: string; slots: Array<{ name: string; detail: string; deload: boolean; rows: Row[] }> }

/** Horizontal week-by-week board: each column is one week's version of the plan. */
export function WeekBoard({ days, meta, weeks, currentWeek, vars }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const deloads = meta.deload?.weeks ?? []

  const columns = useMemo(() => Array.from({ length: weeks }, (_, i): DayView[] => {
    const week = i + 1
    const info = { week, totalWeeks: weeks, weekStart: '', paused: false, deload: meta.deload?.weeks.includes(week) ?? false }
    return days.map(d => {
      const m = materializeDay(d, meta, info)
      return {
        label: m.label,
        slots: m.slots.map(s => ({
          name: s.name,
          detail: slotLine(s),
          deload: s.isDeload === true,
          rows: (s.exercises ?? []).map((ex, j) => ({ key: `${s.id}-${j}`, name: ex.exercise, detail: exerciseLine(ex, vars) })),
        })),
      }
    })
  }), [days, meta, weeks, vars])

  // Start on this week.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || currentWeek == null) return
    const col = el.children[currentWeek - 1] as HTMLElement | undefined
    if (col) el.scrollLeft = col.offsetLeft - 16
  }, [currentWeek])

  return (
    <div>
      <div ref={scrollRef} className="flex gap-3 overflow-x-auto snap-x snap-mandatory scroll-px-4 px-4 pb-2 no-scrollbar">
        {columns.map((col, i) => {
          const week = i + 1
          const prev = columns[i - 1]
          const deload = deloads.includes(week)
          return (
            <div key={week} className="snap-start flex-shrink-0 w-[78%] max-w-xs space-y-2">
              <div className="flex items-center gap-2 sticky top-0">
                <h4 className="text-sm font-bold text-white">Week {week}</h4>
                {deload && <span className="px-1.5 py-0.5 rounded bg-yellow-400 text-slate-900 text-[10px] font-bold">DELOAD</span>}
                {week === currentWeek && <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[10px] font-semibold">This week</span>}
              </div>
              {col.map((day, di) => (
                <div key={di} className={`rounded-xl border p-2.5 space-y-2 ${deload ? 'border-yellow-500/30 bg-yellow-500/5' : 'border-slate-700 bg-slate-800/60'}`}>
                  <p className="text-xs font-semibold text-slate-300 truncate">{day.label}</p>
                  {day.slots.map((slot, si) => {
                    const pSlot = prev?.[di]?.slots[si]
                    return (
                      <div key={si} className="space-y-0.5">
                        <p className="text-[13px] font-semibold text-white leading-snug">{slot.name}</p>
                        {slot.detail && (
                          <p className={`text-[11px] ${pSlot && pSlot.detail !== slot.detail ? 'text-amber-300' : 'text-slate-400'}`}>{slot.detail}</p>
                        )}
                        {slot.rows.map((r, ri) => {
                          const changed = pSlot && pSlot.rows[ri]?.detail !== r.detail
                          return (
                            <div key={r.key} className="flex items-baseline gap-2 text-[11px]">
                              <span className="flex-1 min-w-0 truncate text-slate-300">{r.name}</span>
                              <span className={`flex-shrink-0 font-semibold ${changed ? 'text-amber-300' : 'text-slate-400'}`}>{r.detail}</span>
                            </div>
                          )
                        })}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )
        })}
      </div>
      <p className="px-4 text-[11px] text-slate-500">
        <span className="text-amber-300">Amber</span> = changed from the week before. Weights show today’s values; they rise as you log sessions.
      </p>
    </div>
  )
}
