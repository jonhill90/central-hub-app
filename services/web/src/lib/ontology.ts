// The fact graph's ontology, version 2.0 (spec 0041). `ontology.json` is a byte-for-byte copy of loop-engine's
// `schemas/ontology.json`, which CI compares, so this app reads no other service's file (AGENTS.md rule 9). /facts shows
// loop-engine's live copy (GET /api/v1/workbench/ontology) when loop control is on, and this one otherwise, saying which.
import data from './ontology.json'

export interface EntityKindDef { kind: string; description: string; examples: string[] }
export interface PredicateDef {
  predicate: string; description: string; domain: string[] | '*'
  range: { entity_kinds: string[] | '*'; scalar: boolean }; single_valued: boolean
}
export interface TrustGradeDef { grade: string; rank: number; description: string; evidence_kinds: string[] }
export interface EvidenceKindDef { kind: string; description: string }
export interface Ontology {
  format: string; version: string; entity_key: string; entity_kinds: EntityKindDef[]; predicates: PredicateDef[]
  trust_grades: TrustGradeDef[]; evidence_kinds: EvidenceKindDef[]; dependency_predicates: string[]; rules: { id: string; rule: string }[]
  /** Spec 0045: loop-engine's generated PostgreSQL projection of this file (loop.ontology_meta, loop.ontology_kinds and
   *  loop.ontology_predicates); absent from the bundled copy and from a loop-engine older than spec 0045. */
  projection?: OntologyProjection
}
export interface OntologyProjection {
  db_projected: boolean; db_sha256: string | null; synced_at: string | null; source_sha256: string; version: string
  kind_count: number; predicate_count: number; in_sync: boolean
}

const PROJ_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
/** A projection as loop-engine answers it, each field checked, or null when it is absent or not that shape. */
export function projectionOut(v: unknown): OntologyProjection | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const p = v as Record<string, unknown>
  const sha = (x: unknown) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
  const count = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0
  const ok = typeof p.db_projected === 'boolean' && (p.db_sha256 === null || sha(p.db_sha256)) && (p.synced_at === null || (typeof p.synced_at === 'string' && PROJ_TIME.test(p.synced_at)))
    && sha(p.source_sha256) && typeof p.version === 'string' && /^[0-9]{1,3}(\.[0-9]{1,3}){1,2}$/.test(p.version) && count(p.kind_count) && count(p.predicate_count) && typeof p.in_sync === 'boolean'
  if (!ok) return null
  return { db_projected: p.db_projected as boolean, db_sha256: p.db_sha256 as string | null, synced_at: p.synced_at as string | null, source_sha256: p.source_sha256 as string, version: p.version as string, kind_count: p.kind_count as number, predicate_count: p.predicate_count as number, in_sync: p.in_sync as boolean }
}

export const BUNDLED_ONTOLOGY = data as Ontology
export const ENTITY_KEY_RE = /^([a-z][a-z-]{0,15}):([A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127})$/
export const SHA256_RE = /^[0-9a-f]{64}$/
export const FACT_ID_RE = /^rf-[0-9a-f]{8,64}$/
export const OBJECT_MAX = 500
export const EVIDENCE_REF_MAX = 500
export const EVIDENCE_TEXT_MAX = 16_000
// A credential's look, as loop-engine's ontology.py refuses it: a key's prefix, `Bearer `, a private key block. Not a long
// hex run: a commit SHA or a sha256 is one.
export const CREDENTIAL_RE = /(?:^|[\s:/="'(])(?:sk-[A-Za-z0-9_-]{8,}|sk_(?:live|test)_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer\s+[A-Za-z0-9._~+/=-]{8,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/i

export const singleValued = (o: Ontology = BUNDLED_ONTOLOGY) => new Set(o.predicates.filter((p) => p.single_valued).map((p) => p.predicate))

/** An entity key's kind when it is one of the ontology's, else null. */
export function ontologyKind(key: string, o: Ontology = BUNDLED_ONTOLOGY): string | null {
  const m = ENTITY_KEY_RE.exec(key)
  return m && o.entity_kinds.some((k) => k.kind === m[1]) ? m[1] : null
}

/** Whether a value has an ontology's shape: checked when it comes from loop-engine, so a page never draws a broken one. */
export function isOntology(v: unknown): v is Ontology {
  const o = v as Ontology
  return typeof o === 'object' && o !== null && typeof o.version === 'string' && Array.isArray(o.entity_kinds) && Array.isArray(o.predicates)
    && Array.isArray(o.trust_grades) && Array.isArray(o.evidence_kinds) && Array.isArray(o.rules) && Array.isArray(o.dependency_predicates)
    && o.predicates.every((p) => typeof p?.predicate === 'string' && typeof p.single_valued === 'boolean' && typeof p.range === 'object')
    && o.trust_grades.every((g) => typeof g?.grade === 'string' && Array.isArray(g.evidence_kinds))
}

/** The evidence kinds a trust grade may carry (the ontology's rule R3). */
export const evidenceFor = (grade: string, o: Ontology = BUNDLED_ONTOLOGY) => o.trust_grades.find((g) => g.grade === grade)?.evidence_kinds ?? []
