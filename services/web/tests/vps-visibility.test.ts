import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { overviewOut, paperclipOverview } from '@/lib/paperclip-control'
import { VpsFleetStrip, type VpsFleetSection } from '@/components/VpsFleetStrip'
import { CONNECTOR_ACTIONS } from '@/lib/workbench-control'

const SAMPLE_OVERVIEW = {
  enabled: true,
  connector_id: 'paperclip-vps',
  company: 'co1',
  agents: [
    { id: 'a1', name: 'Ops Agent', role: 'ops', adapterType: 'hermes_gateway', status: 'running', updatedAt: '2026-12-16T00:00:00Z' },
    { id: 'a2', name: 'Builder Agent', role: 'engineer', adapterType: 'openclaw_gateway', status: 'idle', updatedAt: '2026-12-16T00:00:00Z' },
  ],
  tasks: [
    { id: 't1', identifier: 'HUB-1', title: 'Sync ontology graph', status: 'in_progress', priority: 'high', assigneeAgentId: 'a1', updatedAt: '2026-12-16T00:00:00Z' },
  ],
  routines: [
    { id: 'r1', title: 'Weekly Control-Plane Audit', status: 'active', assigneeAgentId: 'a1', cronExpression: '0 8 * * 1', updatedAt: '2026-12-16T00:00:00Z' },
  ],
  note: null,
}

describe('VPS Paperclip live visibility contract & UI strip', () => {
  it('exposes paperclip_list_agents and paperclip_list_routines as read-only connector actions', () => {
    expect(CONNECTOR_ACTIONS.paperclip.paperclip_list_agents).toEqual({ params: ['company', 'limit'], writes: false })
    expect(CONNECTOR_ACTIONS.paperclip.paperclip_list_routines).toEqual({ params: ['company', 'limit'], writes: false })
  })

  it('validates overviewOut strictly and rejects malformed payloads', () => {
    const ok = overviewOut(SAMPLE_OVERVIEW)
    expect(ok?.agents).toHaveLength(2)
    expect(ok?.tasks[0].identifier).toBe('HUB-1')
    expect(ok?.routines[0].cronExpression).toBe('0 8 * * 1')
    expect(overviewOut({ enabled: 'yes', agents: [], tasks: [], routines: [] })).toBeNull()
    expect(overviewOut({ enabled: true, agents: [{ id: 1 }], tasks: [], routines: [] })).toBeNull()
  })

  it('refuses overview API calls when loop control is off (503)', async () => {
    const req = new Request('http://hub.example/api/v1/workbench/paperclip/overview')
    const ans = await paperclipOverview(req, { env: {} })
    expect(ans.status).toBe(503)
    expect(ans.body.reason).toBe('loop_control_not_configured')
  })

  it('renders VpsFleetStrip cleanly across /agents, /work, /loops and /chat without throwing', () => {
    const sections: VpsFleetSection[] = ['agents', 'work', 'loops', 'chat']
    for (const section of sections) {
      const html = renderToStaticMarkup(createElement(VpsFleetStrip, { section, enabled: false, initial: { state: 'on', overview: SAMPLE_OVERVIEW, note: null } }))
      expect(html).toContain(`data-testid="vps-fleet-strip-${section}"`)
      expect(html).toContain('2 agents')
      expect(html).toContain('1 tasks')
      expect(html).toContain('1 routines')
    }
    expect(renderToStaticMarkup(createElement(VpsFleetStrip, { section: 'agents', enabled: false, initial: { state: 'off', overview: null, note: null } }))).toBe('')
  })

  it('enforces zero hex color literals, zero private leaks, and exact 9 locked runtime deps', () => {
    const touched = [
      'src/lib/paperclip.ts',
      'src/lib/paperclip-control.ts',
      'src/components/VpsFleetStrip.tsx',
      'src/app/api/v1/workbench/paperclip/overview/route.ts',
      'src/app/agents/page.tsx',
      'src/app/work/page.tsx',
      'src/app/loops/page.tsx',
      'src/app/chat/page.tsx',
    ]
    for (const rel of touched) {
      const content = readFileSync(path.join(process.cwd(), rel), 'utf8')
      expect(content, `${rel} hex literal check`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${rel} private network check`).not.toMatch(/ts\.net|\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+/i)
    }
    const pkg = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))
    expect(Object.keys(pkg.dependencies)).toHaveLength(10)
  })
})
