import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement, type ReactElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { BRAND_MARKS, FALLBACK_MARK, type BrandMark, agentSlug, brandMark, connectorSlug, isBrandSlug, isLocalProvider, providerSlug, type BrandSlug } from '@/lib/brand-icons'
import { BrandIcon, BrandTile } from '@/components/BrandIcon'
import { QUICK_HARNESSES } from '@/lib/acpx'
import { OPEN_WEIGHT_PRESETS } from '@/lib/open-weight'
import {
  CONNECTOR_KIND_CHOICES, CONNECTOR_TEMPLATES, CONNECT_TABS, PROVIDER_SLOTS, connectHref, connectTab,
  type WbConnector, type WbModel, type WbProvider, type WorkbenchView,
} from '@/lib/workbench-catalog'
import { CONNECTOR_KINDS } from '@/lib/workbench-control'
import { LANE_FILTERS, PROVIDER_CATALOG, matchesLane, savedLane, unsavedCatalog } from '@/lib/connect-catalog'
import { IDENTITY_PROVIDERS, identityView, issuerProvider, realmOf, type IdentityView } from '@/lib/identity'
import { checkCreate, checkSourceId, checkUpdate, listOut, loadSkillSources, sourceOut } from '@/lib/skill-sources-control'
import { refProblem, repoUrlProblem, type SkillSource, type SkillSourcesView } from '@/lib/skill-sources'
import { GET as listRoute, POST as createRoute } from '@/app/api/v1/workbench/skill-sources/route'
import { DELETE as deleteRoute, PATCH as patchRoute } from '@/app/api/v1/workbench/skill-sources/[sourceId]/route'
import { ConnectClient } from '@/components/ConnectClient'
import { ConnectIdentity } from '@/components/ConnectIdentity'
import { SkillSourcesPanel, draftProblem } from '@/components/SkillSourcesPanel'
import { CommandCenter } from '@/components/CommandCenter'
import { WorkBoardClient, NewTask } from '@/components/WorkBoardClient'
import { GraphCatalog } from '@/components/GraphCatalog'
import { AUTO_REFRESH_MS, descendants, parentChoices } from '@/lib/task-dag-run'
import { OPERATIONAL_GRAPHS } from '@/lib/operational-graphs'
import { graphTopology, type GraphEntry, type GraphTopology } from '@/lib/loop-control'
import type { WorkBoardView, WorkTask } from '@/lib/work-board-catalog'

// Spec 0049: real brand marks in place of two-letter monograms, the Lab Map gone, /connect split into five sections (the
// open-weight lane a filter, not a section; identity, systems, extensions and guardrails each their own route), the
// custom marketplace and skill source registry, /work's epic and sub-task authoring with auto-refresh, and honest words
// about the loops. The pages render on the server here; a loopback mock stands in for `loop-engine serve`.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) }),
}))
const { default: ConnectPage } = await import('@/app/connect/page')
const { default: SystemsPage } = await import('@/app/connect/systems/page')
const { default: ExtensionsPage } = await import('@/app/connect/extensions/page')
const { default: GuardrailsPage } = await import('@/app/connect/guardrails/page')
const { default: IdentityPage } = await import('@/app/connect/identity/page')

const SECRET = 'oidc-spec0049-secret'
const TOKEN = 'loop-engine-spec0049-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const PEM = '-----BEGIN ' + 'RSA PRIV' + 'ATE KEY-----'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-0049-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const session = (groups: string[], name = 'person') => seal({ sub: 'u1', name, groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
const T = '2026-12-06T12:00:00.000000+00:00'
const SRC = 'src-0123456789abcdef'

// --- 1. brand marks ----------------------------------------------------------------------------------------------------

const ASKED: BrandSlug[] = ['anthropic', 'claude', 'openai', 'chatgpt', 'codex', 'google', 'gemini', 'groq', 'cerebras', 'together', 'openrouter',
  'ollama', 'vllm', 'omniroute', 'github', 'obsidian', 'keycloak', 'authentik', 'entra', 'oidc', 'openbao', 'kubernetes', 'proxmox', 'opnsense',
  'grafana', 'tailscale', 'docker', 'paperclip', 'postgres', 'argocd', 'mcp']
const pathOf = (html: string) => html.match(/<path d="([^"]+)"/)?.[1]

