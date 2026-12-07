'use client'
// /connect/extensions' source registry (spec 0049): where agents' skills and plugins come from. The bundled source,
// jonhill90/skills at its pinned commit (spec 0042), is always first; beside it, the sources an admin adds here, kept in
// loop-engine's loop.skill_sources: a git marketplace, a plugin repository (each an https URL on a public host and a ref)
// or a custom skill authored in the browser (its SKILL.md). Each can be switched off, edited or deleted, through
// /api/v1/workbench/skill-sources*. The registry is an admin's: a viewer is told so and reads only the bundled source.
// Nothing here is a credential: a key-shaped value is refused here and again by loop-engine. Spec 0059: an admin may
// Inspect an enabled source (loop-engine fetches its manifest at the pinned ref and answers what it declares) and then
// Install one of its items into the installed plugins, pinned to the manifest's sha256 seen at inspection.
import { useState } from 'react'
import { BookOpen, Download, GitBranch, Package, PenLine, Pin, Plus, Search, Trash2, X } from 'lucide-react'
import { SKILLS_CATALOG } from '@/lib/workbench-catalog'
import {
  SKILL_MARKDOWN_MAX, SKILL_SOURCES_API, SKILL_SOURCE_KINDS, SKILL_SOURCE_KIND_LABELS, SKILL_TEMPLATE, SOURCE_DESCRIPTION_MAX, SOURCE_NAME_MAX,
  refProblem, repoUrlProblem, skillSourcePath, type SkillSource, type SkillSourceKind, type SkillSourcesView,
} from '@/lib/skill-sources'
import { send, sentence } from './workbench-api'
import { MARKETPLACE_IMPORT_API, type ImportItem, type ImportResult } from '@/lib/marketplace-import'
import { BrandTile } from './BrandIcon'

const OFF: SkillSourcesView = { state: 'off', list: null, note: null, canWrite: false }
const KIND_ICONS: Record<SkillSourceKind, typeof Package> = { git_marketplace: Package, plugin_repo: GitBranch, custom_skill: PenLine }
const ADMIN = 'Adding a source needs loop control on and an admin (lab-admins)'
const KEY_SHAPE = /\bsk-[A-Za-z0-9_-]{16,}|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|PRIVATE\s+KEY/i

interface Draft { mode: 'create' | 'edit'; source_id: string; kind: SkillSourceKind; name: string; repo_url: string; ref: string; description: string; skill_markdown: string }
const blank = (kind: SkillSourceKind): Draft => ({ mode: 'create', source_id: '', kind, name: '', repo_url: kind === 'custom_skill' ? '' : 'https://github.com/', ref: kind === 'custom_skill' ? '' : 'main', description: '', skill_markdown: kind === 'custom_skill' ? SKILL_TEMPLATE : '' })
const fromSource = (s: SkillSource): Draft => ({ mode: 'edit', source_id: s.source_id, kind: s.kind, name: s.name, repo_url: s.repo_url ?? '', ref: s.ref ?? '', description: s.description, skill_markdown: s.skill_markdown ?? '' })

/** A draft's problem, or null: the rules loop-engine applies, said before anything is sent. */
export function draftProblem(d: Draft): string | null {
  if (!d.name.trim() || [...d.name].length > SOURCE_NAME_MAX) return `Name is 1 to ${SOURCE_NAME_MAX} characters`
  if ([...d.description].length > SOURCE_DESCRIPTION_MAX) return `Description is at most ${SOURCE_DESCRIPTION_MAX} characters`
  if (d.kind === 'custom_skill') {
    if (!d.skill_markdown.trim()) return 'A custom skill needs its SKILL.md'
    if ([...d.skill_markdown].length > SKILL_MARKDOWN_MAX) return `SKILL.md is at most ${SKILL_MARKDOWN_MAX} characters`
  } else {
    const url = repoUrlProblem(d.repo_url.trim())
    if (url) return url
    const ref = refProblem(d.ref.trim())
    if (ref) return ref
  }
  if ([d.name, d.description, d.repo_url, d.skill_markdown].some((t) => KEY_SHAPE.test(t))) return 'That looks like a key: a source names where a credential is kept, never the credential'
  return null
}

const bodyOf = (d: Draft): Record<string, unknown> => d.kind === 'custom_skill'
  ? { name: d.name.trim(), description: d.description, skill_markdown: d.skill_markdown, ...(d.mode === 'create' ? { kind: d.kind } : {}) }
  : { name: d.name.trim(), description: d.description, repo_url: d.repo_url.trim(), ref: d.ref.trim() || null, ...(d.mode === 'create' ? { kind: d.kind } : {}) }

