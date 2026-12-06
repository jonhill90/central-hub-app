'use client'
// /agents' Box Builder & Templates (spec 0050): pick a saved box template or build one (a digest-pinned image from a
// preset or your own @sha256, a keep-alive argv command, CPU, memory, disk and time bounds, an egress policy and the
// connectors it is for), read its hardened Job and NetworkPolicy as you type, save it, and launch a box from it for an
// agent: a dry run by default, live only when loop-engine runs with live boxes on. An admin with loop control on asks
// loop-engine for the manifests (POST .../box-templates/preview, its security checklist included); anyone else, or
// between answers, reads the browser's own preview of the same shape (box-template-preview.ts). Every change goes
// through the app's admin-only, same-origin routes; the browser's checks are loop-engine's again, never instead of them.
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { Box, Check, Copy, Plus, Rocket, Save, ShieldCheck, Trash2, X } from 'lucide-react'
import {
  BOX_TEMPLATES_API, BOX_TEMPLATE_PREVIEW_API, DEFAULT_COMMAND, EGRESS_POLICIES, EGRESS_POLICY_LABELS, PINNED_IMAGE_RE, TEMPLATE_BOUNDS, TEMPLATE_NAME_RE,
  boundProblem, boxTemplatePath, commandProblem, egressProblem, hostProblem,
  type BoxTemplate, type BoxTemplatePreview, type EgressPolicy, type TemplateBound,
} from '@/lib/box-templates'
import { IMAGE_PRESETS, emptyDraft, previewManifests, type TemplateDraft } from '@/lib/box-template-preview'
import type { WbBoxDetail } from '@/lib/boxes'
import type { WbAgent, WbConnector } from '@/lib/workbench-catalog'
import { BrandIcon } from './BrandIcon'
import { BOX_STARTER_BLUEPRINTS, type BoxBlueprint } from '@/lib/agent-fleet'
import { BoxBlueprints } from './AgentFleet'
import { send, sentence } from './workbench-api'

const COMMAND_PRESETS: readonly { label: string; argv: string[] }[] = [
  { label: 'sleep 1800', argv: [...DEFAULT_COMMAND] }, { label: 'sleep 7200', argv: ['sleep', '7200'] }, { label: 'tail -f /dev/null', argv: ['tail', '-f', '/dev/null'] },
]
const BOUND_UI: Record<TemplateBound, { label: string; step: number; unit: (n: number) => string }> = {
  cpu_millicores: { label: 'CPU', step: 100, unit: (n) => `${(n / 1000).toFixed(n % 1000 ? 1 : 0)} vCPU · ${n}m` },
  memory_mb: { label: 'Memory', step: 128, unit: (n) => (n >= 1024 ? `${(n / 1024).toFixed(n % 1024 ? 1 : 0)} GiB` : `${n} MiB`) },
  ephemeral_mb: { label: 'Disk (/workspace)', step: 128, unit: (n) => (n >= 1024 ? `${(n / 1024).toFixed(n % 1024 ? 1 : 0)} GiB` : `${n} MiB`) },
  timeout_seconds: { label: 'Timeout', step: 60, unit: (n) => (n >= 3600 ? `${(n / 3600).toFixed(n % 3600 ? 1 : 0)} h` : `${Math.round(n / 60)} min`) },
}

const toDraft = (t: BoxTemplate): TemplateDraft => ({
  name: t.name, description: t.description, base_image: t.base_image, command: [...t.command], cpu_millicores: t.cpu_millicores, memory_mb: t.memory_mb,
  ephemeral_mb: t.ephemeral_mb, timeout_seconds: t.timeout_seconds, egress_policy: t.egress_policy, allowed_hosts: [...t.allowed_hosts], connector_ids: [...t.connector_ids],
})

/** Every reason the draft would be refused, by field; the same rules loop-engine applies again. */
export function draftProblems(d: TemplateDraft): Record<string, string> {
  const p: Record<string, string> = {}
  if (!TEMPLATE_NAME_RE.test(d.name)) p.name = 'A name of 1 to 80 letters, digits, spaces, dots, dashes or underscores'
  if (!PINNED_IMAGE_RE.test(d.base_image)) p.base_image = 'Pin the image by digest: <registry/name>@sha256:<64 hex digits>'
  const c = commandProblem(d.command); if (c) p.command = c
  for (const k of Object.keys(TEMPLATE_BOUNDS) as TemplateBound[]) { const b = boundProblem(k, d[k]); if (b) p[k] = b }
  const h = d.allowed_hosts.map(hostProblem).find(Boolean) ?? egressProblem(d.egress_policy, d.allowed_hosts); if (h) p.allowed_hosts = h
  return p
}