describe('brand marks in place of monograms (spec 0049)', () => {
  it('has every asked-for mark, 28 and more distinct drawings, each a 24x24 path with its source', () => {
    for (const s of ASKED) expect(isBrandSlug(s), s).toBe(true)
    const drawings = new Set(Object.values(BRAND_MARKS).map((m) => m.d))
    expect(drawings.size).toBeGreaterThanOrEqual(28)
    // Only ChatGPT shares a drawing (OpenAI's own mark, in ChatGPT's colour); every other mark is its own.
    const shared = Object.entries(BRAND_MARKS).filter(([, m]) => Object.values(BRAND_MARKS).filter((x) => x.d === m.d).length > 1).map(([s]) => s).sort()
    expect(shared).toEqual(['chatgpt', 'openai'])
    for (const [slug, m] of Object.entries(BRAND_MARKS) as [string, BrandMark][]) {
      expect(m.d, slug).toMatch(/^[Mm][\d.\s,MmLlHhVvCcSsQqTtAaZz-]+$/)
      expect(['simple-icons', 'lobe-icons', 'in-house'], slug).toContain(m.source)
      expect(m.stroke === true, slug).toBe(m.source === 'in-house')
      expect(m.upstream, slug).toMatch(/^[a-z0-9-]+$/)
    }
  })
  it('every built-in provider, harness, identity provider and system connector resolves to a real mark, none colliding', () => {
    const providers = [...PROVIDER_SLOTS, ...OPEN_WEIGHT_PRESETS, ...QUICK_HARNESSES.map((q) => ({ provider_id: q.provider_id, kind: 'acpx_harness', base_url: `acpx://${q.harness}` }))]
    const slugs = providers.map((p) => providerSlug(p))
    for (const [i, s] of slugs.entries()) expect(s, providers[i].provider_id).not.toBeNull()
    expect(Object.fromEntries(providers.map((p, i) => [p.provider_id, slugs[i]]))).toEqual({
      anthropic: 'anthropic', openai: 'openai', omniroute: 'omniroute', openrouter: 'openrouter', 'omniroute-open': 'omniroute', groq: 'groq',
      cerebras: 'cerebras', together: 'together', 'local-vllm': 'vllm', 'local-ollama': 'ollama', 'local-llamacpp': 'llamacpp', 'claude-max-acpx': 'claude', 'codex-plus-acpx': 'codex',
    })
    // The collisions monogram() made (OpenAI, OpenRouter and OPNsense all "OP") are distinct drawings now.
    const d = (s: BrandSlug) => BRAND_MARKS[s].d
    expect(new Set([d('openai'), d('openrouter'), d('opnsense')]).size).toBe(3)
    for (const id of IDENTITY_PROVIDERS.map((p) => p.id)) expect(isBrandSlug(id), id).toBe(true)
    for (const k of CONNECTOR_KIND_CHOICES) expect(isBrandSlug(connectorSlug(k)), k).toBe(true)
    expect(new Set(CONNECTOR_KIND_CHOICES.map((k) => d(connectorSlug(k)!))).size).toBe(CONNECTOR_KIND_CHOICES.length)
    for (const t of CONNECTOR_TEMPLATES) {
      const html = renderToStaticMarkup(createElement(BrandTile, { slug: connectorSlug(t.kind) }))
      expect(html, t.name).not.toContain('data-fallback')
      expect(pathOf(html), t.name).toBe(BRAND_MARKS[connectorSlug(t.kind)!].d)
    }
  })
  it('draws a vendor mark filled and an in-house one stroked, coloured by its token, and a box for anything unknown', () => {
    const claude = renderToStaticMarkup(createElement(BrandIcon, { slug: 'claude', size: 20 }))
    expect(claude).toMatch(/^<svg viewBox="0 0 24 24" width="20" height="20" class="brand-icon" style="color:var\(--brand-claude\)" data-brand="claude" focusable="false" aria-hidden="true"><path d="[^"]+" fill="currentColor"><\/path><\/svg>$/)
    expect(renderToStaticMarkup(createElement(BrandIcon, { slug: 'openai' }))).toContain('fill-rule="evenodd"')
    expect(renderToStaticMarkup(createElement(BrandIcon, { slug: 'github' }))).not.toContain('style=')
    expect(renderToStaticMarkup(createElement(BrandIcon, { slug: 'paperclip', label: 'Paperclip' }))).toMatch(/role="img" aria-label="Paperclip"><path d="[^"]+" fill="none" stroke="currentColor" stroke-width="1.75"/)
    for (const odd of ['my-custom-gateway', '', null, undefined, '__proto__', 'constructor']) {
      const html = renderToStaticMarkup(createElement(BrandIcon, { slug: odd }))
      expect(html, String(odd)).toContain('data-brand="fallback" data-fallback=""')
      expect(pathOf(html)).toBe(FALLBACK_MARK.d)
    }
    expect(brandMark('nope')).toBe(FALLBACK_MARK)
    expect(providerSlug({ provider_id: 'my-gw', kind: 'openai_compatible', base_url: 'https://llm.example.com/v1' })).toBeNull()
    expect(providerSlug({ provider_id: 'x', kind: 'openai_compatible', base_url: 'https://api.groq.com/openai/v1' })).toBe('groq')
    expect(isLocalProvider({ kind: 'ollama', base_url: 'http://ollama.ai.svc.cluster.local:11434' })).toBe(true)
    expect(isLocalProvider({ kind: 'acpx_harness', base_url: 'acpx://claude-acpx' })).toBe(false)
  })
  it('an agent\'s tile is its model\'s maker, never its initials; no monogram is left in the app', () => {
    const models = [{ model_id: 'm1', provider_id: 'claude-max-acpx' }]
    const providers = [{ provider_id: 'claude-max-acpx', kind: 'acpx_harness', base_url: 'acpx://claude-acpx' }]
    expect(agentSlug({ primary_model: 'm1' }, models, providers)).toBe('claude')
    expect(agentSlug({ primary_model: null }, models, providers)).toBeNull()
    expect(agentSlug({ primary_model: 'gone' }, models, providers)).toBeNull()
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(path.join(d, n)).isDirectory() ? walk(path.join(d, n)) : [path.join(d, n)]))
    for (const f of walk('src').filter((x) => /\.tsx?$/.test(x))) {
      const src = readFileSync(f, 'utf8')
      expect(src, f).not.toMatch(/\bmonogram\(/)
      expect(src, f).not.toMatch(/wb-pmono k-|kc-\$\{/)
    }
  })
  it('each coloured mark has its token in both themes, 3:1 or more against the surface and raised fills', () => {
    const tokens = readFileSync('src/styles/tokens.css', 'utf8')
    const blocks = [tokens.split('@media')[0], tokens.split('@media')[1].split(':root[data-theme="light"]')[0], tokens.split(':root[data-theme="light"]')[1]]
    const val = (b: string, n: string) => b.match(new RegExp(`--${n}:\\s*(#[0-9a-f]{6})`))?.[1]
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
    const accented = Object.entries(BRAND_MARKS).filter(([, m]) => m.accent).map(([s]) => s)
    expect(accented.length).toBeGreaterThan(20)
    for (const b of blocks) for (const s of accented) {
      const c = val(b, `brand-${s}`)
      expect(c, s).toBeDefined()
      for (const bg of ['surface', 'raised']) expect(ratio(c!, val(b, bg)!), `${s} on ${bg}`).toBeGreaterThanOrEqual(3)
    }
  })
})

