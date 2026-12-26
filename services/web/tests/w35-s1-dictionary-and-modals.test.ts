// Spec 0098: Context-aware dictionary reconciliation, visual hash-lock manifest, tile/table toggle,
// specific source citations, FlowPacketBadge, and global centered <Modal> replacing right-side config drawers.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  CARDS, POLYSEMOUS_LABELS, RECONCILIATION, contextKey, dictionaryFacets, formatSourceCitation,
  normalizeDomainContext, normalizeLabel, queryDictionary, reconcileDictionaryCards, type DictCard,
} from '@/lib/dictionary'
import { Modal } from '@/components/ui/Modal'
import { FlowPacketBadge } from '@/components/dictionary/FlowPacketBadge'
import { DictionaryExplorer } from '@/components/dictionary/DictionaryExplorer'
import Dictionary from '@/app/dictionary/page'

const sha256 = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')

function walkTs(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...walkTs(full))
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

const makeCard = (over: Partial<DictCard>): DictCard => ({
  key: 'k1',
  source: 'words',
  num: 1,
  term: 'Node',
  aka: '',
  category: 'Kubernetes',
  definition: 'A worker machine in a cluster.',
  when: '',
  context: '',
  pages: [1],
  frequency: 1,
  family: 'graph_topology',
  drawKey: '',
  group: 'infra',
  seed: 1,
  visual: '',
  visualFrom: null,
  ...over,
})

describe('SPEC-0098: context-aware reconciliation', () => {
  it('merges true same-(label, domain_context) duplicates while preserving polysemous terms across contexts', () => {
    const sample: DictCard[] = [
      makeCard({ key: 'node-k8s-a', term: 'Node', category: 'Kubernetes', pages: [2, 5], frequency: 2, definition: 'Cluster worker.' }),
      makeCard({ key: 'node-k8s-b', term: '  node  ', category: 'kubernetes', pages: [5, 9], frequency: 3, definition: 'A worker machine running container pods in Kubernetes.' }),
      makeCard({ key: 'node-graph', term: 'Node', category: 'Graph Theory', pages: [1], frequency: 4, definition: 'A vertex connected by edges.' }),
      makeCard({ key: 'node-net', term: 'Node', category: 'Networking', pages: [3], frequency: 1, definition: 'An addressable endpoint on a network.' }),
    ]
    const res = reconcileDictionaryCards(sample)
    expect(res.rawCount).toBe(4)
    expect(res.reconciledCount).toBe(3)
    expect(res.mergedDuplicates).toBe(1)
    expect(res.polysemousLabelCount).toBe(1)

    const k8s = res.cards.find((c) => contextKey(c) === `${normalizeLabel('Node')}\u0000${normalizeDomainContext('Kubernetes')}`)!
    expect(k8s.pages).toEqual([2, 5, 9])
    expect(k8s.frequency).toBe(5)
    expect(k8s.definition).toContain('running container pods')
    expect(res.cards.some((c) => c.category === 'Graph Theory')).toBe(true)
    expect(res.cards.some((c) => c.category === 'Networking')).toBe(true)
  })

  it('preserves all real dataset polysemous terms with zero unmerged same-context duplicates', () => {
    expect(RECONCILIATION.mergedDuplicates).toBe(0)
    expect(RECONCILIATION.reconciledCount).toBe(CARDS.length)
    expect(RECONCILIATION.polysemousLabelCount).toBeGreaterThanOrEqual(80)
    for (const term of ['agent', 'edge', 'camel', 'ace']) {
      expect(POLYSEMOUS_LABELS.has(term), term).toBe(true)
      const matches = CARDS.filter((c) => normalizeLabel(c.term) === term)
      expect(matches.length, term).toBeGreaterThanOrEqual(2)
      expect(new Set(matches.map((c) => normalizeDomainContext(c.category))).size, term).toBe(matches.length)
    }
    const multiFlaggedLabels = new Set(CARDS.filter((c) => c.multiContext).map((c) => normalizeLabel(c.term)))
    expect(multiFlaggedLabels.size).toBe(POLYSEMOUS_LABELS.size)
    expect(multiFlaggedLabels.size).toBe(RECONCILIATION.polysemousLabelCount)
    for (const c of CARDS) {
      expect(c.multiContext, c.key).toBe(POLYSEMOUS_LABELS.has(normalizeLabel(c.term)))
    }
  })
})

describe('SPEC-0098: zero generic "sourced from Notebook" spam', () => {
  it('never contains "sourced from notebook" in dictionary sources, components, data, or citations', () => {
    const dirs = [
      path.join('src', 'components', 'dictionary'),
      path.join('src', 'app', 'dictionary'),
      path.join('src', 'lib', 'dictionary-data'),
    ]
    const files = [
      path.join('src', 'lib', 'dictionary.ts'),
      path.join('src', 'lib', 'dictionary-shared.ts'),
      ...dirs.flatMap((d) => readdirSync(d).map((f) => path.join(d, f))),
    ]
    for (const f of files) {
      if (statSync(f).isDirectory()) continue
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/sourced from notebook/i)
    }
    for (const c of CARDS) {
      const cite = formatSourceCitation(c, '2608.21156v2')
      expect(cite).not.toMatch(/sourced from notebook/i)
      expect(cite).toContain(c.category)
    }
  })
})

