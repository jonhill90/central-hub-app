'use client'
// The top bar's bell, theme toggle and account menu (specs 0009 and 0029). The layout reads who is signed in and which
// runs wait on a question on the server and passes them here; nothing here reads a cookie or data.
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Bell, ExternalLink, KeyRound, LogIn, LogOut, Moon, Sun, UserRound } from 'lucide-react'
import type { PendingAsks, Viewer } from '@/lib/viewer'
import { isLightThemePreset, type HubThemePreset } from '@/lib/hub-workspace-doc'
import { DEFAULT_PREFS, PREFS_EVENT, PREFS_KEY, THEME_EVENT, applyMotion, loadPrefs, setTheme, type Prefs } from '@/lib/profile-prefs'
import { AvatarFace } from './AvatarFace'
import { when } from './RunParts'
import { useHubWorkspace } from './studio/HubWorkspaceProvider'

type Theme = 'dark' | 'light'

/** The workspace theme presets, in cycle order, each with its swatch token (tokens.css).
 *  Hill90 Dark is the default, paired with Hill90 Light and popular FOSS/community Neovim & VS Code themes. */
export const HUB_THEME_PRESETS: readonly { id: HubThemePreset; label: string; swatch: string; mode: Theme }[] = [
  { id: 'hill90', label: 'Hill90 Dark', swatch: 'var(--swatch-hill90)', mode: 'dark' },
  { id: 'hill90-light', label: 'Hill90 Light', swatch: 'var(--swatch-hill90-light)', mode: 'light' },
  { id: 'catppuccin-mocha', label: 'Catppuccin Mocha', swatch: 'var(--swatch-catppuccin-mocha)', mode: 'dark' },
  { id: 'catppuccin-latte', label: 'Catppuccin Latte', swatch: 'var(--swatch-catppuccin-latte)', mode: 'light' },
  { id: 'gruvbox', label: 'Gruvbox Dark', swatch: 'var(--swatch-gruvbox)', mode: 'dark' },
  { id: 'tokyo-night', label: 'Tokyo Night', swatch: 'var(--swatch-tokyo-night)', mode: 'dark' },
  { id: 'nord', label: 'Nord', swatch: 'var(--swatch-nord)', mode: 'dark' },
  { id: 'dracula', label: 'Dracula', swatch: 'var(--swatch-dracula)', mode: 'dark' },
  { id: 'rose-pine', label: 'Rosé Pine', swatch: 'var(--swatch-rose-pine)', mode: 'dark' },
  { id: 'github-dark', label: 'GitHub Dark', swatch: 'var(--swatch-github-dark)', mode: 'dark' },
  { id: 'github-light', label: 'GitHub Light', swatch: 'var(--swatch-github-light)', mode: 'light' },
]

/** The theme the browser is showing: the saved choice, else the system setting. */
function current(): Theme {
  const set = document.documentElement.dataset.theme
  if (set === 'light' || set === 'dark') return set
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>('dark')
  useEffect(() => {
    let saved: string | null = null
    try { saved = localStorage.getItem('theme') } catch { /* private window */ }
    if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved
    setTheme(current())
    // /profile sets the theme too; follow it.
    const follow = () => setTheme(current())
    document.addEventListener(THEME_EVENT, follow)
    return () => document.removeEventListener(THEME_EVENT, follow)
  }, [])
  const flip = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    try { localStorage.setItem('theme', next) } catch { /* private window */ }
    setTheme(next)
    document.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: next }))
  }
  return (
    <button type="button" className="tool" onClick={flip} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
      {theme === 'dark' ? <Sun size={20} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}
    </button>
  )
}

/** This browser's profile choices, kept in step with /profile and other tabs; the defaults until the page has loaded. */
export function usePrefs(): Prefs {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS)
  useEffect(() => {
    const read = () => { const p = loadPrefs(); setPrefs(p); applyMotion(p.motion) }
    read()
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === PREFS_KEY) read() }
    document.addEventListener(PREFS_EVENT, read)
    window.addEventListener('storage', onStorage)
    return () => { document.removeEventListener(PREFS_EVENT, read); window.removeEventListener('storage', onStorage) }
  }, [])
  return prefs
}

/** A button with a popover under it that closes on a click outside or Escape, which gives focus back to the button. */
function Popover({ label, button, className, children }: { label: string; button: ReactNode; className?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus() } }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key) }
  }, [open])
  return (
    <div className="pop-wrap" ref={box}>
      <button ref={btn} type="button" className={className ?? 'tool'} aria-label={label} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}>
        {button}
      </button>
      {open && <div className="pop" role="region" aria-label={label}>{children(close)}</div>}
    </div>
  )
}

const NO_ASKS: PendingAsks = { known: false, items: [], truncated: false }

/** The bell: the runs paused on a question, from the runs database. Nothing is invented: with the database not
 *  connected it says so, and with no ask it says nothing is waiting. */
