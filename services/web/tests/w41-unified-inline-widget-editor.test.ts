import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BLOCK_CATALOG,
  isFixedMetaPlatformPath,
} from '@/lib/hub-workspace-doc'

const ROOT = resolve(__dirname, '..')

const W41_FILES = [
  'src/components/studio/hub-icons.ts',
  'src/components/studio/HubInlineWidgetGrid.tsx',
  'src/components/studio/RightWidgetDrawer.tsx',
  'src/components/studio/LiveFeatureWidgets.tsx',
  'src/components/studio/HubWorkspaceProvider.tsx',
  'src/components/studio/HubPageView.tsx',
  'src/components/studio/FloatingStudioDock.tsx',
  'src/components/studio/StudioWorkspaceClient.tsx',
  'src/components/studio/HubBlockRenderer.tsx',
  'src/components/Shell.tsx',
  'src/components/CleanSidebarNav.tsx',
  'src/styles/studio.css',
]

describe('Wave 41 Unified Inline Widget-Grid Editor (SPEC-0105, D-0028)', () => {
  it('deletes the duplicate HubSelfEditor modal completely', () => {
    expect(existsSync(resolve(ROOT, 'src/components/studio/HubSelfEditor.tsx'))).toBe(false)
    for (const rel of W41_FILES) {
      const content = readFileSync(resolve(ROOT, rel), 'utf8')
      expect(content, `HubSelfEditor leak in ${rel}`).not.toContain('HubSelfEditor')
    }
  })

  it('locks ONLY fixed Meta-Platform foundation pages', () => {
    for (const fixed of ['/profile', '/profile/prefs', '/developer', '/developer/api', '/connect', '/connect/harnesses', '/setup', '/login', '/auth', '/auth/callback']) {
      expect(isFixedMetaPlatformPath(fixed), fixed).toBe(true)
    }
    for (const editable of ['/', '/studio', '/p/custom', '/systems', '/agents', '/chat', '/runs', '/work', '/dictionary', '/screens', '/tech-tree', '/signals', '/facts']) {
      expect(isFixedMetaPlatformPath(editable), editable).toBe(false)
    }
  })

  it('registers all 11 live feature widget families in BLOCK_CATALOG and HubBlockRenderer', () => {
    const types = new Set(BLOCK_CATALOG.map((c) => c.type))
    const required11 = [
      'OpsBrief',
      'Speedrun',
      'TechTree',
      'NowStrip',
      'TasteConstraintDeck',
      'DecisionCards',
      'AgentRoster',
      'SubagentChat',
      'ScreensWall',
      'Dictionary',
      'pack-widget',
    ]
    const renderer = readFileSync(resolve(ROOT, 'src/components/studio/HubBlockRenderer.tsx'), 'utf8')
    for (const t of required11) {
      expect(types.has(t as never), `BLOCK_CATALOG missing ${t}`).toBe(true)
      expect(renderer, `HubBlockRenderer missing case ${t}`).toContain(`case '${t}':`)
    }
  })

  it('styles RightWidgetDrawer as right-docked, closed by default, with Escape handling', () => {
    const css = readFileSync(resolve(ROOT, 'src/styles/studio.css'), 'utf8')
    expect(css).toContain('.hub-right-widget-drawer')
    expect(css).toContain('right: 0')
    expect(css).toContain('position: fixed')
    expect(css).toContain('z-index: 60')

    const shell = readFileSync(resolve(ROOT, 'src/components/Shell.tsx'), 'utf8')
    expect(shell).toContain('{studioOpen && widgetDrawerOpen && !studioSuspended && !fixedMetaPage && (')

    const drawer = readFileSync(resolve(ROOT, 'src/components/studio/RightWidgetDrawer.tsx'), 'utf8')
    expect(drawer).toContain('data-testid="right-widget-drawer"')
    expect(drawer).toContain("e.key === 'Escape'")
  })

  it('contains zero hex color literals and zero private leaks across all W41 files', () => {
    const hexRe = /#[0-9a-fA-F]{3,8}\b/g
    const privateRe = new RegExp(
      [
        ['hill', '90\\.com'].join(''),
        ['ts', '\\.net'].join(''),
        '/Users/' + 'j' + 'on',
        ['jar', 'vis'].join(''),
      ].join('|'),
      'i',
    )
    for (const rel of W41_FILES) {
      const content = readFileSync(resolve(ROOT, rel), 'utf8')
      expect(content.match(hexRe) ?? [], `hex literal in ${rel}`).toEqual([])
      expect(content, `private leak in ${rel}`).not.toMatch(privateRe)
    }
  })
})
