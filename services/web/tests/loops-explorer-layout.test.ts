import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The explorer's blocks (/loops, /graphs) once shared one screen-fit height: at 1440x900 the canvas was 0px tall and its
// toolbar, stage and inspectors spilled over Trigger Subscriptions.
const css = readFileSync('src/styles/workspace-v2.css', 'utf8')
const rule = (sel: string) => css.split('\n').filter((l) => l.trim().startsWith(`${sel} {`)).join('\n')

describe('explorer layout inside a screen-fit page', () => {
  it('scrolls the explorer instead of squeezing its blocks', () => {
    expect(rule('.hub-sf-page .hub-sf-panel > .lx')).toContain('overflow-y: auto')
    expect(rule('.hub-sf-page .lx > .lx-body')).toContain('flex: 0 0 auto')
    expect(css).not.toMatch(/\.lx > \.lx-body \{[^}]*grid-template-rows: minmax\(0, 1fr\)/)
  })
  it('gives the drawing a minimum height and keeps it clear of the floating inspectors', () => {
    // A minimum, never a fixed height: a wrapped toolbar plus the selection HUD must grow the canvas, not spill out of it.
    const canvas = rule('.hub-sf-page .lx-main > .lx-canvas').split('\n').at(-1)!
    expect(canvas).toContain('height: auto; min-height: 520px;')
    expect(canvas).not.toMatch(/(?<![-\w])height: (?!auto)/)
    expect(rule('.hub-sf-page .lx-canvas > .lg').split('\n').at(-1)).toContain('flex: 1 0 auto')
    expect(css).toContain('.hub-sf-page .lx-canvas .lg-stage-wrap > .lg-stage { min-height: 440px; }')
    expect(css).toMatch(/\.lx-canvas:not\(\.insp-collapsed\) \.lg-stage-wrap > \.lg-stage \{[^}]*margin-right/)
    expect(css).toMatch(/\.lx-canvas \.lg-inspector \{[^}]*top: auto;[^}]*bottom: 0;/)
  })
})