export function BoxTemplateBuilder({ templates: initial, templatesNote, agents, connectors, canWrite }: {
  templates: BoxTemplate[]; templatesNote?: string | null; agents: readonly WbAgent[]; connectors?: readonly WbConnector[] | null; canWrite: boolean
}) {
  const [templates, setTemplates] = useState<BoxTemplate[]>(initial)
  const [sel, setSel] = useState<string | null>(initial[0]?.template_id ?? null)
  const current = templates.find((t) => t.template_id === sel) ?? null
  const [draft, setDraft] = useState<TemplateDraft>(() => (current ? toDraft(current) : { ...emptyDraft(), name: 'claude-code-workspace', description: 'A keep-alive workspace for a coding agent: the hub reaches it, nothing else does.' }))
  const [argvText, setArgvText] = useState(JSON.stringify(draft.command))
  const [hostsText, setHostsText] = useState(draft.allowed_hosts.join('\n'))
  const boxAgents = agents.filter((a) => a.box_runtime !== 'none')
  const [agentId, setAgentId] = useState(boxAgents[0]?.agent_id ?? agents[0]?.agent_id ?? '')
  const [dry, setDry] = useState(true)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string; href?: string } | null>(null)
  const [remote, setRemote] = useState<BoxTemplatePreview | null>(null)
  const [copied, setCopied] = useState(false)
  const problems = useMemo(() => draftProblems(draft), [draft])
  const valid = Object.keys(problems).length === 0
  const agent = agents.find((a) => a.agent_id === agentId) ?? null
  const local = useMemo(() => previewManifests(draft, agent ?? undefined), [draft, agent])
  const set = <K extends keyof TemplateDraft>(k: K, v: TemplateDraft[K]) => { setDraft((d) => ({ ...d, [k]: v })); setMsg(null) }
  const preset = IMAGE_PRESETS.find((p) => p.image === draft.base_image)?.image ?? 'custom'

  const load = (t: BoxTemplate | null) => {
    const d = t ? toDraft(t) : emptyDraft()
    setSel(t?.template_id ?? null); setDraft(d); setArgvText(JSON.stringify(d.command)); setHostsText(d.allowed_hosts.join('\n')); setMsg(null); setRemote(null)
  }

  // Spec 0051: a built-in blueprint loads as a new, unsaved template; nothing is called until Save.
  const useBlueprint = (b: BoxBlueprint) => {
    const d: TemplateDraft = { ...b.draft, command: [...b.draft.command], allowed_hosts: [...b.draft.allowed_hosts], connector_ids: [...b.draft.connector_ids] }
    setSel(null); setDraft(d); setArgvText(JSON.stringify(d.command)); setHostsText(d.allowed_hosts.join('\n')); setRemote(null)
    setMsg({ kind: 'ok', text: `Loaded the ${b.label} blueprint as a new template; it is saved only when you press Save.` })
  }

  // loop-engine's manifests for the draft, asked again 400 ms after the last change (an admin's only).
  useEffect(() => {
    if (!canWrite || !valid) { setRemote(null); return }
    const t = setTimeout(async () => {
      const r = await send<BoxTemplatePreview>('POST', BOX_TEMPLATE_PREVIEW_API, { ...draft, ...(agentId ? { agent_id: agentId } : {}) })
      setRemote(r.ok ? r.result : null)
    }, 400)
    return () => clearTimeout(t)
  }, [draft, agentId, canWrite, valid])

  const save = async () => {
    setBusy(true)
    const r = current
      ? await send<{ box_template: BoxTemplate }>('PATCH', boxTemplatePath(current.template_id), draft)
      : await send<{ box_template: BoxTemplate }>('POST', BOX_TEMPLATES_API, draft)
    setBusy(false)
    if (!r.ok) return setMsg({ kind: 'error', text: sentence(r.error) })
    const t = r.result.box_template
    setTemplates((xs) => [...xs.filter((x) => x.template_id !== t.template_id), t].sort((a, b) => a.name.localeCompare(b.name)))
    setSel(t.template_id); setMsg({ kind: 'ok', text: `Saved ${t.name} (${t.template_id}).` })
  }
  const remove = async () => {
    if (!current) return
    setBusy(true)
    const r = await send<{ deleted: true }>('DELETE', boxTemplatePath(current.template_id))
    setBusy(false)
    if (!r.ok) return setMsg({ kind: 'error', text: sentence(r.error) })
    const rest = templates.filter((x) => x.template_id !== current.template_id)
    setTemplates(rest); load(rest[0] ?? null); setMsg({ kind: 'ok', text: `Deleted ${current.name}.` })
  }
  const launch = async () => {
    if (!current || !agentId) return
    setBusy(true)
    const r = await send<WbBoxDetail>('POST', '/api/v1/workbench/boxes', { agent_id: agentId, template_id: current.template_id, dry_run: dry })
    setBusy(false)
    if (!r.ok) return setMsg({ kind: 'error', text: sentence(r.error) })
    const b = r.result.box
    setMsg({ kind: 'ok', text: `${b.dry_run ? 'Dry run' : 'Launched'} ${b.box_id} for ${b.agent_id}: ${b.status}.`, href: `/agents?agent=${encodeURIComponent(b.agent_id)}&tab=box` })
  }

  const yaml = remote?.manifest_yaml ?? local.manifest
  return (
    <section className="bb" aria-label="Box Builder and templates">
      <div className="bb-templates card">
        <div className="bb-th"><h2><Box size={16} aria-hidden="true" /> Box templates</h2>
          <button type="button" className="btn sm" onClick={() => load(null)} disabled={!canWrite} title={canWrite ? 'Build a new template' : 'Templates are an admin\'s'}><Plus size={14} aria-hidden="true" /> New</button></div>
        {templatesNote && !templates.length && <p className="muted small">{sentence(templatesNote)}. The builder below still previews a template&apos;s manifests.</p>}
        <ul className="bb-list" role="listbox" aria-label="Saved templates">
          {templates.map((t) => (
            <li key={t.template_id}><button type="button" role="option" aria-selected={t.template_id === sel} className="bb-item" onClick={() => load(t)}>
              <BrandIcon slug="kubernetes" size={16} /><span><b>{t.name}</b><small className="muted">{t.command.join(' ')} · {t.cpu_millicores}m · {t.memory_mb} MiB · {t.egress_policy.replace(/_/g, ' ')}</small></span>
            </button></li>
          ))}
          {!templates.length && <li className="muted small bb-none">No saved template{canWrite ? ' yet: build one and save it' : ''}.</li>}
        </ul>
        <BoxBlueprints blueprints={BOX_STARTER_BLUEPRINTS} onUse={useBlueprint} />
      </div>

      <div className="bb-grid">
        <fieldset className="card bb-form" disabled={busy}>
          <legend className="sr-only">Template</legend>
          <h2>{current ? <>Edit <code>{current.name}</code></> : 'New box template'}</h2>
          <label className="bb-f">Name <input value={draft.name} maxLength={80} onChange={(e) => set('name', e.target.value)} aria-invalid={!!problems.name} /></label>
          {problems.name && <small className="bb-bad">{problems.name}</small>}
          <label className="bb-f">Description <input value={draft.description} maxLength={1000} onChange={(e) => set('description', e.target.value)} /></label>
          <label className="bb-f">Image
            <select value={preset} onChange={(e) => { if (e.target.value !== 'custom') set('base_image', e.target.value) }}>
              {IMAGE_PRESETS.map((p) => <option key={p.image} value={p.image}>{p.label} (digest-pinned)</option>)}
              <option value="custom">Custom @sha256 image…</option>
            </select></label>
          <input className="bb-mono" value={draft.base_image} aria-label="Image reference" spellCheck={false} onChange={(e) => set('base_image', e.target.value.trim())} aria-invalid={!!problems.base_image} />
          {problems.base_image ? <small className="bb-bad">{problems.base_image}</small> : <small className="bb-ok"><Check size={12} aria-hidden="true" /> pinned by digest</small>}
          <label className="bb-f">Keep-alive command (argv, never a shell string)
            <input className="bb-mono" value={argvText} spellCheck={false} aria-invalid={!!problems.command} onChange={(e) => {
              setArgvText(e.target.value)
              try { const v = JSON.parse(e.target.value); set('command', Array.isArray(v) ? v : []) } catch { set('command', []) }
            }} /></label>
          <div className="bb-chips">{COMMAND_PRESETS.map((c) => <button key={c.label} type="button" className="chip" onClick={() => { setArgvText(JSON.stringify(c.argv)); set('command', [...c.argv]) }}>{c.label}</button>)}</div>
          {problems.command && <small className="bb-bad">{problems.command}</small>}
          {(Object.keys(TEMPLATE_BOUNDS) as TemplateBound[]).map((k) => {
            const [lo, hi] = TEMPLATE_BOUNDS[k], ui = BOUND_UI[k]
            return (
              <label key={k} className="bb-range"><span>{ui.label} <strong>{ui.unit(draft[k])}</strong></span>
                <input type="range" min={lo} max={hi} step={ui.step} value={draft[k]} onChange={(e) => set(k, Number(e.target.value))} aria-valuetext={ui.unit(draft[k])} /></label>
            )
          })}
          <div className="bb-f" role="radiogroup" aria-label="Egress policy">Egress policy
            {EGRESS_POLICIES.map((p) => (
              <label key={p} className="bb-radio"><input type="radio" name="egress" checked={draft.egress_policy === p} onChange={() => { set('egress_policy', p as EgressPolicy); if (p !== 'https_allowlist') { setHostsText(''); set('allowed_hosts', []) } }} />{EGRESS_POLICY_LABELS[p]}</label>
            ))}
          </div>
          {draft.egress_policy === 'https_allowlist' && <>
            <label className="bb-f">Allowed hosts (one a line)
              <textarea className="bb-mono" rows={3} value={hostsText} spellCheck={false} onChange={(e) => { setHostsText(e.target.value); set('allowed_hosts', e.target.value.split(/[\s,]+/).filter(Boolean)) }} /></label>
            <small className="muted">A NetworkPolicy cannot name a host: it opens 443 to public addresses only, and the hosts go to the box&apos;s egress proxy as HUB_BOX_ALLOWED_HOSTS.</small>
          </>}
          {problems.allowed_hosts && <small className="bb-bad">{problems.allowed_hosts}</small>}
          {(connectors ?? []).length > 0 && (
            <div className="bb-f">Connectors it is for
              <div className="bb-chips">{(connectors ?? []).map((c) => (
                <label key={c.id} className="chip bb-check"><input type="checkbox" checked={draft.connector_ids.includes(c.id)} onChange={(e) => set('connector_ids', e.target.checked ? [...draft.connector_ids, c.id] : draft.connector_ids.filter((x) => x !== c.id))} />{c.name}</label>
              ))}</div>
            </div>
          )}
          <div className="bb-acts">
            <button type="button" className="btn primary sm" disabled={!canWrite || !valid || busy} onClick={save} title={canWrite ? undefined : 'Saving a template needs loop control on and an admin'}><Save size={14} aria-hidden="true" /> {current ? 'Save changes' : 'Save template'}</button>
            {current && <button type="button" className="btn sm danger" disabled={!canWrite || busy} onClick={remove}><Trash2 size={14} aria-hidden="true" /> Delete</button>}
          </div>
          <div className="bb-launch">
            <h3><Rocket size={15} aria-hidden="true" /> Launch Box from Template</h3>
            <label className="bb-f">Agent
              <select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                {agents.map((a) => <option key={a.agent_id} value={a.agent_id} disabled={a.box_runtime === 'none'}>{a.display_name} ({a.agent_id}){a.box_runtime === 'none' ? ' · no box' : ''}</option>)}
                {!agents.length && <option value="">No workbench agent</option>}
              </select></label>
            <label className="bb-radio"><input type="checkbox" checked={dry} onChange={(e) => setDry(e.target.checked)} /> Dry run (build and record the manifests, apply nothing)</label>
            <button type="button" className="btn primary" disabled={!canWrite || !current || !agentId || busy} onClick={launch}
              title={!current ? 'Save the template first' : canWrite ? undefined : 'Launching needs loop control on and an admin'}><Rocket size={15} aria-hidden="true" /> Launch Box from Template</button>
          </div>
          {msg && <p className={msg.kind === 'ok' ? 'bb-msg ok small' : 'needs small'} role="status">{msg.text}{msg.href && <> <Link href={msg.href}>Watch it</Link></>}</p>}
        </fieldset>

        <div className="card bb-preview">
          <div className="bb-th"><h2><ShieldCheck size={16} aria-hidden="true" /> Hardened Job + NetworkPolicy</h2>
            <button type="button" className="btn sm ghost" onClick={() => { void navigator.clipboard?.writeText(yaml); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} Copy</button></div>
          <p className="muted small">{remote ? <>Built by loop-engine for <code>{remote.agent_id}</code>: <strong>{remote.checks_passed}/{remote.checks_total}</strong> security checks pass.</> : <>Previewed in this browser{agent ? <> for <code>{agent.agent_id}</code></> : ''}; loop-engine builds and checks the real manifests.</>}</p>
          {remote && <ul className="bb-checks">{remote.checklist.map((c) => <li key={c.id} className={c.ok ? 'ok' : 'bad'}>{c.ok ? <Check size={12} aria-hidden="true" /> : <X size={12} aria-hidden="true" />} {c.label}</li>)}</ul>}
          <pre className="bb-yaml" tabIndex={0} aria-label="Manifest YAML"><code>{yaml}</code></pre>
        </div>
      </div>
    </section>
  )
}
