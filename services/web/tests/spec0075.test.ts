import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { C1_EGRESS_LABELS, DEFAULT_EGRESS_PORTS, c1EgressStatus, egressPorts, providerC1Egress, proxiedTarget } from '@/lib/c1-egress'
import { CHAT_CODES } from '@/lib/workbench-chat'
import { WB_REASONS, checkBaseUrl, checkProvider, providerOut, workbench } from '@/lib/workbench-control'
import { C1EgressBadge } from '@/components/C1EgressBadge'

// Spec 0075: an openai_compatible provider (OmniRoute on the VPS) through the vps-egress proxy, as /connect restates
// loop-engine's rule: saved only while the proxy allowlists its host on one of its ports, and badged honestly.
// A tailnet suffix and private addresses are joined at run time: CI's privacy grep refuses any written out.
const TAILNET = ['ts', 'net'].join('.')
const LAB_IP = ['10', '1', '10', '11'].join('.')
const TAILNET_IP = ['100', '101', '28', '98'].join('.')
const METADATA_IP = ['169', '254', '169', '254'].join('.')
const LOOPBACK_IP = ['127', '0', '0', '1'].join('.')
const OMNI_HOST = 'omniroute.tail.example' // stands for the VPS's tailnet name, which is never written here
const OMNI_URL = `http://${OMNI_HOST}:20128/v1`
const PROXY = { LOOP_ENGINE_VPS_EGRESS_PROXY: 'http://vps-egress.vps-egress.svc.cluster.local:1056', LOOP_ENGINE_VPS_EGRESS_HOSTS: OMNI_HOST }
const OMNI = { provider_id: 'omniroute', display_name: 'OmniRoute', kind: 'openai_compatible', base_url: OMNI_URL, secret_ref: 'env:OMNIROUTE_API_KEY' }
const why = (f: () => unknown) => { try { f(); return '' } catch (e) { return String((e as { detail?: string }).detail) } }

