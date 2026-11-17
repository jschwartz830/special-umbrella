import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { X, Wand2, WrapText, Minus, Plus, Check, AlertTriangle } from 'lucide-react'
import { parseYamlProgram } from '../../engine/programParser'
import {
  autoIndentAfter, checkYamlSyntax, formatYaml, tokenizeYaml, yamlOutline,
  type Token, type TokenKind, type YamlLocatedError,
} from '../../lib/yamlEditor'

interface Props {
  initialText: string
  onApply: (text: string) => string | null // returns an error message, or null on success
  onClose: () => void
}

const TOKEN_CLASS: Record<TokenKind, string> = {
  indent: '',
  dash: 'text-slate-500',
  key: 'text-sky-300',
  colon: 'text-slate-500',
  string: 'text-emerald-300',
  title: 'text-amber-200 font-semibold',
  number: 'text-orange-300',
  bool: 'text-fuchsia-300',
  block: 'text-slate-500',
  blockText: 'text-emerald-200/80',
  comment: 'text-slate-500 italic',
  text: 'text-slate-200',
}

const FONT_SIZES = [11, 12, 13, 14, 16]
const PREFS_KEY = 'yamlEditorPrefs'

function loadPrefs(): { fontIdx: number; wrap: boolean } {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')
    return {
      fontIdx: typeof p.fontIdx === 'number' && FONT_SIZES[p.fontIdx] ? p.fontIdx : 1,
      wrap: typeof p.wrap === 'boolean' ? p.wrap : true,
    }
  } catch {
    return { fontIdx: 1, wrap: true }
  }
}

function renderTokens(tokens: Token[]) {
  if (tokens.length === 0) return '​'
  return tokens.map((t, i) => <span key={i} className={TOKEN_CLASS[t.kind] || undefined}>{t.text}</span>)
}

