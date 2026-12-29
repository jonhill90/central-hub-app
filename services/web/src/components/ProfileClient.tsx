'use client'
// /profile (SPEC-0131/0135): four tabs. The calibration, a live model compare with the stop-gate verifier, the
// saved rules (SPEC-0128, OperatorProfilePanel.tsx), and display and account: session & identity (with deep link to
// /connect/identity and a compact Profile Photo row) and display & cockpit defaults (synced with HubWorkspaceDoc's 6 theme presets (Linear Mono the default) + density without touching hub-workspace-doc.ts).
// An uploaded image is cut to a centred square and redrawn at 128 by 128 pixels on a canvas here, then kept only as a
// PNG, WebP or JPEG data URL of at most 64 KB; SVG is never taken.
import Link from 'next/link'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { ExternalLink, ImageUp, KeyRound, LogIn, LogOut, RotateCcw, SlidersHorizontal, UserRound } from 'lucide-react'
import type { Viewer } from '@/lib/viewer'
import { isLightThemePreset, type HubDensity, type HubThemePreset } from '@/lib/hub-workspace-doc'
import {
  IMAGE_MAX, IMAGE_SIDE, savePrefs, setTheme, validImage,
  type FactsView, type Motion, type Prefs, type RunsView,
} from '@/lib/profile-prefs'
import { AvatarFace } from './AvatarFace'
import { OperatorProfilePanel, StopGate, send, useOperatorProfile } from './OperatorProfilePanel'
import { CalibrationQuizView } from './CalibrationQuiz'
import { TestDriveView, type CompareState, type DirectiveSource } from './TestDrive'
import { PageViewSwitcher, usePageView } from './PageViewSwitcher'
import {
  PROFILE_TABS, deriveRules, loadAnswers, parseProfileTab, runCompare, saveCalibration, savedRuleCount, saveMessage, settledStatus, storeAnswers, TEST_PROMPTS,
  type Answers, type ProfileTab, type ScenarioId,
} from '@/lib/calibration'
import { useHubWorkspace } from './studio/HubWorkspaceProvider'
import { usePrefs } from './TopBarTools'
import { when } from './RunParts'

const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const UPLOAD_MAX = 8 * 1024 * 1024

