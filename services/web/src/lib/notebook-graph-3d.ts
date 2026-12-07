// Spec 0066: the notebook graph in 3D, its pure half (NotebookGraph3D.tsx draws it with webgl-graph-3d.ts). Which notes a
// folder filter keeps, each folder's colour slot, the seeded Barnes-Hut layout (each top-level folder a cluster round its
// own anchor, the same notes the same picture), a note's sprite size, the search that flies the camera to a note, and a
// note's neighbours for the hover spotlight. No DOM and no node: the browser and the tests run it.
import type { NotebookGraph, NotebookGraphNode } from './notebook-graph'
import { Layout3D } from './webgl-graph-3d'

/** The colour slots, in order: a folder takes the slot of its rank (most notes first); more folders share the last. */
export const FOLDER_TONES = ['--cat-1', '--cat-2', '--cat-3', '--gl-cyan', '--gl-violet', '--info', '--warn', '--danger', '--muted'] as const
export const toneSlot = (rank: number) => Math.min(Math.max(0, rank), FOLDER_TONES.length - 1)
/** A note's page, as notebook-render.ts' noteHref makes it (that module imports node:path, so the browser keeps its own). */
export const noteHref = (notePath: string): string => '/notebook/' + notePath.split('/').map(encodeURIComponent).join('/')
/** A folder's label: the root's notes are "(root)". */
export const folderLabel = (id: string) => id || '(root)'

/** The notes and links a folder filter keeps (null keeps every folder). */
export function filterGraph(g: Pick<NotebookGraph, 'nodes' | 'edges'>, keep: ReadonlySet<string> | null): Pick<NotebookGraph, 'nodes' | 'edges'> {
  if (!keep) return g
  const nodes = g.nodes.filter((n) => keep.has(n.folder))
  const ids = new Set(nodes.map((n) => n.id))
  return { nodes, edges: g.edges.filter((e) => ids.has(e.source) && ids.has(e.target)) }
}

/** A note's sprite, across, in world units: a leaf small, a hub large. */
export const noteSize = (degree: number) => 14 + Math.sqrt(degree) * 6

/** The layout: one group per top-level folder (in `folders`' order), the links as index pairs, seeded from the paths. */
export function layoutNotebook3D(nodes: readonly NotebookGraphNode[], edges: Pick<NotebookGraph, 'edges'>['edges'], folders: readonly string[]): Layout3D {
  const at = new Map(nodes.map((n, i) => [n.id, i]))
  const slot = new Map(folders.map((f, i) => [f, i]))
  const pairs: number[] = []
  for (const e of edges) { const a = at.get(e.source), b = at.get(e.target); if (a !== undefined && b !== undefined && a !== b) pairs.push(a, b) }
  const groupOf = Int32Array.from(nodes.map((n) => slot.get(n.folder) ?? 0))
  return new Layout3D(nodes.length, Int32Array.from(pairs), groupOf, Math.max(1, folders.length), {
    seed: nodes.map((n) => n.id).join('|'), charge: -28, linkDistance: 20, clusterStrength: 0.08,
    // Many notes: fewer, coarser ticks so the browser settles a 2,500-note vault in a few seconds.
    theta2: nodes.length > 1200 ? 1.6 : 1, ticks: nodes.length > 1200 ? 220 : 300,
  })
}

/** The best notes for a search, at most `limit`: every word must be in the label, path or tags; a label hit ranks first,
 *  then more links. */
export function searchNotes(nodes: readonly NotebookGraphNode[], q: string, limit = 8): NotebookGraphNode[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)
  if (!words.length) return []
  const scored: { n: NotebookGraphNode; s: number }[] = []
  for (const n of nodes) {
    const l = n.label.toLowerCase(), p = n.path.toLowerCase(), t = n.tags.join(' ').toLowerCase()
    let s = 0
    for (const w of words) {
      const hit = (l.startsWith(w) ? 12 : l.includes(w) ? 8 : 0) + (t.includes(w) ? 3 : 0) + (p.includes(w) ? 1 : 0)
      if (!hit) { s = 0; break }
      s += hit
    }
    if (s) scored.push({ n, s: s + Math.min(5, n.degree / 4) })
  }
  return scored.sort((a, b) => b.s - a.s || a.n.path.localeCompare(b.n.path)).slice(0, limit).map((x) => x.n)
}

/** Each note's neighbours, by id. */
export function adjacency(edges: Pick<NotebookGraph, 'edges'>['edges']): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>()
  const add = (a: string, b: string) => { let s = m.get(a); if (!s) m.set(a, (s = new Set())); s.add(b) }
  for (const e of edges) { add(e.source, e.target); add(e.target, e.source) }
  return m
}
