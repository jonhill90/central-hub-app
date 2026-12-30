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

  it('redacts password inputs, vault secrets, and sensitive HTML attributes', () => {
    const pwEl = makeFakeElement({
      tagName: 'input',
      id: 'api-secret',
      attrs: { type: 'password', 'aria-label': 'API Secret' },
      text: 'super-secret-value',
      outerHTML: '<input id="api-secret" type="password" value="hunter2" data-token="tok-123" />',
    })
    const pwChip = buildPickedElementChip(pwEl)
    expect(pwChip.text).toBe('[REDACTED]')
    expect(pwChip.label).toBe('[REDACTED]')
    expect(pwChip.outerHtml).not.toContain('hunter2')
    expect(pwChip.outerHtml).not.toContain('tok-123')

    const vaultEl = makeFakeElement({
      tagName: 'span',
      attrs: { 'data-vault-secret': '1' },
      text: 'sk-live-secret-999',
      outerHTML: '<span data-vault-secret="1">sk-live-secret-999</span>',
    })
    const vaultChip = buildPickedElementChip(vaultEl)
    expect(vaultChip.text).toBe('[REDACTED]')
    expect(vaultChip.outerHtml).not.toContain('sk-live-secret-999')

    const attrEl = makeFakeElement({
      tagName: 'div',
      text: 'Safe label',
      outerHTML: '<div value="secret-val" data-token="abc123" data-api-key="key-xyz">Safe label</div>',
    })
    const attrChip = buildPickedElementChip(attrEl)
    expect(attrChip.outerHtml).toContain('value="[REDACTED]"')
    expect(attrChip.outerHtml).toContain('data-token="[REDACTED]"')
    expect(attrChip.outerHtml).toContain('data-api-key="[REDACTED]"')
    expect(attrChip.outerHtml).not.toContain('secret-val')
    expect(attrChip.outerHtml).not.toContain('abc123')
    expect(attrChip.outerHtml).not.toContain('key-xyz')
  })

  it('redacts vault-revealed-value directly and parent containers holding secrets or password inputs', () => {
    const revealedEl = makeFakeElement({
      tagName: 'code',
      attrs: { 'data-testid': 'vault-revealed-value' },
      text: 'vault-secret-token-42',
      outerHTML: '<code data-testid="vault-revealed-value">vault-secret-token-42</code>',
    })
    const revealedChip = buildPickedElementChip(revealedEl)
    expect(revealedChip.text).toBe('[REDACTED]')
    expect(revealedChip.label).toBe('[REDACTED]')
    expect(revealedChip.outerHtml).not.toContain('vault-secret-token-42')

    const parentRow = makeFakeElement({
      tagName: 'tr',
      text: 'OPENAI_API_KEY sk-real-parent-secret',
      outerHTML: '<tr><td>OPENAI_API_KEY</td><td><code data-testid="vault-revealed-value">sk-real-parent-secret</code></td></tr>',
    })
    ;(parentRow as unknown as { querySelector: (sel: string) => unknown }).querySelector = (sel: string) =>
      sel.includes('vault-revealed-value') ? {} : null
    const parentChip = buildPickedElementChip(parentRow)
    expect(parentChip.text).toBe('[REDACTED]')
    expect(parentChip.label).toBe('[REDACTED]')
    expect(parentChip.outerHtml).not.toContain('sk-real-parent-secret')
  })

  it('caps context block without ever truncating User request', () => {
    const hugeUserPrompt = 'Preserve this exact ending marker: END_OF_USER_REQUEST_12345'
    const payload = buildDockPromptPayload({
      prompt: hugeUserPrompt,
      routePath: '/studio',
      pageId: 'huge-page',
      pickedElement: null,
      annotation: {
        svg: `<svg>${'x'.repeat(8000)}</svg>`,
        strokeCount: 5,
        strokes: [],
        viewport: { width: 1440, height: 900 },
      },
    })
    const screen = buildScreenContextSnapshot({
      routePath: '/studio',
      pageId: 'huge-page',
      pageTitle: 'H'.repeat(100),
      blocks: Array.from({ length: 30 }, (_, i) => ({
        id: `blk-${i}`,
        type: 'MarkdownNote' as const,
        props: { title: `Widget ${i} ` + 'W'.repeat(60) },
      })),
      viewport: { width: 1440, height: 900 },
      annotationCount: 5,
    })

    const out = buildStudioAgentContextPrompt(payload, screen)
    const [contextPart, userPart] = out.split('\n\nUser request: ')
    expect(contextPart.length).toBeLessThanOrEqual(6500)
    expect(userPart).toBe(hugeUserPrompt)
  })
})
