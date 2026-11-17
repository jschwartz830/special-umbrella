import { describe, it, expect } from 'vitest'
import { autoIndentAfter, checkYamlSyntax, formatYaml, tokenizeYaml, yamlOutline } from '../yamlEditor'

const DOC = `name: 'Hybrid'
description: >-
  folded
  text
days:
  - label: Mon — Strength
    slots:
      - type: weights # main lift
        durationMin: 45
        optional: true
  - label: "Tue: Run"
    slots: []
`

describe('formatYaml', () => {
  it('normalises indentation and unfolds long strings', () => {
    const r = formatYaml('name:   x\ndays:\n    - label: a\n')
    expect(r).toEqual({ ok: true, text: 'name: x\ndays:\n  - label: a\n' })
  })
  it('reports the error line', () => {
    const r = formatYaml('name: x\ndays:\n  - a: 1\n   b: 2\n')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.line).toBeTypeOf('number')
  })
})

describe('tokenizeYaml', () => {
  const lines = tokenizeYaml(DOC)
  const kinds = (i: number) => lines[i].map(t => t.kind)
  it('classifies keys, titles, numbers, bools and comments', () => {
    expect(kinds(0)).toEqual(['key', 'colon', 'text', 'title'])
    expect(kinds(5)).toEqual(['indent', 'dash', 'key', 'colon', 'text', 'title'])
    expect(kinds(7)).toContain('comment')
    expect(lines[8].find(t => t.kind === 'number')?.text).toBe('45')
    expect(lines[9].find(t => t.kind === 'bool')?.text).toBe('true')
  })
  it('treats block scalar bodies as text', () => {
    expect(kinds(1)).toContain('block')
    expect(kinds(2)).toEqual(['blockText'])
    expect(kinds(3)).toEqual(['blockText'])
    expect(kinds(4)).toEqual(['key', 'colon'])
  })
  it('round-trips text exactly', () => {
    expect(lines.map(l => l.map(t => t.text).join('')).join('\n')).toBe(DOC)
  })
})

describe('yamlOutline', () => {
  it('lists days with their labels', () => {
    const days = yamlOutline(DOC).filter(o => o.depth === 1)
    expect(days.map(d => [d.line, d.label])).toEqual([[5, 'Mon — Strength'], [10, 'Tue: Run']])
  })
})

describe('autoIndentAfter', () => {
  it('nests after a key with no value', () => {
    expect(autoIndentAfter('days:')).toBe('  ')
    expect(autoIndentAfter('  - slots:')).toBe('      ')
  })
  it('continues list item keys', () => {
    expect(autoIndentAfter('  - label: Mon')).toBe('    ')
    expect(autoIndentAfter('    name: x')).toBe('    ')
  })
})

describe('checkYamlSyntax', () => {
  it('returns null for valid yaml', () => {
    expect(checkYamlSyntax(DOC)).toBeNull()
  })
})
