// Spec 0049: the custom marketplace and skill source registry's names, shapes and rules (loop.skill_sources, through
// loop-engine's /workbench/skill-sources), shared by the server's route module (skill-sources-control.ts) and
// /connect/extensions' client panel, so a page imports nothing that reads a file or a token.
//
// A source is one of three kinds: a git marketplace (a repository whose marketplace lists plugins and skills), a plugin
// repository, or a custom skill authored here (its SKILL.md text kept in the row). A git source names an https URL on a
// public host and, optionally, a ref; a custom skill names neither. Nothing in a source may look like a key: it names
// where a credential is kept, never the credential.

export const SKILL_SOURCE_KINDS = ['git_marketplace', 'plugin_repo', 'custom_skill'] as const
export type SkillSourceKind = (typeof SKILL_SOURCE_KINDS)[number]
export const SKILL_SOURCE_KIND_LABELS: Record<SkillSourceKind, string> = {
  git_marketplace: 'Marketplace (git)', plugin_repo: 'Plugin repository', custom_skill: 'Custom skill',
}
export const SOURCE_ID_RE = /^src-[0-9a-f]{8,64}$/
export const SOURCE_REF_RE = /^[A-Za-z0-9._/+-]{1,128}$/
export const SOURCE_NAME_MAX = 128
export const SOURCE_DESCRIPTION_MAX = 1000
export const SOURCE_URL_MAX = 512
export const SKILL_MARKDOWN_MAX = 65536
export const SKILL_SOURCES_API = '/api/v1/workbench/skill-sources'
export const skillSourcePath = (id: string) => `${SKILL_SOURCES_API}/${encodeURIComponent(id)}`

export interface SkillSource {
  source_id: string; name: string; kind: SkillSourceKind; repo_url: string | null; ref: string | null; description: string
  skill_markdown: string | null; enabled: boolean; created_by: string; created_at: string; updated_at: string
}
export interface SkillSourceList { skill_sources: SkillSource[]; count: number }
/** What /connect/extensions knows on first paint: off (loop control off), signed_out, admin_only (a viewer: the registry
 *  is an admin's), on with the list, or error with the reason. */
export interface SkillSourcesView { state: 'off' | 'signed_out' | 'admin_only' | 'on' | 'error'; list: SkillSourceList | null; note: string | null; canWrite: boolean }

// loop-engine's PRIVATE_SUFFIXES (skill_sources.py), and a cluster Service's.
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$|\.(local|internal|lan|home\.arpa|localdomain|corp|intranet|svc|svc\.cluster\.local)$/i
const ADDRESS = /^\d+\.\d+\.\d+\.\d+$|^\[.*\]$/

/** A git source's URL: https, a named public host (never an address or a local name), no user, password, query or
 *  fragment; else the reason. loop-engine checks it again. */
export function repoUrlProblem(v: string): string | null {
  if (!v || [...v].length > SOURCE_URL_MAX) return `The repository URL is 1 to ${SOURCE_URL_MAX} characters`
  if (/[\s\\]/.test(v) || /[^\x21-\x7e]/.test(v)) return 'The repository URL is printable ASCII with no space or backslash'
  let u: URL
  try { u = new URL(v) } catch { return 'The repository URL cannot be read' }
  if (u.protocol !== 'https:') return 'The repository URL is https'
  if (u.username || u.password || u.search || u.hash || v.includes('?') || v.includes('#')) return 'The repository URL names no user, password, query or fragment'
  if (v.includes('..')) return 'The repository URL has no ".." in it'
  const host = u.hostname.toLowerCase()
  if (!host.includes('.') || LOCAL.test(host) || ADDRESS.test(host)) return 'The repository URL names a public host, not an address or a local name'
  return null
}

/** A ref: a branch, a tag or a commit, at most 128 characters, no '..'. */
export const refProblem = (v: string): string | null =>
  !v || (SOURCE_REF_RE.test(v) && !v.includes('..')) ? null : 'The ref is a branch, tag or commit: letters, digits, . _ / + - and no ".."'

/** The starting text of a new custom skill: SKILL.md's front matter and a body to replace. */
export const SKILL_TEMPLATE = `---
name: my-skill
description: One line saying when an agent should use this skill.
---

# My skill

1. The first step.
2. How to know it worked.
`
