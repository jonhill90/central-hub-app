// Builds small fact graphs for the facts tests (spec 0014): the schema the loader writes, in a temporary folder.
import { mkdtempSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const SCHEMA_SQL = `
CREATE TABLE entities (entity_id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE evidence (evidence_id TEXT PRIMARY KEY, source_kind TEXT NOT NULL, source_ref TEXT NOT NULL, content_sha256 TEXT, observed_at TEXT NOT NULL, notes TEXT);
CREATE TABLE facts (
  fact_id TEXT PRIMARY KEY, subject_id TEXT NOT NULL REFERENCES entities(entity_id), predicate TEXT NOT NULL, object_value TEXT NOT NULL,
  trust_grade TEXT NOT NULL CHECK (trust_grade IN ('measured_live', 'sourced', 'inferred', 'not_tested')),
  evidence_id TEXT NOT NULL REFERENCES evidence(evidence_id), valid_from TEXT NOT NULL, valid_to TEXT, recorded_at TEXT NOT NULL,
  superseded_at TEXT, superseded_by TEXT REFERENCES facts(fact_id));`

export const EV1 = { evidence_id: 'ev1', source_kind: 'receipt', source_ref: 'run-a/receipt.json', content_sha256: 'a'.repeat(64), observed_at: '2026-11-01T00:00:00Z', notes: 'delegate.sh receipt.json' }
export const EV2 = { evidence_id: 'ev2', source_kind: 'receipt', source_ref: 'run-b/receipt.json', content_sha256: null, observed_at: '2026-11-02T00:00:00Z', notes: null }

export const ENTITIES_SQL = "INSERT INTO entities VALUES ('run:a', 'run', 'Run A', '2026-11-01T00:00:00Z'), ('run:b', 'run', 'Run B', '2026-11-02T00:00:00Z')"

// f1 held from 11-01 to 11-10 and was superseded by f2 at 11-10 (G3); f6's evidence row is missing (G4).
export const FACTS: (string | null)[][] = [
  ['f1', 'run:a', 'status', 'old', 'measured_live', 'ev1', '2026-11-01T00:00:00Z', '2026-11-10T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-10T00:00:00Z', 'f2'],
  ['f2', 'run:a', 'status', 'new', 'measured_live', 'ev1', '2026-11-10T00:00:00Z', null, '2026-11-10T00:00:00Z', null, null],
  ['f3', 'run:a', 'owner', 'builder', 'sourced', 'ev2', '2026-11-01T00:00:00Z', null, '2026-11-01T00:00:00Z', null, null],
  ['f4', 'run:b', 'verdict', 'PASS', 'inferred', 'ev2', '2026-11-02T00:00:00Z', null, '2026-11-02T00:00:00Z', null, null],
  ['f5', 'run:b', 'note', 'unchecked', 'not_tested', 'ev2', '2026-11-02T00:00:00Z', null, '2026-11-02T00:00:00Z', null, null],
  ['f6', 'run:b', 'ghost', 'x', 'measured_live', 'ev-missing', '2026-11-02T00:00:00Z', null, '2026-11-02T00:00:00Z', null, null],
]

export const tmp = () => mkdtempSync(path.join(tmpdir(), 'facts-'))
export const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

/** A graph with the fixture rows; `sql` replaces the schema to build broken graphs. Written with foreign keys off. */
export function makeGraph(dir: string = tmp(), sql: string = SCHEMA_SQL, rows = true): string {
  const file = path.join(dir, 'graph.sqlite')
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false })
  db.exec(sql)
  if (rows) {
    db.exec(ENTITIES_SQL)
    const ev = db.prepare('INSERT INTO evidence VALUES (?, ?, ?, ?, ?, ?)')
    for (const e of [EV1, EV2]) ev.run(...Object.values(e))
    const f = db.prepare('INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const r of FACTS) f.run(...r)
  }
  db.close()
  return file
}
