// Spec 0059: a marketplace import's names and shapes, shared by the route module (marketplace-import-control.ts) and
// /connect/extensions' client panel. loop-engine fetches a registered, enabled skill source's manifest (a plugin's
// .claude-plugin/plugin.json, a marketplace's .claude-plugin/marketplace.json or a SKILL.md) at its pinned ref, through its
// SSRF-pinned fetcher, size and time capped, checks its shape, and answers what it declares; with install true it installs
// one item into loop.workbench_plugins, on the change trail. Nothing here fetches anything.

export const MARKETPLACE_IMPORT_API = '/api/v1/workbench/marketplace/import'
export const MANIFEST_KINDS = ['plugin', 'marketplace', 'skill'] as const
export type ManifestKind = (typeof MANIFEST_KINDS)[number]

/** loop-engine's refusal codes for an import, each with the app's own sentence. */
export const IMPORT_CODES: Readonly<Record<string, string>> = {
  source_disabled: 'the skill source is switched off',
  source_not_fetchable: 'the skill source has nothing to fetch',
  host_not_allowed: 'the source\'s host is not one loop-engine fetches marketplaces from (LOOP_ENGINE_MARKETPLACE_HOSTS)',
  ref_not_pinned: 'the source is not pinned: give it a commit, or name the manifest\'s sha256',
  manifest_too_large: 'the manifest is over loop-engine\'s size limit',
  manifest_invalid: 'the manifest is not a plugin, marketplace or SKILL.md loop-engine reads',
  sha256_mismatch: 'the manifest is not the one the sha256 names',
  fetch_failed: 'the manifest could not be fetched',
  ssrf_blocked: 'the source\'s host resolves to an address that is not public',
  item_required: 'the marketplace lists several items: name the one to install',
  no_such_item: 'the marketplace lists no such item',
}

export interface ImportItem { id: string; kind: 'skill' | 'plugin' | 'mcp_bundle'; name: string; version: string | null; description: string; category: string; capabilities: string[] }
export interface ImportResult {
  source_id: string; repo_url: string | null; ref: string | null; path: string | null; manifest_sha256: string; manifest_kind: ManifestKind
  items: ImportItem[]; installed: Record<string, unknown> | null
}
