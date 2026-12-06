// Spec 0049: /connect's one Providers & Harnesses grid. Spec 0036's provider slots, spec 0047's open-weight presets and
// spec 0044's subscription harnesses were three grids, the open-weight one under its own "Fast Open-Weight" heading, and
// the slot `ollama` and the preset `local-ollama` offered the same local server twice. Here they are one list of what can
// be connected, each entry once, with its lane; a saved provider takes its entry's place, and a lane filter (All,
// Subscriptions, Open-Weight, API, Local) narrows saved and unsaved alike. Pure: nothing here reads or calls anything.
import { QUICK_HARNESSES, type QuickHarness } from './acpx'
import { isLocalProvider } from './brand-icons'
import { OPEN_WEIGHT_PRESETS, laneOf, type Lane, type OpenWeightPreset } from './open-weight'
import { PROVIDER_SLOTS, type ProviderKind, type ProviderSlot, type WbProvider } from './workbench-catalog'

export type LaneFilter = 'all' | 'subscription' | 'open_weight_fast' | 'api' | 'local'
export const LANE_FILTERS: { id: LaneFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'subscription', label: 'Subscriptions' }, { id: 'open_weight_fast', label: 'Open-Weight' },
  { id: 'api', label: 'API' }, { id: 'local', label: 'Local' },
]

/** One provider that can be connected and is not saved yet: a direct-API slot, an open-weight preset (with the models
 *  it suggests) or a subscription harness (Quick Connect). */
export type CatalogEntry = {
  provider_id: string; display_name: string; kind: ProviderKind; base_url: string; hint: string; lane: Lane; local: boolean
} & ({ origin: 'slot'; slot: ProviderSlot } | { origin: 'preset'; preset: OpenWeightPreset } | { origin: 'harness'; harness: QuickHarness })

const fromSlot = (s: ProviderSlot): CatalogEntry => ({ provider_id: s.provider_id, display_name: s.display_name, kind: s.kind, base_url: s.base_url, hint: s.hint, lane: 'api', local: isLocalProvider(s), origin: 'slot', slot: s })
const fromPreset = (p: OpenWeightPreset): CatalogEntry => ({ provider_id: p.provider_id, display_name: p.display_name, kind: p.kind, base_url: p.base_url, hint: p.hint, lane: 'open_weight_fast', local: isLocalProvider(p), origin: 'preset', preset: p })
const fromHarness = (h: QuickHarness): CatalogEntry => ({ provider_id: h.provider_id, display_name: h.display_name, kind: 'acpx_harness', base_url: `acpx://${h.harness}`, hint: h.plan, lane: 'subscription', local: false, origin: 'harness', harness: h })

/** Everything /connect offers, each provider once: subscriptions, then the direct APIs, then open-weight and local. */
export const PROVIDER_CATALOG: CatalogEntry[] = [...QUICK_HARNESSES.map(fromHarness), ...PROVIDER_SLOTS.map(fromSlot), ...OPEN_WEIGHT_PRESETS.map(fromPreset)]

/** The entries not yet saved. An entry is taken by a saved provider of its id; the local Ollama preset is also taken by
 *  any saved Ollama provider on this machine or in the cluster (one server, one card). */
export function unsavedCatalog(saved: readonly Pick<WbProvider, 'provider_id' | 'kind' | 'base_url'>[]): CatalogEntry[] {
  const localOllama = saved.some((p) => p.kind === 'ollama' && isLocalProvider(p))
  return PROVIDER_CATALOG.filter((e) => !saved.some((p) => p.provider_id === e.provider_id) && !(e.kind === 'ollama' && e.local && localOllama))
}

/** The preset or harness a saved provider came from, for its suggested models or its harness's default model. */
export const catalogEntry = (providerId: string): CatalogEntry | undefined => PROVIDER_CATALOG.find((e) => e.provider_id === providerId)

/** A saved provider's place in the filter: its lane, and whether it runs locally. */
export const savedLane = (p: WbProvider): { lane: Lane; local: boolean } => ({ lane: laneOf(p), local: isLocalProvider(p) })

export function matchesLane(x: { lane: Lane; local: boolean }, f: LaneFilter): boolean {
  if (f === 'all') return true
  if (f === 'local') return x.local
  return x.lane === f
}
