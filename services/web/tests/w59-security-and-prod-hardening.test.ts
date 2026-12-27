import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { loadConfig } from '@/lib/auth/config'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { DEFAULT_AUTHOR_GRAPH } from '@/lib/graph-author'
import { POST as postGraphs } from '@/app/api/v1/graphs/route'
import { GET as getEmergencyStop } from '@/app/api/v1/agents/[agentId]/emergency-stop/route'

const WEB_ROOT = resolve(__dirname, '..')
const ctx = (agentId = 'coder-a') => ({ params: Promise.resolve({ agentId }) })

const TEST_SECRET = 'a'.repeat(48)

const VALID_GRAPH = DEFAULT_AUTHOR_GRAPH

function makeOidcCookie(role: 'admin' | 'viewer'): string {
  const email = role === 'admin' ? 'admin@example.test' : 'viewer@example.test'
  const groups = role === 'admin' ? ['admins'] : ['viewers']
  const cfg = loadConfig(process.env)
  if (cfg.mode !== 'oidc') throw new Error('expected oidc config')
  return seal(
    {
      sub: `${role}-sub`,
      email,
      name: role,
      groups,
      exp: Date.now() + 3600_000,
    },
    deriveKey(cfg, 'session'),
  )
}

describe('W59-S1c POST /api/v1/graphs RBAC guard', () => {
  const envBackup: Record<string, string | undefined> = {}
  let secretDir = ''
  const keys = [
    'HUB_AUTH_MODE',
    'HUB_AUTH',
    'HUB_SESSION_SECRET',
    'HUB_ADMIN_GROUPS',
    'LOOP_ENGINE_ADMIN_GROUPS',
    'HUB_OIDC_ISSUER',
    'HUB_OIDC_CLIENT_ID',
    'HUB_OIDC_CLIENT_SECRET_FILE',
    'HUB_PUBLIC_URLS',
    'LOOP_ENGINE_API_URL',
  ]

  beforeEach(() => {
    secretDir = mkdtempSync(join(tmpdir(), 'w59-oidc-'))
    const secretFile = join(secretDir, 'client-secret')
    writeFileSync(secretFile, TEST_SECRET, 'utf-8')
    for (const k of keys) envBackup[k] = process.env[k]
    process.env.HUB_AUTH = 'oidc'
    process.env.HUB_AUTH_MODE = 'oidc'
    process.env.HUB_SESSION_SECRET = TEST_SECRET
    process.env.HUB_ADMIN_GROUPS = 'admins'
    process.env.LOOP_ENGINE_ADMIN_GROUPS = 'admins'
    process.env.HUB_OIDC_ISSUER = 'https://auth.example.test/realms/lab'
    process.env.HUB_OIDC_CLIENT_ID = 'hub-web'
    process.env.HUB_OIDC_CLIENT_SECRET_FILE = secretFile
    process.env.HUB_PUBLIC_URLS = 'https://hub.example.test'
    process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:8787'
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (secretDir) rmSync(secretDir, { recursive: true, force: true })
    for (const k of keys) {
      if (envBackup[k] === undefined) delete process.env[k]
      else process.env[k] = envBackup[k]
    }
  })

  it('rejects viewer role with 403 under OIDC', async () => {
    const req = new NextRequest('http://localhost/api/v1/graphs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-central-hub-action': '1',
        cookie: `${SESSION_COOKIE}=${makeOidcCookie('viewer')}`,
      },
      body: JSON.stringify(VALID_GRAPH),
    })
    const res = await postGraphs(req)
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.reason).toBe('forbidden_admin_required')
  })

  it('allows admin role under OIDC and forwards to loop-engine', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ filename: 'w59-test-graph.json', ok: true }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const req = new NextRequest('http://localhost/api/v1/graphs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-central-hub-action': '1',
        cookie: `${SESSION_COOKIE}=${makeOidcCookie('admin')}`,
      },
      body: JSON.stringify(VALID_GRAPH),
    })
    const res = await postGraphs(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.status).toBe('saved')
  })
})

describe('W59-S1c emergency-stop unreachable honesty', () => {
  const prevUrl = process.env.LOOP_ENGINE_API_URL

  beforeEach(() => {
    process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:8787'
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (prevUrl === undefined) delete process.env.LOOP_ENGINE_API_URL
    else process.env.LOOP_ENGINE_API_URL = prevUrl
  })

  it('returns HTTP 503 with state unknown when loop-engine is unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed'))
    const req = new NextRequest('http://localhost/api/v1/agents/coder-a/emergency-stop')
    const res = await getEmergencyStop(req, ctx())
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body).toMatchObject({
      agent_id: 'coder-a',
      state: 'unknown',
      halted_boxes: 0,
      unreachable: true,
    })
  })

  it('renders explicit Unknown — loop-engine unreachable badge in AgentAccessTab', () => {
    const src = readFileSync(
      resolve(WEB_ROOT, 'src/components/agent-profiles/AgentAccessTab.tsx'),
      'utf-8',
    )
    expect(src).toContain('res.status === 503')
    expect(src).toContain("data?.state === 'unknown'")
    expect(src).toContain('Unknown — loop-engine unreachable')
    expect(src).toContain('emergency-stop-unknown-badge')
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})
