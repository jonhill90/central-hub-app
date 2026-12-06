// A person's display choices on /profile (spec 0029), kept in this browser only: localStorage key hub_profile_prefs_v1,
// shared between the top bar, /runs and /profile, in this tab and others, by the hub:prefs-changed event and the
// browser's storage event. Every value read back is checked, and anything not allowed falls back to its default. An
// avatar image is a PNG, JPEG or WebP data URL of at most 64 KB, never SVG or a link, so it cannot carry script or call
// out. The theme stays where the top bar's toggle keeps it (localStorage key theme, spec 0009). Pure: no React.

export const PREFS_KEY = 'hub_profile_prefs_v1'
export const PREFS_EVENT = 'hub:prefs-changed'
export const THEME_EVENT = 'hub:theme-changed'
export const IMAGE_MAX = 64 * 1024
export const IMAGE_SIDE = 128
export const DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/

export const PRESET_IDS = ['summit', 'ridge', 'orbit', 'grid', 'wave', 'prism', 'delta', 'tide'] as const
export type PresetId = (typeof PRESET_IDS)[number]
export const RUNS_VIEWS = ['graph', 'tree', 'grid', 'table'] as const
export type RunsView = (typeof RUNS_VIEWS)[number]
export const FACTS_VIEWS = ['graph', 'cells', 'table', 'ontology'] as const
export type FactsView = (typeof FACTS_VIEWS)[number]
export const MOTIONS = ['system', 'reduced'] as const
export type Motion = (typeof MOTIONS)[number]

export type AvatarChoice = { kind: 'initials' } | { kind: 'preset'; id: PresetId } | { kind: 'image'; dataUrl: string }
export interface Prefs { avatar: AvatarChoice; motion: Motion; defaultRunsView: RunsView; defaultFactsView: FactsView }

export const DEFAULT_PREFS: Prefs = { avatar: { kind: 'initials' }, motion: 'system', defaultRunsView: 'table', defaultFactsView: 'graph' }

const one = <T extends string>(list: readonly T[], v: unknown, d: T): T => ((list as readonly unknown[]).includes(v) ? (v as T) : d)

export function validImage(v: unknown): v is string {
  return typeof v === 'string' && v.length <= IMAGE_MAX && DATA_URL.test(v)
}

function avatar(v: unknown): AvatarChoice {
  if (typeof v !== 'object' || v === null) return DEFAULT_PREFS.avatar
  const a = v as Record<string, unknown>
  if (a.kind === 'preset' && (PRESET_IDS as readonly unknown[]).includes(a.id)) return { kind: 'preset', id: a.id as PresetId }
  if (a.kind === 'image' && validImage(a.dataUrl)) return { kind: 'image', dataUrl: a.dataUrl }
  return DEFAULT_PREFS.avatar
}

/** Stored text (or a value) to checked prefs; whatever is not allowed is its default. */
export function parsePrefs(raw: unknown): Prefs {
  let v: unknown = raw
  if (typeof raw === 'string') { try { v = JSON.parse(raw) } catch { v = null } }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return DEFAULT_PREFS
  const p = v as Record<string, unknown>
  return {
    avatar: avatar(p.avatar),
    motion: one(MOTIONS, p.motion, DEFAULT_PREFS.motion),
    defaultRunsView: one(RUNS_VIEWS, p.defaultRunsView, DEFAULT_PREFS.defaultRunsView),
    defaultFactsView: one(FACTS_VIEWS, p.defaultFactsView, DEFAULT_PREFS.defaultFactsView),
  }
}

type Store = Pick<Storage, 'getItem' | 'setItem'>
const browserStore = (): Store | null => { try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null } }

export function loadPrefs(store: Store | null = browserStore()): Prefs {
  try { return parsePrefs(store?.getItem(PREFS_KEY) ?? null) } catch { return DEFAULT_PREFS }
}

/** Save the checked prefs, apply the motion choice and tell the rest of the page. false when the browser refuses. */
export function savePrefs(next: Prefs, store: Store | null = browserStore()): boolean {
  const p = parsePrefs(next)
  let ok = false
  try { store?.setItem(PREFS_KEY, JSON.stringify(p)); ok = store !== null } catch { ok = false }
  if (typeof document !== 'undefined') {
    applyMotion(p.motion)
    document.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: p }))
  }
  return ok
}

/** data-motion="reduced" on <html>, which the CSS honours as it does prefers-reduced-motion. */
export function applyMotion(m: Motion, root: { dataset: DOMStringMap } | null = typeof document === 'undefined' ? null : document.documentElement) {
  if (!root) return
  if (m === 'reduced') root.dataset.motion = 'reduced'
  else delete root.dataset.motion
}

export type Theme = 'dark' | 'light'
/** The theme the page shows: the saved choice, else the system setting. */
export function currentTheme(): Theme {
  const set = document.documentElement.dataset.theme
  if (set === 'light' || set === 'dark') return set
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}
/** Set and save the theme as the top bar's toggle does, and tell the toggle. */
export function setTheme(t: Theme) {
  document.documentElement.dataset.theme = t
  try { localStorage.setItem('theme', t) } catch { /* private window */ }
  document.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: t }))
}

/** One or two letters for the initials avatar: the first letters of the first two words, else the first two letters. */
export function initials(name: string | null | undefined): string {
  const words = (name ?? '').replace(/[^\p{L}\p{N}\s._-]/gu, '').split(/[\s._-]+/).filter(Boolean)
  if (words.length === 0) return ''
  const letters = words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)
  return letters.toUpperCase()
}
