import { describe, expect, it } from 'vitest'
import {
  buildDockPromptPayload,
  buildPickedElementChip,
  buildScreenContextSnapshot,
  buildStudioAgentContextPrompt,
} from '../src/components/studio/FloatingStudioDock'

function makeFakeElement(opts: {
  tagName: string
  id?: string
  classes?: string[]
  attrs?: Record<string, string>
  text?: string
  outerHTML?: string
  rect?: { left: number; top: number; width: number; height: number }
  reactComponentName?: string
}): HTMLElement {
  const attrs = opts.attrs ?? {}
  const el: Record<string, unknown> = {
    tagName: opts.tagName.toUpperCase(),
    id: opts.id ?? '',
    classList: opts.classes ?? [],
    textContent: opts.text ?? '',
    outerHTML: opts.outerHTML ?? '',
    getAttribute: (name: string) => attrs[name] ?? null,
    closest: () => null,
    getBoundingClientRect: () =>
      opts.rect ?? { left: 10, top: 20, width: 200, height: 80 },
  }
  if (opts.reactComponentName) {
    el.__reactFiber$test = {
      type: Object.assign(() => null, { displayName: opts.reactComponentName }),
      return: null,
    }
  }
  return el as unknown as HTMLElement
}

describe('studio agent screen & element context', () => {
  it('buildPickedElementChip captures selector, componentName, id, text, rect, and outerHtml', () => {
    const el = makeFakeElement({
      tagName: 'div',
      id: 'gpu-card',
      classes: ['card', 'border'],
      attrs: { 'data-block-id': 'blk-gpu-1', 'data-pack-id': 'local-gpu', role: 'region' },
      text: '  GPU Utilization   78%  ',
      outerHTML: '<div id="gpu-card" data-block-id="blk-gpu-1">GPU Utilization 78%</div>',
      rect: { left: 40.4, top: 120.7, width: 320.2, height: 140.8 },
      reactComponentName: 'GpuStatsWidget',
    })

    const chip = buildPickedElementChip(el)
    expect(chip.selector).toBe('div[data-block-id="blk-gpu-1"]')
    expect(chip.blockId).toBe('blk-gpu-1')
    expect(chip.packId).toBe('local-gpu')
    expect(chip.id).toBe('gpu-card')
    expect(chip.role).toBe('region')
    expect(chip.componentName).toBe('GpuStatsWidget')
    expect(chip.text).toBe('GPU Utilization 78%')
    expect(chip.rect).toEqual({ x: 40, y: 121, width: 320, height: 141 })
    expect(chip.outerHtml).toContain('data-block-id="blk-gpu-1"')
  })

  it('buildStudioAgentContextPrompt embeds element, screen, widget, viewport, and annotation details', () => {
    const el = makeFakeElement({
      tagName: 'button',
      id: 'refresh-btn',
      text: 'Refresh metrics',
      outerHTML: '<button id="refresh-btn">Refresh metrics</button>',
      rect: { left: 500, top: 32, width: 120, height: 36 },
      reactComponentName: 'MetricsHeader',
    })
    const picked = buildPickedElementChip(el)
    const payload = buildDockPromptPayload({
      prompt: 'Make this button bigger',
      routePath: '/studio',
      pageId: 'ops-overview',
      pickedElement: picked,
      annotation: {
        svg: '<svg><circle cx="560" cy="50" r="24" /></svg>',
        strokeCount: 1,
        strokes: [],
        viewport: { width: 1440, height: 900 },
      },
    })
    const screen = buildScreenContextSnapshot({
      routePath: '/studio',
      pageId: 'ops-overview',
      pageTitle: 'Ops Overview',
      blocks: [
        {
          id: 'blk-1',
          type: 'pack-widget',
          props: { title: 'Docker Containers', pack_id: 'docker', widget_id: 'containers' },
        },
        {
          id: 'blk-2',
          type: 'MarkdownNote',
          props: { title: 'Runbook Notes' },
        },
      ],
      viewport: { width: 1440, height: 900 },
      annotationCount: 1,
    })

    const out = buildStudioAgentContextPrompt(payload, screen)
    expect(out).toContain('[Studio Screen Context]')
    expect(out).toContain('Route: /studio')
    expect(out).toContain('Page: Ops Overview (id: ops-overview)')
    expect(out).toContain('Viewport: 1440x900')
    expect(out).toContain('Visible widgets (2): Docker Containers (pack-widget/docker), Runbook Notes (MarkdownNote)')
    expect(out).toContain('component=MetricsHeader')
    expect(out).toContain('id=refresh-btn')
    expect(out).toContain('rect=500,32 120x36')
    expect(out).toContain('Selected text: "Refresh metrics"')
    expect(out).toContain('Annotations: 1 stroke(s)')
    expect(out).toContain('User request: Make this button bigger')
  })

  it('handles no selection and empty widgets cleanly', () => {
    const payload = buildDockPromptPayload({
      prompt: 'What is on this page?',
      routePath: '/studio',
      pageId: 'empty-page',
      pickedElement: null,
      annotation: null,
    })
    const screen = buildScreenContextSnapshot({
      routePath: '/studio',
      pageId: 'empty-page',
      pageTitle: 'Empty Page',
      blocks: [],
      viewport: { width: 1280, height: 720 },
      annotationCount: 0,
    })

    const out = buildStudioAgentContextPrompt(payload, screen)
    expect(out).toContain('Selected element: none')
    expect(out).toContain('Visible widgets: 0')
    expect(out).toContain('User request: What is on this page?')
    expect(out.length).toBeLessThanOrEqual(7800)
  })
})
