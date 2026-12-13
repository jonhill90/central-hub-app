import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Universal Screenfit: operational and config pages fit one viewport (`1.00x`) on a desktop, scroll inside their own panes,
// and fall back to natural outer scroll on a phone, a tablet or a short window. Long-form reading pages never opt in.
const SRC = path.resolve(process.cwd(), 'src')
const read = (rel: string) => readFileSync(path.join(SRC, rel), 'utf8')
const rawCss = read('styles/workspace-v2.css')
const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '')

/** The text of the `@media` block whose query contains `query`, matched by braces. */
function mediaBlock(source: string, query: string): string {
  const start = source.indexOf(`@media (${query}`)
  expect(start, `@media (${query}…) exists`).toBeGreaterThanOrEqual(0)
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1)
  }
  throw new Error('unbalanced @media block')
}

/** CSS with every @media block removed: what applies on any viewport. */
function outsideMedia(source: string): string {
  let out = ''
  for (let i = 0; i < source.length; ) {
    if (source.startsWith('@media', i)) {
      let depth = 0
      let j = source.indexOf('{', i)
      for (; j < source.length; j++) {
        if (source[j] === '{') depth++
        else if (source[j] === '}' && --depth === 0) break
      }
      i = j + 1
    } else out += source[i++]
  }
  return out
}

const desktop = mediaBlock(css, 'min-width: 901px')

