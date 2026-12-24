import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { differenceInCalendarDays, format, parseISO } from 'date-fns'
import { axisTicks, type ProgressPoint } from '../../lib/exerciseProgress'

interface Props {
  /** At least one point, oldest first. */
  points: ProgressPoint[]
  label: string
  unit: string
  /** Most decimal places to show in values. */
  decimals: number
}

const HEIGHT = 190
const PAD = { top: 10, right: 10, bottom: 22, left: 40 }
/** Above this many points, dots would run together, so only the line is drawn. */
const MAX_DOTS = 30

const formatTick = (n: number, compact: boolean) =>
  compact ? `${Math.round(n / 100) / 10}K` : n.toLocaleString('en-US')

/** Inline-SVG line chart. Tap, drag, hover or use the arrow keys to read a session's value. */
export function ProgressChart({ points, label, unit, decimals }: Props) {
  const formatValue = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: decimals })
  const boxRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [selected, setSelected] = useState<number | null>(null)

  // Draw at the real pixel width so text stays the same size on every screen.
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    setWidth(el.clientWidth)
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const last = points.length - 1
  const active = Math.min(selected ?? last, last)
  const activePoint = points[active]

  const plotW = Math.max(0, width - PAD.left - PAD.right)
  const plotH = HEIGHT - PAD.top - PAD.bottom
  const ticks = axisTicks(points.map(p => p.value))
  const yMin = ticks[0]
  const yMax = ticks[ticks.length - 1]
  const compact = yMax >= 10000

  // Dates are spaced by real time, so a training break shows up as a gap.
  const start = parseISO(points[0].date)
  const daysFromStart = (date: string) => differenceInCalendarDays(parseISO(date), start)
  const spanDays = daysFromStart(points[last].date)
  const x = (date: string) =>
    PAD.left + (spanDays === 0 ? plotW / 2 : (daysFromStart(date) / spanDays) * plotW)
  const y = (value: number) => PAD.top + plotH - ((value - yMin) / (yMax - yMin)) * plotH

  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(p.value).toFixed(1)}`).join('')
  const dateFormat = spanDays > 180 ? 'MMM yyyy' : 'MMM d'

  function selectNearest(e: PointerEvent<SVGSVGElement>) {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left
    let best = 0
    points.forEach((p, i) => {
      if (Math.abs(x(p.date) - px) < Math.abs(x(points[best].date) - px)) best = i
    })
    setSelected(best)
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    setSelected(Math.min(last, Math.max(0, active + (e.key === 'ArrowLeft' ? -1 : 1))))
  }

  return (
    <div>
      <div aria-live="polite">
        <p className="text-2xl font-bold text-slate-100 leading-tight">
          {formatValue(activePoint.value)} <span className="text-sm font-medium text-slate-400">{unit}</span>
        </p>
        <p className="text-xs text-slate-400">
          {active === last ? 'Latest · ' : ''}
          {format(parseISO(activePoint.date), 'MMM d, yyyy')}
        </p>
      </div>

      <div ref={boxRef} className="mt-2" style={{ height: HEIGHT }}>
        {width > 0 && (
          <svg
            width={width}
            height={HEIGHT}
            role="img"
            aria-label={`${label} over ${points.length} session date${points.length === 1 ? '' : 's'}, from ${formatValue(points[0].value)} to ${formatValue(points[last].value)} ${unit}. Use the left and right arrow keys to read each one.`}
            tabIndex={0}
            className="block rounded-lg touch-pan-y select-none outline-none focus-visible:ring-2 focus-visible:ring-sky-500/60"
            onPointerDown={selectNearest}
            onPointerMove={selectNearest}
            onPointerLeave={e => e.pointerType === 'mouse' && setSelected(null)}
            onKeyDown={handleKeyDown}
          >
            {ticks.map(t => (
              <g key={t}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="stroke-slate-700" />
                <text x={PAD.left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="fill-slate-400 text-[10px] tabular-nums">
                  {formatTick(t, compact)}
                </text>
              </g>
            ))}

            {spanDays === 0 ? (
              <text x={x(points[0].date)} y={HEIGHT - 6} textAnchor="middle" className="fill-slate-400 text-[10px]">
                {format(start, 'MMM d')}
              </text>
            ) : (
              <>
                <text x={PAD.left} y={HEIGHT - 6} className="fill-slate-400 text-[10px]">
                  {format(start, dateFormat)}
                </text>
                <text x={width - PAD.right} y={HEIGHT - 6} textAnchor="end" className="fill-slate-400 text-[10px]">
                  {format(parseISO(points[last].date), dateFormat)}
                </text>
              </>
            )}

            {selected !== null && (
              <line
                x1={x(activePoint.date)}
                x2={x(activePoint.date)}
                y1={PAD.top}
                y2={PAD.top + plotH}
                className="stroke-slate-500"
              />
            )}
            <path d={path} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className="stroke-sky-500" />
            {points.length <= MAX_DOTS &&
              points.map(p => (
                <circle key={p.date} cx={x(p.date)} cy={y(p.value)} r={2.5} className="fill-sky-500" />
              ))}
            <circle
              cx={x(activePoint.date)}
              cy={y(activePoint.value)}
              r={5}
              strokeWidth={2}
              className="fill-sky-500 stroke-slate-800"
            />
          </svg>
        )}
      </div>
    </div>
  )
}
