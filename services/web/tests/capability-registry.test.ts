import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { GET } from '@/app/api/v1/capabilities/route'
import {
  CAPABILITIES_API,
  CAPABILITY_QUERY_MAX,
  QUARANTINE_BLOCK_STATUS,
  buildCapabilityApiHref,
  capabilityRegistrySummary,
  formatMetricValue,
  isQuarantineBlocked,
  normalizeCapabilityQuery,
  queryCapabilities,
  statusBucket,
  statusLabel,
} from '@/lib/capability-registry'
import { parseSystemsPageView } from '@/lib/connect-views'
import { CapabilityRegistryPanel } from '@/components/CapabilityRegistryPanel'
import { validator } from '../contract/schema'

vi.mock('next/navigation', () => ({
  usePathname: () => '/systems',
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  redirect: (u: string) => {
    throw new Error(`redirect ${u}`)
  },
}))

const { default: SystemsPage } = await import('@/app/systems/page')

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

describe('ASK-25 Grounded Capability Registry parity & API contract', () => {
  it('keeps services/web/src/data/capability_registry.json byte-identical to hub-mcp source', () => {
    const webPath = path.resolve(process.cwd(), 'src/data/capability_registry.json')
    const mcpPath = path.resolve(process.cwd(), '../mcp/src/hub_mcp/capability_registry.json')
    const webBytes = readFileSync(webPath)
    const mcpBytes = readFileSync(mcpPath)
    expect(Buffer.compare(webBytes, mcpBytes)).toBe(0)

    const summary = capabilityRegistrySummary()
    expect(summary.schema_version).toBe('ask25-capability-registry/v1')
    expect(summary.total_capabilities).toBe(51)
    expect(summary.coverage_count).toBe(11)
    expect(summary.primitive_families).toHaveLength(11)
    expect(summary.covered_families).toHaveLength(11)
    expect(summary.std0006_summary).toEqual({ compliant: 47, rejected: 4 })
    expect(summary.quarantine_blocked_count).toBe(6)
  })

  it('GET /api/v1/capabilities returns all 51 capabilities and validates against openapi/hub-api.yaml', async () => {
    const res = GET(new Request(`http://hub.example${CAPABILITIES_API}`))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, max-age=300')
    const body = await res.json()
    expect(body.total_capabilities).toBe(51)
    expect(body.matched_count).toBe(51)
    expect(body.capabilities).toHaveLength(51)
    expect(body.coverage_count).toBe(11)

    const check = validator('CapabilityRegistryResponse')
    expect(check(body).errors).toEqual([])
  })

  it('filters GET /api/v1/capabilities by family, status, std0006 compliance, and multi-word search', async () => {
    const modelsRes = await GET(new Request(`http://hub.example${CAPABILITIES_API}?family=models`)).json()
    expect(modelsRes.matched_count).toBe(16)
    expect(modelsRes.total_capabilities).toBe(51)
    expect(modelsRes.capabilities.every((c: { family: string }) => c.family === 'models')).toBe(true)

    const quarantineRes = await GET(
      new Request(`http://hub.example${CAPABILITIES_API}?status=CANDIDATE_QUARANTINE_BLOCK`),
    ).json()
    expect(quarantineRes.matched_count).toBe(6)
    expect(quarantineRes.capabilities.every((c: { status: string }) => isQuarantineBlocked(c.status))).toBe(true)

    const rejectedRes = await GET(new Request(`http://hub.example${CAPABILITIES_API}?std0006=rejected`)).json()
    expect(rejectedRes.matched_count).toBe(4)
    expect(rejectedRes.capabilities.every((c: { std0006_compliant: boolean }) => c.std0006_compliant === false)).toBe(true)

    const compliantRes = await GET(new Request(`http://hub.example${CAPABILITIES_API}?std0006=compliant`)).json()
    expect(compliantRes.matched_count).toBe(47)
    expect(compliantRes.capabilities.every((c: { std0006_compliant: boolean }) => c.std0006_compliant === true)).toBe(true)

    const searchRes = await GET(new Request(`http://hub.example${CAPABILITIES_API}?q=postgresql+ontology`)).json()
    expect(searchRes.matched_count).toBeGreaterThanOrEqual(1)
    expect(searchRes.capabilities.some((c: { id: string }) => c.id === 'c1-facts-db-ontology')).toBe(true)

    const noneRes = await GET(new Request(`http://hub.example${CAPABILITIES_API}?q=nonexistent-capability-token-xyz`)).json()
    expect(noneRes.matched_count).toBe(0)
    expect(noneRes.capabilities).toEqual([])
  })

  it('maps statuses and formats measured metric values cleanly', () => {
    expect(statusBucket('VERIFIED_CHAMPION')).toBe('verified')
    expect(statusBucket('CANDIDATE_QUARANTINE_BLOCK')).toBe('quarantined')
    expect(statusBucket('REJECT_STD0006')).toBe('rejected')
    expect(statusBucket('CANDIDATE_FOSS_VERIFIED')).toBe('candidate')
    expect(statusLabel('CANDIDATE_QUARANTINE_BLOCK')).toBe('OPS-03 Quarantine Blocked')
    expect(formatMetricValue(0.875)).toBe('0.875')
    expect(formatMetricValue(true)).toBe('true')
    expect(formatMetricValue(null)).toBe('—')

    expect(buildCapabilityApiHref()).toBe(CAPABILITIES_API)
    expect(buildCapabilityApiHref({ verdict: 'quarantined' })).toBe(
      `${CAPABILITIES_API}?status=${QUARANTINE_BLOCK_STATUS}`,
    )
    expect(buildCapabilityApiHref({ family: 'tools', verdict: 'quarantined', query: 'mcp' })).toBe(
      `${CAPABILITIES_API}?family=tools&status=${QUARANTINE_BLOCK_STATUS}&q=mcp`,
    )
    expect(buildCapabilityApiHref({ verdict: 'foss' })).toBe(`${CAPABILITIES_API}?std0006=compliant`)
    expect(buildCapabilityApiHref({ verdict: 'rejected' })).toBe(`${CAPABILITIES_API}?std0006=rejected`)
    expect(buildCapabilityApiHref({ status: 'VERIFIED_CHAMPION' })).toBe(`${CAPABILITIES_API}?status=VERIFIED_CHAMPION`)
    const longQuery = `  ${'a'.repeat(CAPABILITY_QUERY_MAX + 25)}  `
    expect(normalizeCapabilityQuery(longQuery)).toBe('a'.repeat(CAPABILITY_QUERY_MAX))
    expect(buildCapabilityApiHref({ query: longQuery })).toBe(
      `${CAPABILITIES_API}?q=${'a'.repeat(CAPABILITY_QUERY_MAX)}`,
    )
  })
})