export const PROFILE_THEME_PRESETS: readonly [HubThemePreset, string][] = [
  ['hill90', 'Hill90 Dark'],
  ['hill90-light', 'Hill90 Light'],
  ['catppuccin-mocha', 'Catppuccin Mocha'],
  ['catppuccin-latte', 'Catppuccin Latte'],
  ['gruvbox', 'Gruvbox Dark'],
  ['tokyo-night', 'Tokyo Night'],
  ['nord', 'Nord'],
  ['dracula', 'Dracula'],
  ['rose-pine', 'Rosé Pine'],
  ['github-dark', 'GitHub Dark'],
  ['github-light', 'GitHub Light'],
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

const NOT_KEPT = 'This browser would not keep your picks (a private window, or storage is full). They last until you leave the page.'

export function ProfileClient({ viewer, initialTab = 'quiz' }: { viewer: Viewer; initialTab?: ProfileTab }) {
  const [tab, setTab] = usePageView<ProfileTab>(initialTab, parseProfileTab, 'quiz', 'tab')
  const profile = useOperatorProfile()
  const [answers, setAnswers] = useState<Answers>({})
  const [index, setIndex] = useState(0)
  const [before, setBefore] = useState<Answers | null>(null)
  const [scenario, setScenario] = useState<ScenarioId>('status')
  const [prompt, setPrompt] = useState(TEST_PROMPTS[0].prompt)
  const [source, setSource] = useState<DirectiveSource>('picks')
  const [compare, setCompare] = useState<CompareState>({ kind: 'idle' })
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const revision = useRef(0) // counts changes to the picks, so a save can tell whether it is out of date
  useEffect(() => { setAnswers(loadAnswers()) }, [])

  const keep = (next: Answers) => {
    revision.current++
    setAnswers(next)
    setStatus(storeAnswers(next) ? null : { kind: 'error', text: NOT_KEPT })
  }
  const saveQuiz = async () => {
    setSaving(true)
    setStatus(null)
    const sent = revision.current
    const kept = storeAnswers(answers)
    const said = saveMessage(await saveCalibration(answers, send))
    setStatus(settledStatus(kept ? said : { kind: 'error', text: `${said.text} ${NOT_KEPT}` }, sent, revision.current))
    await profile.reload()
    setSaving(false)
  }

  const picks = deriveRules(answers).map((r) => r.directive)
  const stored = profile.data?.profile ?? null
  const savedRules = stored ? savedRuleCount(stored) : 0
  const compareReq = useRef(0)
  const compareAbort = useRef<AbortController | null>(null)
  useEffect(() => () => { compareAbort.current?.abort() }, [])
  const run = async () => {
    compareAbort.current?.abort()
    const ctrl = new AbortController()
    compareAbort.current = ctrl
    const id = ++compareReq.current
    const sent = { prompt: prompt.trim(), directives: source === 'picks' ? picks : [] }
    setCompare({ kind: 'running' })
    const a = await runCompare(sent.prompt, sent.directives, ctrl.signal)
    if (compareReq.current !== id || ctrl.signal.aborted) return
    setCompare(a.ok ? { kind: 'done', result: a.result, sent } : { kind: 'error', error: a.error })
  }

  const prefs = usePrefs()
  const { doc, setDoc } = useHubWorkspace()
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const selectThemePreset = (preset: HubThemePreset) => {
    setDoc((prev) => ({ ...prev, theme: preset }))
    setTheme(isLightThemePreset(preset) ? 'light' : 'dark')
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
  const panel = (id: ProfileTab) => ({ role: 'tabpanel', id: `profile-panel-${id}`, 'aria-labelledby': `profile-tab-${id}`, hidden: tab !== id, className: 'ps-panel' })
  return (
    <>
      <PageViewSwitcher tabs={PROFILE_TABS} active={tab} onSelect={setTab} ariaLabel="Profile sections" idPrefix="profile" testId="profile-view-switcher" />
      <div className="profile-grid hub-sf-scroll ps">
        {profile.error && !profile.data && (
          <div className="ps-banner" role="alert" data-testid="profile-rules-unavailable">
            <p>Saved rules are not available: {profile.error}. Calibration and offline examples still work in this browser, but nothing can be saved to your profile.</p>
            <button type="button" className="btn sm" onClick={() => void profile.reload()}>Try again</button>
          </div>
        )}

        <div {...panel('quiz')}>
          <CalibrationQuizView
            answers={answers} index={index} busy={saving} status={status} canUndo={before !== null}
            onIndex={setIndex}
            onAnswer={(id, choice) => { setBefore(null); keep({ ...answers, [id]: choice }) }}
            onPreset={(next) => { setBefore(answers); keep(next) }}
            onUndo={() => { if (before) keep(before); setBefore(null) }}
            onSave={() => void saveQuiz()}
            onCompare={() => { setSource('picks'); setTab('test-drive') }}
            saved={stored ? { bytes: stored.bytes, limit: stored.limit, hard: stored.hard.length, rules: savedRules } : null}
          />
        </div>

        <div {...panel('test-drive')}>
          <TestDriveView
            answers={answers} prompt={prompt} source={source} picks={picks} savedRules={savedRules} state={compare} scenario={scenario}
            onPrompt={setPrompt} onSource={setSource} onRun={() => void run()} onScenario={setScenario}
          />
          <StopGate revision={profile.data?.profile ?? null} />
        </div>

        <div {...panel('rules')}>
          <OperatorProfilePanel state={profile} />
        </div>

        <div {...panel('display')}>
          <div className="ps-two">
          <section className="card" aria-labelledby="p-identity">
            <div className="head"><span className="icon-box"><UserRound size={20} aria-hidden="true" /></span><h2 id="p-identity">Identity &amp; session</h2></div>
            <div className="identity">
              <span className="avatar xl" aria-label="Profile photo preview" role="img"><AvatarFace choice={prefs.avatar} name={viewer.name} signedIn={viewer.signedIn} /></span>
              <div>
                <strong className="who">{viewer.signedIn ? viewer.name : viewer.authMode === 'off' ? 'Local mode' : 'Not signed in'}</strong>
                <div className="group-pills">
                  {viewer.groups.length ? viewer.groups.map((g) => <span key={g} className="pill group">{g}</span>) : <span className="muted small">No groups</span>}
                </div>
              </div>
            </div>
            <div className="photo-row" data-testid="profile-photo-row" role="group" aria-label="Profile Photo">
              <strong>Profile Photo</strong>
              <input ref={file} type="file" accept={UPLOAD_TYPES.join(',')} hidden onChange={upload} />
              <button type="button" className="btn" onClick={() => file.current?.click()}><ImageUp size={16} aria-hidden="true" />Upload photo</button>
              <button type="button" className="btn" onClick={() => save({ ...prefs, avatar: { kind: 'initials' } }, 'Profile photo reset to initials.')}><RotateCcw size={16} aria-hidden="true" />Reset</button>
              <span className="muted small">PNG, JPEG or WebP, cut to a {IMAGE_SIDE}×{IMAGE_SIDE} square and kept only in this browser.</span>
            </div>
            {note && <p className={`run-control-note ${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p>}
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
              options={[['graph', 'Graph'], ['tree', 'Terminal tree'], ['grid', 'Night-shift grid'], ['table', 'Runs table']]}
              onChange={(v) => save({ ...prefs, defaultRunsView: v }, 'Default /runs view saved.')} note="A ?view= in the address still wins." />
            <Choice<FactsView> name="facts-view" legend={'Default /facts view'} value={prefs.defaultFactsView}
              options={[['graph', 'Graph'], ['cells', 'Cells'], ['table', 'Table']]}
              onChange={(v) => save({ ...prefs, defaultFactsView: v }, 'Default /facts view saved.')} note="A ?view= in the address still wins." />
            <p className="muted small"><Link href="/runs">Open /runs</Link> or <Link href="/facts">/facts</Link> to see the view you chose.</p>
          </section>
          </div>
        </div>
      </div>
    </>
  )
}
