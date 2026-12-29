import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  STUDIO_OPTION_DIRECTIONS,
  STUDIO_PAGES,
  STUDIO_VIEWPORTS,
  buildVariantPrompt,
  findStudioPage,
  findStudioSection,
} from '@/lib/studio-sections'
import { parseStudioView } from '@/lib/page-views'

const WEB_ROOT = path.resolve(__dirname, '..')

function read(rel: string): string {
  return fs.readFileSync(path.join(WEB_ROOT, rel), 'utf8')
}

describe('SPEC-0136 G5 Stitch/Figma visual studio canvas', () => {
  it('subtracts broken DOM/devtools theater files and imports', () => {
    const deleted = [
      'src/components/DevReactGrab.tsx',
      'src/components/studio/FloatingStudioDock.tsx',
      'src/components/studio/RightWidgetDrawer.tsx',
      'src/components/StudioSpeedrunEngine.tsx',
    ]
    for (const rel of deleted) {
      expect(fs.existsSync(path.join(WEB_ROOT, rel)), `${rel} should be deleted`).toBe(false)
    }

    const pkg = JSON.parse(read('package.json')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    expect(pkg.devDependencies?.['react-grab']).toBeUndefined()
    // react-grid-layout stays in dependencies for Home read-only grid
    expect(pkg.dependencies?.['react-grid-layout']).toBeDefined()

    const layout = read('src/app/layout.tsx')
    expect(layout).not.toContain('DevReactGrab')

    const shell = read('src/components/Shell.tsx')
    expect(shell).not.toContain('FloatingStudioDock')
    expect(shell).not.toContain('RightWidgetDrawer')
    expect(shell).not.toContain('Speedrun Splits Widget')
    expect(shell).toContain('studioPreview')
    expect(shell).toContain('Open Studio for this page')
  })

  it('defaults /studio to canvas and preserves dashboards view', () => {
    expect(parseStudioView(undefined)).toBe('canvas')
    expect(parseStudioView('')).toBe('canvas')
    expect(parseStudioView('dashboards')).toBe('dashboards')
    expect(parseStudioView('grid')).toBe('dashboards')
  })

  it('exposes semantic Hub pages and logical sections without CSS selectors', () => {
    expect(STUDIO_PAGES.map((p) => p.label)).toEqual(['Home', 'Chat', 'Work', 'Connect', 'Profile'])
    expect(STUDIO_VIEWPORTS.desktop).toEqual({ label: 'Desktop', width: 1440, height: 900 })
    expect(STUDIO_VIEWPORTS.phone).toEqual({ label: 'Phone', width: 390, height: 844 })
    expect(STUDIO_OPTION_DIRECTIONS.length).toBe(3)

    const page = findStudioPage('/chat')
    expect(page.id).toBe('chat')
    const section = findStudioSection(page, 'status')
    expect(section.label).toBe('Status Strip')

    const compiled = buildVariantPrompt({
      page,
      section,
      direction: STUDIO_OPTION_DIRECTIONS[0],
      userPrompt: 'Make the header calmer',
    })
    expect(compiled).toContain('Page: Chat (/chat)')
    expect(compiled).toContain('Section: Status Strip')
    expect(compiled).toContain('Option A · Calmer')
    expect(compiled).toContain('Make the header calmer')
  })

  it('gates Approve & Open PR modal on non-truncated diff and persists board state in sessionStorage', () => {
    const canvas = read('src/components/studio/StudioCanvas.tsx')
    expect(canvas).toContain('sessionStorage')
    expect(canvas).toContain('studio-viewport-desktop')
    expect(canvas).toContain('studio-viewport-phone')
    expect(canvas).toContain('studio-options-2')
    expect(canvas).toContain('studio-options-3')
    expect(canvas).toContain('!activeVariant.truncated')

    const modal = read('src/components/studio/StudioApproveModal.tsx')
    expect(modal).toContain('Public repository — review before opening')
    expect(modal).toContain('baseSha')
    expect(modal).toContain('diffSha256')
    expect(modal).toContain('/api/v1/studio/publish')
    expect(modal).toContain('!truncated')
  })
})
