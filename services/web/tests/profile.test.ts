import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { DEFAULT_PREFS, IMAGE_MAX, PRESET_IDS, initials, loadPrefs, parsePrefs, savePrefs, validImage } from '@/lib/profile-prefs'
import { Avatar, Bell_ } from '@/components/TopBarTools'
import { AvatarFace } from '@/components/AvatarFace'
import { ProfileClient } from '@/components/ProfileClient'
import { buildNav } from '@/lib/nav'
import { flattenNav } from '@/lib/palette'
import { loadCatalog } from '@/lib/catalog'
import { DSN, mockLoop } from './runs-fixture'

// Spec 0029: the account menu, the bell, /profile and the browser-only preferences.
const jar = vi.hoisted(() => ({ value: undefined as string | undefined, reads: 0 }))
vi.mock('next/headers', () => ({
  cookies: async () => { jar.reads++; return { get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) } },
}))
const { readPendingAsks, readViewer, viewerFrom, SIGNED_OFF } = await import('@/lib/viewer')
const { default: Profile } = await import('@/app/profile/page')

const SECRET = 'oidc-profile-secret'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-profile-'))
writeFileSync(path.join(dir, 'client-secret'), SECRET)
const ISSUER = 'https://sso.example.com/realms/lab'
const OIDC = { HUB_AUTH: 'oidc', HUB_OIDC_ISSUER: ISSUER, HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'), HUB_PUBLIC_URLS: 'https://hub.example.com' }
const exp = Math.floor(Date.parse('2026-12-04T18:00:00Z') / 1000)
const cookie = (extra: object = {}) => seal({ sub: 'sub-1234', name: 'jon', username: 'jon', groups: ['/lab-admins', 'lab-viewers'], exp, ...extra }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const NOW = Date.parse('2026-12-04T10:00:00Z')
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg=='
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const html = (el: (props: any) => unknown, props: object) => renderToStaticMarkup(createElement(el as never, props as never))

class MemStore { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null } setItem(k: string, v: string) { this.m.set(k, v) } }

describe('viewerFrom (spec 0029)', () => {
  it('is local mode with sign-in off, and never reads a cookie for it', async () => {
    expect(viewerFrom(cookie(), {}, NOW)).toEqual(SIGNED_OFF)
    jar.reads = 0
    expect(await readViewer()).toEqual(SIGNED_OFF)
    expect(jar.reads).toBe(0)
  })
  it('gives a signed-in person their name, subject, groups (no leading slash), expiry and the account page, and nothing else', () => {
    const v = viewerFrom(cookie(), OIDC, NOW)
    expect(v).toEqual({ authMode: 'oidc', signedIn: true, name: 'jon', sub: 'sub-1234', groups: ['lab-admins', 'lab-viewers'], exp, accountUrl: `${ISSUER}/account` })
    expect(JSON.stringify(v)).not.toContain(SECRET)
    expect(JSON.stringify(v)).not.toContain(cookie().split('.')[1])
  })
  it('is signed out, with the account page, for no cookie, a bad one or an expired one; broken sign-in offers no link', () => {
    for (const c of [undefined, 'junk', cookie({ exp: Math.floor(NOW / 1000) - 1 }), seal({ sub: 'x', exp }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: 'other' }, 'session'))]) {
      expect(viewerFrom(c, OIDC, NOW)).toEqual({ ...SIGNED_OFF, authMode: 'oidc', accountUrl: `${ISSUER}/account` })
    }
    expect(viewerFrom(cookie(), { HUB_AUTH: 'oidc' }, NOW)).toEqual({ ...SIGNED_OFF, authMode: 'oidc' })
    expect(viewerFrom(cookie({ name: '' }), OIDC, NOW).name).toBe('sub-1234')
  })
})

describe('readPendingAsks (spec 0029)', () => {
  beforeEach(() => { process.env.HUB_ALLOW_OPEN_DATA = 'yes'; process.env.HUB_FACTS_DSN = DSN; mockLoop() })
  afterEach(() => { delete process.env.HUB_ALLOW_OPEN_DATA; delete process.env.HUB_FACTS_DSN; vi.restoreAllMocks() })
  it('lists the runs paused on a question, or is not known when the runs cannot be read', async () => {
    expect(await readPendingAsks()).toEqual({ known: true, truncated: false, items: [{ run_id: 'r-paused', graph_id: 'build-loop', created_at: '2026-12-02T07:00:00.000000Z', updated_at: '2026-12-02T08:00:00.000000Z' }] })
    vi.restoreAllMocks()
    mockLoop(Object.assign(new Error('at dbhost-q7'), { code: 'ECONNREFUSED' }))
    const broken = await readPendingAsks()
    expect(broken).toEqual({ known: false, items: [], truncated: false, detail: 'the runs cannot be read' })
    delete process.env.HUB_FACTS_DSN
    expect(await readPendingAsks()).toMatchObject({ known: false, items: [], detail: 'HUB_FACTS_DSN is not set' })
  })
})