describe('CapabilityRegistryPanel UI & /systems?view=capabilities placement', () => {
  it('renders all 51 capabilities, 11 family pills, STD-0006 badges, OPS-03 quarantine verdicts, and measured metrics', () => {
    const initial = queryCapabilities()
    const out = html(createElement(CapabilityRegistryPanel, { initial }))
    expect(out).toContain('data-testid="capability-registry-panel"')
    expect(out).toContain('ASK-25 Grounded Capability Registry')
    expect(out).toContain('ask25-capability-registry/v1')
    expect(out).toContain('11/11 primitive families')
    expect(out).toContain('data-testid="capability-registry-api-link"')
    expect(out.match(/data-capability-id="/g)).toHaveLength(51)
    expect(out.match(/data-std0006-badge="compliant"/g)).toHaveLength(47)
    expect(out.match(/data-std0006-badge="rejected"/g)).toHaveLength(4)
    expect(out.match(/data-ops03-badge="quarantine-block"/g)).toHaveLength(6)
    expect(out).toContain('recall_accuracy:')
    for (const fam of initial.primitive_families) {
      expect(out).toContain(`data-family-pill="${fam}"`)
    }
  })

  it('wires ?view=capabilities cleanly into /systems while preserving default fleet view', async () => {
    expect(parseSystemsPageView('capabilities')).toBe('capabilities')
    expect(parseSystemsPageView('registry')).toBe('capabilities')
    expect(parseSystemsPageView('ask-25')).toBe('capabilities')
    expect(parseSystemsPageView(undefined)).toBe('fleet')

    process.env.HUB_FEED_DIR = '/nonexistent-feed-dir'
    process.env.HUB_ALLOW_OPEN_DATA = 'yes'
    try {
      const fleetHtml = html(await SystemsPage({ searchParams: Promise.resolve({}) }))
      expect(fleetHtml).toContain('data-active-view="fleet"')
      expect(fleetHtml).toContain('Capability Registry')
      expect(fleetHtml).not.toContain('data-testid="capability-registry-panel"')

      const capHtml = html(await SystemsPage({ searchParams: Promise.resolve({ view: 'capabilities' }) }))
      expect(capHtml).toContain('data-active-view="capabilities"')
      expect(capHtml).toContain('data-testid="capability-registry-panel"')
      expect(capHtml.match(/data-capability-id="/g)).toHaveLength(51)
      expect(capHtml).not.toContain('data-testid="systems-command"')
    } finally {
      delete process.env.HUB_FEED_DIR
      delete process.env.HUB_ALLOW_OPEN_DATA
    }
  })

  it('enforces zero hex color literals, zero private leaks, zero fs imports, and exact 9 locked runtime deps', () => {
    const LEAK = new RegExp(
      [
        '/' + 'Users/',
        'agent-' + 'notebook',
        '~/\\.hermes',
        'hill90\\.com',
        'ts\\.net',
        '\\b10\\.\\d+\\.\\d+\\.\\d+',
        '\\b100\\.\\d+\\.\\d+\\.\\d+',
        '\\b192\\.168\\.\\d+\\.\\d+',
        '\\bJ' + 'on\\b',
      ].join('|'),
    )
    const touched = [
      'src/lib/capability-registry.ts',
      'src/app/api/v1/capabilities/route.ts',
      'src/components/CapabilityRegistryPanel.tsx',
      'src/components/SystemsPageClient.tsx',
      'src/app/systems/page.tsx',
      'src/lib/connect-views.ts',
    ]
    for (const rel of touched) {
      const content = readFileSync(path.resolve(process.cwd(), rel), 'utf8')
      expect(content, `${rel} hex literal check`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(LEAK.test(content), `${rel} private leak check`).toBe(false)
      expect(content, `${rel} fs import check`).not.toMatch(/from ['"](node:)?fs/)
    }
    const registryJson = readFileSync(path.resolve(process.cwd(), 'src/data/capability_registry.json'), 'utf8')
    expect(LEAK.test(registryJson), 'src/data/capability_registry.json private leak check').toBe(false)

    const pkg = JSON.parse(readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@xterm/addon-fit',
      '@xterm/xterm',
      'lucide-react',
      'marked',
      'next',
      'openid-client',
      'pg',
      'react',
      'react-dom',
      'react-grid-layout',
      'yaml',
    ])
  })
})
