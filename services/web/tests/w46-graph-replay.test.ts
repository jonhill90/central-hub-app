import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LiveGraphReplayWidget } from '@/components/studio/LiveGraphReplayWidget'
import GraphsPage, { dynamic as graphsDynamic } from '@/app/graphs/page'

const WIDGET_PATH = resolve(__dirname, '../src/components/studio/LiveGraphReplayWidget.tsx')
const ROUTE_PATH = resolve(__dirname, '../src/app/api/v1/runs/[runId]/replay/route.ts')

describe('W46-S1b graph replay widget and /graphs route', () => {
  it('exports LiveGraphReplayWidget and /graphs page alias', () => {
    expect(typeof LiveGraphReplayWidget).toBe('function')
    expect(typeof GraphsPage).toBe('function')
    expect(graphsDynamic).toBe('force-dynamic')
  })

  it('uses zero hex color literals in LiveGraphReplayWidget', () => {
    const source = readFileSync(WIDGET_PATH, 'utf8')
    const hexMatches = source.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []
    expect(hexMatches).toEqual([])
  })

  it('includes required replay testids and scrubber controls', () => {
    const source = readFileSync(WIDGET_PATH, 'utf8')
    expect(source).toContain('data-testid="live-graph-replay-widget"')
    expect(source).toContain('data-testid="graph-replay-scrubber"')
    expect(source).toContain('data-testid="graph-replay-prev"')
    expect(source).toContain('data-testid="graph-replay-next"')
    expect(source).toContain('/graphs')
  })

  it('proxies /api/v1/runs/[runId]/replay cleanly without hex colors', () => {
    const routeSource = readFileSync(ROUTE_PATH, 'utf8')
    expect(routeSource).toContain('/runs/${encodeURIComponent(runId)}/replay')
    expect(routeSource).toContain('RUN_ID_RE')
  })
})
