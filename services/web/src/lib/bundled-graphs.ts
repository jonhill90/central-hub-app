// Spec 0053: the loop graphs this build ships with, so /harness and /runs draw every loop definition to any signed-in
// visitor, with loop control off or the visitor not an admin. bundled-graphs.json is scripts/sync_bundled_graphs.py's copy
// of services/loop-engine/graphs/*.json, kept to the fields loop-engine's GET /graphs/<name> answers (the web app never
// reads loop-engine's files, AGENTS.md rule 9; CI's --check keeps the copy equal). tests/spec0053.test.ts runs each through
// the same graphTopology() check a live answer passes, so a bundled drawing is never trusted more than a live one; this
// module imports types only, so the client components that draw it stay free of loop-control's server reads. Data only.
import raw from './bundled-graphs.json'
import type { GraphEntry, GraphTopology } from './loop-control'

export const BUNDLED_SOURCE = 'bundled with this build'

export const BUNDLED_GRAPHS: readonly GraphTopology[] = raw.graphs as unknown as GraphTopology[]

/** The catalog entries GET /graphs would list for the bundled graphs. */
export const BUNDLED_ENTRIES: readonly GraphEntry[] = BUNDLED_GRAPHS.map((g) => ({
  name: g.name, valid: true, id: g.id, description: g.description, node_count: g.nodes.length, max_rounds: g.max_rounds,
}))

export const bundledTopology = (name: string): GraphTopology | null => BUNDLED_GRAPHS.find((g) => g.name === name) ?? null

/** The live list when loop-engine answered with one, else the bundled entries; and which it was. */
export function graphsOrBundled(live: GraphEntry[] | null | undefined): { graphs: GraphEntry[]; source: 'live' | 'bundled' } {
  return live && live.some((g) => g.valid) ? { graphs: live, source: 'live' } : { graphs: [...BUNDLED_ENTRIES], source: 'bundled' }
}
