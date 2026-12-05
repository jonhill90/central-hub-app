import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync('src/styles/tokens.css', 'utf8')
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}
const mix = (fg: string, bg: string, a: number) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(fg.slice(i, i + 2), 16) * a + parseInt(bg.slice(i, i + 2), 16) * (1 - a)).toString(16).padStart(2, '0')).join('')
function theme(block: string) {
  const m = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((x) => [x[1], x[2]]))
  return m as Record<string, string>
}
const [dark, light] = [css.split('@media')[0], css.split('@media')[1]].map(theme)

describe('theme contrast (WCAG 2.2 AA, 4.5:1)', () => {
  for (const [name, t] of [['light', light], ['dark', dark]] as const) {
    it(`${name}: text, muted, accent and warn badges are readable`, () => {
      expect(ratio(t.text, t.bg)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(t.text, t.surface)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(t.muted, t.surface)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(t.muted, t.raised)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(t.accent, t.raised)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(t['accent-hover'], t.surface)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(t.accent, t.surface)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(t.warn, t['warn-bg'])).toBeGreaterThanOrEqual(4.5)
      expect(ratio(t['on-accent'], t['accent-fill']), 'primary button').toBeGreaterThanOrEqual(4.5)
      // the current menu item: accent text on 15% accent over the surface
      expect(ratio(t.accent, mix(t.accent, t.surface, 0.15)), 'current item').toBeGreaterThanOrEqual(4.5)
      expect(ratio(t['accent-hover'], mix(t.accent, t.surface, 0.15)), 'current item hover').toBeGreaterThanOrEqual(4.5)
      // the menu sits on --bg, the muted label must still read there
      expect(ratio(t.muted, t.bg)).toBeGreaterThanOrEqual(4.5)
      // Spec 0034: the side menu and top bar sit on --surface-subtle; the current item is --text with an --accent icon
      // and bar on --accent-soft (the bar and the logo's front hill are graphics: 3:1).
      for (const fg of ['text', 'muted', 'accent']) expect(ratio(t[fg], t['surface-subtle']), `${fg} on surface-subtle`).toBeGreaterThanOrEqual(4.5)
      expect(ratio(t.text, t['accent-soft']), 'current item').toBeGreaterThanOrEqual(4.5)
      expect(ratio(t['accent-hover'], t['accent-soft']), 'current item link hover').toBeGreaterThanOrEqual(4.5)
      expect(ratio(t.accent, t['accent-soft']), 'current item icon').toBeGreaterThanOrEqual(4.5)
      expect(ratio(t.accent, t['surface-subtle']), 'current item bar').toBeGreaterThanOrEqual(3)
      expect(ratio(t.accent, t['logo-badge']), 'front hill on the badge').toBeGreaterThanOrEqual(3)
      expect(ratio(t.muted, t.raised), 'Lab Map count').toBeGreaterThanOrEqual(4.5)
      // Spec 0029: doing blue and blocked red, as chips on their own fill and as text or strokes on every surface.
      for (const s of ['info', 'danger', 'warn']) {
        for (const bg of [`${s}-bg`, 'surface', 'raised', 'bg']) expect(ratio(t[s], t[bg]), `${s} on ${bg}`).toBeGreaterThanOrEqual(4.5)
        expect(ratio(t.text, t[`${s}-bg`]), `text on ${s}-bg`).toBeGreaterThanOrEqual(4.5)
      }
    })
    it(`${name}: spec 0036: the studio's and Connect's text on their tints reaches 4.5:1`, () => {
      // The version chip, capability tags and sheet monograms; a chosen skill, tool or target; monograms and buttons.
      for (const [fg, bg] of [['text', 'logo-badge'], ['text', 'accent-soft'], ['muted', 'accent-soft'], ['text', 'raised'], ['muted', 'raised'], ['muted', 'bg'], ['text', 'bg'], ['text', 'warn-bg'], ['warn', 'warn-bg'], ['info', 'info-bg'], ['danger', 'danger-bg'], ['muted', 'surface-subtle']]) {
        expect(ratio(t[fg], t[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5)
      }
    })
    it(`${name}: spec 0037: the entity-kind rings and script bars reach 3:1 as graphics; the badges' and glyphs' text 4.5:1`, () => {
      // The three categorical hues are rings and bars (graphics, WCAG 1.4.11): 3:1 on every surface a node sits on.
      for (const c of ['cat-1', 'cat-2', 'cat-3']) for (const bg of ['surface', 'raised', 'bg', 'surface-subtle']) expect(ratio(t[c], t[bg]), `${c} on ${bg}`).toBeGreaterThanOrEqual(3)
      // A kind badge's label on its tint, a node id on the card's face, a glyph inside a ring.
      for (const [fg, bg] of [['info', 'info-bg'], ['warn', 'warn-bg'], ['danger', 'danger-bg'], ['text', 'raised'], ['text', 'logo-badge'], ['text', 'surface'], ['text', 'surface-subtle'], ['muted', 'surface']]) {
        expect(ratio(t[fg], t[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5)
      }
    })
  }
})
