// Spec 0043: /connect's hub-mcp card lists hub-mcp's 39 live tools exactly (37 before ASK-25, 35 before spec 0080, 29 before spec 0078), 25 read-only and 14
// admin-gated control tools, in two labelled groups, with the skills catalog's pin. The names are written out here: the web app never reads
// hub-mcp's files (AGENTS.md rule 9); services/mcp/tests/test_tool_inventory.py proves the server registers this list.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { McpExtensionsPanel } from '@/components/ConnectCapabilities'
import { HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT, SKILLS_CATALOG, TEMPLATES, TOOLS, type WorkbenchView } from '@/lib/workbench-catalog'

const READ_ONLY = [
  'hub_orient', 'notebook_search', 'notebook_read', 'c1_read', 'github_read', 'graph_query', 'graph_stats',
  'loop_runs', 'loop_run_detail', 'loop_graphs', 'work_list', 'work_get', 'ontology_read', 'facts_neighbors',
  'facts_path', 'facts_blast_radius', 'facts_contradictions', 'rag_search', 'chat_list_threads', 'chat_read_thread',
  'approval_list', 'gateway_policy_status', 'gateway_list_tools', 'hub_capability_list', 'hub_capability_query',
]
const ADMIN_GATED = [
  'loop_start', 'loop_steer', 'loop_approve', 'loop_resume', 'work_create', 'work_claim', 'work_update',
  'work_handoff', 'work_release', 'work_comment', 'facts_assert', 'chat_send', 'approval_decide', 'gateway_invoke',
]
const ORDER = [
  'hub_orient', 'notebook_search', 'notebook_read', 'c1_read', 'github_read', 'graph_query', 'graph_stats',
  'loop_runs', 'loop_run_detail', 'loop_graphs', 'loop_start', 'loop_steer', 'loop_approve', 'loop_resume',
  'work_list', 'work_get', 'work_create', 'work_claim', 'work_update', 'work_handoff', 'work_release',
  'work_comment', 'ontology_read', 'facts_neighbors', 'facts_path', 'facts_blast_radius', 'facts_contradictions',
  'rag_search', 'facts_assert', 'chat_list_threads', 'chat_read_thread', 'chat_send', 'approval_list', 'approval_decide', 'gateway_policy_status',
  'gateway_list_tools', 'gateway_invoke', 'hub_capability_list', 'hub_capability_query',
]

const hub = TOOLS.filter((t) => t.group === 'hub-mcp')
const view: WorkbenchView = { state: 'off', canWrite: false, agents: null, providers: null, models: null, usage: null, connectors: null, marketplace: null, notes: {} }

describe('hub-mcp\'s tools on /connect (spec 0043)', () => {
  it('lists exactly the 39 tools the server registers, in its order: 25 read-only and 14 admin-gated', () => {
    expect(hub.map((t) => t.id)).toEqual(ORDER)
    expect([HUB_MCP_TOOL_COUNT, HUB_MCP_ADMIN_TOOL_COUNT]).toEqual([39, 14])
    expect(hub.filter((t) => !t.writes).map((t) => t.id).sort()).toEqual([...READ_ONLY].sort())
    expect(hub.filter((t) => t.writes).map((t) => t.id).sort()).toEqual([...ADMIN_GATED].sort())
    const ids = TOOLS.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const t of hub) expect(t.summary.length).toBeGreaterThan(0)
  })

  it('every agent template grants only tools that exist', () => {
    const known = new Set(TOOLS.map((t) => t.id))
    for (const t of TEMPLATES) for (const id of (t.fields.tools as string[] | undefined) ?? []) expect(known.has(id), `${t.id}: ${id}`).toBe(true)
  })

  it('the Skills & MCP gateway card states 39 tools, shows the read-only and admin-gated groups apart, and badges the skills pin', () => {
    const html = renderToStaticMarkup(createElement(McpExtensionsPanel, { view }))
    expect(html).toContain('39 tools, 25 read-only and 14 admin-gated control tools')
    expect(html).toContain('>Read-only (25)</span>')
    expect(html).toContain('>Admin-gated control (14)</span>')
    const group = (cls: string) => html.split(`class="wb-hubmcp-g ${cls}"`)[1].split('</div></div>')[0]
    expect(group('ro').match(/class="wb-cap"/g)?.length).toBe(25)
    expect(group('admin').match(/class="wb-cap w"/g)?.length).toBe(14)
    expect(group('admin')).not.toContain('class="wb-cap"')
    for (const id of ORDER) expect(html).toContain(`>${id}</span>`)
    expect(html).toContain(`${SKILLS_CATALOG.source_repo} @ <code>${SKILLS_CATALOG.pinned_ref}</code>`)
    expect(SKILLS_CATALOG.pinned_ref).toBe('dc7989d')
  })
})
