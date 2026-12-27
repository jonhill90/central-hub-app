// Zero-dependency parser & loader for docs/architecture/central-hub.likec4.
// Uses node:fs only in loadCentralHubArchitecture() (server-side) with an embedded snapshot fallback for standalone builds.

export type C4ElementKind = 'actor' | 'system' | 'container' | 'datastore' | 'external'
export type C4ViewId = 'context' | 'containers'

export interface C4Element {
  id: string
  kind: C4ElementKind
  label: string
  description: string
  technology?: string
  parent?: string | null
}

export interface C4Relationship {
  id: string
  from: string
  to: string
  label: string
  technology?: string
}

export interface C4View {
  id: C4ViewId
  of: string
  title: string
  includeAll: boolean
  includeIds: string[]
}

export interface C4Model {
  elements: C4Element[]
  relationships: C4Relationship[]
  views: C4View[]
  source: 'file' | 'snapshot'
}

export interface C4NodeBox {
  element: C4Element
  x: number
  y: number
  w: number
  h: number
}

export interface C4Layout {
  width: number
  height: number
  nodes: C4NodeBox[]
}

/** Embedded fallback matching docs/architecture/central-hub.likec4 (D-0013 public-safe). */
export const CENTRAL_HUB_LIKEC4_SNAPSHOT = `// Public-safe C4 architecture model for Central Hub (D-0013 compliant).
specification {
  element actor {
    style {
      shape person
    }
  }
  element system
  element container
  element datastore {
    style {
      shape storage
    }
  }
  element external
}

model {
  operator = actor 'Operator' {
    description 'Human operator using the Central Hub web cockpit over HTTPS.'
  }

  centralHub = system 'Central Hub' {
    description 'Modular web cockpit, MCP gateway, and checkpointed loop execution runtime.'

    web = container 'Web Cockpit (services/web)' {
      description 'Next.js UI, Studio Mode inline widget grid, and /api/v1 facade behind src/lib/hub.ts.'
      technology 'Next.js / TypeScript'
    }

    loopEngine = container 'Loop Engine (services/loop-engine)' {
      description 'HTTP control API, checkpointed loop runner, scheduler, preferences ledger, and intake queue.'
      technology 'Python / stdlib + psycopg'
    }

    hubMcp = container 'Hub MCP (services/mcp)' {
      description 'Read-only-by-default MCP server with OAuth/OIDC verification and optional admin-gated loop tools.'
      technology 'Python / MCP SDK'
    }

    postgres = datastore 'PostgreSQL 16 (facts-db)' {
      description 'Bi-temporal fact graph, runtime facts, loop checkpoints, task board, and synergy leases.'
      technology 'PostgreSQL 16'
    }

    qdrant = datastore 'Qdrant Vector Index' {
      description 'Dense vector index backing hybrid retrieval and portable memory snapshots.'
      technology 'Qdrant'
    }

    agentBox = container 'Agent Box Job (services/agent-box)' {
      description 'Sandboxed non-root Kubernetes Job executing bounded tool runs with no inbound access to loop-engine.'
      technology 'Debian slim container'
    }

    workstationBridge = container 'Workstation Bridge' {
      description 'Outbound-polling agy acp bridge draining harness jobs with zero inbound listening ports.'
      technology 'Python / ACP'
    }

    localGpu = external 'Local GPU Endpoint' {
      description 'Open-weight inference endpoint for dense embeddings and System-1 pre-triage.'
      technology 'OpenAI-compatible HTTPS'
    }

    integrationPacks = external 'Integration Packs (85/15 Dual-Unlock)' {
      description '19 modular integration packs providing read-only telemetry widgets and scoped adapters.'
      technology 'Pack manifests & HTTPS APIs'
    }
  }

  operator -> centralHub.web 'Uses cockpit and Studio Mode' 'HTTPS'
  operator -> centralHub.hubMcp 'Connects approved MCP clients' 'OAuth PKCE / HTTPS'

  centralHub.web -> centralHub.loopEngine 'Controls runs, workbench, and preferences' 'HTTP API + token'
  centralHub.web -> centralHub.postgres 'Reads bi-temporal facts and run history' 'SQL (read-only)'
  centralHub.web -> centralHub.integrationPacks 'Reads pack telemetry widgets' 'HTTP / manifests'

  centralHub.hubMcp -> centralHub.loopEngine 'Invokes gated loop and synergy tools' 'HTTP API + actor header'
  centralHub.hubMcp -> centralHub.postgres 'Reads bi-temporal facts and loop schema' 'SQL (read-only)'

  centralHub.loopEngine -> centralHub.postgres 'Writes checkpoints, tasks, leases, and runtime facts' 'SQL (schema loop)'
  centralHub.loopEngine -> centralHub.qdrant 'Stores and queries retrieval vectors' 'HTTP'
  centralHub.loopEngine -> centralHub.agentBox 'Creates sandboxed execution Jobs' 'Kubernetes API'
  centralHub.loopEngine -> centralHub.localGpu 'Requests embeddings and System-1 triage' 'HTTPS'
  centralHub.loopEngine -> centralHub.integrationPacks 'Polls enabled pack adapters' 'HTTPS'

  centralHub.workstationBridge -> centralHub.loopEngine 'Polls and reports harness jobs outbound' 'HTTPS worker route'
}

views {
  view context of centralHub {
    title 'Central Hub — Context View'
    include operator, centralHub, centralHub.localGpu, centralHub.integrationPacks
  }

  view containers of centralHub {
    title 'Central Hub — Container View'
    include *
  }
}`

