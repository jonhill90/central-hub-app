// The seven operational loops (specs 0047 and 0048), by loop definition file, each with the badge /loops and a run's page
// show. Every other definition is a delivery loop. Spec 0049: these are Central Hub's own deterministic loops, loosely
// inspired by the runtime-state ideas of arXiv:2608.21156v2 (Fig. 8) and SagaLLM; the paper names none of them, and the
// G-* short names are the hub's. Data only, no call.
export const OPERATIONAL_GRAPHS: Readonly<Record<string, string>> = {
  'task-dag-execute.json': 'G-Exec · task DAG waves',
  'error-recovery.json': 'G-Recover · error recovery',
  'contradiction-resolve.json': 'G-Contradict · contradictions',
  'saga-compensate.json': 'G-Saga · compensating rollback',
  'ontology-evolve.json': 'G-Onto · ontology evolution',
  'graph-evolve.json': 'G-Evolve · graph metrics',
  'topology-route.json': 'G-Topology · reliability routing',
}

export type CatalogFilter = 'all' | 'operational' | 'delivery'
export const CATALOG_FILTERS: readonly CatalogFilter[] = ['all', 'operational', 'delivery']
export const CATALOG_FILTER_LABELS: Readonly<Record<CatalogFilter, string>> = { all: 'All', operational: 'Operational', delivery: 'Delivery' }

export const isOperational = (name: string): boolean => Object.prototype.hasOwnProperty.call(OPERATIONAL_GRAPHS, name)

// A run names its graph by id (`saga-compensate/v1`); its badge is its file's, the id's stem with `.json`.
export function operationalBadge(graphId: string | null | undefined): string | null {
  const stem = typeof graphId === 'string' ? graphId.split('/')[0] : ''
  return stem && isOperational(`${stem}.json`) ? OPERATIONAL_GRAPHS[`${stem}.json`] : null
}

export function filterGraphs<T extends { name: string }>(graphs: readonly T[], filter: CatalogFilter): T[] {
  if (filter === 'all') return [...graphs]
  return graphs.filter((g) => isOperational(g.name) === (filter === 'operational'))
}