// --- 2. the Lab Map is gone ---------------------------------------------------------------------------------------------

describe('no Lab Map (spec 0049)', () => {
  it('the menu, the home page and the palette name no Lab Map', () => {
    for (const f of ['src/components/Shell.tsx', 'src/components/CommandCenter.tsx', 'src/lib/palette.ts', 'src/styles/app.css']) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/lab-map|labMapOpen|<strong>Lab Map/)
    }
    const html = renderToStaticMarkup(createElement(CommandCenter, { sheets: 1, list: null, asked: null, stats: null, view: { state: 'off', notes: {}, agents: null, providers: null, models: null, usage: null }, now: Date.parse(T) }))
    expect(html).toContain('<h2>Workspaces</h2>')
    expect(html).not.toMatch(/Lab Map|\/areas\/|\/rooms\//)
  })
})

// --- 3. the Connect workspace ------------------------------------------------------------------------------------------

const P = (id: string, over: Partial<WbProvider> = {}): WbProvider => ({
  provider_id: id, display_name: id, kind: 'openai_compatible', base_url: 'https://api.example.com/v1', secret_ref: null, key_hint: null, enabled: true,
  status: 'connected', latency_ms: 90, last_checked_at: T, has_secret_ref: false, created_at: T, updated_at: T, ...over,
})
const M = (id: string, pid: string): WbModel => ({ model_id: id, provider_id: pid, display_name: id, context_window: null, capabilities: [], enabled: true, updated_at: T })
const C = (id: string, kind: WbConnector['kind'], over: Partial<WbConnector> = {}): WbConnector => ({
  id, name: id, kind, endpoint_url: `https://${id}.example.com`, access_mode: 'read_only', secret_ref: null, key_hint: null, enabled: true, notes: '',
  status: 'connected', last_latency_ms: 40, last_checked_at: T, has_secret_ref: false, version: 1, updated_at: T, secret_status: 'not_required', ...over,
})
const VIEW: WorkbenchView = {
  state: 'on', canWrite: true, agents: [], usage: null, notes: {}, marketplace: null,
  providers: [P('anthropic', { display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com' }), P('groq', { display_name: 'Groq', base_url: 'https://api.groq.com/openai/v1', lane: 'open_weight_fast' })],
  models: [M('claude-sonnet-5-5', 'anthropic')], connectors: [C('keycloak', 'keycloak'), C('bao', 'openbao')],
}
const connect = (initialTab: Parameters<typeof ConnectClient>[0]['initialTab'], extra: Record<string, unknown> = {}, view: WorkbenchView = VIEW) =>
  renderToStaticMarkup(createElement(ConnectClient, { view, initialTab, ...extra }))

describe('the Connect workspace (spec 0049)', () => {
  it('five sections, each its own route, and every old ?tab= link sent on to its section', async () => {
    expect(CONNECT_TABS.map((t) => [t.id, t.href, t.label])).toEqual([
      ['models', '/connect', 'AI Models & Harnesses'], ['identity', '/connect/identity', 'Identity & Access'],
      ['connectors', '/connect/systems', 'Systems & Infrastructure'], ['marketplace', '/connect/extensions', 'Marketplaces, Plugins & Skills'],
      ['policies', '/connect/guardrails', 'Guardrails & Vault'],
    ])
    for (const [asked, where] of [['connectors', '/connect/systems'], ['marketplace', '/connect/extensions'], ['skills', '/connect/extensions'], ['policies', '/connect/guardrails'], ['identity', '/connect/identity'], ['systems', '/connect/systems'], ['guardrails', '/connect/guardrails']]) {
      expect(connectHref(connectTab(asked))).toBe(where)
      await expect(ConnectPage({ searchParams: Promise.resolve({ tab: asked }) }), asked).rejects.toMatchObject({ digest: expect.stringContaining(`;${where};307;`) })
    }
    for (const stay of ['models', 'nope', 'ai']) expect(renderToStaticMarkup(await ConnectPage({ searchParams: Promise.resolve({ tab: stay }) })), stay).toContain('<a aria-current="page" href="/connect">')
    for (const [Page, href] of [[SystemsPage, '/connect/systems'], [ExtensionsPage, '/connect/extensions'], [GuardrailsPage, '/connect/guardrails'], [IdentityPage, '/connect/identity']] as const) {
      expect(renderToStaticMarkup(await (Page as () => Promise<ReactElement>)()), href).toContain(`<a aria-current="page" href="${href}">`)
    }
  })
  it('AI Models & Harnesses is one grid with lane pills, every card a brand mark, and no Fast Open-Weight section', () => {
    const html = connect('models')
    expect(html).not.toMatch(/Fast Open-Weight|ow-panel|Zero API Key/)
    expect(html).toContain('<h2 id="cx-pv-title">Providers &amp; Harnesses <span class="wb-count">2 saved</span></h2>')
    expect([...html.matchAll(/data-lane-filter="(\w+)">([^<]+)<span class="wb-n">(\d+)<\/span>/g)].map((m) => [m[1], m[2], Number(m[3])])).toEqual([
      ['all', 'All', PROVIDER_CATALOG.length], ['subscription', 'Subscriptions', 2], ['open_weight_fast', 'Open-Weight', 7], ['api', 'API', 4], ['local', 'Local', 3],
    ])
    expect(LANE_FILTERS.map((f) => f.label)).toEqual(['All', 'Subscriptions', 'Open-Weight', 'API', 'Local'])
    // One card a provider: groq is saved, so its preset is not offered again; each card has a mark, not letters.
    expect(html.match(/data-preset="groq"/g)).toBeNull()
    const cards = [...html.matchAll(/<article class="wb-pv[^"]*"[^>]*>.*?<\/article>/g)].map((m) => m[0])
    expect(cards).toHaveLength(PROVIDER_CATALOG.length)
    for (const c of cards) expect(c).toMatch(/<span class="wb-pmono brand-tile" aria-hidden="true"><svg viewBox="0 0 24 24"[^>]*data-brand="[a-z-]+"/)
    expect(html).toContain('data-brand="anthropic"')
    expect(html).toContain('<td><span class="wb-pmono brand-tile xs" aria-hidden="true"><svg')
  })
  it('the lane filter and the one local Ollama: saved and unsaved alike, each provider once', () => {
    expect(PROVIDER_SLOTS.map((s) => s.provider_id)).not.toContain('ollama')
    expect(PROVIDER_CATALOG.filter((e) => e.kind === 'ollama').map((e) => e.provider_id)).toEqual(['local-ollama'])
    expect(new Set(PROVIDER_CATALOG.map((e) => e.provider_id)).size).toBe(PROVIDER_CATALOG.length)
    // A saved Ollama on loopback (spec 0036's old `ollama` slot) takes the preset's place; a remote one does not.
    expect(unsavedCatalog([P('ollama', { kind: 'ollama', base_url: 'http://localhost:11434' })]).some((e) => e.provider_id === 'local-ollama')).toBe(false)
    expect(unsavedCatalog([P('ollama', { kind: 'ollama', base_url: 'https://ollama.example.com' })]).some((e) => e.provider_id === 'local-ollama')).toBe(true)
    expect(matchesLane(savedLane(P('h', { kind: 'acpx_harness', base_url: 'acpx://codex-acpx' })), 'subscription')).toBe(true)
    expect(matchesLane(savedLane(P('v', { base_url: 'http://127.0.0.1:8000/v1', lane: 'open_weight_fast' })), 'local')).toBe(true)
    expect(matchesLane(savedLane(P('v', { base_url: 'http://127.0.0.1:8000/v1', lane: 'open_weight_fast' })), 'api')).toBe(false)
  })
  it('Systems & Infrastructure: hub-mcp\'s 37 tools and a marked card for OpenBao, Kubernetes, Proxmox, OPNsense, GitHub, Obsidian, Grafana, Paperclip and Tailscale', () => {
    const html = connect('connectors', {}, { ...VIEW, connectors: [] })
    expect(html).toContain('37 tools')  // spec 0080: was 35 (29 before spec 0078)
    expect(html).toContain('data-brand="hub-mcp"')
    for (const [name, slug] of [['OpenBao', 'openbao'], ['Kubernetes (c1)', 'kubernetes'], ['Proxmox VE', 'proxmox'], ['OPNsense', 'opnsense'], ['GitHub', 'github'], ['Obsidian', 'obsidian'], ['Grafana', 'grafana'], ['Paperclip', 'paperclip'], ['Tailscale', 'tailscale']]) {
      expect(html, name).toMatch(new RegExp(`data-brand="${slug}"[^]*?<b>${name.replace(/[()]/g, '\\$&')}</b>`))
    }
    expect(CONNECTOR_KINDS).toEqual(CONNECTOR_KIND_CHOICES)
    for (const k of ['openbao', 'kubernetes', 'paperclip', 'tailscale']) expect(CONNECTOR_KINDS).toContain(k)
    const saved = connect('connectors')
    expect(saved).toMatch(/data-brand="openbao"[^]*?<b>bao<\/b><small>OpenBao · bao<\/small>/)
  })
  it('Guardrails & Vault: the gate and budgets, and the vault\'s backend with its references, never a value', () => {
    const vault = { state: 'on' as const, status: { backend: 'k8s-secret' as const, writable: true, refs: ['vault:providers/groq'] }, note: null }
    const html = connect('policies', { vault })
    expect(html).toContain('Secret Vault <span class="wb-tag ok">write-only</span>')
    expect(html).toMatch(/data-backend="k8s-secret"><b>Kubernetes Secret<\/b>.*?in use · writable/)
    expect(html).toMatch(/data-backend="openbao"><b>OpenBao<\/b>.*?not used/)
    expect(html).toContain('<code>vault:providers/groq</code>')
    expect(html).toContain('Deny-all by default')
    expect(connect('policies', { vault: { state: 'viewer', status: null, note: null } })).toContain('The vault&#x27;s status is shown to admins (lab-admins) only.')
  })
})

describe('Identity & Access (spec 0049)', () => {
  const oidc = (issuer: string) => ({ mode: 'oidc' as const, issuer, internal: issuer, clientId: 'central-hub-app', secret: 'never-shown-secret', origins: [SITE], groups: ['lab-admins', 'lab-viewers'] })
  const you = { signedIn: true, name: 'Owner', groups: ['lab-admins'] }
  it('reads the issuer\'s provider, realm and discovery from the sign-in settings, never the client secret', () => {
    const v = identityView(oidc('https://sso.example.com/realms/lab'), you, ['lab-admins'], true)
    expect(v).toMatchObject({ mode: 'oidc', provider: 'keycloak', realm: 'lab', clientId: 'central-hub-app', discoveryUrl: 'https://sso.example.com/realms/lab/.well-known/openid-configuration', accountUrl: 'https://sso.example.com/realms/lab/account' })
    expect(JSON.stringify(v)).not.toContain('never-shown-secret')
    expect(issuerProvider('https://auth.example.com/application/o/hub/')).toBe('authentik')
    expect(issuerProvider('https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000/v2.0')).toBe('entra')
    expect(issuerProvider('https://idp.example.com')).toBe('oidc')
    expect(realmOf('https://idp.example.com')).toBeNull()
    expect(identityView({ mode: 'off' }, { signedIn: false, name: null, groups: [] }, ['lab-admins'], false).mode).toBe('off')
    expect(identityView({ mode: 'broken', reason: 'sign-in is on but not configured: issuer' }, you, [], false).reason).toContain('issuer')
  })
  it('shows Keycloak live with its realm and groups, the signed-in person, and Authentik, Entra, GitHub and generic OIDC with their marks', () => {
    const identity: IdentityView = identityView(oidc('https://sso.example.com/realms/lab'), you, ['lab-admins'], true)
    const html = renderToStaticMarkup(createElement(ConnectIdentity, { view: VIEW, identity }))
    expect(html).toContain('Sign-in provider: Keycloak')
    expect(html).toContain('OpenID Connect · on')
    expect(html).toContain('<dt>Realm</dt><dd><code>lab</code></dd>')
    expect(html).toContain('<code class="cx-grp">lab-viewers</code>')
    expect(html).toMatch(/Signed in as <b>Owner<\/b>.*<b>admin<\/b>/)
    expect(html).toMatch(/Keycloak as a system: <b>keycloak<\/b> · <span class="wb-tag ok">connected<\/span>/)
    const clientsHtml = renderToStaticMarkup(createElement(ConnectIdentity, { view: VIEW, identity, initialView: 'clients' }))
    for (const id of ['keycloak', 'authentik', 'entra', 'github', 'oidc']) expect(clientsHtml).toMatch(new RegExp(`data-idp="${id}"><div class="wb-pv-top"><span class="wb-pmono brand-tile" aria-hidden="true"><svg[^>]*data-brand="${id}"`))
    expect(clientsHtml).toMatch(/data-idp="keycloak">.*?in use/)
    expect(clientsHtml).toMatch(/data-idp="authentik">.*?not configured/)
    expect(clientsHtml).toContain('GitHub issues no ID token')
    const off = renderToStaticMarkup(createElement(ConnectIdentity, { view: VIEW }))
    expect(off).toContain('<strong>Sign-in is off.</strong>')
    expect(off).toContain('Sign-in off · local mode')
  })
})

// --- 4. the skill source registry ---------------------------------------------------------------------------------------

const SOURCE: SkillSource = {
  source_id: SRC, name: 'team-marketplace', kind: 'git_marketplace', repo_url: 'https://github.com/example/skills', ref: 'main', description: 'Team skills',
  skill_markdown: null, enabled: true, created_by: 'web:person', created_at: T, updated_at: T,
}
const CUSTOM: SkillSource = { ...SOURCE, source_id: 'src-fedcba9876543210', name: 'release-checklist', kind: 'custom_skill', repo_url: null, ref: null, skill_markdown: '---\nname: release-checklist\n---\n\n1. Tag it.\n' }

type Seen = { method: string; url: string; auth: string | undefined; actor: string | undefined; body: unknown }
let seen: Seen[] = []
let reply: (s: Seen) => { status: number; body: unknown } = () => ({ status: 200, body: {} })
let server: Server
let BASE = ''
const readAll = (req: IncomingMessage) => new Promise<string>((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)) })
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readAll(req)
    const s = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, actor: req.headers['x-central-hub-actor'] as string | undefined, body: raw ? JSON.parse(raw) : null }
    seen.push(s)
    const r = reply(s)
    res.writeHead(r.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(r.body))
  })
  BASE = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
})
afterAll(() => { server.closeAllConnections(); server.close() })
const ENV_KEYS = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'LOOP_ENGINE_API_URL', 'LOOP_ENGINE_API_TOKEN_FILE', 'LOOP_ENGINE_ADMIN_GROUPS']
function setEnv(on = true) {
  Object.assign(process.env, { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab', HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: SITE })
  if (on) Object.assign(process.env, { LOOP_ENGINE_API_URL: BASE, LOOP_ENGINE_API_TOKEN_FILE: path.join(dir, 'token') })
  else { delete process.env.LOOP_ENGINE_API_URL; delete process.env.LOOP_ENGINE_API_TOKEN_FILE }
}
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }); jar.value = undefined })
afterEach(() => { for (const k of ENV_KEYS) delete process.env[k] })