const ELEMENT_DECL_RE = /^([a-zA-Z0-9_]+)\s*=\s*(actor|system|container|datastore|external)\s+'([^']*)'(?:\s*\{)?$/
const DESC_RE = /^description\s+'([^']*)'$/
const TECH_RE = /^technology\s+'([^']*)'$/
const REL_RE = /^([a-zA-Z0-9_.]+)\s*->\s*([a-zA-Z0-9_.]+)\s+'([^']*)'(?:\s+'([^']*)')?$/
const VIEW_RE = /^view\s+(context|containers)\s+of\s+([a-zA-Z0-9_.]+)\s*\{$/
const TITLE_RE = /^title\s+'([^']*)'$/
const INCLUDE_RE = /^include\s+(.+)$/

/** Pure zero-dependency parser for the LikeC4 subset used in docs/architecture/central-hub.likec4. */
export function parseLikeC4(dsl: string, source: 'file' | 'snapshot' = 'snapshot'): C4Model {
  const elements: C4Element[] = []
  const relationships: C4Relationship[] = []
  const views: C4View[] = []

  let section: 'root' | 'spec' | 'model' | 'views' = 'root'
  let braceDepth = 0
  let sectionDepth = 0
  const elementStack: { id: string; depth: number; el: C4Element }[] = []
  let activeView: { view: C4View; depth: number } | null = null

  const lines = dsl.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.replace(/\/\/.*$/, '').trim()
    if (!line) continue

    const opens = (line.match(/\{/g) ?? []).length
    const closes = (line.match(/\}/g) ?? []).length

    if (section === 'root') {
      if (line.startsWith('specification')) { section = 'spec'; sectionDepth = braceDepth + 1 }
      else if (line.startsWith('model')) { section = 'model'; sectionDepth = braceDepth + 1 }
      else if (line.startsWith('views')) { section = 'views'; sectionDepth = braceDepth + 1 }
      braceDepth += opens - closes
      continue
    }

    if (section === 'model') {
      const elMatch = ELEMENT_DECL_RE.exec(line)
      if (elMatch) {
        const [, shortId, kind, label] = elMatch
        const parent = elementStack.length ? elementStack[elementStack.length - 1].id : null
        const id = parent ? `${parent}.${shortId}` : shortId
        const el: C4Element = { id, kind: kind as C4ElementKind, label, description: '', parent }
        elements.push(el)
        if (opens > closes) {
          elementStack.push({ id, depth: braceDepth + opens, el })
        }
        braceDepth += opens - closes
        continue
      }

      const relMatch = REL_RE.exec(line)
      if (relMatch) {
        const [, from, to, label, technology] = relMatch
        relationships.push({
          id: `${from}->${to}:${relationships.length}`,
          from,
          to,
          label,
          ...(technology ? { technology } : {}),
        })
        braceDepth += opens - closes
        continue
      }

      if (elementStack.length) {
        const top = elementStack[elementStack.length - 1].el
        const descMatch = DESC_RE.exec(line)
        if (descMatch) top.description = descMatch[1]
        const techMatch = TECH_RE.exec(line)
        if (techMatch) top.technology = techMatch[1]
      }
    } else if (section === 'views') {
      const viewMatch = VIEW_RE.exec(line)
      if (viewMatch) {
        const view: C4View = {
          id: viewMatch[1] as C4ViewId,
          of: viewMatch[2],
          title: viewMatch[1] === 'context' ? 'Central Hub — Context View' : 'Central Hub — Container View',
          includeAll: false,
          includeIds: [],
        }
        views.push(view)
        activeView = { view, depth: braceDepth + opens }
        braceDepth += opens - closes
        continue
      }
      if (activeView) {
        const titleMatch = TITLE_RE.exec(line)
        if (titleMatch) activeView.view.title = titleMatch[1]
        const incMatch = INCLUDE_RE.exec(line)
        if (incMatch) {
          const items = incMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
          if (items.includes('*')) activeView.view.includeAll = true
          else activeView.view.includeIds.push(...items)
        }
      }
    }

    braceDepth += opens - closes

    while (elementStack.length && braceDepth < elementStack[elementStack.length - 1].depth) {
      elementStack.pop()
    }
    if (activeView && braceDepth < activeView.depth) {
      activeView = null
    }
    if (braceDepth < sectionDepth) {
      section = 'root'
      sectionDepth = 0
    }
  }

  return { elements, relationships, views, source }
}