describe('Screenfit CSS utilities', () => {
  it('defines the page, head, scroll, fill and split classes inside one desktop media query', () => {
    expect(desktop).toMatch(/@media \(min-width: 901px\) and \(min-height: 560px\)/)
    for (const cls of ['.hub-sf-page', '.hub-sf-head', '.hub-sf-scroll', '.hub-sf-fill', '.hub-sf-split']) {
      expect(desktop, cls).toContain(`${cls} {`)
    }
  })

  it('fixes the page to the viewport minus the top bar and the main padding, and clips it', () => {
    const page = desktop.match(/\.hub-sf-page \{([^}]*)\}/)?.[1] ?? ''
    expect(page).toMatch(/height: calc\(100dvh - var\(--sf-chrome\)\)/)
    expect(page).toMatch(/max-height: calc\(100dvh - var\(--sf-chrome\)\)/)
    expect(page).toContain('display: flex')
    expect(page).toContain('flex-direction: column')
    expect(page).toContain('overflow: hidden')
    expect(page).toContain('position: relative')
    // design spec fnv1a-7e19f85e 2A: the top bar is 44px
    expect(css).toMatch(/--sf-chrome: calc\(44px \+ env\(safe-area-inset-top, 0px\) \+ var\(--sf-pad-y\)\)/)
    expect(css).toMatch(/:root\[data-density='compact'\] \{ --sf-pad-y: 28px; \}/)
  })

  it('bounds the scroll pane and keeps the split panes independently scrollable', () => {
    const scroll = desktop.match(/\.hub-sf-scroll \{([^}]*)\}/)?.[1] ?? ''
    expect(scroll).toMatch(/flex: 1 1 0/)
    expect(scroll).toContain('min-height: 0')
    expect(scroll).toContain('overflow-y: auto')
    expect(scroll).toContain('overflow-x: hidden')
    const split = desktop.match(/\.hub-sf-split \{([^}]*)\}/)?.[1] ?? ''
    expect(split).toContain('display: grid')
    expect(split).toContain('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)')
    expect(split).toContain('grid-template-rows: minmax(0, 1fr)')
    expect(desktop).toMatch(/\.hub-sf-split > \* \{[^}]*overflow-y: auto/)
  })

  it('applies no fixed height outside the desktop media query, so phones, tablets and short windows scroll naturally', () => {
    const always = outsideMedia(css)
    expect(always).not.toMatch(/\.hub-sf-[a-z-]+[^{]*\{/)
    expect(css).not.toMatch(/@media \(max-width: 900px\)[^{]*\{[^@]*\.hub-sf-page \{[^}]*height: calc/)
  })

  it('uses theme custom properties only: no hex colour in the screenfit rules', () => {
    const rules = rawCss.slice(rawCss.indexOf('Universal Screenfit'))
    expect(rules).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})

/** Pages and components that opt in, with the marker the opt-in leaves. */
const PAGES: Array<[string, string, RegExp]> = [
  ['/harness', 'app/harness/page.tsx', /className="hub-sf-page"/],
  ['/connect (frame: /connect, /connect/systems, /connect/extensions, /connect/guardrails, /connect/harnesses, /connect/identity)', 'app/connect/frame.tsx', /className="hub-sf-page"/],
  ['/systems', 'app/systems/page.tsx', /className="hub-sf-page"/],
  ['/systems/sandboxes', 'app/systems/sandboxes/page.tsx', /className="hub-sf-page"/],
  ['/agents', 'app/agents/page.tsx', /className="hub-sf-page"/],
  ['/developer/api', 'app/developer/api/page.tsx', /className="hub-sf-page"/],
  ['/loops', 'app/loops/page.tsx', /className="hub-sf-page"/],
  ['/profile', 'app/profile/page.tsx', /className="hub-sf-page"/],
  ['/runs', 'app/runs/page.tsx', /className="hub-sf-page"/],
  ['/signals', 'app/signals/page.tsx', /className="hub-sf-page"/],
  ['/operations/approvals', 'app/operations/approvals/page.tsx', /className="hub-sf-page"/],
  ['/studio (HubPageView with dashboard tabs)', 'components/studio/HubPageView.tsx', /showDashboardTabs \? 'hub-sf-page'/],
]

describe('Screenfit opt-in', () => {
  for (const [route, file, marker] of PAGES) {
    it(`${route} is a hub-sf-page with a hub-sf-head`, () => {
      const src = read(file)
      expect(src).toMatch(marker)
      expect(src).toContain('hub-sf-head')
    })
  }

  it('gives every page body a bounded pane (hub-sf-scroll, hub-sf-fill or hub-sf-split)', () => {
    const bodies: Array<[string, string]> = [
      ['components/ConnectClient.tsx', 'cx-view-panel hub-sf-scroll'],
      ['components/ConnectCapabilities.tsx', 'cx-view-panel hub-sf-scroll'],
      ['components/ConnectIdentity.tsx', 'cx-view-panel hub-sf-scroll'],
      ['components/OperationsApprovalsClient.tsx', 'cx-view-panel hub-sf-scroll'],
      ['components/SystemsPageClient.tsx', 'hub-sf-fill'],
      ['components/SystemsCommandView.tsx', 'scc hub-sf-fill'],
      ['components/SystemsSandboxesClient.tsx', 'hub-sf-scroll'],
      ['components/BoxTemplateBuilder.tsx', 'bb-grid hub-sf-split'],
      ['components/harness/SystemArchitectureClient.tsx', 'hub-sf-fill'],
      ['components/LoopsWorkspaceClient.tsx', 'hub-sf-fill'],
      ['components/ProfileClient.tsx', 'profile-grid hub-sf-scroll'],
      ['components/studio/HubPageView.tsx', 'hub-sf-scroll'],
      ['components/AgentsStudioClient.tsx', 'hub-sf-scroll'],
      ['components/AgentCharacterView.tsx', 'hub-sf-scroll'],
      ['components/DeveloperApiClient.tsx', 'hub-sf-fill'],
      ['app/runs/page.tsx', 'hub-sf-scroll'],
      ['app/signals/page.tsx', 'hub-sf-scroll'],
    ]
    for (const [file, marker] of bodies) expect(read(file), file).toContain(marker)
  })

  it('keeps the API & Developer tables and the seam matrix scrolling inside their own panes', () => {
    const dev = read('components/DeveloperApiClient.tsx')
    for (const id of ['developer-api-scroll', 'developer-mcp-scroll']) {
      expect(dev).toContain(`data-testid="${id}"`)
      expect(dev).toMatch(new RegExp(`hub-sf-scroll[^"]*"[^>]*data-testid="${id}"`))
    }
    expect(read('components/harness/SystemArchitectureClient.tsx')).not.toContain('harness-api')
    expect(read('app/agents/[agent]/page.tsx')).toContain('className="hub-sf-page"')
    expect(desktop).toMatch(/\.hub-sf-page \.cp-matrix-scroll \{[^}]*overflow-y: auto/)
  })

  it('uses a side-by-side form and YAML preview on /systems/sandboxes', () => {
    expect(read('components/BoxTemplateBuilder.tsx')).toMatch(/className="bb-grid hub-sf-split"/)
    expect(desktop).toMatch(/\.hub-sf-page \.bb-yaml \{ max-height: none; \}/)
  })

  it('never opts the long-form reading pages in (notebook note, dictionary, notebook list)', () => {
    for (const file of ['app/notebook/[...path]/page.tsx', 'app/dictionary/page.tsx', 'app/notebook/page.tsx', 'app/notebook/search/page.tsx']) {
      expect(read(file), file).not.toMatch(/hub-sf-/)
    }
    for (const file of ['components/dictionary', 'components/NotebookList.tsx', 'components/NotebookSearch.tsx']) {
      try {
        expect(read(file), file).not.toMatch(/hub-sf-/)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EISDIR') throw e
      }
    }
  })

  it('keeps the home and custom pages on natural scroll (screenfit only with the dashboard tabs)', () => {
    const src = read('components/studio/HubPageView.tsx')
    expect(src).toContain("showDashboardTabs ? 'hub-sf-page' : 'flex flex-col gap-4'")
    expect(read('app/page.tsx')).not.toMatch(/hub-sf-/)
    expect(read('app/p/[slug]/page.tsx')).not.toMatch(/hub-sf-/)
  })
})