export function Bell_({ asks = NO_ASKS }: { asks?: PendingAsks }) {
  const n = asks.known ? asks.items.length : 0
  const count = `${n}${asks.truncated ? '+' : ''}`
  return (
    <Popover label={n ? `Notifications: ${count} ${n === 1 ? 'run waits' : 'runs wait'} for you` : 'Notifications'} button={<>
      <Bell size={20} aria-hidden="true" />
      {n > 0 && <span className="bell-badge" aria-hidden="true">{count}</span>}
    </>}>
      {(close) => (
        <>
          <h3>Waiting for you</h3>
          {!asks.known ? <p className="muted">Runs database not connected. Nothing is waiting.</p>
            : n === 0 ? <p className="muted">No runs waiting for you. Nothing is waiting.</p>
            : (
              <ul className="pop-list">
                {asks.items.map((a) => (
                  <li key={a.run_id}>
                    <Link href={`/runs/${encodeURIComponent(a.run_id)}`} onClick={close}>
                      <strong>{a.graph_id}</strong>
                      <span className="muted"><code>{a.run_id}</code> · paused {when(a.updated_at, '')}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          {n > 0 && <p className="pop-foot"><Link href="/runs?status=PAUSED_ASK" onClick={close}>All paused runs</Link></p>}
        </>
      )}
    </Popover>
  )
}

const SIGNED_OUT: Viewer = { authMode: 'off', signedIn: false, name: null, sub: null, groups: [], exp: null, accountUrl: null }

/** The avatar menu's quick theme switcher: two pressed-state buttons, kept in step with the top bar toggle and /profile. */
function ThemeChoice() {
  const [theme, setThemeState] = useState<Theme>('dark')
  useEffect(() => {
    setThemeState(current())
    const follow = () => setThemeState(current())
    document.addEventListener(THEME_EVENT, follow)
    return () => document.removeEventListener(THEME_EVENT, follow)
  }, [])
  const pick = (next: Theme) => { setTheme(next); setThemeState(next) }
  return (
    <div className="account-theme" role="group" aria-label="Theme">
      <span className="muted small">Theme</span>
      {(['dark', 'light'] as const).map((t) => (
        <button key={t} type="button" className={`btn${theme === t ? ' primary' : ''}`} aria-pressed={theme === t} onClick={() => pick(t)}>
          {t === 'dark' ? <Moon size={14} aria-hidden="true" /> : <Sun size={14} aria-hidden="true" />}
          {t === 'dark' ? 'Dark' : 'Light'}
        </button>
      ))}
    </div>
  )
}

/** The avatar menu's preset swatches: one pressed-state dot per workspace theme preset, saved in the workspace doc. */
function PresetChoice() {
  const { doc, setDoc } = useHubWorkspace()
  const pick = (id: HubThemePreset) => {
    setDoc((prev) => ({ ...prev, theme: id }))
    setTheme(isLightThemePreset(id) ? 'light' : 'dark')
  }
  return (
    <div className="account-presets" role="group" aria-label="Theme preset">
      {HUB_THEME_PRESETS.map((t) => (
        <button key={t.id} type="button" className="account-preset" aria-pressed={doc.theme === t.id} title={t.label} aria-label={t.label} onClick={() => pick(t.id)}>
          <span className="account-preset-dot" style={{ background: t.swatch }} aria-hidden="true" />
        </button>
      ))}
    </div>
  )
}

/** The menu under the avatar: who is signed in and in which mode, `Preferences` (/profile), a quick theme switch, and
 *  sign out or sign in. Sign out and sign in are plain links, so nothing prefetches them on hover. */
export function AccountMenu({ viewer, prefs, close = () => {} }: { viewer: Viewer; prefs: Prefs; close?: () => void }) {
  const who = viewer.signedIn ? viewer.name ?? 'Signed in' : viewer.authMode === 'off' ? 'Local mode (sign-in off)' : 'Not signed in'
  const mode = viewer.authMode === 'oidc' ? (viewer.signedIn ? 'Signed in · OIDC (Keycloak)' : 'OIDC sign-in on · not signed in') : 'Local mode · sign-in off'
  return (
    <>
      <div className="account-head">
        <span className="avatar lg"><AvatarFace choice={prefs.avatar} name={viewer.name} signedIn={viewer.signedIn} /></span>
        <div>
          <strong>{who}</strong>
          <span className="muted small" data-testid="account-mode">{mode}</span>
          {viewer.signedIn && viewer.groups.length > 0 && (
            <div className="group-pills">{viewer.groups.map((g) => <span key={g} className="pill group">{g}</span>)}</div>
          )}
        </div>
      </div>
      <ul className="menu-list">
        <li><Link href="/profile" onClick={close}><UserRound size={16} aria-hidden="true" />Preferences</Link></li>
        {viewer.authMode === 'oidc' && viewer.accountUrl && (
          <li><a href={viewer.accountUrl} target="_blank" rel="noopener noreferrer"><KeyRound size={16} aria-hidden="true" />Change password &amp; 2FA<ExternalLink size={14} aria-hidden="true" className="ext" /></a></li>
        )}
      </ul>
      <ThemeChoice />
      <PresetChoice />
      <ul className="menu-list">
        {viewer.authMode === 'oidc' && viewer.signedIn && <li><a href="/auth/logout"><LogOut size={16} aria-hidden="true" />Sign out</a></li>}
        {viewer.authMode === 'oidc' && !viewer.signedIn && <li><a href="/auth/login"><LogIn size={16} aria-hidden="true" />Sign in</a></li>}
      </ul>
    </>
  )
}

/** The avatar button and its account menu (a popover that closes on a click outside or Escape). */
export function Avatar({ viewer = SIGNED_OUT }: { viewer?: Viewer }) {
  const prefs = usePrefs()
  const who = viewer.signedIn ? viewer.name ?? 'Signed in' : viewer.authMode === 'off' ? 'Local mode (sign-in off)' : 'Not signed in'
  return (
    <Popover label={`Account: ${who}`} className="avatar-btn" button={
      <span className="avatar" title={who}><AvatarFace choice={prefs.avatar} name={viewer.name} signedIn={viewer.signedIn} /></span>
    }>
      {(close) => <AccountMenu viewer={viewer} prefs={prefs} close={close} />}
    </Popover>
  )
}
