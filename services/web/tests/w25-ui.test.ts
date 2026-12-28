// W25: the Knowledge drawer reaches a nav saved before it, and each agent role gets its own Overview KPIs.
import { describe, expect, it } from 'vitest'
import { loadCatalog } from '@/lib/catalog'
import { buildAgentProfileData, roleKpis } from '@/components/agent-profiles/AgentProfileData'
import { buildAgentCharacter } from '@/lib/agent-character'
import type { AgentView } from '@/lib/sheet'
import { DEFAULT_NAV_GROUPS, DEFAULT_NAV_ITEMS, LEGACY_V6_NAV_GROUPS, LEGACY_V6_NAV_ITEMS, DEFAULT_WORKSPACE_DOC, migrateWorkspaceDoc } from '@/lib/hub-workspace-doc'

const OLD = {
  ...DEFAULT_WORKSPACE_DOC,
  navGroups: LEGACY_V6_NAV_GROUPS.filter((g) => g.id !== 'knowledge'),
  navItems: LEGACY_V6_NAV_ITEMS.map((i) => (i.group === 'knowledge' ? { ...i, group: 'build' } : i)),
}

describe('a schemaVersion 6 nav saved before the Knowledge drawer', () => {
  it('moves the untouched knowledge pages, once', () => {
    const out = migrateWorkspaceDoc(OLD)!
    expect(out.navGroups).toEqual(DEFAULT_NAV_GROUPS)
    expect(out.navItems).toEqual(DEFAULT_NAV_ITEMS)
    expect(migrateWorkspaceDoc(out)).toBe(out)
  })
  it('keeps an edited item where the user has it', () => {
    const navItems = OLD.navItems.map((i) => (i.id === 'dictionary' ? { ...i, label: 'Terms' } : i))
    const out = migrateWorkspaceDoc({ ...OLD, navItems })!
    expect(out.navItems.find((i) => i.id === 'dictionary')).toMatchObject({ label: 'Terms', group: 'build' })
    expect(out.navItems.find((i) => i.id === 'facts')?.group).toBe('knowledge')
  })
})

describe('Overview KPIs follow the agent’s role', () => {
  const labels = (id: string) => {
    const agent = { id, name: id, purpose: 'unknown', owner: 'unknown', sections: [] as { section: string }[] }
    const character = buildAgentCharacter({ ...agent, revision: 'r', sections: [], notes: '' } as unknown as AgentView, loadCatalog('catalog'), null, null)
    return roleKpis(buildAgentProfileData(character, [], true)).map((k) => k.label)
  }
  it('builder, reviewer and persistent agents each get their own six', () => {
    expect(labels('builder')).toEqual(['Active Lanes', 'Verified PRs (7d)', 'Context Headroom', 'Quota Pool Headroom', 'Preflight / Login', 'Unanswered Approvals'])
    expect(labels('reviewer')).toEqual(['Reviews Completed', 'Bugs/P1s Caught', 'First-Pass Agreement', 'Median Latency', 'Verifier Reach', 'Spend'])
    for (const id of ['hermes', 'orchestrator']) expect(labels(id)).toEqual(['Connected Channels', 'Memory Providers Healthy', 'Active Routines', 'Distilled Skills', 'Quota Pool Headroom', '7d Multiplier'])
  })
})
