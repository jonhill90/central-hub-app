// Spec 0066: the whole notebook as a graph, every markdown note a node and every link between two notes an edge, for
// /notebook's 3D view. Pure: notebook.ts walks the vault (vaultFiles, its own containment rules and bounds) and hub.ts
// hands the files here. A note's label is its front matter's title, else its first heading, else its file name; its
// folder is its top-level folder (the colour it gets). An edge is a `[[wikilink]]` (`[[target]]`, `[[target|alias]]`,
// `[[target#heading]]`, `[[folder/target]]`, resolved as the note reader resolves one: by path, then file name, then
// title, case-insensitively) or a relative markdown link to a `.md` note. Links inside code are not links; a link to no
// note, a link to itself and an external link are left out; two notes linked twice are one edge.
import path from 'node:path/posix'
import { parse } from 'yaml'

export interface NotebookGraphNode {
  id: string; label: string
  /** The top-level folder, or '' for a note at the root. */
  folder: string
  path: string; degree: number; tags: string[]
}
export interface NotebookGraphEdge { source: string; target: string; kind: 'wikilink' | 'markdown' }
export interface NotebookGraphFolder { id: string; notes: number }
export interface NotebookGraph {
  nodes: NotebookGraphNode[]; edges: NotebookGraphEdge[]; folders: NotebookGraphFolder[]
  /** Links that named no note in the vault (counted, not drawn). */
  unresolved: number
  /** More notes exist than the walk read. */
  truncated: boolean
}
export type NotebookGraphRead = { connected: false; reason: string } | ({ connected: true } & NotebookGraph)

const FENCE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g
const WIKI = /!?\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g
const MDLINK = /\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
const LABEL_MAX = 120

function frontMatter(src: string): { fm: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src)
  if (!m) return { fm: {}, body: src }
  let fm: unknown = {}
  try { fm = parse(m[1]) } catch { /* a note whose front matter does not parse is still a node */ }
  return { fm: fm && typeof fm === 'object' && !Array.isArray(fm) ? (fm as Record<string, unknown>) : {}, body: src.slice(m[0].length) }
}

/** `[[...]]` targets and relative `.md` link targets in a note's body, outside code. */
export function noteLinks(body: string): { wiki: string[]; md: string[] } {
  const wiki: string[] = [], md: string[] = []
  body.split(FENCE).forEach((part, i) => {
    if (i % 2 === 1) return
    for (const m of part.matchAll(WIKI)) wiki.push(m[1].trim())
    for (const m of part.matchAll(MDLINK)) {
      const href = m[1].trim()
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('/')) continue
      let p = href.split('#')[0]
      try { p = decodeURIComponent(p) } catch { continue }
      if (p.toLowerCase().endsWith('.md')) md.push(p)
    }
  })
  return { wiki, md }
}

/** The graph of `files` (each a vault-relative path and its text). */
export function buildNotebookGraph(files: readonly { path: string; text: string }[], truncated = false): NotebookGraph {
  const notes = files.filter((f) => f.path.endsWith('.md') && !f.path.split('/').some((s) => s === '..' || s.startsWith('.')))
  const byPath = new Map<string, string>(), byStem = new Map<string, string>(), byTitle = new Map<string, string>()
  const nodes: NotebookGraphNode[] = []
  const bodies: string[] = []
  for (const f of notes) {
    if (byPath.has(f.path.toLowerCase())) continue
    const { fm, body } = frontMatter(f.text)
    const stem = path.basename(f.path, '.md')
    const title = (typeof fm.title === 'string' && fm.title.trim()) || /^#\s+(.+)$/m.exec(body)?.[1]?.trim() || stem
    const tags = (Array.isArray(fm.tags) ? fm.tags : typeof fm.tags === 'string' ? fm.tags.split(/[,\s]+/) : []).map(String).filter(Boolean).slice(0, 12)
    const folder = f.path.includes('/') ? f.path.split('/')[0] : ''
    nodes.push({ id: f.path, label: title.slice(0, LABEL_MAX), folder, path: f.path, degree: 0, tags })
    bodies.push(body)
    byPath.set(f.path.toLowerCase(), f.path)
    if (!byStem.has(stem.toLowerCase())) byStem.set(stem.toLowerCase(), f.path)
    if (!byTitle.has(title.toLowerCase())) byTitle.set(title.toLowerCase(), f.path)
  }
  const wikiTarget = (raw: string): string | null => {
    const t = raw.split(/[#^]/)[0].trim().replace(/\.md$/i, '').toLowerCase()
    if (!t) return null
    if (t.includes('/')) {
      const exact = byPath.get(`${t}.md`)
      if (exact) return exact
      return byStem.get(path.basename(t)) ?? null
    }
    return byStem.get(t) ?? byTitle.get(t) ?? null
  }
  const seen = new Set<string>(), edges: NotebookGraphEdge[] = []
  const degree = new Map<string, number>()
  let unresolved = 0
  const link = (source: string, target: string | null, kind: NotebookGraphEdge['kind']) => {
    if (!target) { unresolved++; return }
    if (target === source) return
    const key = source < target ? `${source}\n${target}` : `${target}\n${source}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push({ source, target, kind })
    degree.set(source, (degree.get(source) ?? 0) + 1); degree.set(target, (degree.get(target) ?? 0) + 1)
  }
  nodes.forEach((n, i) => {
    const { wiki, md } = noteLinks(bodies[i])
    for (const w of wiki) link(n.id, wikiTarget(w), 'wikilink')
    const dir = path.dirname(n.path)
    for (const m of md) {
      const p = path.normalize(path.join(dir === '.' ? '' : dir, m))
      link(n.id, p.startsWith('..') ? null : byPath.get(p.toLowerCase()) ?? null, 'markdown')
    }
  })
  for (const n of nodes) n.degree = degree.get(n.id) ?? 0
  const counts = new Map<string, number>()
  for (const n of nodes) counts.set(n.folder, (counts.get(n.folder) ?? 0) + 1)
  const folders = [...counts].map(([id, c]) => ({ id, notes: c })).sort((a, b) => b.notes - a.notes || a.id.localeCompare(b.id))
  return { nodes, edges, folders, unresolved, truncated }
}
