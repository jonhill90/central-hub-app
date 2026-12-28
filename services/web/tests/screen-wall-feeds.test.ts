import { describe, expect, it } from 'vitest'
import { probeScreenWall, readConfiguredScreens } from '@/lib/screen-wall'

const feeds = (...entries: Record<string, unknown>[]) => ({ HUB_LIVE_SCREENS_JSON: JSON.stringify(entries) })
const recorder = (asked: string[], status = 200) =>
  (async (url) => {
    asked.push(String(url))
    return new Response(null, { status })
  }) as typeof fetch

const feed = {
  id: 'neko-1',
  agentName: 'Neko',
  embedUrl: 'https://neko.example.test/',
  probeUrl: 'http://neko.agents.svc.cluster.local:8080/health',
  mode: 'browser',
  provider: 'neko',
}

describe('HUB_LIVE_SCREENS_JSON entries', () => {
  it('fetches probeUrl, returns the proxy path and never sends probeUrl to the browser', async () => {
    const asked: string[] = []
    const wall = await probeScreenWall({ env: feeds(feed), fetcher: recorder(asked) })
    expect(asked).toEqual([feed.probeUrl])
    expect(wall.tiles).toHaveLength(1)
    expect(wall.tiles[0]).toMatchObject({
      id: 'neko-1',
      agentName: 'Neko',
      embedUrl: '/live-screens/neko-1/vnc.html?autoconnect=true&resize=scale&path=live-screens/neko-1/websockify',
      mode: 'browser',
      provider: 'neko',
      provenance: 'measured_live',
    })
    expect(JSON.stringify(wall)).not.toContain('svc.cluster.local')
    expect(JSON.stringify(readConfiguredScreens(feeds(feed)))).not.toMatch(/probe_?url|svc\.cluster/i)
  })

  it('probes feeds that share an embedUrl independently', async () => {
    const down = { ...feed, id: 'down', probeUrl: 'http://screen-a.central-hub-app.svc.cluster.local:7900/' }
    const up = { ...feed, id: 'up', probeUrl: 'http://screen-b.central-hub-app.svc.cluster.local:7900/' }
    const asked: string[] = []
    const fetcher = (async (url) => {
      asked.push(String(url))
      return new Response(null, { status: String(url) === down.probeUrl ? 403 : 200 })
    }) as typeof fetch
    const wall = await probeScreenWall({ env: feeds(down, up), fetcher, adapters: [] })
    expect(asked.sort()).toEqual([down.probeUrl, up.probeUrl])
    expect(wall.tiles.map((t) => [t.id, t.provenance, t.reason])).toEqual([
      ['down', 'offline', 'embed_http_403'],
      ['up', 'measured_live', undefined],
    ])
  })

  it('accepts every alias', () => {
    const tiles = readConfiguredScreens(
      feeds(
        { url: 'https://a.example.test/', label: 'A', lane: 'one' },
        { embed_url: 'https://b.example.test/', name: 'B', laneLabel: 'two', probe_url: 'http://screen-b.central-hub-app.svc.cluster.local:7900/' },
      ),
    )
    expect(tiles.map((t) => [t.embedUrl, t.agentName, t.laneLabel])).toEqual([
      ['https://a.example.test/', 'A', 'one'],
      ['https://b.example.test/', 'B', 'two'],
    ])
  })

  it('does not let a feed claim a reserved or repeated id', () => {
    const tiles = readConfiguredScreens(
      feeds(
        { id: 'tile-box-x', url: 'https://a.example.test/' },
        { id: 'same', url: 'https://b.example.test/' },
        { id: 'same', url: 'https://c.example.test/' },
      ),
    )
    expect(tiles.map((t) => t.id)).toEqual(['tile-env-1', 'same', 'tile-env-3'])
  })

  it.each([
    [200, 'measured_live'],
    [302, 'measured_live'],
    [401, 'offline'],
    [403, 'offline'],
    [404, 'offline'],
    [500, 'offline'],
  ])('reports HTTP %i as %s', async (status, provenance) => {
    const wall = await probeScreenWall({ env: feeds(feed), fetcher: recorder([], status) })
    expect(wall.tiles[0].provenance).toBe(provenance)
    expect(wall.tiles[0].reason).toBe(provenance === 'offline' ? `embed_http_${status}` : undefined)
  })

  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'file:///etc/passwd',
    'http://user:pw@neko:8080/',
    'http://plain.example.test/',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata/',
  ])('rejects probeUrl %s without fetching anything', async (probeUrl) => {
    const asked: string[] = []
    const wall = await probeScreenWall({ env: feeds({ ...feed, probeUrl }), fetcher: recorder(asked) })
    expect(asked).toEqual([])
    expect(wall.tiles[0]).toMatchObject({ embedUrl: null, provenance: 'offline', reason: 'unsafe_probe_url' })
    expect(JSON.stringify(wall)).not.toContain(probeUrl)
  })

  it.each(['javascript:alert(1)', 'data:text/html,x', 'http://plain.example.test/', 'https://u:p@a.example.test/'])(
    'rejects embedUrl %s',
    async (embedUrl) => {
      const asked: string[] = []
      const wall = await probeScreenWall({ env: feeds({ ...feed, embedUrl }), fetcher: recorder(asked) })
      expect(asked).toEqual([])
      expect(wall.tiles[0]).toMatchObject({ embedUrl: null, provenance: 'offline', reason: 'unsafe_embed_url' })
    },
  )
})
