// Spec 0134: the first read of the Knowledge Navigator, shared by /knowledge and /knowledge/library?mode=vault.
import { hub } from './hub'
import type { BrowseResult } from './knowledge-taxonomy'

export type NavigatorView = { connected: false; reason: string } | { connected: true; initial: BrowseResult }

export async function loadNavigatorView(): Promise<NavigatorView> {
  const st = await hub().notebook.state()
  if (!st.connected) return { connected: false, reason: st.reason }
  return { connected: true, initial: await hub().notebook.browse({}) }
}
