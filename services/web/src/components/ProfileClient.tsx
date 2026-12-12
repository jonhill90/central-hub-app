'use client'
// /profile's three crisp cards: session & identity (with deep link to /connect/identity), avatar studio, and display
// & cockpit defaults (synced with HubWorkspaceDoc's 5 theme presets + density without touching hub-workspace-doc.ts).
// An uploaded image is cut to a centred square and redrawn at 128 by 128 pixels on a canvas here, then kept only as a
// PNG, WebP or JPEG data URL of at most 64 KB; SVG is never taken.
import Link from 'next/link'
import { useRef, useState, type ChangeEvent } from 'react'
import { ExternalLink, ImageUp, KeyRound, LogIn, LogOut, RotateCcw, SlidersHorizontal, Sparkles, UserRound } from 'lucide-react'
import type { Viewer } from '@/lib/viewer'
import type { HubDensity, HubThemePreset } from '@/lib/hub-workspace-doc'
import {
  IMAGE_MAX, IMAGE_SIDE, PRESET_IDS, savePrefs, setTheme, validImage,
  type FactsView, type Motion, type Prefs, type RunsView,
} from '@/lib/profile-prefs'
import { AvatarFace, PRESETS, PresetMark } from './AvatarFace'
import { useHubWorkspace } from './studio/HubWorkspaceProvider'
import { usePrefs } from './TopBarTools'
import { when } from './RunParts'

const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const UPLOAD_MAX = 8 * 1024 * 1024

export const PROFILE_THEME_PRESETS: readonly [HubThemePreset, string][] = [
  ['paperclip', 'Paperclip'],
  ['hill90', 'Hill90'],
  ['github', 'GitHub'],
  ['azure', 'Azure'],
  ['light', 'Light'],
]

/** A picked file as a checked, square, 128-pixel data URL, or a sentence saying why not. */
async function toAvatar(file: File): Promise<string> {
  if (!UPLOAD_TYPES.includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP image (SVG and other kinds are not taken).')
  if (file.size > UPLOAD_MAX) throw new Error('That file is over 8 MB; choose a smaller one.')
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode().catch(() => { throw new Error('That file could not be read as an image.') })
    const side = Math.min(img.naturalWidth, img.naturalHeight)
    if (!side) throw new Error('That image has no size.')
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = IMAGE_SIDE
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('This browser cannot resize images.')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, IMAGE_SIDE, IMAGE_SIDE)
    for (const [type, q] of [['image/png', undefined], ['image/webp', 0.9], ['image/jpeg', 0.85], ['image/jpeg', 0.7]] as const) {
      const d = canvas.toDataURL(type, q)
      if (validImage(d)) return d
    }
    throw new Error(`The resized image is still over ${IMAGE_MAX / 1024} KB.`)
  } finally {
    URL.revokeObjectURL(url)
  }
}

function Choice<T extends string>({ name, legend, value, options, onChange, note }: { name: string; legend: string; value: T; options: readonly [T, string][]; onChange: (v: T) => void; note?: string }) {
  return (
    <fieldset className="choice">
      <legend>{legend}</legend>
      <div className="choice-row">
        {options.map(([v, label]) => (
          <label key={v} className={v === value ? 'on' : undefined}>
            <input type="radio" name={name} value={v} checked={v === value} onChange={() => onChange(v)} />{label}
          </label>
        ))}
      </div>
      {note && <p className="muted small">{note}</p>}
    </fieldset>
  )
}

