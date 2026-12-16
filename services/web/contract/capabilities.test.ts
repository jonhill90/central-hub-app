import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validator } from './schema'

// Spec 0042: the contract's schemas take what loop-engine builds: its box spec for an agent (tests/fixtures, made by
// box_runner.py) and the bundled skills catalog as the marketplace answers it with nothing installed. Offline.
const box = JSON.parse(readFileSync('tests/fixtures/box-spec-builder.json', 'utf8'))
const catalog = JSON.parse(readFileSync('src/lib/skills-catalog.json', 'utf8'))
const AT = '2026-12-05T09:30:00.000000+00:00'

describe('the spec 0042 schemas (openapi/hub-api.yaml)', () => {
  it('a box spec is valid; one that exposes VNC or names no manifest kind is not', () => {
    const ok = validator('WorkbenchBoxSpecResult')
    expect(ok({ ok: true, status: 200, result: box }).errors).toEqual([])
    expect(ok({ ok: true, status: 200, result: { ...box, vnc: { ...box.vnc, exposed: true } } }).ok).toBe(false)
    expect(ok({ ok: true, status: 200, result: { ...box, manifests: { ...box.manifests, job: { ...box.manifests.job, kind: 'Pod' } } } }).ok).toBe(false)
  })
  it('the marketplace of the bundled catalog is valid, 44 skills and 3 plugins', () => {
    const none = { listed: true, installed: false, enabled: false, installed_version: null, installed_ref: null, pin_matches: null }
    const items = [
      ...catalog.skills.map((s: Record<string, string>) => ({ id: s.id, kind: 'skill', name: s.name, slug: s.slug, category: s.category, description: s.description, source_repo: catalog.source_repo, pinned_ref: catalog.pinned_ref, sha256: s.sha256, ...none })),
      ...catalog.plugins.map((p: Record<string, string>) => ({ id: p.id, kind: p.kind, name: p.name, slug: p.id.split(':')[1], category: p.category, description: p.description, source_repo: p.source_repo, pinned_ref: p.pinned_ref, sha256: p.sha256, ...none })),
    ]
    const result = { format: catalog.format, source_repo: catalog.source_repo, pinned_ref: catalog.pinned_ref, pinned_commit: catalog.pinned_commit, categories: catalog.categories, items, count: items.length, skills: 44, installed: 0, enabled: 0 }
    expect(validator('WorkbenchMarketplaceResult')({ ok: true, status: 200, result }).errors).toEqual([])
    expect(items).toHaveLength(47)
  })
  it('a connector names a key only by reference, and an env reference only on the connectors\' allowlist', () => {
    const input = validator('WorkbenchConnectorInput')
    const base = { id: 'grafana', name: 'Grafana', kind: 'grafana', endpoint_url: 'https://grafana.example.com' }
    expect(input({ ...base, secret_ref: 'openbao:c1/connectors/grafana', key_hint: '••••7Q2f' }).errors).toEqual([])
    expect(input({ ...base, secret_ref: 'env:HUB_CONNECTOR_GRAFANA' }).ok).toBe(true)
    expect(input({ ...base, secret_ref: 'env:ANTHROPIC_API_KEY' }).ok).toBe(false)
    expect(input({ ...base, secret_ref: 'sk-ant-api03-' + 'Zq9'.repeat(20) }).ok).toBe(false)
    expect(input({ ...base, kind: 'ssh' }).ok).toBe(false)
    const row = { ...base, access_mode: 'read_only', secret_ref: null, key_hint: null, enabled: true, notes: '', status: 'auth_required', last_latency_ms: 38, last_checked_at: AT, has_secret_ref: false, version: 1, updated_at: AT, secret_status: 'not_required' }
    expect(validator('WorkbenchConnectorsResult')({ ok: true, status: 200, result: { connectors: [row], count: 1 } }).errors).toEqual([])
    const plugin = { id: 'skill:tdd', kind: 'skill', name: 'tdd', source_repo: 'jonhill90/skills', pinned_ref: 'dc7989d', sha256: catalog.skills.find((s: { slug: string }) => s.slug === 'tdd').sha256, category: 'engineering', description: '', enabled: true, installed_by: 'web:jon', version: 1, updated_at: AT }
    expect(validator('WorkbenchPluginResult')({ ok: true, status: 201, result: { plugin } }).errors).toEqual([])
    expect(validator('WorkbenchPluginChange')({ kind: 'plugin' }).ok).toBe(false)
  })
  it('validates the ASK-25 CapabilityRegistryResponse schema for /api/v1/capabilities', () => {
    const raw = JSON.parse(readFileSync('src/data/capability_registry.json', 'utf8'))
    const sample = {
      schema_version: raw.schema_version,
      generated_at_utc: raw.generated_at_utc,
      updated_at_utc: raw.updated_at_utc,
      registry_sha256: raw.registry_sha256,
      total_capabilities: raw.capabilities.length,
      coverage_count: raw.coverage_count,
      primitive_families: raw.primitive_families,
      covered_families: raw.covered_families,
      verified_count: 23,
      candidate_count: 18,
      quarantine_blocked_count: 6,
      std0006_summary: { compliant: 47, rejected: 4 },
      family_counts: { knowledge: 1, models: 16 },
      status_counts: { VERIFIED_CHAMPION: 9 },
      matched_count: raw.capabilities.length,
      filters: { q: '', family: null, status: null, std0006: 'all' },
      capabilities: raw.capabilities,
    }
    expect(validator('CapabilityRegistryResponse')(sample).errors).toEqual([])
  })
})