/** Full-screen YAML editor with highlighting, line numbers and live validation. */
export function YamlEditorScreen({ initialText, onApply, onClose }: Props) {
  const [text, setText] = useState(initialText)
  const [prefs, setPrefs] = useState(loadPrefs)
  const [status, setStatus] = useState<{ error: YamlLocatedError | null; summary: string }>({ error: null, summary: '' })
  const [flash, setFlash] = useState<string | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pendingSel = useRef<number | null>(null)

  const fontSize = FONT_SIZES[prefs.fontIdx]
  const lineHeight = Math.round(fontSize * 1.55)
  const lines = useMemo(() => tokenizeYaml(text), [text])
  const outline = useMemo(() => yamlOutline(text), [text])
  const gutterCh = Math.max(2, String(lines.length).length) + 1.5

  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)) } catch { /* ignore */ }
  }, [prefs])

  // Lock page scroll behind the overlay.
  useEffect(() => {
    const el = document.querySelector('main') as HTMLElement | null
    const prev = el?.style.overflow
    if (el) el.style.overflow = 'hidden'
    return () => { if (el) el.style.overflow = prev ?? '' }
  }, [])

  // Debounced live validation.
  useEffect(() => {
    const t = setTimeout(() => {
      const syntax = checkYamlSyntax(text)
      if (syntax) { setStatus({ error: syntax, summary: '' }); return }
      const result = parseYamlProgram(text)
      if (result.errors.length) { setStatus({ error: { message: result.errors[0] }, summary: '' }); return }
      const n = result.plan.days.length
      const slots = result.plan.days.reduce((s, d) => s + d.slots.length, 0)
      setStatus({ error: null, summary: `${n} day${n === 1 ? '' : 's'} · ${slots} session${slots === 1 ? '' : 's'}` })
    }, 350)
    return () => clearTimeout(t)
  }, [text])

  useLayoutEffect(() => {
    if (pendingSel.current !== null && taRef.current) {
      taRef.current.setSelectionRange(pendingSel.current, pendingSel.current)
      pendingSel.current = null
    }
  }, [text])

  useEffect(() => {
    if (!flash) return
    const t = setTimeout(() => setFlash(null), 1800)
    return () => clearTimeout(t)
  }, [flash])

  function insertAtCursor(insert: string) {
    const ta = taRef.current
    if (!ta) return
    const { selectionStart: s, selectionEnd: e } = ta
    pendingSel.current = s + insert.length
    setText(text.slice(0, s) + insert + text.slice(e))
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Tab') {
      e.preventDefault()
      insertAtCursor('  ')
    } else if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      const s = e.currentTarget.selectionStart
      const lineStart = text.lastIndexOf('\n', s - 1) + 1
      e.preventDefault()
      insertAtCursor('\n' + autoIndentAfter(text.slice(lineStart, s)))
    } else if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault()
      apply()
    }
  }

  function jumpToLine(line: number) {
    const ta = taRef.current
    const sc = scrollRef.current
    if (!ta || !sc) return
    const row = sc.querySelector<HTMLElement>(`[data-line="${line}"]`)
    if (row) sc.scrollTo({ top: row.offsetTop - 8, behavior: 'smooth' })
    const offset = text.split('\n').slice(0, line).reduce((n, l) => n + l.length + 1, 0)
    ta.focus({ preventScroll: true })
    ta.setSelectionRange(offset, offset)
  }

  function format(): string | null {
    const r = formatYaml(text)
    if (!r.ok) {
      setStatus({ error: r.error, summary: '' })
      if (r.error.line !== undefined) jumpToLine(r.error.line)
      return null
    }
    setText(r.text)
    return r.text
  }

  function apply() {
    const formatted = format()
    if (formatted === null) return
    const err = onApply(formatted)
    if (err) setStatus({ error: { message: err }, summary: '' })
  }

  function requestClose() {
    if (text !== initialText) setConfirmClose(true)
    else onClose()
  }

  const errorLine = status.error?.line
  const monoStyle = { fontSize: `${fontSize}px`, lineHeight: `${lineHeight}px` }
  const wrapCls = prefs.wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'

  return (
    <div className="fixed inset-0 z-50 bg-slate-950 flex flex-col pt-safe">
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-slate-800 flex-shrink-0">
        <button onClick={requestClose} aria-label="Close"
          className="w-9 h-9 flex items-center justify-center rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300">
          <X size={18} />
        </button>
        <h2 className="flex-1 text-sm font-semibold text-white truncate">YAML Editor</h2>
        <button onClick={() => { if (format() !== null) setFlash('Formatted') }}
          className="flex items-center gap-1.5 px-3 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold">
          <Wand2 size={14} /> Format
        </button>
        <button onClick={apply}
          className="flex items-center gap-1.5 px-3.5 h-9 rounded-xl bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold">
          <Check size={14} /> Apply
        </button>
      </div>

      {/* Toolbar: outline + view options */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-slate-800 flex-shrink-0">
        <div className="flex-1 flex gap-1.5 overflow-x-auto no-scrollbar">
          {outline.filter(o => o.depth === 1).map(o => (
            <button key={o.line} onClick={() => jumpToLine(o.line)}
              className="flex-shrink-0 px-2.5 py-1 rounded-lg bg-slate-800 text-[11px] text-slate-300 hover:text-white max-w-[10rem] truncate">
              {o.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          <button aria-label="Smaller text" disabled={prefs.fontIdx === 0}
            onClick={() => setPrefs(p => ({ ...p, fontIdx: p.fontIdx - 1 }))}
            className="w-7 h-7 flex items-center justify-center rounded-lg bg-slate-800 text-slate-300 disabled:opacity-30">
            <Minus size={13} />
          </button>
          <button aria-label="Larger text" disabled={prefs.fontIdx === FONT_SIZES.length - 1}
            onClick={() => setPrefs(p => ({ ...p, fontIdx: p.fontIdx + 1 }))}
            className="w-7 h-7 flex items-center justify-center rounded-lg bg-slate-800 text-slate-300 disabled:opacity-30">
            <Plus size={13} />
          </button>
          <button aria-label="Toggle line wrap" aria-pressed={prefs.wrap}
            onClick={() => setPrefs(p => ({ ...p, wrap: !p.wrap }))}
            className={`w-7 h-7 flex items-center justify-center rounded-lg ${prefs.wrap ? 'bg-sky-500/20 text-sky-300' : 'bg-slate-800 text-slate-400'}`}>
            <WrapText size={13} />
          </button>
        </div>
      </div>

      {/* Editor */}
      <div ref={scrollRef} className="flex-1 overflow-auto overscroll-contain">
        <div className={`relative font-mono py-2 ${prefs.wrap ? '' : 'w-max min-w-full'}`} style={monoStyle}>
          {/* Highlight layer (also sets the height of the textarea) */}
          <div aria-hidden className="pointer-events-none">
            {lines.map((tokens, i) => (
              <div key={i} data-line={i} className={`flex ${i === errorLine ? 'bg-red-500/15' : ''}`}>
                <span
                  className={`sticky left-0 z-20 flex-shrink-0 text-right pr-2 select-none ${i === errorLine ? 'text-red-400 bg-[#1f1418]' : 'text-slate-600 bg-slate-950'}`}
                  style={{ width: `${gutterCh}ch` }}
                >
                  {i + 1}
                </span>
                <span className={`flex-1 min-w-0 pr-3 ${wrapCls}`}>{renderTokens(tokens)}</span>
              </div>
            ))}
          </div>
          <textarea
            ref={taRef}
            value={text}
            onChange={e => setText(e.target.value)}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            wrap={prefs.wrap ? 'soft' : 'off'}
            className={`yaml-input absolute top-0 bottom-0 right-0 z-10 py-2 pr-3 m-0 border-0 bg-transparent resize-none overflow-hidden outline-none font-mono text-transparent caret-sky-300 selection:bg-sky-500/30 ${wrapCls}`}
            style={{ ...monoStyle, left: `${gutterCh}ch`, ['--yaml-fs' as string]: `${fontSize}px` }}
          />
        </div>
      </div>

      {/* Status bar */}
      <div className="flex-shrink-0 border-t border-slate-800 px-3 pt-2 text-[11px]" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 8px)' }}>
        {status.error ? (
          <button
            onClick={() => errorLine !== undefined && jumpToLine(errorLine)}
            className="w-full flex items-start gap-1.5 text-left text-red-300">
            <AlertTriangle size={13} className="flex-shrink-0 mt-px" />
            <span>
              {errorLine !== undefined && <span className="font-semibold">Line {errorLine + 1}: </span>}
              {status.error.message}
            </span>
          </button>
        ) : (
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-emerald-400/90">{flash ?? (status.summary ? `✓ Valid · ${status.summary}` : ' ')}</span>
            <span>Apply auto-formats</span>
          </div>
        )}
      </div>

      {confirmClose && (
        <div className="absolute inset-0 z-30 bg-black/60 flex items-center justify-center p-6" onClick={() => setConfirmClose(false)}>
          <div className="w-full max-w-sm bg-slate-800 border border-slate-700 rounded-2xl p-5 space-y-4" onClick={e => e.stopPropagation()}>
            <p className="text-sm text-slate-300">Discard your YAML edits?</p>
            <div className="flex gap-2">
              <button onClick={() => setConfirmClose(false)}
                className="flex-1 py-2.5 rounded-xl bg-slate-700 text-white text-sm font-semibold">Keep editing</button>
              <button onClick={onClose}
                className="flex-1 py-2.5 rounded-xl bg-red-500 text-white text-sm font-semibold">Discard</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
