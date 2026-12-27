// Client-safe screen wall helpers (zero Node built-in imports so client bundles stay pure).

export type ScreenSourceKind = 'terminal_pty' | 'browser' | 'desktop_vnc' | 'rex_pane' | 'acpx_stream'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export function isSafeEmbedUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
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

export function inferProviderLabel(tile: {
  providerPack?: string
  sourceKind?: ScreenSourceKind
  id?: string
}): string {
  const pack = (tile.providerPack ?? '').toLowerCase()
  if (pack.includes('ttyd')) return 'ttyd'
  if (pack.includes('neko')) return 'neko'
  if (pack.includes('novnc') || pack.includes('vnc')) return 'noVNC'
  if (pack === 'rex' || pack.includes('rex-')) return 'rex'
  if (pack.includes('agy')) return 'agy'
  if (tile.sourceKind === 'browser') return 'neko'
  if (tile.sourceKind === 'desktop_vnc') return 'noVNC'
  if (tile.sourceKind === 'rex_pane') return 'rex'
  if ((tile.id ?? '').includes('agy')) return 'agy'
  return pack || 'ttyd'
}
