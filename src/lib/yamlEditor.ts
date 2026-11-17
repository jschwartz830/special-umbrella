/**
 * Helpers for the full-screen YAML plan editor: pretty-printing, a small
 * line-based syntax highlighter, and parse-error location.
 */
import { dump, load, YAMLException } from 'js-yaml'

/** Dump options shared by "open editor" and "Format" so output is identical. */
export const YAML_DUMP_OPTIONS = {
  indent: 2,
  // No folding: every value stays on one logical line. The editor soft-wraps
  // visually, which reads far better on a phone than `>-` folded blocks.
  lineWidth: -1,
  noRefs: true,
} as const

export function dumpYaml(doc: unknown): string {
  return dump(doc, YAML_DUMP_OPTIONS)
}

export type FormatResult = { ok: true; text: string } | { ok: false; error: YamlLocatedError }

/** Re-indent / normalise YAML. Comments are dropped (js-yaml doesn't keep them). */
export function formatYaml(text: string): FormatResult {
  try {
    const doc = load(text)
    return { ok: true, text: dumpYaml(doc) }
  } catch (e) {
    return { ok: false, error: locateYamlError(e) }
  }
}

export interface YamlLocatedError {
  message: string
  /** 0-based line, when known. */
  line?: number
}

export function locateYamlError(e: unknown): YamlLocatedError {
  if (e instanceof YAMLException) {
    const line = e.mark?.line
    return { message: e.reason || e.message, line: typeof line === 'number' ? line : undefined }
  }
  return { message: (e as Error)?.message ?? String(e) }
}

/** Syntax check only (structure/semantics are checked by parseYamlProgram). */
export function checkYamlSyntax(text: string): YamlLocatedError | null {
  try {
    load(text)
    return null
  } catch (e) {
    return locateYamlError(e)
  }
}

// ── Highlighting ─────────────────────────────────────────────────────────────

export type TokenKind =
  | 'indent' | 'dash' | 'key' | 'colon' | 'string' | 'title' | 'number'
  | 'bool' | 'block' | 'comment' | 'text' | 'blockText'

export interface Token { kind: TokenKind; text: string }

/** Keys whose values are worth spotting at a glance (day/slot labels). */
const TITLE_KEYS = new Set(['name', 'label'])

const KEY_RE = /^((?:"[^"]*"|'[^']*'|[^\s#'"][^:#]*?)):(?=\s|$)/
const NUMBER_RE = /^[-+]?(\d[\d_]*(\.\d+)?|\.\d+)([eE][-+]?\d+)?$/
const BOOL_RE = /^(true|false|null|~|yes|no|on|off)$/i
const BLOCK_RE = /^[|>][-+]?\d*$/

function splitComment(s: string): [string, string] {
  // A `#` starts a comment when at line start or preceded by whitespace and
  // not inside quotes.
  let quote: string | null = null
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:[{,-]/.test(s[i - 1])) quote = c
    } else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      return [s.slice(0, i), s.slice(i)]
    }
  }
  return [s, '']
}