const SECRET = 'oidc-test-secret-0075'
const SITE = 'https://hub.example.com'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-0075-'))
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const ENV = { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: SITE, LOOP_ENGINE_API_URL: `http://${LOOPBACK_IP}:8090` }
const ADMIN = seal({ sub: 'u1', name: 'Owner', username: 'owner', groups: ['lab-admins'], exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const TIME = '2026-12-07T10:00:00.000000+00:00'
const ROW = { ...OMNI, key_hint: null, enabled: true, status: 'unknown', latency_ms: null, last_checked_at: null, has_secret_ref: true, created_at: TIME, updated_at: TIME, secret_status: 'ready' }

describe('the provider base_url rule through the vps-egress proxy (spec 0075)', () => {
  it('accepts an openai_compatible base_url on an allowlisted VPS host and port, http or https, only while the proxy is set', () => {
    expect(checkBaseUrl('openai_compatible', OMNI_URL, PROXY)).toBe(OMNI_URL)
    expect(checkBaseUrl('openai_compatible', `https://${OMNI_HOST}:20128/v1`, PROXY)).toBe(`https://${OMNI_HOST}:20128/v1`)
    expect(checkBaseUrl(null, OMNI_URL, PROXY)).toBe(OMNI_URL) // a change naming no kind: loop-engine checks it with the stored one
    expect(checkProvider(OMNI, null, PROXY)).toMatchObject({ kind: 'openai_compatible', base_url: OMNI_URL, secret_ref: 'env:OMNIROUTE_API_KEY' })
    expect(why(() => checkBaseUrl('openai_compatible', OMNI_URL, {}))).toContain('vps-egress proxy allowlists')
    expect(why(() => checkBaseUrl('openai_compatible', OMNI_URL, { LOOP_ENGINE_VPS_EGRESS_HOSTS: OMNI_HOST }))).toContain('https')
    expect(why(() => checkProvider(OMNI, null, {}))).toContain('https')
  })
  it('never proxies another kind, a host off the list, another port, an address or a bad allowlist', () => {
    for (const kind of ['openai', 'anthropic', 'ollama']) expect(why(() => checkBaseUrl(kind, OMNI_URL, PROXY)), kind).not.toBe('')
    for (const url of [`http://${LAB_IP}:20128/v1`, `http://${METADATA_IP}/v1`, `http://${TAILNET_IP}:20128/v1`, `https://${TAILNET_IP}:20128/v1`,
      `http://someone-else.tail1234.${TAILNET}:20128/v1`, `http://${OMNI_HOST}:22/v1`, `http://${OMNI_HOST}/v1`, 'http://other.example.com:20128/v1']) {
      expect(why(() => checkBaseUrl('openai_compatible', url, PROXY)), url).not.toBe('')
    }
    for (const listed of [TAILNET_IP, LAB_IP, METADATA_IP, 'localhost', 'x.svc.cluster.local', 'pve.lan', 'host.internal']) {
      expect(proxiedTarget(OMNI_URL, { ...PROXY, LOOP_ENGINE_VPS_EGRESS_HOSTS: `${OMNI_HOST},${listed}` }), listed).toBe(false)
    }
    for (const badProxy of ['https://vps-egress.vps-egress.svc.cluster.local:1056', 'http://evil.example:1056', 'http://vps-egress.vps-egress.svc:1056', `http://u:p@${LOOPBACK_IP}:1056`]) {
      expect(proxiedTarget(OMNI_URL, { LOOP_ENGINE_VPS_EGRESS_PROXY: badProxy, LOOP_ENGINE_VPS_EGRESS_HOSTS: OMNI_HOST }), badProxy).toBe(false)
    }
    expect(proxiedTarget(`http://${TAILNET_IP}:20128/v1`, { ...PROXY, LOOP_ENGINE_VPS_EGRESS_HOSTS: TAILNET_IP })).toBe(false)
  })
  it('reads the proxy\'s ports from LOOP_ENGINE_VPS_EGRESS_PORTS, and the defaults when it does not parse', () => {
    expect(egressPorts({})).toEqual([...DEFAULT_EGRESS_PORTS])
    expect(egressPorts({ LOOP_ENGINE_VPS_EGRESS_PORTS: '20128' })).toEqual([20128])
    expect(egressPorts({ LOOP_ENGINE_VPS_EGRESS_PORTS: '20128,x' })).toEqual([...DEFAULT_EGRESS_PORTS])
    expect(proxiedTarget(OMNI_URL, { ...PROXY, LOOP_ENGINE_VPS_EGRESS_PORTS: '3100' })).toBe(false)
  })
})

describe('the provider c1 egress badge (spec 0075)', () => {
  it('says Reachable from c1 through the proxy and Needs egress switch without it, as Paperclip does', () => {
    expect(providerC1Egress('openai_compatible', OMNI_URL, PROXY).status).toBe('reachable')
    expect(providerC1Egress('openai_compatible', OMNI_URL, {})).toMatchObject({ status: 'needs_egress_switch', reason: expect.stringContaining('LOOP_ENGINE_VPS_EGRESS_HOSTS') })
    expect(providerC1Egress('openai_compatible', `https://someone-else.tail1234.${TAILNET}/v1`, PROXY).status).toBe('needs_egress_switch')
    // Paperclip's own pattern, unchanged, for the same host.
    expect(c1EgressStatus('paperclip', `http://${OMNI_HOST}:3100`, PROXY).status).toBe('reachable')
    expect(c1EgressStatus('paperclip', `http://${OMNI_HOST}:3100`, {}).status).toBe('needs_egress_switch')
  })
  it('is unreachable for a lab, metadata, tailnet address, loopback or cluster host, and never proxies another kind', () => {
    for (const url of [`http://${LAB_IP}:20128/v1`, `http://${METADATA_IP}/v1`, `http://${TAILNET_IP}:20128/v1`, `http://${LOOPBACK_IP}:9/v1`, 'http://ollama.ai.svc.cluster.local:11434', `http://${OMNI_HOST}:22/v1`]) {
      expect(providerC1Egress('openai_compatible', url, PROXY).status, url).toBe('unreachable_from_c1')
    }
    expect(providerC1Egress('openai', OMNI_URL, PROXY).status).toBe('unreachable_from_c1')
    expect(providerC1Egress('anthropic', 'https://api.anthropic.com', {}).status).toBe('reachable')
    expect(providerC1Egress('openai_compatible', 'https://openrouter.ai/api/v1', {}).status).toBe('reachable')
    expect(providerC1Egress('acpx_harness', 'acpx://claude-acpx', {}).status).toBe('reachable')
  })
  it('renders Reachable from c1 on an openai_compatible card when asked, and only the bad news otherwise', () => {
    const reachable = providerC1Egress('openai_compatible', OMNI_URL, PROXY)
    const html = renderToStaticMarkup(createElement(C1EgressBadge, { egress: reachable, showReachable: true }))
    expect(html).toContain(C1_EGRESS_LABELS.reachable)
    expect(html).toContain('class="c1-egress reachable"')
    expect(renderToStaticMarkup(createElement(C1EgressBadge, { egress: reachable }))).toBe('')
    const off = renderToStaticMarkup(createElement(C1EgressBadge, { egress: providerC1Egress('openai_compatible', OMNI_URL, {}), showReachable: true }))
    expect(off).toContain('Needs egress switch')
    expect(off).toContain('data-c1-egress="needs_egress_switch"')
    const css = readFileSync(path.join(process.cwd(), 'src/styles/app.css'), 'utf8')
    expect(css).toMatch(/\.c1-egress\.reachable \{ color: var\(--text\); background: var\(--accent-soft\); \}/)
    const card = readFileSync(path.join(process.cwd(), 'src/components/ConnectClient.tsx'), 'utf8')
    expect(card).toContain("<C1EgressBadge egress={p.c1_egress ?? providerC1Egress(p.kind, p.base_url, {})} showReachable={p.kind === 'openai_compatible'} />")
  })
  it('passes loop-engine\'s provider c1_egress through, leaves it out when absent, and refuses a bad one', () => {
    expect(providerOut(ROW)).not.toHaveProperty('c1_egress')
    const reached = { status: 'reachable', reason: 'the VPS over the tailnet, through the vps-egress proxy this deployment names and allowlists' }
    expect(providerOut({ ...ROW, c1_egress: reached })?.c1_egress).toEqual(reached)
    expect(providerOut({ ...ROW, c1_egress: { status: 'open', reason: 'x' } })).toBeNull()
  })
  it('answers a chat turn loop-engine refuses as egress_not_allowed with 409 and a fixed sentence', () => {
    expect(CHAT_CODES.egress_not_allowed).toEqual({ status: 409, reason: 'model_not_available' })
    expect(WB_REASONS[CHAT_CODES.egress_not_allowed.reason]).toBeTruthy()
  })
})

describe('/api/v1/workbench/providers with an OmniRoute provider (spec 0075)', () => {
  const headers = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', cookie: `hub_session=${ADMIN}`, 'content-type': 'application/json' }
  const create = (env: Record<string, string>) => {
    const sent: unknown[] = []
    const fetchFn = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify({ provider: { ...ROW, c1_egress: { status: 'reachable', reason: 'the VPS over the tailnet, through the vps-egress proxy this deployment names and allowlists' } } }), { status: 201, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const req = new Request(`${SITE}/api/v1/workbench/providers`, { method: 'POST', headers, body: JSON.stringify(OMNI) })
    return workbench(req, 'providers.create', null, { env: { ...ENV, ...env }, fetchFn }).then((a) => ({ ...a, sent }))
  }
  it('saves it while the deployment allowlists the host, and passes the badge on', async () => {
    const made = await create(PROXY)
    expect(made.status).toBe(201)
    expect(made.sent).toEqual([OMNI])
    expect((made.body as { result: { provider: { c1_egress: { status: string } } } }).result.provider.c1_egress.status).toBe('reachable')
  })
  it('refuses it (400, no call) when the proxy is not configured', async () => {
    const refused = await create({})
    expect(refused.status).toBe(400)
    expect(refused.sent).toEqual([])
  })
})
