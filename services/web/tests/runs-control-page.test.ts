import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { DSN, mockLoop } from './runs-fixture'

// Spec 0025: the /runs pages show the controls only to an admin while loop control is on.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined, reads: 0 }))
vi.mock('next/headers', () => ({
  cookies: async () => { jar.reads++; return { get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) } },
}))
const { default: Runs } = await import('@/app/runs/page')
const { default: Run } = await import('@/app/runs/[runId]/page')

const SECRET = 'oidc-page-secret'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-loop-page-'))
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[]) => seal({ sub: 'u1', name: 'person', groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey(SECRET, 'session'))
const render = async () => renderToStaticMarkup(await Runs({ searchParams: Promise.resolve({}) }))
const renderRun = async (runId: string) => renderToStaticMarkup(await Run({ params: Promise.resolve({ runId }) }))
const ENV_KEYS = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'HUB_FACTS_DSN', 'LOOP_ENGINE_API_URL']

describe('/runs pages with loop control (spec 0025)', () => {
  beforeEach(() => {
    Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: 'https://hub.example.com', HUB_FACTS_DSN: DSN })
    jar.value = undefined; jar.reads = 0
    mockLoop()
  })
  afterEach(() => { for (const k of ENV_KEYS) delete process.env[k]; vi.restoreAllMocks() })

  it('stays read-only with LOOP_ENGINE_API_URL unset, even for an admin, without reading the cookie', async () => {
    jar.value = session(['lab-admins'])
    for (const html of [await render(), await renderRun('r-paused'), await renderRun('r-failed')]) {
      expect(html).not.toContain('run-control')
      // No control button; the views' own buttons (spec 0029's verdict sorter and tabs) change nothing.
      expect(html).not.toMatch(/Approve \(YES\)|Reject \(NO\)|Resume \(dry run\)|Send steer|Start<\/button>/)
    }
    expect(await render()).toContain('It shows and never changes anything.')
    expect(jar.reads).toBe(0)
  })

  it('shows a viewer, or no one signed in, the read-only pages while loop control is on', async () => {
    process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:8090'
    for (const value of [session(['lab-viewers']), undefined, 'junk']) {
      jar.value = value
      for (const html of [await render(), await renderRun('r-paused')]) {
        expect(html).not.toContain('run-control')
        expect(html).not.toContain('Approve')
      }
    }
  })

  it('shows an admin the start form, with dry run checked, and each run the actions its status allows', async () => {
    process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:8090'
    jar.value = session(['lab-admins'])
    const list = await render()
    expect(list).toContain('aria-label="Start a run"')
    expect(list).toContain('<input type="checkbox" name="dry_run" checked=""/>')
    expect(list).toContain('name="graph"')
    const paused = await renderRun('r-paused')
    expect(paused).toContain('Approve (YES)')
    expect(paused).toContain('Reject (NO)')
    expect(paused).toContain('Send steer')
    expect(paused).not.toContain('Resume')
    const failed = await renderRun('r-failed')
    expect(failed).toContain('Resume (dry run)')
    expect(failed).not.toContain('Approve')
    expect(failed).not.toContain('Send steer')
    const running = await renderRun('r-running')
    expect(running).toContain('Send steer')
    expect(running).not.toContain('Approve')
    expect(await renderRun('r-delivered')).not.toContain('run-control')
  })

  it('shows no controls while the setting is misconfigured', async () => {
    process.env.LOOP_ENGINE_API_URL = 'http://loop.example'
    jar.value = session(['lab-admins'])
    expect(await render()).not.toContain('run-control')
    expect(await renderRun('r-paused')).not.toContain('run-control')
  })

  it('offers an admin a picker of loop-engine\'s valid graphs (spec 0026), and a text box when it cannot list them', async () => {
    const graphs = [
      { name: 'deep-research-verify-loop.json', valid: true, id: 'deep-research-verify-loop/v1', description: 'Research, then verify.', node_count: 8, max_rounds: 2 },
      { name: 'broken.json', valid: false, error_codes: ['V05'] },
    ]
    const asked: string[] = []
    const mock = createServer((req, res) => { asked.push(`${req.method} ${req.url}`); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ graphs_dir_configured: true, graphs })) })
    const base = await new Promise<string>((ok) => mock.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(mock.address() as AddressInfo).port}`)))
    try {
      process.env.LOOP_ENGINE_API_URL = base
      jar.value = session(['lab-admins'])
      const html = await render()
      expect(html).toContain('<select name="graph" required="">')
      expect(html).toContain('deep-research-verify-loop.json (deep-research-verify-loop/v1)')
      expect(html).toContain('Research, then verify.')
      expect(html).not.toContain('broken.json')
      jar.value = session(['lab-viewers'])
      expect(await render()).not.toContain('<select name="graph"')
      expect(asked).toEqual(['GET /graphs'])  // a viewer's page asks nothing
    } finally {
      mock.closeAllConnections(); mock.close()
    }
    process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:1'
    jar.value = session(['lab-admins'])
    const fallback = await render()
    expect(fallback).toContain('placeholder="example.json"')
    expect(fallback).not.toContain('<select name="graph"')
  })
})
