import { useEffect, useMemo, useState } from 'react'
import { X, Check, Plus, Trash2, Minus, TrendingUp, BatteryLow, CalendarRange } from 'lucide-react'
import type { PlanDay } from '../../types'
import type { ProgramMeta } from '../../types/program'
import { PROGRESSION_TYPE_META } from './progressionTypes'
import { WeekBoard } from './WeekBoard'
import {
  DEFAULT_DELOAD_MULTIPLIER, describeRule, emptyMeta, everyNthWeek, isNumericSeries,
  normalizeSeries, placeholderUsage, rampSeries, toggleWeek, withDeloadWeeks, type ScheduleValue,
} from '../../lib/weeklyProgression'

interface Props {
  meta: ProgramMeta | undefined
  days: PlanDay[]
  weeks: number
  /** 1-based program week today, when the plan is running. */
  currentWeek: number | null
  isWeekly: boolean
  /** Current lift values, for the week preview. */
  vars: Record<string, number>
  /** `enableWeekly` asks the parent to switch the plan to calendar weeks. */
  onDone: (meta: ProgramMeta, enableWeekly: boolean) => void
  onClose: () => void
}

function prettyKey(key: string) {
  return key.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase())
}

// ── A single editable cell (commits on blur so partial input isn't lost) ────