/** Load docs/architecture/central-hub.likec4 on the server, falling back to the embedded snapshot. */
export async function loadCentralHubArchitecture(): Promise<C4Model> {
  try {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const candidates = [
      path.resolve(process.cwd(), '../../docs/architecture/central-hub.likec4'),
      path.resolve(process.cwd(), 'docs/architecture/central-hub.likec4'),
    ]
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        const content = fs.readFileSync(p, 'utf8')
        const parsed = parseLikeC4(content, 'file')
        if (parsed.elements.length > 0 && parsed.views.length > 0) return parsed
      }
    }
  } catch {
    // Fall back to embedded snapshot in standalone container builds without docs/
  }
  return parseLikeC4(CENTRAL_HUB_LIKEC4_SNAPSHOT, 'snapshot')
}

/** Return the visible elements and relationships for `context` or `containers`. */
export function filterC4View(model: C4Model, viewId: C4ViewId): {
  view: C4View
  elements: C4Element[]
  relationships: C4Relationship[]
} {
  const view = model.views.find((v) => v.id === viewId) ?? {
    id: viewId,
    of: 'centralHub',
    title: viewId === 'context' ? 'Central Hub — Context View' : 'Central Hub — Container View',
    includeAll: viewId === 'containers',
    includeIds: [],
  }

  if (view.includeAll) {
    // Container view shows actors, containers, datastores, externals (skip outer system wrapper so links are clean)
    const elements = model.elements.filter((e) => e.id !== view.of)
    const visible = new Set(elements.map((e) => e.id))
    const relationships = model.relationships.filter((r) => visible.has(r.from) && visible.has(r.to))
    return { view, elements, relationships }
  }

  const wanted = new Set(view.includeIds)
  const elements = model.elements.filter((e) => wanted.has(e.id))
  // In context view, roll up relationships from children of `view.of` (except externals explicitly included) to `view.of`.
  const mapEndpoint = (id: string): string | null => {
    if (wanted.has(id)) return id
    const prefix = `${view.of}.`
    if (id.startsWith(prefix) && wanted.has(view.of)) return view.of
    return null
  }
  const seen = new Set<string>()
  const relationships: C4Relationship[] = []
  for (const r of model.relationships) {
    const from = mapEndpoint(r.from)
    const to = mapEndpoint(r.to)
    if (!from || !to || from === to) continue
    const key = `${from}->${to}`
    if (seen.has(key)) continue
    seen.add(key)
    relationships.push({
      id: `${viewId}:${key}`,
      from,
      to,
      label: r.label,
      ...(r.technology ? { technology: r.technology } : {}),
    })
  }
  return { view, elements, relationships }
}

/** Deterministic, overlap-free layered layout for Context and Container SVG views. */
export function layoutC4View(elements: readonly C4Element[], viewId: C4ViewId): C4Layout {
  const byId = new Map(elements.map((e) => [e.id, e]))
  if (viewId === 'context') {
    const width = 920
    const height = 420
    const pos: Record<string, { x: number; y: number; w: number; h: number }> = {
      operator: { x: 40, y: 155, w: 200, h: 100 },
      centralHub: { x: 340, y: 145, w: 240, h: 120 },
      'centralHub.localGpu': { x: 670, y: 65, w: 210, h: 100 },
      'centralHub.integrationPacks': { x: 670, y: 245, w: 210, h: 100 },
    }
    const nodes: C4NodeBox[] = elements.map((el, i) => ({
      element: el,
      ...(pos[el.id] ?? { x: 60 + (i % 3) * 280, y: 60 + Math.floor(i / 3) * 150, w: 220, h: 100 }),
    }))
    return { width, height, nodes }
  }

  // Container view: 4 deterministic columns (Clients/Edges -> Entry/API -> Core Runtime -> Stores & Externals)
  const width = 1040
  const height = 560
  const coords: Record<string, { x: number; y: number; w: number; h: number }> = {
    operator: { x: 30, y: 120, w: 190, h: 88 },
    'centralHub.workstationBridge': { x: 30, y: 310, w: 190, h: 88 },
    'centralHub.web': { x: 280, y: 70, w: 210, h: 92 },
    'centralHub.hubMcp': { x: 280, y: 220, w: 210, h: 92 },
    'centralHub.agentBox': { x: 280, y: 380, w: 210, h: 92 },
    'centralHub.loopEngine': { x: 545, y: 195, w: 215, h: 100 },
    'centralHub.postgres': { x: 810, y: 30, w: 200, h: 84 },
    'centralHub.qdrant': { x: 810, y: 145, w: 200, h: 84 },
    'centralHub.localGpu': { x: 810, y: 265, w: 200, h: 84 },
    'centralHub.integrationPacks': { x: 810, y: 390, w: 200, h: 84 },
  }

  const placed: C4NodeBox[] = []
  let extra = 0
  for (const el of elements) {
    const c = coords[el.id]
    if (c) placed.push({ element: el, ...c })
    else {
      placed.push({ element: el, x: 40 + (extra % 4) * 240, y: 490, w: 210, h: 60 })
      extra++
    }
  }
  void byId
  return { width, height, nodes: placed }
}
