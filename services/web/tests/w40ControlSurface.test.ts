import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  GET as getPreferences,
  POST as postPreference,
} from '@/app/api/v1/preferences/route'
import { POST as retirePreference } from '@/app/api/v1/preferences/[id]/retire/route'
import { POST as restorePreference } from '@/app/api/v1/preferences/[id]/restore/route'
import {
  GET as getDecisionCards,
  POST as postDecisionCard,
} from '@/app/api/v1/decisions/cards/route'
import { NowStrip, summarizeControlPipeline } from '@/components/control/NowStrip'
import { summarizeConnection } from '@/lib/connection-status'
import {
  PREFERENCES_UPDATED_EVENT,
  TasteConstraintDeck,
  filterPreferences,
  formatSliceBytes,
  normalizePreferenceItem,
} from '@/components/control/TasteConstraintDeck'
import {
  DecisionCards,
  decisionBadgeLabel,
  normalizeDecisionCard,
} from '@/components/control/DecisionCards'

const ROOT = resolve(__dirname, '..')
const NEW_AND_MODIFIED = [
  'src/app/api/v1/preferences/route.ts',
  'src/app/api/v1/preferences/[id]/retire/route.ts',
  'src/app/api/v1/preferences/[id]/restore/route.ts',
  'src/app/api/v1/decisions/cards/route.ts',
  'src/components/control/NowStrip.tsx',
  'src/components/control/TasteConstraintDeck.tsx',
  'src/components/control/DecisionCards.tsx',
  'src/components/studio/HubPageView.tsx',
  'src/components/studio/FloatingStudioDock.tsx',
]

describe('Wave 40 Control Surface invariants', () => {
  it('contains zero hex color literals in all new/modified files', () => {
    const hexRe = /#[0-9a-fA-F]{3,8}\b/g
    for (const rel of NEW_AND_MODIFIED) {
      const content = readFileSync(resolve(ROOT, rel), 'utf8')
      expect(content.match(hexRe) ?? [], `hex literal found in ${rel}`).toEqual([])
    }
  })

  it('adds zero new runtime npm dependencies', () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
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

  it('contains no unintended right-side drawers (only owner-approved D-0028 RightWidgetDrawer) or forbidden branding', () => {
    const legacyToken = ['jar', 'vis'].join('')
    for (const rel of NEW_AND_MODIFIED) {
      const content = readFileSync(resolve(ROOT, rel), 'utf8')
      expect(content.toLowerCase(), `legacy token in ${rel}`).not.toContain(legacyToken)
      if (rel === 'src/components/studio/RightWidgetDrawer.tsx') continue
      expect(content, `right drawer in ${rel}`).not.toMatch(/right-\d+.*drawer|drawer.*right/i)
    }
  })

  it('exports all proxy handlers and fails closed with 503 when unconfigured', async () => {
    const prev = process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_URL
    try {
      expect(typeof getPreferences).toBe('function')
      expect(typeof postPreference).toBe('function')
      expect(typeof retirePreference).toBe('function')
      expect(typeof restorePreference).toBe('function')
      expect(typeof getDecisionCards).toBe('function')
      expect(typeof postDecisionCard).toBe('function')

      const r1 = await getPreferences()
      expect(r1.status).toBe(503)
      expect(r1.headers.get('cache-control')).toBe('no-store')

      const r2 = await getDecisionCards()
      expect(r2.status).toBe(503)
      expect(r2.headers.get('cache-control')).toBe('no-store')
    } finally {
      if (prev !== undefined) process.env.LOOP_ENGINE_API_URL = prev
    }
  })

  it('exports control surface components and wires FloatingStudioDock preference voting', () => {
    expect(typeof NowStrip).toBe('function')
    expect(typeof TasteConstraintDeck).toBe('function')
    expect(typeof DecisionCards).toBe('function')

    const dockSrc = readFileSync(
      resolve(ROOT, 'src/components/studio/FloatingStudioDock.tsx'),
      'utf8',
    )
    expect(dockSrc).toContain('dock-vote-keep')
    expect(dockSrc).toContain('dock-vote-never')
    expect(dockSrc).toContain('/api/v1/preferences')
    expect(dockSrc).toContain('PREFERENCES_UPDATED_EVENT')
    expect(PREFERENCES_UPDATED_EVENT).toBe('hub:preferences-updated')
  })

  it('computes pure helper outputs accurately', () => {
    const summary = summarizeControlPipeline({
      activeWave: 'Wave 40',
      connection: summarizeConnection(true, ['ok']),
      pendingDecisions: 2,
      decisionsAvailable: true,
    })
    expect(summary.liveHealthy).toBe(true)
    expect(summary.pendingDecisions).toBe(2)
    expect(summary.ownerUnblockLabel).toBe('2 pending')

    const meter = formatSliceBytes(512, 2048)
    expect(meter.label).toBe('512 / 2048 B')
    expect(meter.pct).toBe(25)
    expect(meter.overLimit).toBe(false)

    const items = [
      normalizePreferenceItem({ id: 'p1', bucket: 'like', text: 'Keep compact tables' })!,
      normalizePreferenceItem({ id: 'p2', vote: 'never_again', text: 'No right drawers' })!,
      normalizePreferenceItem({ id: 'p3', bucket: 'constraint', text: 'Zero hex', age_days: 45 })!,
      normalizePreferenceItem({ id: 'p4', bucket: 'like', text: 'Old rule', status: 'retired' })!,
    ]
    expect(filterPreferences(items, 'likes')).toHaveLength(1)
    expect(filterPreferences(items, 'dislikes')).toHaveLength(1)
    expect(filterPreferences(items, 'rules')).toHaveLength(1)
    expect(filterPreferences(items, 'stale')).toHaveLength(1)
    expect(filterPreferences(items, 'retired')).toHaveLength(1)

    const card = normalizeDecisionCard({
      id: 'dc-1',
      title: 'Pick storage',
      option_a: { label: 'Postgres', cost: '$0', risk: 'Low', speed: 'Fast' },
      option_b: { label: 'SQLite', cost: '$0', risk: 'Med', speed: 'Fast' },
      status: 'approved_a',
    })
    expect(card?.status).toBe('approved_a')
    expect(decisionBadgeLabel('approved_a')).toBe('Approved A')
    expect(decisionBadgeLabel('approved_b')).toBe('Approved B')
    expect(decisionBadgeLabel('rejected')).toBe('Rejected')
    expect(decisionBadgeLabel('pending')).toBeNull()
  })
})