function Cell({ value, numeric, onCommit, className = '' }: {
  value: ScheduleValue; numeric: boolean; onCommit: (v: ScheduleValue) => void; className?: string
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  function commit() {
    if (numeric) {
      const n = parseFloat(draft)
      if (Number.isFinite(n)) onCommit(n)
      else setDraft(String(value))
    } else onCommit(draft)
  }
  return (
    <input
      value={draft}
      inputMode={numeric ? 'decimal' : 'text'}
      onChange={e => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      className={`w-full bg-slate-900 border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-1 focus:ring-sky-500 ${className}`}
    />
  )
}

// ── One schedule series (e.g. Sunday long-run minutes) ───────────────────────

function SeriesCard({ name, values, weeks, deloadWeeks, currentWeek, usedIn, onChange, onRemove }: {
  name: string
  values: ScheduleValue[]
  weeks: number
  deloadWeeks: number[]
  currentWeek: number | null
  usedIn: string[]
  onChange: (v: ScheduleValue[]) => void
  onRemove: () => void
}) {
  const series = normalizeSeries(values, weeks)
  const numeric = isNumericSeries(series)
  const max = numeric ? Math.max(1, ...(series as number[])) : 1
  const [ramp, setRamp] = useState<{ from: string; to: string } | null>(null)

  function setAt(i: number, v: ScheduleValue) {
    const next = [...series]
    next[i] = v
    onChange(next)
  }

  return (
    <div className="bg-slate-800/60 border border-slate-700 rounded-2xl p-3 space-y-2.5">
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-white">{prettyKey(name)}</p>
          <p className="text-[11px] text-slate-500 truncate">
            {usedIn.length ? `Used in ${usedIn.join(', ')}` : <>Not used yet — put <code className="text-sky-300">{`{${name}}`}</code> in a session’s text</>}
          </p>
        </div>
        {numeric && (
          <button onClick={() => setRamp(r => r ? null : { from: String(series[0]), to: String(series[weeks - 1]) })}
            className={`px-2 py-1 rounded-lg text-[11px] font-semibold ${ramp ? 'bg-sky-500/20 text-sky-300' : 'bg-slate-700 text-slate-300'}`}>
            Ramp
          </button>
        )}
        <button onClick={onRemove} aria-label={`Remove ${name}`}
          className="p-1.5 rounded-lg text-slate-500 hover:text-red-400 hover:bg-slate-700">
          <Trash2 size={13} />
        </button>
      </div>

      {ramp && (
        <div className="flex items-center gap-2 text-xs text-slate-400 bg-slate-900/60 rounded-xl p-2">
          <span>Week 1</span>
          <input value={ramp.from} inputMode="decimal" onChange={e => setRamp({ ...ramp, from: e.target.value })}
            className="w-16 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-white" />
          <span>→ week {weeks}</span>
          <input value={ramp.to} inputMode="decimal" onChange={e => setRamp({ ...ramp, to: e.target.value })}
            className="w-16 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-white" />
          <button
            onClick={() => {
              const a = parseFloat(ramp.from), b = parseFloat(ramp.to)
              if (!Number.isFinite(a) || !Number.isFinite(b)) return
              const step = [a, b].every(Number.isInteger) ? 1 : 0.5
              onChange(rampSeries(a, b, weeks, step).map((v, i) => deloadWeeks.includes(i + 1) ? Math.round(v * 0.8 / step) * step : v))
              setRamp(null)
            }}
            className="ml-auto px-2.5 py-1 rounded-lg bg-sky-500 text-white font-semibold">Fill</button>
        </div>
      )}
      {ramp && deloadWeeks.length > 0 && <p className="text-[10px] text-slate-500 -mt-1">Deload weeks are filled 20% lower.</p>}

      {numeric ? (
        <div className="grid grid-cols-6 gap-1.5">
          {series.map((v, i) => {
            const wk = i + 1
            const deload = deloadWeeks.includes(wk)
            return (
              <div key={i} className={`rounded-lg p-1 ${wk === currentWeek ? 'ring-1 ring-sky-400' : ''} ${deload ? 'bg-yellow-500/10' : ''}`}>
                <div className="h-8 flex items-end px-1">
                  <div className={`w-full rounded-sm ${deload ? 'bg-yellow-400/60' : 'bg-sky-400/60'}`}
                    style={{ height: `${Math.max(6, (Number(v) / max) * 100)}%` }} />
                </div>
                <p className={`text-[10px] text-center mt-0.5 ${deload ? 'text-yellow-400' : 'text-slate-500'}`}>W{wk}</p>
                <Cell value={v} numeric onCommit={nv => setAt(i, nv)} className="text-center px-0.5 py-1" />
              </div>
            )
          })}
        </div>
      ) : (
        <div className="space-y-1">
          {series.map((v, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className={`w-8 text-[11px] text-right ${deloadWeeks.includes(i + 1) ? 'text-yellow-400' : 'text-slate-500'}`}>W{i + 1}</span>
              <Cell value={v} numeric={false} onCommit={nv => setAt(i, nv)} className="px-2 py-1" />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Screen ───────────────────────────────────────────────────────────────────

export function ProgressionScreen({ meta: initialMeta, days, weeks, currentWeek, isWeekly, vars, onDone, onClose }: Props) {
  const [meta, setMeta] = useState<ProgramMeta>(initialMeta ?? emptyMeta())
  const [weekly, setWeekly] = useState(isWeekly)
  const [newKey, setNewKey] = useState<string | null>(null)
  const [tab, setTab] = useState<'settings' | 'preview'>('settings')

  const deloadWeeks = meta.deload?.weeks ?? []
  const multiplier = meta.deload?.setsMultiplier ?? DEFAULT_DELOAD_MULTIPLIER
  const usage = useMemo(() => placeholderUsage(days), [days])
  const schedule = meta.schedule ?? {}
  const missingKeys = [...usage.keys()].filter(k => !(k in schedule))

  const lifts = useMemo(() => days.flatMap(d => d.slots.flatMap(s => (s.exercises ?? [])
    .filter(ex => ex.progress || ex.progressionType)
    .map(ex => ({
      day: d.label,
      name: ex.exercise,
      how: describeRule(ex.progress)
        ?? PROGRESSION_TYPE_META.find(m => m.type === ex.progressionType)?.label
        ?? 'Progresses',
    })))), [days])

  // Lock page scroll behind the overlay.
  useEffect(() => {
    const el = document.querySelector('main') as HTMLElement | null
    const prev = el?.style.overflow
    if (el) el.style.overflow = 'hidden'
    return () => { if (el) el.style.overflow = prev ?? '' }
  }, [])

  function setSchedule(next: Record<string, ScheduleValue[]>) {
    const { schedule: _old, ...rest } = meta
    setMeta(Object.keys(next).length ? { ...rest, schedule: next } : rest)
  }

  function setMultiplier(m: number) {
    if (!meta.deload) return
    setMeta({ ...meta, deload: { ...meta.deload, setsMultiplier: Math.round(m * 10) / 10 } })
  }

  function addKey() {
    const key = (newKey ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
    if (!key || key in schedule) return
    setSchedule({ ...schedule, [key]: Array(weeks).fill(0) })
    setNewKey(null)
  }

  const presets: Array<{ label: string; weeks: number[] }> = [
    { label: 'None', weeks: [] },
    { label: 'Every 4th', weeks: everyNthWeek(4, weeks) },
    { label: 'Every 6th', weeks: everyNthWeek(6, weeks) },
    { label: 'Last week', weeks: [weeks] },
  ]
  const presetActive = (p: number[]) => p.length === deloadWeeks.length && p.every(w => deloadWeeks.includes(w))

  return (
    <div className="fixed inset-0 z-50 bg-slate-950 flex flex-col pt-safe">
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-slate-800 flex-shrink-0">
        <button onClick={onClose} aria-label="Close"
          className="w-9 h-9 flex items-center justify-center rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300">
          <X size={18} />
        </button>
        <h2 className="flex-1 text-sm font-semibold text-white truncate">Week-by-week progression</h2>
        <button onClick={() => onDone(meta, weekly && !isWeekly)}
          className="flex items-center gap-1.5 px-3.5 h-9 rounded-xl bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold">
          <Check size={14} /> Done
        </button>
      </div>

      {weekly && (
        <div className="flex gap-1 p-1 mx-4 mt-3 rounded-xl bg-slate-800 flex-shrink-0">
          {(['settings', 'preview'] as const).map(t => (
            <button key={t} onClick={() => setTab(t)}
              className={`flex-1 py-1.5 rounded-lg text-xs font-semibold ${tab === t ? 'bg-slate-600 text-white' : 'text-slate-400'}`}>
              {t === 'settings' ? 'Settings' : 'Week preview'}
            </button>
          ))}
        </div>
      )}

      {weekly && tab === 'preview' ? (
        <div className="flex-1 overflow-y-auto overscroll-contain py-4"
          style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 24px)' }}>
          <WeekBoard days={days} meta={{ ...meta, weekly: true }} weeks={weeks} currentWeek={currentWeek} vars={vars} />
        </div>
      ) : (
      <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 space-y-6"
        style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 24px)' }}>

        {!weekly && (
          <section className="bg-slate-800/60 border border-slate-700 rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-2 text-white text-sm font-semibold">
              <CalendarRange size={16} className="text-sky-400" /> Calendar weeks are off
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Deload weeks and week-by-week targets need the plan’s days to be one week of sessions that
              repeats every Monday. Your rotation then runs for {weeks} weeks.
            </p>
            <button onClick={() => setWeekly(true)}
              className="w-full py-2.5 rounded-xl bg-sky-500 text-white text-sm font-semibold">
              Use calendar weeks
            </button>
          </section>
        )}

        {weekly && (
          <>
            {/* Deloads */}
            <section className="space-y-3">
              <div>
                <h3 className="flex items-center gap-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">
                  <BatteryLow size={14} className="text-yellow-400" /> Deload weeks
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Same weights, fewer sets, no weight increases. Tap a week to turn it on or off.
                </p>
              </div>
              <div className="grid grid-cols-6 gap-1.5">
                {Array.from({ length: weeks }, (_, i) => i + 1).map(w => {
                  const on = deloadWeeks.includes(w)
                  const past = currentWeek != null && w < currentWeek
                  return (
                    <button key={w} onClick={() => setMeta(withDeloadWeeks(meta, toggleWeek(deloadWeeks, w)))}
                      aria-pressed={on}
                      className={`relative py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                        on ? 'bg-yellow-400 text-slate-900' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      } ${w === currentWeek ? 'ring-2 ring-sky-400' : ''} ${past ? 'opacity-50' : ''}`}>
                      W{w}
                      {on && <span className="block text-[9px] font-medium leading-none mt-0.5">deload</span>}
                    </button>
                  )
                })}
              </div>
              {currentWeek != null && (
                <p className="text-[11px] text-slate-500"><span className="text-sky-400">Ringed</span> = this week (week {currentWeek}).</p>
              )}
              <div className="flex flex-wrap gap-1.5">
                {presets.map(p => (
                  <button key={p.label} onClick={() => setMeta(withDeloadWeeks(meta, p.weeks))}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                      presetActive(p.weeks) ? 'bg-yellow-400/20 text-yellow-300' : 'bg-slate-800 text-slate-400 hover:text-white'
                    }`}>
                    {p.label}
                  </button>
                ))}
              </div>
              {deloadWeeks.length > 0 && (
                <div className="flex items-center gap-3 bg-slate-800/60 border border-slate-700 rounded-xl px-3 py-2">
                  <span className="flex-1 text-xs text-slate-300">
                    Deload keeps <span className="font-semibold text-white">{Math.round(multiplier * 100)}%</span> of working sets
                  </span>
                  <button aria-label="Fewer sets" disabled={multiplier <= 0.3} onClick={() => setMultiplier(multiplier - 0.1)}
                    className="w-7 h-7 flex items-center justify-center rounded-lg bg-slate-700 text-slate-200 disabled:opacity-30"><Minus size={13} /></button>
                  <button aria-label="More sets" disabled={multiplier >= 0.9} onClick={() => setMultiplier(multiplier + 0.1)}
                    className="w-7 h-7 flex items-center justify-center rounded-lg bg-slate-700 text-slate-200 disabled:opacity-30"><Plus size={13} /></button>
                </div>
              )}
            </section>

            {/* Weekly targets */}
            <section className="space-y-3">
              <div>
                <h3 className="flex items-center gap-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">
                  <CalendarRange size={14} className="text-sky-400" /> Weekly targets
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Numbers that change each week (run minutes, swim yards…). Yellow weeks are deloads.
                </p>
              </div>
              {missingKeys.length > 0 && (
                <p className="text-xs text-amber-300 bg-amber-500/10 rounded-xl px-3 py-2">
                  Sessions mention {missingKeys.map(k => `{${k}}`).join(', ')} but no values are set.
                  <button className="ml-1 underline" onClick={() => setSchedule({ ...schedule, ...Object.fromEntries(missingKeys.map(k => [k, Array(weeks).fill(0)])) })}>
                    Add {missingKeys.length > 1 ? 'them' : 'it'}
                  </button>
                </p>
              )}
              {Object.entries(schedule).sort(([, a], [, b]) => Number(isNumericSeries(b)) - Number(isNumericSeries(a))).map(([key, values]) => (
                <SeriesCard key={key} name={key} values={values} weeks={weeks} deloadWeeks={deloadWeeks}
                  currentWeek={currentWeek} usedIn={usage.get(key) ?? []}
                  onChange={v => setSchedule({ ...schedule, [key]: v })}
                  onRemove={() => {
                    if ((usage.get(key)?.length ?? 0) > 0 && !window.confirm(`Sessions still use {${key}}. Remove it anyway?`)) return
                    const { [key]: _gone, ...rest } = schedule
                    setSchedule(rest)
                  }} />
              ))}
              {newKey === null ? (
                <button onClick={() => setNewKey('')}
                  className="w-full flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-dashed border-slate-700 text-xs text-slate-400 hover:text-white">
                  <Plus size={13} /> Add a weekly target
                </button>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex gap-2">
                    <input autoFocus value={newKey} placeholder="e.g. tempo_min" onChange={e => setNewKey(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && addKey()}
                      className="flex-1 bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-white placeholder-slate-500" />
                    <button onClick={addKey} className="px-3 rounded-xl bg-sky-500 text-white text-xs font-semibold">Add</button>
                  </div>
                  <p className="text-[11px] text-slate-500">Then write <code className="text-sky-300">{'{name}'}</code> in a session’s name, notes or duration to use this week’s value.</p>
                </div>
              )}
            </section>
          </>
        )}

        {/* Per-lift progression (read-only overview) */}
        <section className="space-y-3">
          <div>
            <h3 className="flex items-center gap-2 text-xs font-semibold text-slate-400 uppercase tracking-wider">
              <TrendingUp size={14} className="text-emerald-400" /> Weight increases
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Lifts go up session to session based on what you log, not by week. Change a lift’s rule in its
              day below (open the day → exercise → Progression).
            </p>
          </div>
          {lifts.length === 0 ? (
            <p className="text-xs text-slate-500">No lifts have a progression rule.</p>
          ) : (
            <div className="bg-slate-800/60 border border-slate-700 rounded-2xl divide-y divide-slate-700/60">
              {lifts.map((l, i) => (
                <div key={i} className="px-3 py-2">
                  <p className="text-xs text-white">{l.name} <span className="text-slate-500">· {l.day}</span></p>
                  <p className="text-[11px] text-emerald-300/90">{l.how}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
      )}
    </div>
  )
}
