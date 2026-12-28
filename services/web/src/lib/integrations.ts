// Which integrations are installed. A choice made with Install / Uninstall is kept in the workspace doc; with no
// choice yet, an integration counts as installed only while its own probe reports it live.
import type { HubWorkspaceDoc } from './hub-workspace-doc'
import type { PackLiveState } from './pack-catalog'

export function isIntegrationInstalled(doc: HubWorkspaceDoc, pack: { pack_id: string; live: PackLiveState }): boolean {
  return doc.integrations?.[pack.pack_id] ?? pack.live === 'live'
}

export function setIntegrationInstalled(doc: HubWorkspaceDoc, packId: string, installed: boolean): HubWorkspaceDoc {
  if (doc.integrations?.[packId] === installed) return doc
  return { ...doc, integrations: { ...doc.integrations, [packId]: installed } }
}

export function installStateLabel(installed: boolean, live: PackLiveState): string {
  if (!installed) return 'Available to install'
  return live === 'live' ? 'Live · Installed' : 'Installed'
}