const ITEM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
/** Spec 0059: the `item` an install names: the item's name when it is one loop-engine takes, else its id's slug. */
export const itemRef = (i: ImportItem) => (ITEM_NAME.test(i.name) ? i.name : i.id.split(':')[1])
/** The install body for one inspected item: the source, its manifest path, the item (a marketplace lists several) and the
 *  sha256 seen at inspection, so what is installed is what was inspected. */
export const installBody = (r: ImportResult, i: ImportItem): Record<string, unknown> => ({
  source_id: r.source_id, ...(r.path ? { path: r.path } : {}), ...(r.manifest_kind === 'marketplace' ? { item: itemRef(i) } : {}), install: true, sha256: r.manifest_sha256,
})

const host = (url: string | null) => { try { return url ? new URL(url).host + new URL(url).pathname.replace(/\/$/, '') : '' } catch { return url ?? '' } }

export function SkillSourcesPanel({ view = OFF }: { view?: SkillSourcesView }) {
  const [sources, setSources] = useState<SkillSource[]>(view.list?.skill_sources ?? [])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [fb, setFb] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [inspected, setInspected] = useState<ImportResult | null>(null)
  const canWrite = view.canWrite && view.state === 'on'
  const put = (s: SkillSource) => setSources((xs) => [...xs.filter((x) => x.source_id !== s.source_id), s].sort((a, b) => a.name.localeCompare(b.name) || a.source_id.localeCompare(b.source_id)))

  async function save(d: Draft) {
    const why = draftProblem(d)
    if (why) { setFb({ kind: 'error', text: why }); return }
    setBusy('save'); setFb(null)
    const r = d.mode === 'create'
      ? await send<{ skill_source: SkillSource }>('POST', SKILL_SOURCES_API, bodyOf(d))
      : await send<{ skill_source: SkillSource }>('PATCH', skillSourcePath(d.source_id), bodyOf(d))
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    put(r.result.skill_source); setDraft(null)
    setFb({ kind: 'ok', text: `${d.mode === 'create' ? 'Added' : 'Saved'} ${r.result.skill_source.name}.` })
  }
  async function flip(s: SkillSource) {
    setBusy(s.source_id); setFb(null)
    const r = await send<{ skill_source: SkillSource }>('PATCH', skillSourcePath(s.source_id), { enabled: !s.enabled })
    setBusy(null)
    if (r.ok) put(r.result.skill_source); else setFb({ kind: 'error', text: sentence(r.error) })
  }
  async function remove(s: SkillSource) {
    setBusy(s.source_id); setFb(null)
    const r = await send('DELETE', skillSourcePath(s.source_id))
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setSources((xs) => xs.filter((x) => x.source_id !== s.source_id)); setFb({ kind: 'ok', text: `Deleted ${s.name}.` })
  }

  async function inspect(s: SkillSource) {
    setBusy(`inspect:${s.source_id}`); setFb(null); setInspected(null)
    const r = await send<ImportResult>('POST', MARKETPLACE_IMPORT_API, { source_id: s.source_id })
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setInspected(r.result)
  }
  async function install(r: ImportResult, i: ImportItem) {
    setBusy(`install:${i.id}`); setFb(null)
    const a = await send<ImportResult>('POST', MARKETPLACE_IMPORT_API, installBody(r, i))
    setBusy(null)
    if (!a.ok) { setFb({ kind: 'error', text: sentence(a.error) }); return }
    setFb({ kind: 'ok', text: `Installed ${i.name} (${i.id}), pinned to its manifest's sha256.` })
  }

  return (
    <section className="wb-cpanel cx-sources" aria-labelledby="cx-src-title">
      <div className="cx-panel-h">
        <h2 id="cx-src-title"><BookOpen size={17} aria-hidden="true" />Sources <span className="wb-count">{1 + sources.length}</span></h2>
        <span className="cx-src-acts">
          <button type="button" className="btn sm" disabled={!canWrite} title={canWrite ? 'A git repository whose marketplace lists plugins and skills' : ADMIN} onClick={() => { setDraft(blank('git_marketplace')); setFb(null) }}><Plus size={14} aria-hidden="true" />Add Marketplace / Plugin Repo</button>
          <button type="button" className="btn primary sm" disabled={!canWrite} title={canWrite ? 'Write a SKILL.md here' : ADMIN} onClick={() => { setDraft(blank('custom_skill')); setFb(null) }}><PenLine size={14} aria-hidden="true" />Author Custom Skill</button>
        </span>
      </div>
      <div className="wb-cbody">
        {view.state === 'off' && <p className="needs"><strong>Not connected.</strong> Loop control is off: added sources are kept by loop-engine. The bundled source is shown.</p>}
        {view.state === 'signed_out' && <p className="needs">Sign in to read the sources.</p>}
        {view.state === 'admin_only' && <p className="needs" role="status"><strong>An admin&apos;s.</strong> The added sources are shown to admins (lab-admins) only; the bundled source is everyone&apos;s.</p>}
        {view.state === 'error' && <p className="needs">The sources cannot be read: {view.note}.</p>}
        {fb && <p className={`wb-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>}
        <ul className="cx-src-list">
          <li className="cx-src bundled" data-kind="bundled">
            <BrandTile slug="github" />
            <span className="cx-src-t"><b>{SKILLS_CATALOG.source_repo}</b><small>Bundled marketplace · {SKILLS_CATALOG.skills.length} skills, {SKILLS_CATALOG.plugins.length} plugins</small></span>
            <span className="wb-pin" title={SKILLS_CATALOG.pinned_commit}><Pin size={13} aria-hidden="true" /><code>{SKILLS_CATALOG.pinned_ref}</code></span>
            <span className="wb-tag ok">built in</span>
          </li>
          {sources.map((s) => {
            const Icon = KIND_ICONS[s.kind]
            return (
              <li key={s.source_id} className={`cx-src${s.enabled ? '' : ' dis'}`} data-kind={s.kind}>
                {s.kind === 'custom_skill' ? <span className="wb-pmono brand-tile" aria-hidden="true"><Icon size={18} /></span> : <BrandTile slug={/github\.com/.test(s.repo_url ?? '') ? 'github' : null} />}
                <span className="cx-src-t"><b>{s.name}</b><small>{SKILL_SOURCE_KIND_LABELS[s.kind]}{s.repo_url ? ` · ${host(s.repo_url)}` : ''}{s.description ? ` · ${s.description}` : ''}</small></span>
                {s.ref && <span className="wb-pin"><GitBranch size={13} aria-hidden="true" /><code>{s.ref}</code></span>}
                {s.kind === 'custom_skill' && <span className="wb-tag">{(s.skill_markdown ?? '').split('\n').length} lines</span>}
                <button type="button" role="switch" aria-checked={s.enabled} aria-label={`${s.enabled ? 'Disable' : 'Enable'} ${s.name}`} className="wb-switch" disabled={!canWrite || busy !== null} onClick={() => flip(s)} />
                <button type="button" className="btn sm" disabled={!canWrite} onClick={() => { setDraft(fromSource(s)); setFb(null) }}>Edit</button>
                <button type="button" className="btn sm" disabled={!canWrite || !s.enabled || busy !== null} title={!canWrite ? ADMIN : s.enabled ? 'Fetch its manifest at the pinned ref and show what it declares' : 'Switched off'} onClick={() => inspect(s)}><Search size={14} aria-hidden="true" />{busy === `inspect:${s.source_id}` ? 'Inspecting…' : 'Inspect'}</button>
                <button type="button" className="wb-ibtn x" aria-label={`Delete ${s.name}`} disabled={!canWrite || busy !== null} onClick={() => remove(s)}><Trash2 size={14} aria-hidden="true" /></button>
              </li>
            )
          })}
        </ul>
        {view.state === 'on' && sources.length === 0 && <p className="wb-empty-s">No source added yet: add a marketplace or plugin repository by its git URL, or write a skill.</p>}
        {inspected && <InspectResult result={inspected} busy={busy} canWrite={canWrite} onInstall={install} onClose={() => setInspected(null)} />}
        {draft && <SourceForm draft={draft} busy={busy === 'save'} onChange={setDraft} onCancel={() => setDraft(null)} onSave={() => save(draft)} />}
      </div>
    </section>
  )
}

function SourceForm({ draft: d, busy, onChange, onCancel, onSave }: { draft: Draft; busy: boolean; onChange: (d: Draft) => void; onCancel: () => void; onSave: () => void }) {
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => onChange({ ...d, [k]: v })
  const why = draftProblem(d)
  return (
    <form className="cx-src-form" aria-label={d.mode === 'create' ? 'Add a skill source' : `Edit ${d.name}`} onSubmit={(e) => { e.preventDefault(); onSave() }}>
      <div className="cx-src-form-h">
        <b>{d.mode === 'create' ? (d.kind === 'custom_skill' ? 'Author a custom skill' : 'Add a marketplace or plugin repository') : `Edit ${d.name}`}</b>
        <button type="button" className="wb-ibtn" aria-label="Close" onClick={onCancel}><X size={16} aria-hidden="true" /></button>
      </div>
      {d.mode === 'create' && (
        <div className="wb-chips" role="radiogroup" aria-label="Kind">
          {SKILL_SOURCE_KINDS.map((k) => <button key={k} type="button" role="radio" aria-checked={d.kind === k} className="wb-chip" aria-pressed={d.kind === k} onClick={() => onChange({ ...blank(k), name: d.name, description: d.description })}>{SKILL_SOURCE_KIND_LABELS[k]}</button>)}
        </div>
      )}
      <div className="wb-frow">
        <label className="wb-fld"><span>Name</span><input value={d.name} maxLength={SOURCE_NAME_MAX} onChange={(e) => set('name', e.target.value)} placeholder={d.kind === 'custom_skill' ? 'release-checklist' : 'team-marketplace'} /></label>
        <label className="wb-fld"><span>Description</span><input value={d.description} maxLength={SOURCE_DESCRIPTION_MAX} onChange={(e) => set('description', e.target.value)} placeholder="What it adds" /></label>
      </div>
      {d.kind !== 'custom_skill' ? (
        <div className="wb-frow">
          <label className="wb-fld"><span>Repository URL (https)</span><input value={d.repo_url} onChange={(e) => set('repo_url', e.target.value)} placeholder="https://github.com/owner/repo" spellCheck={false} autoCapitalize="none" /></label>
          <label className="wb-fld"><span>Ref (branch, tag or commit)</span><input value={d.ref} onChange={(e) => set('ref', e.target.value)} placeholder="main" spellCheck={false} autoCapitalize="none" /></label>
        </div>
      ) : (
        <label className="wb-fld"><span>SKILL.md</span><textarea className="cx-skill-md" value={d.skill_markdown} rows={10} onChange={(e) => set('skill_markdown', e.target.value)} spellCheck={false} /></label>
      )}
      {why && <p className="wb-hint">{why}.</p>}
      <footer className="wb-sf">
        <span className="wb-hint">Kept in loop-engine&apos;s registry; nothing is fetched or run until a source is reviewed and pinned.</span>
        <button type="button" className="btn sm" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn primary sm" disabled={busy || why !== null}>{busy ? 'Saving…' : d.mode === 'create' ? 'Add source' : 'Save'}</button>
      </footer>
    </form>
  )
}

/** Spec 0059: what an inspected manifest declares, each item with its capabilities and an Install button. */
function InspectResult({ result: r, busy, canWrite, onInstall, onClose }: { result: ImportResult; busy: string | null; canWrite: boolean; onInstall: (r: ImportResult, i: ImportItem) => void; onClose: () => void }) {
  return (
    <div className="cx-inspect" role="region" aria-label="Inspected manifest">
      <div className="cx-src-form-h">
        <b>{r.manifest_kind === 'marketplace' ? 'Marketplace' : r.manifest_kind === 'plugin' ? 'Plugin' : 'Skill'} manifest · {r.items.length} item{r.items.length === 1 ? '' : 's'}</b>
        <button type="button" className="wb-ibtn" aria-label="Close" onClick={onClose}><X size={16} aria-hidden="true" /></button>
      </div>
      <p className="wb-hint">{r.path ?? 'inline SKILL.md'}{r.ref ? ` @ ${r.ref}` : ''} · sha256 <code>{r.manifest_sha256.slice(0, 12)}…</code></p>
      {r.items.length === 0 && <p className="wb-empty-s">The manifest declares nothing to install.</p>}
      <ul className="cx-src-list">
        {r.items.map((i) => (
          <li key={i.id} className="cx-src" data-kind={i.kind}>
            <span className="wb-pmono brand-tile" aria-hidden="true"><Package size={18} /></span>
            <span className="cx-src-t"><b>{i.name}{i.version ? ` ${i.version}` : ''}</b><small>{i.id} · {i.category}{i.description ? ` · ${i.description}` : ''}</small>
              <span className="wb-chiprow" aria-label="Capabilities">{i.capabilities.length ? i.capabilities.map((c) => <span key={c} className="wb-cap">{c}</span>) : <span className="wb-hint">no declared capabilities</span>}</span></span>
            <button type="button" className="btn primary sm" disabled={!canWrite || busy !== null} onClick={() => onInstall(r, i)}><Download size={14} aria-hidden="true" />{busy === `install:${i.id}` ? 'Installing…' : 'Install'}</button>
          </li>
        ))}
      </ul>
    </div>
  )
}
