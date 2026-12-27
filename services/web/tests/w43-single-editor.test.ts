import { describe, expect, it } from 'vitest'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  BLOCK_CATALOG,
  DEFAULT_WORKSPACE_DOC,
  applyBlueprintToPage,
  clearPageBlocksDoc,
  decodeWorkspaceFromC1,
  defaultAgentOverviewBlocks,
  deleteBlueprint,
  duplicateBlockInPage,
  encodeWorkspaceForC1,
  makeBlock,
  migrateLegacyOverviewGrid,
  migrateWorkspaceDoc,
  moveBlockBetweenPages,
  resetPageBlocksDoc,
  savePageAsBlueprint,
} from '@/lib/hub-workspace-doc'
import { checkPut } from '@/lib/studio-dashboards-control'

describe('W43-S1a Single Unified Editor & Building Gadgets', () => {
  it('encodes DEFAULT_WORKSPACE_DOC within DEPTH_MAX=8 so PUT /api/v1/studio/dashboards/hub-workspace passes checkPut', () => {
    const encoded = encodeWorkspaceForC1(DEFAULT_WORKSPACE_DOC)
    const checked = checkPut({ name: 'Central Hub Workspace', payload: encoded })
    expect(checked.name).toBe('Central Hub Workspace')

    const decoded = decodeWorkspaceFromC1(encoded)
    expect(decoded).not.toBeNull()
    expect(decoded!.pages.length).toBe(DEFAULT_WORKSPACE_DOC.pages.length)
    // Nested Columns slots survive encode -> decode round-trip losslessly.
    const homeCols = decoded!.pages.find((p) => p.id === 'home')?.blocks.find((b) => b.type === 'Columns')
    expect(homeCols?.slots?.[0]?.length).toBeGreaterThan(0)
  })

  it('registers all 11 Agent Profile widgets in BLOCK_CATALOG and leads defaultAgentOverviewBlocks with AgentAbout', () => {
    const agentWidgets = BLOCK_CATALOG.filter((b) => b.category === 'Agent Profile')
    expect(agentWidgets).toHaveLength(12)
    expect(agentWidgets.map((w) => w.type)).toEqual([
      'AgentProfileHeader',
      'AgentGraphReplay',
      'AgentAbout',
      'AgentRoleKpis',
      'AgentNow',
      'AgentTasks',
      'AgentSkills',
      'AgentConfig',
      'AgentActivity',
      'AgentOrgChart',
      'AgentReachability',
      'AgentContextRot',
    ])

    const defaults = defaultAgentOverviewBlocks('builder')
    expect(defaults[0].type).toBe('AgentAbout')
    expect(defaults[0].props.agentId).toBe('builder')
  })

  it('supports Building Gadgets: duplicate, move between pages, blueprints save/apply/delete, clear, and reset', () => {
    let doc = structuredClone(DEFAULT_WORKSPACE_DOC)
    const wbId = 'studio-whiteboard'
    const homeId = 'home'
    const initialWbLen = doc.pages.find((p) => p.id === wbId)!.blocks.length
    const firstBlockId = doc.pages.find((p) => p.id === wbId)!.blocks[0].id

    // Duplicate
    doc = duplicateBlockInPage(doc, wbId, firstBlockId)
    expect(doc.pages.find((p) => p.id === wbId)!.blocks).toHaveLength(initialWbLen + 1)

    // Move to another page
    const beforeHomeLen = doc.pages.find((p) => p.id === homeId)!.blocks.length
    doc = moveBlockBetweenPages(doc, wbId, homeId, firstBlockId)
    expect(doc.pages.find((p) => p.id === wbId)!.blocks).toHaveLength(initialWbLen)
    expect(doc.pages.find((p) => p.id === homeId)!.blocks).toHaveLength(beforeHomeLen + 1)

    // Save Blueprint -> verify c1 wire depth stays <= 8 with blueprint
    doc = savePageAsBlueprint(doc, wbId, 'Whiteboard Snapshot', 'Test blueprint')
    expect(doc.blueprints).toHaveLength(1)
    const bpId = doc.blueprints![0].id
    const encodedWithBp = encodeWorkspaceForC1(doc)
    expect(() => checkPut({ name: 'Central Hub Workspace', payload: encodedWithBp })).not.toThrow()
    const decodedWithBp = decodeWorkspaceFromC1(encodedWithBp)
    expect(decodedWithBp?.blueprints?.[0]?.name).toBe('Whiteboard Snapshot')

    // Clear / Tear Down
    doc = clearPageBlocksDoc(doc, wbId)
    expect(doc.pages.find((p) => p.id === wbId)!.blocks).toHaveLength(0)

    // Apply Blueprint
    doc = applyBlueprintToPage(doc, wbId, bpId)
    expect(doc.pages.find((p) => p.id === wbId)!.blocks).toHaveLength(initialWbLen)

    // Delete Blueprint
    doc = deleteBlueprint(doc, bpId)
    expect(doc.blueprints).toHaveLength(0)

    // Reset with fallback blocks
    const fallback = [makeBlock('AgentAbout')]
    doc = resetPageBlocksDoc(doc, wbId, fallback)
    expect(doc.pages.find((p) => p.id === wbId)!.blocks).toHaveLength(1)
    expect(doc.pages.find((p) => p.id === wbId)!.blocks[0].type).toBe('AgentAbout')
  })

  it('migrates legacy hub.overviewGrid.v1.<agent> layout JSON one-way into HubBlock[]', () => {
    const legacy = JSON.stringify({
      activeIds: ['about', 'kpis', 'skills', 'unknown-legacy-id'],
      layout: [
        { i: 'about', x: 0, y: 0, w: 12, h: 2 },
        { i: 'kpis', x: 0, y: 2, w: 12, h: 3 },
        { i: 'skills', x: 0, y: 5, w: 6, h: 4 },
      ],
      views: { about: 'brief', skills: 'chips' },
    })
    const migrated = migrateLegacyOverviewGrid('builder', legacy)
    expect(migrated).not.toBeNull()
    expect(migrated).toHaveLength(3)
    expect(migrated![0]).toMatchObject({
      type: 'AgentAbout',
      props: { agentId: 'builder', view: 'brief', gridX: 0, gridY: 0, gridW: 12, gridH: 2 },
    })
    expect(migrated![2]).toMatchObject({
      type: 'AgentSkills',
      props: { agentId: 'builder', view: 'chips', gridX: 0, gridY: 5, gridW: 6, gridH: 4 },
    })
  })

  it('has zero references to OverviewWidgetGrid in src/ and .agents/', () => {
    let matches = ''
    try {
      matches = execSync('grep -rn "OverviewWidgetGrid" src/ .agents/', { encoding: 'utf8' })
    } catch {
      matches = ''
    }
    expect(matches.trim()).toBe('')
  })

  it('preserves saved blueprints across encodeWorkspaceForC1 -> decodeWorkspaceFromC1 -> migrateWorkspaceDoc -> applyBlueprintToPage', () => {
    const pageId = DEFAULT_WORKSPACE_DOC.pages[0].id
    const withBp = savePageAsBlueprint(DEFAULT_WORKSPACE_DOC, pageId, 'Roundtrip BP')
    const wire = JSON.parse(JSON.stringify(encodeWorkspaceForC1(withBp)))
    const decoded = decodeWorkspaceFromC1(wire)
    expect(decoded).not.toBeNull()
    const p = decoded as unknown as Record<string, unknown>
    const pages = Array.isArray(p.pages) ? p.pages : []
    const hydrated = migrateWorkspaceDoc({ ...p, pages })
    expect(hydrated).not.toBeNull()
    expect(hydrated!.blueprints).toHaveLength(1)
    expect(hydrated!.blueprints![0].blocks.length).toBe(DEFAULT_WORKSPACE_DOC.pages[0].blocks.length)
    const applied = applyBlueprintToPage(hydrated!, pageId, hydrated!.blueprints![0].id)
    expect(applied.pages.find((pg) => pg.id === pageId)!.blocks.length).toBe(
      DEFAULT_WORKSPACE_DOC.pages[0].blocks.length,
    )
  })

  it('contains zero hex color literals in AgentProfileWidgets.tsx and studio.css', () => {
    const widgetsSrc = readFileSync('src/components/agent-profiles/AgentProfileWidgets.tsx', 'utf8')
    const studioCss = readFileSync('src/styles/studio.css', 'utf8')
    expect(widgetsSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(studioCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})