function valueTokens(raw: string, key: string | null): Token[] {
  const [body, comment] = splitComment(raw)
  const trimmed = body.trimEnd()
  const trailing = body.slice(trimmed.length)
  const out: Token[] = []
  if (trimmed) {
    let kind: TokenKind = 'string'
    if (NUMBER_RE.test(trimmed)) kind = 'number'
    else if (BOOL_RE.test(trimmed)) kind = 'bool'
    else if (BLOCK_RE.test(trimmed)) kind = 'block'
    else if (/^[[{]/.test(trimmed)) kind = 'text'
    else if (key && TITLE_KEYS.has(key)) kind = 'title'
    out.push({ kind, text: trimmed })
  }
  if (trailing) out.push({ kind: 'text', text: trailing })
  if (comment) out.push({ kind: 'comment', text: comment })
  return out
}

/** Tokenise one line given the parent context; returns tokens + whether a block scalar starts. */
function tokenizeLine(line: string): { tokens: Token[]; opensBlock: boolean } {
  const tokens: Token[] = []
  const indent = line.match(/^\s*/)![0]
  if (indent) tokens.push({ kind: 'indent', text: indent })
  let rest = line.slice(indent.length)

  if (rest.startsWith('#')) {
    tokens.push({ kind: 'comment', text: rest })
    return { tokens, opensBlock: false }
  }

  // One or more list dashes ("- - foo")
  while (/^-(\s|$)/.test(rest)) {
    const m = rest.match(/^-\s*/)![0]
    tokens.push({ kind: 'dash', text: m })
    rest = rest.slice(m.length)
  }

  const km = rest.match(KEY_RE)
  let key: string | null = null
  if (km) {
    key = km[1].replace(/^['"]|['"]$/g, '')
    tokens.push({ kind: 'key', text: km[1] })
    tokens.push({ kind: 'colon', text: ':' })
    rest = rest.slice(km[0].length)
    const sp = rest.match(/^\s*/)![0]
    if (sp) tokens.push({ kind: 'text', text: sp })
    rest = rest.slice(sp.length)
  }

  const vt = valueTokens(rest, key)
  tokens.push(...vt)
  const opensBlock = vt.some(t => t.kind === 'block')
  return { tokens, opensBlock }
}

/** Tokenise a whole document, one token list per line. Tracks block scalars. */
export function tokenizeYaml(text: string): Token[][] {
  const lines = text.split('\n')
  const out: Token[][] = []
  let blockIndent: number | null = null // indent of the line that opened a block scalar

  for (const line of lines) {
    const indent = line.match(/^\s*/)![0].length
    if (blockIndent !== null) {
      if (line.trim() === '' || indent > blockIndent) {
        out.push(line ? [{ kind: 'blockText', text: line }] : [])
        continue
      }
      blockIndent = null
    }
    const { tokens, opensBlock } = tokenizeLine(line)
    if (opensBlock) blockIndent = indent
    out.push(tokens)
  }
  return out
}

// ── Outline (jump-to targets) ────────────────────────────────────────────────

export interface OutlineEntry { line: number; label: string; depth: 0 | 1 }

/**
 * Find top-level keys and `days:` entries so the editor can offer jump links.
 * Purely textual — works even while the document is mid-edit and invalid.
 */
export function yamlOutline(text: string): OutlineEntry[] {
  const lines = text.split('\n')
  const out: OutlineEntry[] = []
  let inDays = false
  let dayIndent: number | null = null
  let dayNum = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const top = line.match(/^([A-Za-z_][\w-]*):/)
    if (top) {
      inDays = top[1] === 'days'
      dayIndent = null
      if (inDays) out.push({ line: i, label: 'days', depth: 0 })
      continue
    }
    if (!inDays) continue
    const dash = line.match(/^(\s*)-\s+(.*)$/)
    if (!dash) continue
    const ind = dash[1].length
    if (dayIndent === null) dayIndent = ind
    if (ind !== dayIndent) continue
    dayNum++
    // Label is usually on the dash line or the line right after it.
    let label = `Day ${dayNum}`
    for (let j = i; j < Math.min(lines.length, i + 4); j++) {
      const lm = lines[j].match(/(?:^|-\s+|^\s+)label:\s*(.+)$/)
      if (lm) { label = lm[1].trim().replace(/^['"]|['"]$/g, ''); break }
    }
    out.push({ line: i, label, depth: 1 })
  }
  return out
}

/** Leading whitespace to use for a new line typed after `line`. */
export function autoIndentAfter(line: string): string {
  const indent = line.match(/^\s*/)![0]
  const [body] = splitComment(line)
  const t = body.trimEnd()
  if (/:$/.test(t) || BLOCK_RE.test(t.split(/:\s*/).pop() ?? '')) {
    // `key:` → nest. A list item `- key:` nests under the item's content column.
    const dash = line.match(/^(\s*)-\s+/)
    return (dash ? ' '.repeat(dash[0].length) : indent) + '  '
  }
  const dash = line.match(/^(\s*)-\s+\S/)
  if (dash) return ' '.repeat(dash[0].length - 1) // continue the same item's keys
  return indent
}
