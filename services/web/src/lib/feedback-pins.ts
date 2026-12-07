// Spec 0066: the top bar's visual feedback pins, their pure half (PinFeedbackOverlay.tsx is the DOM half). A pin is a
// numbered note on one element of one page: where (the route, a CSS selector for the element, the click's place inside
// it as shares of its box, and the page point as a fallback), what (a one-line note and a severity: Fix, Replace, Remove
// or Idea) and when. Pins are kept in this browser (localStorage, PINS_KEY) across routes and checked when read back;
// the drawer turns them into a Markdown brief or JSON to paste to an agent. No pin leaves the browser by itself.

export const PINS_KEY = 'central-hub-pins-v1'
export const SEVERITIES = ['Fix', 'Replace', 'Remove', 'Idea'] as const
export type Severity = (typeof SEVERITIES)[number]
export const PINS_MAX = 200
export const NOTE_MAX = 280

export interface Pin {
  id: string; n: number; route: string
  /** A CSS selector for the element pinned, and a label a person reads (route · test id, heading or tag). */
  selector: string; label: string
  /** Where inside the element the click was, as shares of its width and height (0..1). */
  fx: number; fy: number
  /** The click's page point, used when the element is not found again. */
  px: number; py: number
  note: string; severity: Severity; at: string
}

/** What the overlay read off an element, to name it. */
export interface ElementInfo { tag: string; testid: string | null; id: string | null; heading: string | null; classes: string[]; text: string | null }

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
/** The element's label: its test id, else the heading of the section it is in, else its tag and first class (and, for a
 *  button or link, its own text). */
export function describe(route: string, e: ElementInfo): string {
  const what = e.testid ? `[${e.testid}]`
    : e.heading ? `“${short(e.heading, 48)}”`
    : `${e.tag}${e.classes[0] ? `.${e.classes[0]}` : ''}${e.text ? ` “${short(e.text, 32)}”` : ''}`
  return `${route} · ${what}`
}

/** A CSS identifier escaped for a selector (CSS.escape's rules for the characters a test id or id may hold). */
export const cssIdent = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`).replace(/^(\d)/, '\\3$1 ')

const clamp01 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0)
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : '')

/** The pins kept in storage, checked one by one (an unknown severity, a route that is not a path, an over-long note: the
 *  pin is dropped or cut), numbered in order. */
export function parsePins(raw: string | null): Pin[] {
  if (!raw) return []
  let v: unknown
  try { v = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(v)) return []
  const out: Pin[] = []
  for (const p of v.slice(0, PINS_MAX)) {
    if (!p || typeof p !== 'object') continue
    const o = p as Record<string, unknown>
    const route = text(o.route, 200), note = text(o.note, NOTE_MAX).trim(), sev = o.severity
    if (!route.startsWith('/') || route.startsWith('//') || !note || !(SEVERITIES as readonly unknown[]).includes(sev)) continue
    out.push({
      id: text(o.id, 40) || `pin-${out.length + 1}`, n: 0, route, selector: text(o.selector, 400), label: text(o.label, 160) || route,
      fx: clamp01(o.fx), fy: clamp01(o.fy), px: num(o.px), py: num(o.py), note, severity: sev as Severity, at: text(o.at, 40),
    })
  }
  return renumber(out)
}

/** Pins numbered 1.. in the order they were made. */
export const renumber = (pins: readonly Pin[]): Pin[] => pins.map((p, i) => ({ ...p, n: i + 1 }))

export function addPin(pins: readonly Pin[], p: Omit<Pin, 'id' | 'n' | 'at'>, at: Date): Pin[] {
  if (pins.length >= PINS_MAX) return [...pins]
  const note = p.note.trim().slice(0, NOTE_MAX)
  if (!note) return [...pins]
  let k = pins.length + 1
  const taken = new Set(pins.map((x) => x.id))
  while (taken.has(`pin-${k}`)) k++
  return renumber([...pins, { ...p, note, id: `pin-${k}`, n: 0, at: at.toISOString() }])
}
export const removePin = (pins: readonly Pin[], id: string): Pin[] => renumber(pins.filter((p) => p.id !== id))

/** The pins as a brief: grouped by route, each with its number, severity, the element and the note. */
export function pinsBrief(pins: readonly Pin[]): string {
  if (!pins.length) return '# Central Hub visual feedback\n\nNo pin yet.\n'
  const routes = [...new Set(pins.map((p) => p.route))]
  const lines = ['# Central Hub visual feedback', '', `${pins.length} pin${pins.length === 1 ? '' : 's'} on ${routes.length} page${routes.length === 1 ? '' : 's'}: ${SEVERITIES.map((s) => `${pins.filter((p) => p.severity === s).length} ${s}`).join(', ')}.`, '']
  for (const r of routes) {
    lines.push(`## ${r}`, '')
    for (const p of pins.filter((x) => x.route === r)) lines.push(`${p.n}. **${p.severity}**: ${p.note}  `, `   Element: ${p.label}${p.selector ? ` (\`${p.selector}\`)` : ''}`)
    lines.push('')
  }
  return lines.join('\n')
}

export const pinsJson = (pins: readonly Pin[]) => JSON.stringify({ version: 1, pins }, null, 2)
