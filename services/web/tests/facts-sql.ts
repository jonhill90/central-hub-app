// Spec 0062 (FACTS-10): a test helper that reads a pg_dump-style fact-graph export (the shape facts_export.py writes:
// a `-- Rows: N entities, N evidence, N facts` header, then `INSERT INTO public.<table> (<columns>) VALUES` blocks of
// `('…', NULL, …),` rows, single quotes doubled inside strings, each block ended by `;`) into the shapes /facts uses:
// Fact rows joined to their evidence, and each entity's kind and label. Tests may read files; src never does.
import type { EntityMeta, Evidence, Fact, TrustGrade } from '@/lib/hub'

export type SqlValue = string | null
export interface ParsedDump {
  /** The header's counts, or null when the text has no `-- Rows:` line. */
  header: { entities: number; evidence: number; facts: number } | null
  tables: Record<string, Record<string, SqlValue>[]>
}

const INSERT = /INSERT INTO\s+(?:public\.)?([a-z_]+)\s*\(([^)]*)\)\s*VALUES\s*/gi

/** One block's rows: tuples of quoted strings (with '' for a quote), NULL, or bare numbers, up to the closing `;`. */
function readRows(text: string, at: number, cols: string[]): { rows: Record<string, SqlValue>[]; end: number } {
  const rows: Record<string, SqlValue>[] = []
  let i = at
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i++ }
  for (;;) {
    ws()
    if (text[i] !== '(') throw new Error(`expected ( at ${i}`)
    i++
    const vals: SqlValue[] = []
    for (;;) {
      ws()
      if (text[i] === "'") {
        let s = ''
        i++
        for (;;) {
          if (i >= text.length) throw new Error('unterminated string')
          if (text[i] === "'") { if (text[i + 1] === "'") { s += "'"; i += 2; continue } i++; break }
          s += text[i++]
        }
        vals.push(s)
      } else {
        const m = /^(NULL|-?\d+(?:\.\d+)?)/i.exec(text.slice(i, i + 32))
        if (!m) throw new Error(`unexpected value at ${i}: ${text.slice(i, i + 20)}`)
        vals.push(m[1].toUpperCase() === 'NULL' ? null : m[1]); i += m[1].length
      }
      ws()
      if (text[i] === ',') { i++; continue }
      if (text[i] === ')') { i++; break }
      throw new Error(`expected , or ) at ${i}`)
    }
    if (vals.length !== cols.length) throw new Error(`row of ${vals.length} values for ${cols.length} columns`)
    rows.push(Object.fromEntries(cols.map((c, k) => [c, vals[k]])))
    ws()
    if (text[i] === ',') { i++; continue }
    if (text[i] === ';') return { rows, end: i + 1 }
    throw new Error(`expected , or ; at ${i}`)
  }
}

export function parseFactsDump(text: string): ParsedDump {
  const h = /^--\s*Rows:\s*(\d+)\s+entities,\s*(\d+)\s+evidence,\s*(\d+)\s+facts/m.exec(text)
  const tables: ParsedDump['tables'] = {}
  INSERT.lastIndex = 0
  for (let m = INSERT.exec(text); m; m = INSERT.exec(text)) {
    const cols = m[2].split(',').map((c) => c.trim())
    const { rows, end } = readRows(text, INSERT.lastIndex, cols)
    ;(tables[m[1]] ??= []).push(...rows)
    INSERT.lastIndex = end
  }
  return { header: h ? { entities: +h[1], evidence: +h[2], facts: +h[3] } : null, tables }
}

/** The dump as /facts reads it: every fact joined to its evidence row (a fact whose evidence is missing is left out,
 *  as the page's reader leaves it out), the notebook's source, and each entity's kind and label. */
export function dumpToFacts(d: ParsedDump): { facts: Fact[]; meta: Record<string, EntityMeta>; dropped: number } {
  const req = (r: Record<string, SqlValue>, k: string) => { const v = r[k]; if (v === null || v === undefined) throw new Error(`${k} is NULL`); return v }
  const ev = new Map<string, Evidence>((d.tables.evidence ?? []).map((r) => [req(r, 'evidence_id'), {
    evidence_id: req(r, 'evidence_id'), source_kind: req(r, 'source_kind'), source_ref: req(r, 'source_ref'), content_sha256: r.content_sha256 ?? null, observed_at: req(r, 'observed_at'), notes: r.notes ?? null,
  }]))
  const meta: Record<string, EntityMeta> = Object.fromEntries((d.tables.entities ?? []).map((r) => [req(r, 'entity_id'), { kind: req(r, 'kind'), label: req(r, 'label') }]))
  const facts: Fact[] = []
  let dropped = 0
  for (const r of d.tables.facts ?? []) {
    const e = ev.get(req(r, 'evidence_id'))
    if (!e) { dropped++; continue }
    facts.push({
      fact_id: req(r, 'fact_id'), subject_id: req(r, 'subject_id'), predicate: req(r, 'predicate'), object_value: req(r, 'object_value'), trust_grade: req(r, 'trust_grade') as TrustGrade,
      evidence_id: e.evidence_id, valid_from: req(r, 'valid_from'), valid_to: r.valid_to ?? null, recorded_at: req(r, 'recorded_at'), superseded_at: r.superseded_at ?? null, superseded_by: r.superseded_by ?? null,
      evidence: e, source: 'notebook',
    })
  }
  return { facts, meta, dropped }
}