describe('the profile preferences (spec 0029)', () => {
  it('reads back only allowed values, each falling back to its default', () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS)
    expect(parsePrefs('not json')).toEqual(DEFAULT_PREFS)
    expect(parsePrefs('[]')).toEqual(DEFAULT_PREFS)
    expect(parsePrefs({ avatar: { kind: 'preset', id: 'orbit' }, motion: 'reduced', defaultRunsView: 'graph', defaultFactsView: 'cells' }))
      .toEqual({ avatar: { kind: 'preset', id: 'orbit' }, motion: 'reduced', defaultRunsView: 'graph', defaultFactsView: 'cells' })
    expect(parsePrefs({ avatar: { kind: 'preset', id: 'evil' }, motion: 'fast', defaultRunsView: 'pie', defaultFactsView: 1 })).toEqual(DEFAULT_PREFS)
    expect(PRESET_IDS).toHaveLength(8)
  })
  it('takes a PNG, JPEG or WebP data URL of at most 64 KB, and never SVG, a link or script', () => {
    expect(validImage(PNG)).toBe(true)
    expect(validImage('data:image/jpeg;base64,/9j/4AAQ')).toBe(true)
    expect(validImage('data:image/webp;base64,UklGRg==')).toBe(true)
    for (const bad of [
      'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pg==', 'data:image/svg+xml,<svg onload=alert(1)>', 'https://evil.example/a.png', 'javascript:alert(1)',
      'data:image/png;base64,AAA"onerror="x', 'data:text/html;base64,PGI+', `data:image/png;base64,${'A'.repeat(IMAGE_MAX)}`, 42,
    ]) expect(validImage(bad), String(bad).slice(0, 40)).toBe(false)
    expect(parsePrefs({ avatar: { kind: 'image', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' } }).avatar).toEqual({ kind: 'initials' })
    expect(parsePrefs({ avatar: { kind: 'image', dataUrl: PNG } }).avatar).toEqual({ kind: 'image', dataUrl: PNG })
  })
  it('saves and loads through the store, checked on the way in', () => {
    const store = new MemStore()
    expect(savePrefs({ ...DEFAULT_PREFS, defaultRunsView: 'grid', motion: 'bogus' as never }, store)).toBe(true)
    expect(JSON.parse(store.getItem('hub_profile_prefs_v1')!)).toEqual({ ...DEFAULT_PREFS, defaultRunsView: 'grid' })
    expect(loadPrefs(store).defaultRunsView).toBe('grid')
    expect(savePrefs(DEFAULT_PREFS, { getItem: () => null, setItem: () => { throw new Error('quota') } })).toBe(false)
    expect(loadPrefs({ getItem: () => { throw new Error('blocked') }, setItem: () => {} })).toEqual(DEFAULT_PREFS)
  })
  it('makes initials from a name', () => {
    expect(initials('jon')).toBe('JO')
    expect(initials('Ada Hill')).toBe('AH')
    expect(initials('jon.hill')).toBe('JH')
    expect(initials('<b>')).toBe('B')
    expect(initials(null)).toBe('')
  })
})

describe('the account menu and the bell (spec 0029)', () => {
  it('the avatar is a menu button that names who is signed in', () => {
    const signedIn = html(Avatar, { viewer: viewerFrom(cookie(), OIDC, NOW) })
    expect(signedIn).toContain('aria-label="Account: jon"')
    expect(signedIn).toContain('aria-haspopup="true"')
    expect(signedIn).toContain('<span class="initials">JO</span>')
    expect(html(Avatar, { viewer: SIGNED_OFF })).toContain('aria-label="Account: Local mode (sign-in off)"')
    expect(html(Avatar, { viewer: viewerFrom(undefined, OIDC, NOW) })).toContain('aria-label="Account: Not signed in"')
  })
  it('the avatar face is an image, a preset, the initials or the person mark', () => {
    expect(html(AvatarFace, { choice: { kind: 'image', dataUrl: PNG }, name: 'jon', signedIn: true })).toContain(`<img src="${PNG}" alt=""`)
    expect(html(AvatarFace, { choice: { kind: 'preset', id: 'summit' }, name: null, signedIn: false })).toContain('<svg viewBox="0 0 32 32"')
    expect(html(AvatarFace, { choice: { kind: 'initials' }, name: 'jon', signedIn: false })).toContain('lucide-user')
  })
  it('the bell counts the asks only when they are known, and links none it does not have', () => {
    const items = [{ run_id: 'r-paused', graph_id: 'build-loop', created_at: '2026-12-02T07:00:00Z', updated_at: '2026-12-02T08:00:00Z' }]
    const two = html(Bell_, { asks: { known: true, items: [...items, { ...items[0], run_id: 'r-2' }], truncated: true } })
    expect(two).toContain('<span class="bell-badge" aria-hidden="true">2+</span>')
    expect(two).toContain('aria-label="Notifications: 2+ runs wait for you"')
    expect(html(Bell_, { asks: { known: true, items: [], truncated: false } })).not.toContain('bell-badge')
    expect(html(Bell_, { asks: { known: false, items, truncated: false } })).not.toContain('bell-badge')
    expect(html(Bell_, {})).toContain('aria-label="Notifications"')
  })
})

describe('/profile (spec 0029)', () => {
  const ENV = ['HUB_AUTH', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS']
  afterEach(() => { for (const k of ENV) delete process.env[k]; jar.value = undefined; vi.useRealTimers() })
  const page = async () => renderToStaticMarkup(await Profile())

  it('in local mode: the two calm cards (Identity with a Profile Photo row, Display), no Avatar Studio, 11 theme presets, density choices, no account link and no sign-out', async () => {
    const p = await page()
    for (const h of ['Identity &amp; session', 'Profile Photo', 'Display &amp; cockpit defaults']) expect(p).toContain(h)
    for (const gone of ['Avatar studio', 'Avatar Studio', 'Built-in avatars']) expect(p).not.toContain(gone)
    expect(p).toContain('data-testid="profile-photo-row"')
    expect(p).toContain('Local dev (sign-in off)')
    expect(p).toContain('Sign-in is off on this app, so there is no account page to open.')
    expect(p).toContain('Manage SSO &amp; groups → /connect/identity')
    expect(p).toContain('href="/connect/identity"')
    expect(p).not.toContain('/auth/logout')
    expect(p).not.toContain('/account')
    expect(p.match(/class="preset( on)?"/g)).toBeNull()
    for (const preset of ['Hill90 Dark', 'Hill90 Light', 'Catppuccin Mocha', 'Catppuccin Latte', 'Gruvbox Dark', 'Tokyo Night', 'Nord', 'Dracula', 'Rosé Pine', 'GitHub Dark', 'GitHub Light']) expect(p).toContain(preset)
    for (const label of ['Comfortable', 'Compact', 'Upload photo', 'Reset', 'Follow system', 'Reduce motion', 'Terminal tree', 'Night-shift grid', 'Runs table', 'Cells']) expect(p).toContain(label)
    expect(p).toContain('accept="image/png,image/jpeg,image/webp"')
  })
  it('signed in: name, groups, session end, deep-link to /connect/identity (without raw subject claim dump), the account page in a new tab and sign out as a plain link', async () => {
    // The page reads the clock to check the session's expiry; freeze it before the fixed exp so the test never ages.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    Object.assign(process.env, OIDC)
    jar.value = cookie()
    const p = await page()
    expect(p).toContain('<strong class="who">jon</strong>')
    expect(p).not.toContain('<code>sub-1234</code>')
    expect(p).toContain('<span class="pill group">lab-admins</span>')
    expect(p).toContain('2026-12-04 18:00:00 UTC')
    expect(p).toContain('OIDC (Keycloak)')
    expect(p).toContain(`href="${ISSUER}/account" target="_blank" rel="noopener noreferrer"`)
    expect(p).toContain('Central Hub never sees or stores a password.')
    expect(p).toContain('<a class="btn" href="/auth/logout">')
    expect(p).not.toContain(SECRET)
    jar.value = undefined
    const out = await page()
    expect(out).toContain('<a class="btn primary" href="/auth/login">')
    expect(out).not.toContain('/auth/logout')
  })
  it('opens directly on plain-English rules and live compare, with no strawman quiz or fake offline examples', async () => {
    const p = await page()
    expect(p).toContain('Rules &amp; Sync')
    expect(p).toContain('Live Compare')
    expect(p).toContain('Run Live Compare (Real Model)')
    expect(p).not.toContain('0 of 8 answered')
    expect(p).not.toContain('Offline static example')
    expect(p).not.toContain('cq-fake')
    expect(p).not.toContain('data-testid="compare-result"')
  })
  it('the client renders the same for a viewer passed in, and is in the menu and the palette', () => {
    expect(html(ProfileClient, { viewer: SIGNED_OFF })).toContain('Local mode')
    const nav = buildNav(loadCatalog('catalog'))
    expect(nav.top.map((l) => l.href)).toContain('/profile')
    expect(flattenNav(nav)).toContainEqual({ label: 'Preferences', href: '/profile' })
  })
})
