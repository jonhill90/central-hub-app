import { describe, expect, it } from 'vitest'
import { validator } from './schema'

// A contract test must fail when a backend answer is wrong. These mutated answers
// must all be rejected by the schema check.
const area = { id: 'a', name: 'A', summary: 's', owner: 'o', docs: 'https://example.org', exit_path: 'e', status: 'ok' }

describe('the schema check rejects wrong answers', () => {
  const catalog = validator('Catalog')
  it('accepts a good catalog', () => expect(catalog({ areas: [area], rooms: [] }).ok).toBe(true))
  it('rejects a missing exit path', () => {
    const { exit_path: _drop, ...bad } = area
    expect(catalog({ areas: [bad], rooms: [] }).ok).toBe(false)
  })
  it('rejects an invented status', () => expect(catalog({ areas: [{ ...area, status: 'great' }], rooms: [] }).ok).toBe(false))
  it('rejects a non-https docs link', () => expect(catalog({ areas: [{ ...area, docs: 'http://x' }], rooms: [] }).ok).toBe(false))
  it('rejects an extra field such as a level', () => expect(catalog({ areas: [{ ...area, level: 3 }], rooms: [] }).ok).toBe(false))
  it('rejects an agent with nine sections', () => {
    const section = { title: 't', fields: [{ label: 'l', value: 'v' }] }
    const agent = { id: 'a', name: 'A', purpose: 'p', revision: '1', notes: '', sections: Array(9).fill(section) }
    expect(validator('Agents')({ agents: [agent] }).ok).toBe(false)
    expect(validator('Agents')({ agents: [{ ...agent, sections: Array(10).fill(section) }] }).ok).toBe(true)
  })
  it('rejects wrong fact answers', () => {
    const facts = validator('FactsState'); const stats = validator('FactStatsState')
    const evidence = { evidence_id: 'e', source_kind: 'receipt', source_ref: 'r', content_sha256: null, observed_at: 't', notes: null }
    const fact = { fact_id: 'f', subject_id: 's', predicate: 'p', object_value: 'v', trust_grade: 'sourced', evidence_id: 'e', valid_from: 't', valid_to: null, recorded_at: 't', superseded_at: null, superseded_by: null, evidence }
    const good = { available: true, filters: { subject: null, predicate: null, valid_at: null, recorded_at: '2026-12-01T00:00:00Z', min_trust: null }, limit: 50, count: 1, truncated: false, facts: [fact] }
    expect(facts(good).ok).toBe(true)
    expect(facts({ available: false, reason: 'no graph' }).ok).toBe(true)
    expect(facts({ ...good, facts: [{ ...fact, trust_grade: 'great' }] }).ok).toBe(false)
    const { evidence: _drop, ...noEvidence } = fact
    expect(facts({ ...good, facts: [noEvidence] }).ok).toBe(false)
    expect(facts({ ...good, limit: 201 }).ok).toBe(false)
    expect(facts({ available: false }).ok).toBe(false)
    const by_trust = { measured_live: 1, sourced: 0, inferred: 0, not_tested: 0 }
    const s = { available: true, entities: 1, evidence: 1, facts: 1, active_facts: 1, superseded_facts: 0, by_trust }
    expect(stats(s).ok).toBe(true)
    expect(stats({ ...s, by_trust: { measured_live: 1 } }).ok).toBe(false)
    expect(stats({ available: false }).ok).toBe(false)
  })
})
