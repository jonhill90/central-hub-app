// The ONE module that reads the catalog files. Everything else calls
// getCatalog(). To replace the source (an API, a database, a Rust service),
// change this file only; tests/seam.test.ts enforces that.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import type { Area, Catalog, Room } from './types'
import type { PackWidgetGroup, PackWidgetSpec } from './studio-presets'
import { validateCatalog } from './validate'

const DIR = process.env.CATALOG_DIR ?? path.join(process.cwd(), 'catalog')

export function loadCatalog(dir: string = DIR): Catalog {
  const areas = parse(readFileSync(path.join(dir, 'areas.yaml'), 'utf8')) as Area[]
  const roomDir = path.join(dir, 'rooms')
  const rooms = readdirSync(roomDir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => {
      const r = parse(readFileSync(path.join(roomDir, f), 'utf8')) as Room
      return { ...r, links: r.links ?? [] }
    })
  const catalog = { areas, rooms }
  const problems = validateCatalog(catalog)
  if (problems.length) throw new Error('Catalog is not valid:\n' + problems.join('\n'))
  return catalog
}

export function getCatalog(): Catalog {
  return loadCatalog()
}

/** Dynamically read packs/<id>/pack.json manifests as a read-only fallback for GET /api/v1/packs/widgets. */
export function loadPackWidgets(): PackWidgetGroup[] | null {
  const candidateDirs = [
    path.join(process.cwd(), '..', '..', 'packs'),
    path.join(process.cwd(), 'packs'),
  ]
  for (const dir of candidateDirs) {
    try {
      const entries = readdirSync(dir, { withFileTypes: true })
      const packs: PackWidgetGroup[] = []
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const manifestPath = path.join(dir, entry.name, 'pack.json')
        let raw: string
        try {
          raw = readFileSync(manifestPath, 'utf8')
        } catch {
          continue
        }
        try {
          const parsed = JSON.parse(raw) as {
            id?: string
            name?: string
            version?: string
            category?: string
            kind?: string
            description?: string
            connector?: { mode?: string; read_only?: boolean; probe?: Record<string, unknown> }
            widgets?: PackWidgetSpec[]
          }
          const widgets = Array.isArray(parsed.widgets)
            ? parsed.widgets
                .filter((w) => w && typeof w.id === 'string' && typeof w.primitive === 'string' && typeof w.title === 'string')
                .map((w) => ({ ...w }))
            : []
          packs.push({
            pack_id: parsed.id || entry.name,
            name: parsed.name || parsed.id || entry.name,
            version: parsed.version || '0.0.0',
            mode: parsed.connector?.mode ?? null,
            read_only: parsed.connector?.read_only !== false,
            status: 'manifest_ready',
            measured: false,
            probe: parsed.connector?.probe ?? {},
            widgets,
            widget_count: widgets.length,
            category: typeof parsed.category === 'string' ? parsed.category : null,
            kind: typeof parsed.kind === 'string' ? parsed.kind : 'integration',
            description: typeof parsed.description === 'string' ? parsed.description : null,
          })
        } catch {
          continue
        }
      }
      if (packs.length > 0) {
        packs.sort((a, b) => a.pack_id.localeCompare(b.pack_id))
        return packs
      }
    } catch {
      continue
    }
  }
  return null
}