function req(method: string, url: string, body?: unknown, cookie: string | null = ADMIN, headers: Record<string, string | null> = {}): Request {
  const h: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }
  for (const [k, v] of Object.entries(headers)) { if (v === null) delete h[k]; else h[k] = v }
  if (cookie !== null) h.cookie = `hub_session=${cookie}`
  return new Request(`${SITE}${url}`, { method, headers: h, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) })
}
const json = async (r: Response) => ({ status: r.status, cache: r.headers.get('cache-control'), body: await r.json() as Record<string, unknown> })
const sid = (sourceId: string) => ({ params: Promise.resolve({ sourceId }) })
const why = (f: () => unknown) => { try { f(); return '' } catch (e) { return String((e as { detail?: string }).detail) } }

describe('/api/v1/workbench/skill-sources* (spec 0049)', () => {
  it('lists, adds, changes and deletes for an admin only, passing the actor and keeping the contract\'s fields', async () => {
    setEnv()
    reply = (s) => s.method === 'GET' ? { status: 200, body: { skill_sources: [{ ...SOURCE, extra: 'never' }, CUSTOM], count: 2 } }
      : s.method === 'POST' ? { status: 201, body: { skill_source: CUSTOM } }
        : s.method === 'DELETE' ? { status: 200, body: { deleted: true, source_id: SRC } }
          : { status: 200, body: { skill_source: { ...SOURCE, enabled: false } } }
    const viewer = await json(await listRoute(req('GET', '/api/v1/workbench/skill-sources', undefined, VIEWER)))
    expect(viewer.status).toBe(403)
    expect(viewer.body.error).toBe('only an admin may read or change the skill sources')
    expect(seen).toHaveLength(0)
    const list = await json(await listRoute(req('GET', '/api/v1/workbench/skill-sources')))
    expect(list.status).toBe(200)
    expect(list.cache).toContain('no-store')
    expect(list.body.result).toEqual({ skill_sources: [SOURCE, CUSTOM], count: 2 })
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/workbench/skill-sources', auth: `Bearer ${TOKEN}`, actor: undefined })
    const body = { name: 'release-checklist', kind: 'custom_skill', skill_markdown: CUSTOM.skill_markdown, description: 'Team skills' }
    const made = await json(await createRoute(req('POST', '/api/v1/workbench/skill-sources', body)))
    expect(made.status).toBe(201)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/workbench/skill-sources', actor: 'web:person', body: { ...body, repo_url: null, ref: null, enabled: true } })
    const off = await json(await patchRoute(req('PATCH', `/api/v1/workbench/skill-sources/${SRC}`, { enabled: false }), sid(SRC)))
    expect(seen.at(-1)).toMatchObject({ method: 'PATCH', url: `/workbench/skill-sources/${SRC}`, body: { enabled: false } })
    expect((off.body.result as { skill_source: SkillSource }).skill_source.enabled).toBe(false)
    const gone = await json(await deleteRoute(req('DELETE', `/api/v1/workbench/skill-sources/${SRC}`), sid(SRC)))
    expect(gone.body.result).toEqual({ deleted: true, source_id: SRC })
  })
  it('is off with no call while loop control is off, and a change is an admin\'s from this site', async () => {
    setEnv(false)
    const r = await json(await listRoute(req('GET', '/api/v1/workbench/skill-sources')))
    expect(r.status).toBe(503)
    expect(r.body.reason).toBe('loop_control_not_configured')
    setEnv()
    const good = { name: 'n', kind: 'plugin_repo', repo_url: 'https://github.com/example/plugin', ref: 'v1.2.0' }
    expect((await createRoute(req('POST', '/api/v1/workbench/skill-sources', good, VIEWER))).status).toBe(403)
    expect((await listRoute(req('GET', '/api/v1/workbench/skill-sources', undefined, null))).status).toBe(401)
    expect((await createRoute(req('POST', '/api/v1/workbench/skill-sources', good, ADMIN, { origin: 'https://evil.example' }))).status).toBe(403)
    expect((await deleteRoute(req('DELETE', `/api/v1/workbench/skill-sources/${SRC}`, undefined, ADMIN, { 'x-central-hub-action': null }), sid(SRC))).status).toBe(403)
    expect((await patchRoute(req('PATCH', '/api/v1/workbench/skill-sources/src-NOPE', { enabled: true }), sid('src-NOPE'))).status).toBe(400)
    expect(seen).toHaveLength(0)
  })
  it('refuses an unsafe URL, a key-shaped ref or text, the wrong shape for a kind, and a change of kind, before any call', () => {
    const git = { name: 'n', kind: 'git_marketplace', repo_url: 'https://github.com/example/skills' }
    expect(checkCreate(git)).toMatchObject({ kind: 'git_marketplace', ref: null, skill_markdown: null, enabled: true })
    for (const [body, words] of [
      [{ ...git, repo_url: 'http://github.com/example/skills' }, 'https'],
      [{ ...git, repo_url: 'https://localhost/x' }, 'public host'],
      [{ ...git, repo_url: 'https://gitea.svc.cluster.local/x' }, 'public host'],
      [{ ...git, repo_url: 'https://192.0.2.7/x' }, 'public host'],
      [{ ...git, repo_url: 'https://git.corp/x' }, 'public host'],
      [{ ...git, repo_url: 'https://github.com/a/../b' }, '..'],
      [{ ...git, repo_url: 'https://user:pw@github.com/x' }, 'no user'],
      [{ ...git, repo_url: 'https://github.com/x?token=1' }, 'no user'],
      [{ ...git, ref: RAW_KEY }, 'ref'],
      [{ ...git, ref: '../../etc' }, 'ref'],
      [{ ...git, skill_markdown: '# x' }, 'no skill_markdown'],
      [{ name: 'n', kind: 'git_marketplace' }, 'names repo_url'],
      [{ name: 'n', kind: 'custom_skill' }, 'names skill_markdown'],
      [{ name: 'n', kind: 'custom_skill', skill_markdown: `use ${RAW_KEY}` }, 'no key'],
      [{ name: 'n', kind: 'custom_skill', skill_markdown: `token: ghp_${'a'.repeat(36)}` }, 'no key'],
      [{ name: 'n', kind: 'custom_skill', skill_markdown: `${PEM}\nMIIE\n` }, 'no key'],
      [{ name: 'n', kind: 'custom_skill', skill_markdown: '# x', repo_url: 'https://github.com/x/y' }, 'no repo_url'],
      [{ name: 'n', kind: 'marketplace', repo_url: 'https://github.com/x/y' }, 'kind is one of'],
      [{ ...git, token: 'x' }, 'takes only'],
    ] as const) expect(why(() => checkCreate(body as never)), JSON.stringify(body).slice(0, 80)).toContain(words)
    // A 40-digit commit is a ref, not a key.
    expect(checkCreate({ ...git, ref: 'a'.repeat(40) }).ref).toBe('a'.repeat(40))
    expect(why(() => checkUpdate({ kind: 'custom_skill' }))).toContain('fixed')
    expect(why(() => checkUpdate({}))).toContain('at least one')
    expect(checkUpdate({ enabled: false, ref: null })).toEqual({ enabled: false, ref: null })
    expect(why(() => checkSourceId('src-XYZ'))).toContain('src-')
    expect(repoUrlProblem('https://github.com/example/skills')).toBeNull()
    expect(refProblem('release/1.2')).toBeNull()
  })
  it('keeps only the contract\'s fields of an answer, refuses one out of shape, and masks a key that slipped through', () => {
    expect(sourceOut({ ...SOURCE, extra: 1 })).toEqual(SOURCE)
    expect(sourceOut({ ...SOURCE, repo_url: 'http://insecure.example.com/x' })).toBeNull()
    expect(sourceOut({ ...SOURCE, skill_markdown: '# x' })).toBeNull()
    expect(sourceOut({ ...CUSTOM, skill_markdown: null })).toBeNull()
    expect(sourceOut({ ...CUSTOM, skill_markdown: `key ${RAW_KEY}` })?.skill_markdown).toBe('key [redacted]')
    expect(listOut({ skill_sources: [SOURCE, { bad: true }], count: 2 })).toBeNull()
  })
  it('the first read: off and signed out call nothing, a viewer is told it is an admin\'s, an admin gets the list', async () => {
    expect(await loadSkillSources(() => { throw new Error('read the cookie') }, true)).toEqual({ state: 'off', list: null, note: null, canWrite: false })
    setEnv()
    expect((await loadSkillSources(() => undefined, true)).state).toBe('signed_out')
    expect((await loadSkillSources(() => VIEWER, false)).state).toBe('admin_only')
    expect(seen).toHaveLength(0)
    reply = () => ({ status: 200, body: { skill_sources: [SOURCE], count: 1 } })
    expect(await loadSkillSources(() => ADMIN, true)).toEqual({ state: 'on', list: { skill_sources: [SOURCE], count: 1 }, note: null, canWrite: true })
  })
  it('/connect/extensions: the bundled source, the added ones, Add Marketplace / Plugin Repo and Author Custom Skill', async () => {
    const on: SkillSourcesView = { state: 'on', list: { skill_sources: [SOURCE, CUSTOM], count: 2 }, note: null, canWrite: true }
    const html = renderToStaticMarkup(createElement(SkillSourcesPanel, { view: on }))
    expect(html).toContain('<b>jonhill90/skills</b>')
    expect(html).toContain('<span class="wb-tag ok">built in</span>')
    expect(html).toMatch(/data-kind="git_marketplace">.*?<b>team-marketplace<\/b><small>Marketplace \(git\) · github.com\/example\/skills · Team skills<\/small>/)
    expect(html).toMatch(/data-kind="custom_skill">.*?<b>release-checklist<\/b>/)
    expect(html).toMatch(/<button type="button" class="btn sm" title="A git repository[^"]*">.*?Add Marketplace \/ Plugin Repo<\/button>/)
    expect(html).toMatch(/<button type="button" class="btn primary sm" title="Write a SKILL.md here">.*?Author Custom Skill<\/button>/)
    const viewer = renderToStaticMarkup(createElement(SkillSourcesPanel, { view: { state: 'admin_only', list: null, note: null, canWrite: false } }))
    expect(viewer).toContain('The added sources are shown to admins (lab-admins) only')
    expect(viewer).toMatch(/disabled="" title="Adding a source needs loop control on and an admin/)
    expect(draftProblem({ mode: 'create', source_id: '', kind: 'custom_skill', name: 'x', repo_url: '', ref: '', description: '', skill_markdown: `${PEM}` })).toContain('key')
    expect(draftProblem({ mode: 'create', source_id: '', kind: 'plugin_repo', name: 'x', repo_url: 'https://github.com/a/b', ref: 'main', description: '', skill_markdown: '' })).toBeNull()
    jar.value = ADMIN
    setEnv()
    reply = (s) => s.url === '/workbench/skill-sources' ? { status: 200, body: { skill_sources: [SOURCE], count: 1 } } : { status: 503, body: { error: 'off' } }
    const page = renderToStaticMarkup(await ExtensionsPage({}))
    expect(page).toContain('<b>team-marketplace</b>')
    expect(page).toContain('Bundled marketplace')
  })
})

// --- 5. /work: epics, sub-tasks and auto-refresh -----------------------------------------------------------------------

const task = (id: string, over: Partial<WorkTask> = {}): WorkTask => ({
  id, title: id, description: '', status: 'ready', priority: 'p1', assignee_agent_id: null, created_by: 'owner', claimed_by: null, claimed_at: null,
  parent_task_id: null, run_id: null, repo: '', spec_ref: '', labels: [], acceptance: [], version: 1, created_at: T, updated_at: T,
  depends_on: [], blocked_by: [], dag_ready: true, ...over,
} as WorkTask)
const TASKS = [task('epic', { title: 'Ship spec 0049' }), task('ui', { parent_task_id: 'epic' }), task('api', { parent_task_id: 'epic' }), task('leaf', { parent_task_id: 'ui' }), task('old', { status: 'done' }), task('loose')]

describe('/work epics and sub-tasks (spec 0049)', () => {
  it('a parent is an open task that is not itself or below it, epics first', () => {
    expect([...descendants(TASKS, 'epic')].sort()).toEqual(['api', 'leaf', 'ui'])
    expect(parentChoices(TASKS, 'ui').map((t) => t.id)).toEqual(['epic', 'api', 'loose'])
    expect(parentChoices(TASKS, null).map((t) => t.id)).toEqual(['epic', 'ui', 'api', 'leaf', 'loose'])
    // A hand-made loop on the board (a -> b -> a) is walked once.
    expect([...descendants([task('a', { parent_task_id: 'b' }), task('b', { parent_task_id: 'a' })], 'a')]).toEqual(['b'])
    expect(AUTO_REFRESH_MS).toBe(5000)
  })
  it('the New Task drawer sets Parent Task / Epic and Depends On; Add sub-task opens it under the epic', () => {
    const blank = renderToStaticMarkup(createElement(NewTask, { agents: [], tasks: TASKS, onClose: () => undefined, act: async () => true }))
    expect(blank).toContain('<h2 id="wk-new-title">New Task</h2>')
    expect(blank).toMatch(/<span>Parent Task \/ Epic<\/span><select aria-describedby="wk-parent-hint"><option value="" selected="">None: a top-level task or epic<\/option><option value="epic">◆ Epic · Ship spec 0049 \(epic\)<\/option>/)
    expect(blank).toContain('role="group" aria-label="Depends On"')
    expect(blank).toMatch(/<option value=""( selected="")?>Add a task it depends on…<\/option>/)
    const sub = renderToStaticMarkup(createElement(NewTask, { agents: [], tasks: TASKS, parent: 'epic', onClose: () => undefined, act: async () => true }))
    expect(sub).toContain('<h2 id="wk-new-title">New Sub-task</h2>')
    expect(sub).toContain('Under Ship spec 0049; it goes on the shared board')
    expect(sub).toContain('<option value="epic" selected="">◆ Epic · Ship spec 0049 (epic)</option>')
  })
  it('the board offers Auto-refresh (5s) on the live board, and the inspector its parent picker, Add sub-task and Run Task DAG', () => {
    const board = (over: Partial<WorkBoardView> = {}): WorkBoardView => ({ state: 'on', canWrite: true, actor: 'web:person', board: { tasks: TASKS, total: TASKS.length, counts_by_status: { backlog: 0, ready: 5, in_progress: 0, review: 0, blocked: 0, done: 1, cancelled: 0 } } as never, agents: [], notes: {}, ...over } as WorkBoardView)
    const live = renderToStaticMarkup(createElement(WorkBoardClient, { view: board(), dagRun: { liveEnabled: false }, initialTask: 'epic' }))
    expect(live).toMatch(/<button type="button" class="wb-chip wk-auto" aria-pressed="false" title="Read the board again every 5 seconds[^"]*">.*?Auto-refresh \(5s\)<\/button>/)
    expect(live).toContain('<span>Parent Task / Epic</span>')
    expect(live).toMatch(/Epic: 2 sub-tasks<\/span><button type="button" class="btn sm" title="A new task with this one as its parent">.*?Add sub-task<\/button>/)
    expect(live).toContain('Run Task DAG')
    const off = renderToStaticMarkup(createElement(WorkBoardClient, { view: board({ state: 'off', canWrite: false, board: null, actor: null }) }))
    expect(off).toMatch(/class="wb-chip wk-auto" aria-pressed="false" disabled=""/)
  })
})

// --- 6. honest words -----------------------------------------------------------------------------------------------------

describe('Loop Definitions, and the operational loops said to be the hub\'s own (spec 0049)', () => {
  const DIR = 'tests/fixtures/loop-graphs'
  const names = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()
  it('/loops heads its catalog Loop Definitions (19), set apart from the Knowledge and Coordination Graphs', () => {
    const load = (n: string) => graphTopology(JSON.parse(readFileSync(path.join(DIR, n), 'utf8'))) as GraphTopology
    const entries: GraphEntry[] = names.map((n) => ({ name: n, valid: true, id: load(n).id, node_count: load(n).nodes.length }))
    const html = renderToStaticMarkup(createElement(GraphCatalog, { graphs: entries }))
    expect(html).toContain(' Loop Definitions (19)</h2>')
    expect(html).toContain('<a href="/facts">Knowledge Graph</a>')
    expect(html).toContain('<a href="/agents?view=graph">Coordination Graph</a>')
  })
  it('no operational loop\'s description or badge claims to come from arXiv:2608.21156v2', () => {
    for (const n of Object.keys(OPERATIONAL_GRAPHS)) {
      const g = JSON.parse(readFileSync(path.join(DIR, n), 'utf8'))
      expect(g.description, n).not.toMatch(/arXiv|Layer 7|of the paper/)
      expect(g.description, n).toMatch(/Central Hub's own/)
    }
    expect(Object.values(OPERATIONAL_GRAPHS).join(' ')).not.toMatch(/arXiv|parallel/)
  })
})
