// Client-safe screen wall helpers (zero Node built-in imports so client bundles stay pure).

export type ScreenMode = 'terminal' | 'browser' | 'desktop' | 'app'
export type ScreenSourceKind =
  | 'terminal_pty'
  | 'browser'
  | 'desktop_vnc'
  | 'rex_pane'
  | 'acpx_stream'
  | 'app_preview'

export const SCREEN_MODES: readonly ScreenMode[] = ['terminal', 'browser', 'desktop', 'app'] as const

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export function isScreenMode(value: unknown): value is ScreenMode {
  return value === 'terminal' || value === 'browser' || value === 'desktop' || value === 'app'
}

/** A path on the hub's own authenticated screen proxy (scripts/live-screens-proxy.mjs): no traversal, no `//`. */
export function isSameOriginScreenPath(value: string): boolean {
  if (!/^\/live-screens\/[a-z0-9-]{1,32}(\/[^\s<>"']*)?$/.test(value)) return false
  const path = value.split(/[?#]/)[0]
  return !/\.\.|\/\/|\\|%2e|%2f|%5c/i.test(path)
}

export function isSafeEmbedUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/')) return isSameOriginScreenPath(trimmed) ? trimmed : null
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return null
    const host = parsed.hostname.toLowerCase()
    if (!host) return null
    if (parsed.protocol === 'https:') return parsed.toString()
    if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(host)) return parsed.toString()
    return null
  } catch {
    return null
  }
}

export function inferScreenMode(tile: {
  mode?: string | null
  sourceKind?: ScreenSourceKind | string
  providerPack?: string
  provider?: string
  id?: string
  target?: string
}): ScreenMode {
  if (isScreenMode(tile.mode)) return tile.mode
  if (tile.sourceKind === 'browser') return 'browser'
  if (tile.sourceKind === 'desktop_vnc') return 'desktop'
  if (tile.sourceKind === 'app_preview') return 'app'
  if (
    tile.sourceKind === 'terminal_pty' ||
    tile.sourceKind === 'rex_pane' ||
    tile.sourceKind === 'acpx_stream'
  ) {
    return 'terminal'
  }
  const hint = `${tile.providerPack ?? ''} ${tile.provider ?? ''} ${tile.target ?? ''} ${tile.id ?? ''}`.toLowerCase()
  if (hint.includes('neko') || hint.includes('playwright') || hint.includes('browser')) return 'browser'
  if (hint.includes('novnc') || hint.includes('vnc') || hint.includes('desktop')) return 'desktop'
  if (hint.includes('app-preview') || hint.includes('preview')) return 'app'
  return 'terminal'
}

export function inferProviderLabel(tile: {
  provider?: string
  providerPack?: string
  sourceKind?: ScreenSourceKind
  id?: string
}): string {
  const pack = (tile.providerPack ?? tile.provider ?? '').toLowerCase()
  if (pack.includes('ttyd')) return 'ttyd'
  if (pack.includes('neko')) return 'neko'
  if (pack.includes('novnc') || pack.includes('vnc')) return 'noVNC'
  if (pack === 'rex' || pack.includes('rex-')) return 'rex'
  if (pack.includes('agent-box')) return 'agent-box'
  if (pack.includes('app-preview')) return 'app-preview'
  if (pack.includes('agy')) return 'agy'
  if (tile.sourceKind === 'browser') return 'neko'
  if (tile.sourceKind === 'desktop_vnc') return 'noVNC'
  if (tile.sourceKind === 'rex_pane') return 'rex'
  if (tile.sourceKind === 'app_preview') return 'app-preview'
  if ((tile.id ?? '').includes('agy')) return 'agy'
  return pack || 'ttyd'
}