export function ProfileClient({ viewer }: { viewer: Viewer }) {
  const prefs = usePrefs()
  const { doc, setDoc } = useHubWorkspace()
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const selectThemePreset = (preset: HubThemePreset) => {
    setDoc((prev) => ({ ...prev, theme: preset }))
    setTheme(preset === 'light' ? 'light' : 'dark')
  }

  const selectDensity = (density: HubDensity) => {
    setDoc((prev) => ({ ...prev, density }))
  }

  const save = (next: Prefs, done: string) => {
    if (savePrefs(next)) setNote({ kind: 'ok', text: done })
    else setNote({ kind: 'error', text: 'This browser would not save it (a private window, or storage is full).' })
  }
  async function upload(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try { save({ ...prefs, avatar: { kind: 'image', dataUrl: await toAvatar(f) } }, 'Image saved as your avatar in this browser.') } catch (err) {
      setNote({ kind: 'error', text: (err as Error).message })
    }
  }

  const mode = viewer.authMode === 'oidc' ? 'OIDC (Keycloak)' : 'Local dev (sign-in off)'
  const expires = viewer.exp ? when(new Date(viewer.exp * 1000).toISOString(), '') : null
  return (
    <div className="profile-grid hub-sf-scroll">
      <section className="card" aria-labelledby="p-identity">
        <div className="head"><span className="icon-box"><UserRound size={20} aria-hidden="true" /></span><h2 id="p-identity">Identity &amp; session</h2></div>
        <div className="identity">
          <span className="avatar xl"><AvatarFace choice={prefs.avatar} name={viewer.name} signedIn={viewer.signedIn} /></span>
          <div>
            <strong className="who">{viewer.signedIn ? viewer.name : viewer.authMode === 'off' ? 'Local mode' : 'Not signed in'}</strong>
            <div className="group-pills">
              {viewer.groups.length ? viewer.groups.map((g) => <span key={g} className="pill group">{g}</span>) : <span className="muted small">No groups</span>}
            </div>
          </div>
        </div>
        <dl className="kv">
          <dt>Auth mode</dt><dd>{mode}</dd>
          <dt>Session ends</dt><dd>{expires ?? <span className="muted">{viewer.authMode === 'off' ? 'no session: sign-in is off' : 'not signed in'}</span>}</dd>
        </dl>
        <p className="muted small">Passwords, 2FA, and active sessions live in Keycloak. Central Hub never sees or stores a password.</p>
        <div className="actions tight">
          {viewer.authMode === 'oidc' && viewer.accountUrl
            ? <a className="btn" href={viewer.accountUrl} target="_blank" rel="noopener noreferrer"><KeyRound size={16} aria-hidden="true" />Change password, 2FA &amp; active sessions<ExternalLink size={14} aria-hidden="true" /></a>
            : <p className="muted">Sign-in is off on this app, so there is no account page to open.</p>}
          {viewer.authMode === 'oidc' && viewer.signedIn && <a className="btn" href="/auth/logout"><LogOut size={16} aria-hidden="true" />Sign out</a>}
          {viewer.authMode === 'oidc' && !viewer.signedIn && <a className="btn primary" href="/auth/login"><LogIn size={16} aria-hidden="true" />Sign in</a>}
        </div>
        <p className="muted small">
          <Link href="/connect/identity">Manage SSO &amp; groups → /connect/identity</Link>
        </p>
      </section>

      <section className="card" aria-labelledby="p-avatar">
        <div className="head"><span className="icon-box"><Sparkles size={20} aria-hidden="true" /></span><h2 id="p-avatar">Avatar studio</h2></div>
        <div className="studio">
          <span className="avatar xl" aria-label="Preview" role="img"><AvatarFace choice={prefs.avatar} name={viewer.name} signedIn={viewer.signedIn} /></span>
          <div className="presets" role="group" aria-label="Built-in avatars">
            {PRESET_IDS.map((id) => {
              const on = prefs.avatar.kind === 'preset' && prefs.avatar.id === id
              return (
                <button key={id} type="button" className={`preset${on ? ' on' : ''}`} aria-pressed={on} title={PRESETS[id].label} aria-label={PRESETS[id].label}
                  onClick={() => save({ ...prefs, avatar: { kind: 'preset', id } }, `${PRESETS[id].label} chosen.`)}>
                  <PresetMark id={id} />
                </button>
              )
            })}
          </div>
        </div>
        <div className="actions tight">
          <input ref={file} type="file" accept={UPLOAD_TYPES.join(',')} hidden onChange={upload} />
          <button type="button" className="btn" onClick={() => file.current?.click()}><ImageUp size={16} aria-hidden="true" />Upload image</button>
          <button type="button" className="btn" onClick={() => save({ ...prefs, avatar: { kind: 'initials' } }, 'Back to initials.')}><RotateCcw size={16} aria-hidden="true" />Reset to initials</button>
        </div>
        <p className="muted small">PNG, JPEG or WebP. It is cut to a centred square and resized to {IMAGE_SIDE}×{IMAGE_SIDE} here, and kept only in this browser.</p>
        {note && <p className={`run-control-note ${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p>}
      </section>

      <section className="card" aria-labelledby="p-display">
        <div className="head"><span className="icon-box"><SlidersHorizontal size={20} aria-hidden="true" /></span><h2 id="p-display">Display &amp; cockpit defaults</h2></div>
        <Choice<HubThemePreset>
          name="theme-preset"
          legend="Theme preset"
          value={doc.theme}
          options={PROFILE_THEME_PRESETS}
          onChange={selectThemePreset}
          note="Synced with the top-bar palette switcher and workspace preferences."
        />
        <Choice<HubDensity>
          name="density"
          legend="Layout density"
          value={doc.density}
          options={[['comfortable', 'Comfortable'], ['compact', 'Compact']]}
          onChange={selectDensity}
        />
        <Choice<Motion> name="motion" legend="Motion" value={prefs.motion} options={[['system', 'Follow system'], ['reduced', 'Reduce motion']]} onChange={(m) => save({ ...prefs, motion: m }, 'Motion saved.')} />
        <Choice<RunsView> name="runs-view" legend={'Default /runs view'} value={prefs.defaultRunsView}
          options={[['graph', 'Graph'], ['tree', 'Terminal tree'], ['grid', 'Night-shift grid'], ['table', 'Verdict & table']]}
          onChange={(v) => save({ ...prefs, defaultRunsView: v }, 'Default /runs view saved.')} note="A ?view= in the address still wins." />
        <Choice<FactsView> name="facts-view" legend={'Default /facts view'} value={prefs.defaultFactsView}
          options={[['graph', 'Graph'], ['cells', 'Cells'], ['table', 'Table']]}
          onChange={(v) => save({ ...prefs, defaultFactsView: v }, 'Default /facts view saved.')} note="A ?view= in the address still wins." />
        <p className="muted small"><Link href="/runs">Open /runs</Link> or <Link href="/facts">/facts</Link> to see the view you chose.</p>
      </section>
    </div>
  )
}