describe('SPEC-0098: visual hash-lock manifest integrity', () => {
  it('verifies every visual_locked=true entry matches its live SHA-256 on disk', () => {
    const manifestPath = path.join('src', 'lib', 'dictionary-visuals', 'visual-lock-manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      schema: string
      locked_count: number
      entries: { id: string; path: string; sha256: string; visual_locked: boolean; status: string }[]
    }
    expect(manifest.schema).toBe('central-hub-visual-lock-manifest/1')
    expect(manifest.entries.length).toBe(manifest.locked_count)
    expect(manifest.locked_count).toBe(17)
    for (const entry of manifest.entries) {
      expect(entry.visual_locked, entry.id).toBe(true)
      expect(entry.status, entry.id).toBe('locked')
      expect(sha256(entry.path), entry.path).toBe(entry.sha256)
    }
  })
})

describe('SPEC-0098: shared centered <Modal> and right-side config drawer ban', () => {
  it('renders an accessible centered dialog with role, aria-modal, aria-labelledby, and close button', () => {
    const html = renderToStaticMarkup(
      createElement(Modal, {
        title: 'Configure Connector',
        subtitle: 'Centered modal test',
        size: 'lg',
        onClose: () => {},
        children: createElement('p', null, 'Body content'),
      }),
    )
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('data-modal-centered="true"')
    expect(html).toContain('ui-modal-lg')
    expect(html).toContain('aria-label="Close"')
    expect(html).toContain('Configure Connector')
  })

  it('rejects right-side wb-slide config drawer regressions across components and app routes', () => {
    const exempted = new Set([
      path.join('src', 'components', 'RunLogDrawer.tsx'),
      path.join('src', 'components', 'Shell.tsx'),
    ])
    const files = [...walkTs(path.join('src', 'components')), ...walkTs(path.join('src', 'app'))]
    const offenders: string[] = []
    for (const f of files) {
      if (exempted.has(f)) continue
      const src = readFileSync(f, 'utf8')
      if (/\bwb-slide\b/.test(src) || /inset-y-0\s+right-0/.test(src) || /fixed[^"'`]*\bright-0\b/.test(src)) {
        offenders.push(f)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('SPEC-0098: dictionary UI controls, FlowPacketBadge, and CSS tokens', () => {
  it('renders Tiles/Table view toggle, sticky pager, and FlowPacketBadge with prefers-reduced-motion CSS', async () => {
    const pageHtml = renderToStaticMarkup(await Dictionary({ searchParams: Promise.resolve({}) }))
    expect(pageHtml).toContain('aria-label="View mode"')
    expect(pageHtml).toContain('Tiles')
    expect(pageHtml).toContain('Table')

    const badge = renderToStaticMarkup(createElement(FlowPacketBadge, { family: 'network_packet', label: 'Network packet' }))
    expect(badge).toContain('fpb-net')
    expect(badge).toContain('fpb-packet')

    const empty = renderToStaticMarkup(createElement(DictionaryExplorer, {
      initial: queryDictionary({ q: 'nonexistent-xyz' }),
      facets: dictionaryFacets(),
      counts: { words: 1453, pdfTerms: 996, vocab: 5190, total: 2449, arxiv: '2608.21156v2', title: 't', xr: [1436, 1453] },
    }))
    expect(empty).toContain('Reset')

    const css = readFileSync(path.join('src', 'styles', 'app.css'), 'utf8')
    expect(css).toContain('.dv { width: 100%; max-width: none; }')
    expect(css).toMatch(/\.dv-pager \{[^}]*position: sticky; bottom: 0;/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.fpb-packet/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.ui-modal-panel/)
    expect(css).not.toMatch(/^\.wb-slide\b/m)

    const modalSrc = readFileSync(path.join('src', 'components', 'ui', 'Modal.tsx'), 'utf8')
    expect(modalSrc).toContain('panelRef')
    expect(modalSrc).toContain("e.key === 'Tab'")
    expect(modalSrc).toContain('e.shiftKey')
    expect(modalSrc).toContain('last.focus()')
    expect(modalSrc).toContain('first.focus()')

    const explorerSrc = readFileSync(path.join('src', 'components', 'dictionary', 'DictionaryExplorer.tsx'), 'utf8')
    expect(explorerSrc).toContain('const skipDebounce = useRef(false)')
    expect(explorerSrc).toContain('if (skipDebounce.current) { skipDebounce.current = false; return }')
    expect(explorerSrc).toContain("if (q !== '') skipDebounce.current = true")
    expect(explorerSrc).toContain('c.multiContext')
    expect(explorerSrc).not.toContain('polyOnPage')

    for (const f of ['ConnectCapabilities.tsx', 'ConnectorRunAction.tsx']) {
      expect(readFileSync(path.join('src', 'components', f), 'utf8'), f).not.toContain("e.key === 'Escape'")
    }
  })
})
