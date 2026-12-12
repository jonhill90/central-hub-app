'use client'
// /connect/* workspace client (IA v4). Each route has ONE crisp top-bar URL-synced ConnectViewSwitcher (?view=...) and no
// duplicate horizontal page-tab strip:
// - /connect (Models & Providers): ?view=models | egress
// - /connect/harnesses (Agent Harnesses): ?view=harnesses | workers
// - /connect/systems (Service Integrations): ?view=integrations | boundaries
// - /connect/extensions (Skills & MCP): ?view=skills | mcp
// - /connect/guardrails (Guardrails & Vault): ?view=budgets | vault
// - /connect/identity (Identity & SSO): ?view=sso | groups | clients
import { PolicyGatePictogram, SpendGauge } from './GuardrailVisuals'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  Cpu,
  KeyRound,
  Lock,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Store,
  Trash2,
  X,
  Zap,
} from 'lucide-react'
import {
  ACPX_HARNESS_CHOICES, COST_RE, KIND_LABELS, PROVIDER_KIND_CHOICES, isHarnessKind, SECRET_STATUS_LABELS, STATUS_LABELS,
  costText, ctx, filterModels, looksLikeKey, money, num, priceText,
  type ConnectTab, type ProviderKind, type ProviderSlot, type WbAgent, type WbModel, type WbProvider, type WorkbenchView,
} from '@/lib/workbench-catalog'
import {
  CONNECT_EXTENSIONS_VIEWS,
  CONNECT_GUARDRAILS_VIEWS,
  CONNECT_HARNESSES_VIEWS,
  CONNECT_MODELS_VIEWS,
  parseConnectExtensionsView,
  parseConnectGuardrailsView,
  parseConnectHarnessesView,
  parseConnectModelsView,
  type ConnectExtensionsView,
  type ConnectGuardrailsView,
  type ConnectHarnessesView,
  type ConnectIdentityView,
  type ConnectModelsView,
  type ConnectSystemsView,
} from '@/lib/connect-views'
import { aiPillar } from '@/lib/connector-pillars'
import { QUICK_HARNESSES, quickModelBody, quickProviderBody, type HarnessView, type QuickHarness } from '@/lib/acpx'
import { LANE_FILTERS, catalogEntry, matchesLane, savedLane, unsavedCatalog, type CatalogEntry, type LaneFilter } from '@/lib/connect-catalog'
import { providerSlug } from '@/lib/brand-icons'
import type { IdentityView } from '@/lib/identity'
import type { SkillSourcesView } from '@/lib/skill-sources'
import type { PaperclipView } from '@/lib/paperclip'
import { ConnectorsTab, MarketplaceTab, McpExtensionsPanel } from './ConnectCapabilities'
import { ConnectIdentity } from './ConnectIdentity'
import { ConnectProviderEgressPanel, ConnectRuntimesGrid } from './ConnectPillars'
import { ConnectViewSwitcher, useUrlSyncedView } from './ConnectViewSwitcher'
import { SkillSourcesPanel } from './SkillSourcesPanel'
import { HarnessWorkersCard } from './HarnessWorkers'
import { BrandTile } from './BrandIcon'
import { modelPath, providerPath, send, sentence } from './workbench-api'
import { VaultKeyField, vaultWritable } from './VaultKeyField'
import { LaneBadge } from './LaneBadge'
import { C1EgressBadge } from './C1EgressBadge'
import { providerC1Egress } from '@/lib/c1-egress'
import { missingModels, modelLane, presetModelBody, type Lane, type OpenWeightPreset } from '@/lib/open-weight'
import { SECRETS_API, maskedHint, secretPath, storedInVault, vaultRef, type VaultStored, type VaultView } from '@/lib/vault'

const READ_ONLY = 'Read-only: changes need loop control on and an admin (lab-admins)'
const ADMIN_ONLY = 'Quick Connect needs loop control on and an admin (lab-admins)'

type Feedback = { kind: 'ok' | 'error'; text: string } | null
interface ProviderForm { mode: 'create' | 'edit'; provider_id: string; display_name: string; kind: ProviderKind; base_url: string; secret_ref: string; key_hint: string; lane: Exclude<Lane, 'subscription'> }

const formFor = (p: WbProvider | ProviderSlot, mode: ProviderForm['mode']): ProviderForm => ({
  mode, provider_id: p.provider_id, display_name: p.display_name, kind: p.kind, base_url: p.base_url,
  secret_ref: p.secret_ref ?? '', key_hint: 'key_hint' in p ? p.key_hint ?? '' : '', lane: 'lane' in p && p.lane === 'open_weight_fast' ? 'open_weight_fast' : 'api',
})
/** Spec 0047: an open-weight preset as the provider form, its lane open_weight_fast; a local server names no key. */
export const presetForm = (p: OpenWeightPreset): ProviderForm => ({
  mode: 'create', provider_id: p.provider_id, display_name: p.display_name, kind: p.kind, base_url: p.base_url,
  secret_ref: p.keyed ? `vault:providers/${p.provider_id}` : '', key_hint: '', lane: 'open_weight_fast',
})
const BLANK: ProviderForm = { mode: 'create', provider_id: '', display_name: '', kind: 'openai_compatible', base_url: 'https://', secret_ref: 'openbao:c1/providers/', key_hint: '', lane: 'api' }

/** The status as a pill: connected, auth required (spec 0040: it answered 401 or 403 to a probe that sends no key),
 *  not connected, degraded or unknown, each its own look. */
function ProviderStatusPill({ status }: { status: WbProvider['status'] | 'unsaved' }) {
  const title = status === 'auth_required' ? 'The provider answered and asks for a key; the probe never sends one, so this is not "connected".' : undefined
  return <span className={`wb-pill ps-${status}`} title={title}><span className="wb-dot" aria-hidden="true" />{status === 'unsaved' ? 'not saved' : STATUS_LABELS[status]}</span>
}

const HARNESS_OFF: HarnessView = { state: 'off', workers: null, note: null }
const VAULT_OFF: VaultView = { state: 'off', status: null, note: null }

/** The vault's status with a reference added (a key stored) or taken out (a key removed), as the page now knows it. */
export function withRef(v: VaultView, ref: string, present: boolean): VaultView {
  if (!v.status) return v
  const refs = v.status.refs.filter((r) => r !== ref)
  return { ...v, status: { ...v.status, refs: present ? [...refs, ref].sort() : refs } }
}

type Probe = { status: WbProvider['status']; latency_ms: number | null; reason: string | null; checked_at: string; harness?: string; workers_online?: number }
const probeText = (id: string, r: Probe) => {
  const workers = r.workers_online !== undefined ? `, ${r.workers_online} ${r.harness ?? 'acpx'} worker${r.workers_online === 1 ? '' : 's'} online` : ''
  return `${id}: ${STATUS_LABELS[r.status]}${r.latency_ms !== null ? `, ${r.latency_ms} ms` : ''}${workers}${r.reason ? ` (${r.reason})` : ''}`
}
const byProvider = (a: WbModel, b: WbModel) => a.provider_id.localeCompare(b.provider_id) || a.model_id.localeCompare(b.model_id)

export function ConnectClient({
  view,
  harness = HARNESS_OFF,
  vault: initialVault = VAULT_OFF,
  initialTab,
  initialModal,
  initialModelsView = 'models',
  initialHarnessesView = 'harnesses',
  initialSystemsView = 'integrations',
  initialIdentityView = 'sso',
  initialExtensionsView = 'skills',
  initialGuardrailsView = 'budgets',
  identity,
  sources,
  paperclip,
  lead,
  tail,
}: {
  view: WorkbenchView
  harness?: HarnessView
  vault?: VaultView
  initialTab: ConnectTab
  initialModal?: boolean
  initialModelsView?: ConnectModelsView
  initialHarnessesView?: ConnectHarnessesView
  initialSystemsView?: ConnectSystemsView
  initialIdentityView?: ConnectIdentityView
  initialExtensionsView?: ConnectExtensionsView
  initialGuardrailsView?: ConnectGuardrailsView
  /** Spec 0049: the sign-in settings and viewer, for Identity & SSO. */
  identity?: IdentityView
  /** Spec 0049: the skill source registry's first read, for Skills & MCP. */
  sources?: SkillSourcesView
  /** Spec 0059: Paperclip's status, for Service Integrations. */
  paperclip?: PaperclipView
  /** Compact section summary strip above the view switcher, and optional trailing slot. */
  lead?: ReactNode
  tail?: ReactNode
}) {
  const live = view.state === 'on'
  const [vault, setVault] = useState<VaultView>(initialVault)
  const [providers, setProviders] = useState<WbProvider[]>(view.providers ?? [])
  const [models, setModels] = useState<WbModel[]>(view.models ?? [])
  const [form, setForm] = useState<ProviderForm | null>(initialModal && view.canWrite && (initialTab === 'models' || initialTab === 'harnesses') ? BLANK : null)
  const [fb, setFb] = useState<Feedback>(null)
  const [modelsView, setModelsView] = useUrlSyncedView<ConnectModelsView>(
    initialModelsView,
    parseConnectModelsView,
    'models',
  )
  const [harnessesView, setHarnessesView] = useUrlSyncedView<ConnectHarnessesView>(
    initialHarnessesView,
    parseConnectHarnessesView,
    'harnesses',
  )
  const [extensionsView, setExtensionsView] = useUrlSyncedView<ConnectExtensionsView>(
    initialExtensionsView,
    parseConnectExtensionsView,
    'skills',
  )
  const tab = initialTab
  const onVault = (ref: string, present: boolean) => setVault((v) => withRef(v, ref, present))
  const putProvider = (p: WbProvider) => setProviders((ps) => (ps.some((x) => x.provider_id === p.provider_id) ? ps.map((x) => (x.provider_id === p.provider_id ? p : x)) : [...ps, p].sort((a, b) => a.provider_id.localeCompare(b.provider_id))))
  const putModel = (m: WbModel) => setModels((ms) => [...ms.filter((x) => x.model_id !== m.model_id), m].sort(byProvider))

  const modelsTabs = CONNECT_MODELS_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    badge: v.id === 'models' ? (live && view.providers ? providers.length : undefined) : (live && view.providers ? providers.length : undefined),
  }))

  const savedHarnesses = providers.filter((p) => isHarnessKind(p.kind)).length
  const harnessesTabs = CONNECT_HARNESSES_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    badge:
      v.id === 'harnesses'
        ? live && view.providers ? `${savedHarnesses}/${QUICK_HARNESSES.length}` : QUICK_HARNESSES.length
        : harness.state === 'on' && harness.workers ? `${harness.workers.online}/${harness.workers.count}` : undefined,
  }))

  const market = view.marketplace
  const extensionsTabs = CONNECT_EXTENSIONS_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    badge:
      v.id === 'skills'
        ? market ? market.skills : undefined
        : market ? market.items.length - market.skills : undefined,
  }))

  return (
    <>
      {!live && (
        <p className="needs" role="status"><strong>Not connected.</strong> {view.state === 'off'
          ? 'Loop control is off: LOOP_ENGINE_API_URL is not set, so no provider, model, connector or usage can be read or saved. The slots, templates and pinned skills below show what can be connected.'
          : 'Sign in to read the workbench.'}</p>
      )}
      {live && !view.canWrite && <p className="needs" role="status"><strong>Read-only.</strong> Connecting, testing and switching models need an admin (lab-admins).</p>}
      {fb && <p className={`wb-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>}
      {lead}

      {tab === 'models' && (
        <>
          <ConnectViewSwitcher
            tabs={modelsTabs}
            active={modelsView}
            onSelect={setModelsView}
            ariaLabel="Models and providers views"
            idPrefix="cx-ai"
            testId="connect-view-switcher"
          />
          <div
            role="tabpanel"
            id={`cx-ai-panel-${modelsView}`}
            aria-labelledby={`cx-ai-tab-${modelsView}`}
            className="cx-view-panel hub-sf-scroll"
            data-view-panel={modelsView}
          >
            {modelsView === 'models' && (
              <>
                <ProvidersGrid
                  view={view}
                  harness={harness}
                  vault={vault}
                  providers={providers}
                  models={models}
                  setProviders={setProviders}
                  setModels={setModels}
                  putProvider={putProvider}
                  putModel={putModel}
                  onForm={setForm}
                  setFb={setFb}
                  foldUnsavedWhenSaved
                />
                <section className="wb-cpanel cx-models" aria-labelledby="cx-models-title">
                  <div className="cx-panel-h"><h2 id="cx-models-title"><Cpu size={17} aria-hidden="true" />Available Models <span className="wb-count">{live ? models.length : '—'}</span></h2></div>
                  <div className="wb-cbody"><ModelsTab live={live} note={view.notes.models ?? null} providers={providers} models={models} setModels={setModels} canWrite={view.canWrite} /></div>
                </section>
              </>
            )}

            {modelsView === 'egress' && (
              <ConnectProviderEgressPanel providers={providers} />
            )}
          </div>
        </>
      )}
      {tab === 'harnesses' && (
        <>
          <ConnectViewSwitcher
            tabs={harnessesTabs}
            active={harnessesView}
            onSelect={setHarnessesView}
            ariaLabel="Agent harnesses views"
            idPrefix="cx-hrn"
            testId="harnesses-view-switcher"
          />
          <div
            role="tabpanel"
            id={`cx-hrn-panel-${harnessesView}`}
            aria-labelledby={`cx-hrn-tab-${harnessesView}`}
            className="cx-view-panel hub-sf-scroll"
            data-view-panel={harnessesView}
          >
            {harnessesView === 'harnesses' && (
              <div data-testid="connect-harnesses-view">
                <ProvidersGrid
                  view={view}
                  harness={harness}
                  vault={vault}
                  providers={providers}
                  models={models}
                  setProviders={setProviders}
                  setModels={setModels}
                  putProvider={putProvider}
                  putModel={putModel}
                  onForm={setForm}
                  setFb={setFb}
                  fixedLane="subscription"
                  heading="Subscription & CLI Harnesses"
                />
                <ConnectRuntimesGrid
                  ai={aiPillar({ ...view, providers }, harness)}
                  canTest={live && view.canWrite}
                />
              </div>
            )}
            {harnessesView === 'workers' && (
              <div data-testid="connect-workers-view">
                <HarnessWorkersCard harness={harness} />
              </div>
            )}
          </div>
        </>
      )}
      {tab === 'identity' && <ConnectIdentity view={view} identity={identity} initialView={initialIdentityView} />}
      {tab === 'connectors' && (
        <ConnectorsTab
          view={view}
          vault={vault}
          onVault={onVault}
          paperclip={paperclip}
          initialView={initialSystemsView}
        />
      )}
      {tab === 'marketplace' && (
        <>
          <ConnectViewSwitcher
            tabs={extensionsTabs}
            active={extensionsView}
            onSelect={setExtensionsView}
            ariaLabel="Skills and MCP views"
            idPrefix="cx-ext"
            testId="extensions-view-switcher"
          />
          <div
            role="tabpanel"
            id={`cx-ext-panel-${extensionsView}`}
            aria-labelledby={`cx-ext-tab-${extensionsView}`}
            className="cx-view-panel hub-sf-scroll"
            data-view-panel={extensionsView}
          >
            {extensionsView === 'skills' && (
              <>
                <SkillSourcesPanel view={sources} />
                <section className="wb-cpanel cx-market" aria-labelledby="cx-market-title">
                  <div className="cx-panel-h"><h2 id="cx-market-title"><Store size={17} aria-hidden="true" />Bundled marketplace</h2></div>
                  <div className="wb-cbody"><MarketplaceTab view={view} /></div>
                </section>
              </>
            )}
            {extensionsView === 'mcp' && <McpExtensionsPanel view={view} />}
          </div>
        </>
      )}
      {tab === 'policies' && <GuardrailsSection view={view} vault={vault} initialView={initialGuardrailsView} />}
      {tail}

      {form && <ProviderModal form={form} vault={vault} onVault={onVault} onClose={() => setForm(null)}
        onChanged={putProvider}
        onSaved={(p, note) => { putProvider(p); setForm(null); setFb(note ?? { kind: 'ok', text: `Saved ${p.provider_id}. Test it to see if it answers.` }) }} />}
    </>
  )
}

/** Spec 0049: the Providers & Harnesses grid: the saved providers, then what can be connected and is not, each once,
 *  narrowed by the lane filter (or locked to a specific lane such as subscription harnesses). */
function ProvidersGrid({
  view,
  harness,
  vault,
  providers,
  models,
  setProviders,
  setModels,
  putProvider,
  putModel,
  onForm,
  setFb,
  fixedLane,
  heading,
  foldUnsavedWhenSaved = false,
}: {
  view: WorkbenchView
  harness: HarnessView
  vault: VaultView
  providers: WbProvider[]
  models: WbModel[]
  setProviders: (f: (p: WbProvider[]) => WbProvider[]) => void
  setModels: (f: (m: WbModel[]) => WbModel[]) => void
  putProvider: (p: WbProvider) => void
  putModel: (m: WbModel) => void
  onForm: (f: ProviderForm) => void
  setFb: (f: Feedback) => void
  fixedLane?: LaneFilter
  heading?: string
  foldUnsavedWhenSaved?: boolean
}) {
  const live = view.state === 'on'
  const canWrite = view.canWrite
  const [laneState, setLane] = useState<LaneFilter>(fixedLane ?? 'all')
  const lane = fixedLane ?? laneState
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const admin = harness.state === 'on'
  const serving = (h: string) => (harness.workers?.workers ?? []).filter((w) => w.harnesses.includes(h as never) && (w.state === 'online' || w.state === 'busy')).length
  const unsaved = unsavedCatalog(providers)
  const saved = providers.map((p) => ({ p, ...savedLane(p) }))
  const count = (f: LaneFilter) => saved.filter((x) => matchesLane(x, f)).length + unsaved.filter((e) => matchesLane(e, f)).length
  const shownSaved = saved.filter((x) => matchesLane(x, lane))
  const shownUnsaved = unsaved.filter((e) => matchesLane(e, lane))

  async function test(id: string) {
    setBusy(`test:${id}`); setFb(null)
    const r = await send<Probe>('POST', `${providerPath(id)}/test`, {})
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setProviders((ps) => ps.map((p) => (p.provider_id === id ? { ...p, status: r.result.status, latency_ms: r.result.latency_ms, last_checked_at: r.result.checked_at } : p)))
    // Spec 0044: a subscription harness's probe counts the workers online for it.
    setFb({ kind: r.result.status === 'connected' ? 'ok' : 'error', text: probeText(id, r.result) })
  }
  async function removeProvider(id: string) {
    setBusy(`rm:${id}`); setFb(null)
    const r = await send('DELETE', providerPath(id))
    setBusy(null); setConfirm(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setProviders((ps) => ps.filter((p) => p.provider_id !== id))
    setModels((ms) => ms.filter((m) => m.provider_id !== id))
    setFb({ kind: 'ok', text: `Removed ${id} and its models.` })
  }
  /** Spec 0047: an open-weight preset's suggested models, added to its saved provider with one button. */
  async function addModels(p: OpenWeightPreset) {
    setBusy(`models:${p.provider_id}`); setFb(null)
    let added = 0
    for (const model of missingModels(p, models)) {
      const r = await send<{ model: WbModel }>('POST', '/api/v1/workbench/models', presetModelBody(p, model))
      if (!r.ok) { setBusy(null); setFb({ kind: 'error', text: `${model.model_id}: ${sentence(r.error)}` }); return }
      putModel(r.result.model); added += 1
    }
    setBusy(null); setFb({ kind: 'ok', text: `Added ${added} model${added === 1 ? '' : 's'} of ${p.display_name}.` })
  }
  /** Spec 0044: a subscription's Quick Connect: its acpx_harness provider (no key) and its default model. */
  async function quickConnect(q: QuickHarness) {
    setBusy(`quick:${q.provider_id}`); setFb(null)
    if (!providers.some((p) => p.provider_id === q.provider_id)) {
      const r = await send<{ provider: WbProvider }>('POST', '/api/v1/workbench/providers', quickProviderBody(q))
      if (!r.ok) { setBusy(null); setFb({ kind: 'error', text: sentence(r.status === 409 ? `a provider ${q.provider_id} already exists` : r.error) }); return }
      putProvider(r.result.provider)
    }
    if (!models.some((m) => m.model_id === q.model_id)) {
      const m = await send<{ model: WbModel }>('POST', '/api/v1/workbench/models', quickModelBody(q))
      if (m.ok) putModel(m.result.model)
      else if (m.status !== 409) { setBusy(null); setFb({ kind: 'error', text: `${q.display_name} is saved, but its model ${q.model_id} is not: ${m.error}.` }); return }
    }
    setBusy(null)
    setFb({ kind: 'ok', text: `Connected ${q.display_name}: give an agent ${q.model_id} in Studio to chat through ${q.harness}.` })
  }

  const renderSavedCard = ({ p, lane: l }: (typeof shownSaved)[number]) => {
    const entry = catalogEntry(p.provider_id)
    const preset = entry?.origin === 'preset' ? entry.preset : null
    const missing = preset ? missingModels(preset, models) : []
    const quick = entry?.origin === 'harness' ? entry.harness : null
    return (
      <article key={p.provider_id} className="wb-pv" data-lane={l}>
        <div className="wb-pv-top">
          <BrandTile slug={providerSlug(p)} />
          <span className="wb-pv-t"><b>{p.display_name}</b><small>{KIND_LABELS[p.kind]} · {p.provider_id}</small></span>
          <ProviderStatusPill status={p.status} />
        </div>
        <p className="wb-pv-lane"><LaneBadge lane={l} tokens_per_sec={p.tokens_per_sec} /></p>
        <C1EgressBadge egress={p.c1_egress ?? providerC1Egress(p.kind, p.base_url, {})} showReachable={p.kind === 'openai_compatible'} />
        <dl className="wb-pv-meta">
          <div><dt>Latency</dt><dd>{p.latency_ms !== null ? `${num(p.latency_ms)} ms` : p.last_checked_at ? 'No answer' : 'Not tested'}</dd></div>
          <div><dt>Speed</dt><dd>{typeof p.tokens_per_sec === 'number' ? `${p.tokens_per_sec >= 100 ? Math.round(p.tokens_per_sec) : p.tokens_per_sec.toFixed(1)} tok/s` : 'Not measured'}</dd></div>
          <div><dt>Models</dt><dd>{models.filter((m) => m.provider_id === p.provider_id).length}</dd></div>
          <div><dt>Enabled</dt><dd>{p.enabled ? 'yes' : 'no'}</dd></div>
        </dl>
        <p className="wb-pv-key" title={p.secret_ref ?? undefined}><KeyRound size={13} aria-hidden="true" />{storedInVault(p.secret_ref, vault.status) && <span className="vault-pill">In vault</span>}<code>{isHarnessKind(p.kind) ? p.base_url : p.secret_ref ?? 'no secret_ref'}</code>{p.key_hint && <span className="wb-hintkey">{p.key_hint}</span>}
          {p.secret_status && <span className={`wb-tag wb-secret ${['ready', 'not_required', 'subscription_harness'].includes(p.secret_status) ? 'ok' : 'warn'}`} title="Whether loop-engine can find this provider's key now (spec 0038)">{SECRET_STATUS_LABELS[p.secret_status]}</span>}</p>
        <div className="wb-pv-foot">
          <button type="button" className="btn sm" disabled={!canWrite || busy !== null} title={canWrite ? 'Probe the provider\'s model list once, with no key' : READ_ONLY} onClick={() => test(p.provider_id)}><RefreshCw size={14} aria-hidden="true" />{busy === `test:${p.provider_id}` ? 'Testing…' : 'Test'}</button>
          <button type="button" className="btn sm" disabled={!canWrite} title={canWrite ? undefined : READ_ONLY} onClick={() => onForm(formFor(p, 'edit'))}>Configure</button>
          {preset && missing.length > 0 && <button type="button" className="btn sm" disabled={!canWrite || busy !== null} title={canWrite ? missing.map((m) => m.model_id).join(', ') : READ_ONLY} onClick={() => addModels(preset)}><Plus size={14} aria-hidden="true" />{busy === `models:${p.provider_id}` ? 'Adding…' : `Add ${missing.length} suggested model${missing.length === 1 ? '' : 's'}`}</button>}
          {quick && !models.some((m) => m.model_id === quick.model_id) && <button type="button" className="btn sm" disabled={!canWrite || busy !== null} title={canWrite ? `Add ${quick.model_id}` : ADMIN_ONLY} onClick={() => quickConnect(quick)}><Zap size={14} aria-hidden="true" />Add model</button>}
          {confirm === p.provider_id ? (
            <>
              <button type="button" className="btn sm danger" disabled={busy !== null} onClick={() => removeProvider(p.provider_id)}>Remove with models</button>
              <button type="button" className="btn sm" onClick={() => setConfirm(null)}>Keep</button>
            </>
          ) : <button type="button" className="wb-ibtn x" disabled={!canWrite} aria-label={`Remove ${p.provider_id}`} title={canWrite ? 'Remove' : READ_ONLY} onClick={() => setConfirm(p.provider_id)}><Trash2 size={15} aria-hidden="true" /></button>}
        </div>
      </article>
    )
  }

  const renderUnsavedCards = () =>
    shownUnsaved.map((e) => (
      <OfferCard
        key={e.provider_id}
        e={e}
        canWrite={canWrite}
        busy={busy}
        admin={admin}
        serving={serving}
        onConnect={() => (e.origin === 'slot' ? onForm(formFor(e.slot, 'create')) : e.origin === 'preset' ? onForm(presetForm(e.preset)) : quickConnect(e.harness))}
      />
    ))

  const shouldFoldUnsaved = foldUnsavedWhenSaved && shownSaved.length > 0 && shownUnsaved.length > 0

  return (
    <section className="cx-providers" aria-labelledby="cx-pv-title">
      <div className="wb-cx-head">
        {heading ? (
          <h2 id="cx-pv-title">{heading} <span className="wb-count">{live && view.providers ? `${shownSaved.length} saved` : '—'}</span></h2>
        ) : (
          <h2 id="cx-pv-title">Providers &amp; Harnesses <span className="wb-count">{live && view.providers ? `${providers.length} saved` : '—'}</span></h2>
        )}
        <button type="button" className="btn primary sm" disabled={!canWrite} title={canWrite ? 'Connect or configure a provider' : READ_ONLY} onClick={() => onForm(BLANK)}><Plus size={15} aria-hidden="true" />Connect / Configure Provider</button>
      </div>
      {!fixedLane && (
        <div className="wb-chips cx-lanes" role="group" aria-label="Lane">
          {LANE_FILTERS.map((f) => <button key={f.id} type="button" className="wb-chip" aria-pressed={lane === f.id} data-lane-filter={f.id} onClick={() => setLane(f.id)}>{f.label}<span className="wb-n">{count(f.id)}</span></button>)}
        </div>
      )}
      {view.notes.providers && <p className="needs">The providers cannot be read: {view.notes.providers}.</p>}

      {shouldFoldUnsaved ? (
        <>
          <div className="wb-pvgrid">{shownSaved.map(renderSavedCard)}</div>
          <details className="cx-catalog-fold">
            <summary className="cx-catalog-sum">Connect from provider &amp; harness catalog ({shownUnsaved.length} available)</summary>
            <div className="wb-pvgrid cx-catalog-grid">{renderUnsavedCards()}</div>
          </details>
        </>
      ) : (
        <div className="wb-pvgrid">
          {shownSaved.map(renderSavedCard)}
          {renderUnsavedCards()}
        </div>
      )}

      {count(lane) === 0 && <p className="wb-empty-s">No provider in this lane.</p>}
    </section>
  )
}

/** One provider that can be connected and is not: its mark, lane, key (or none) and its one action. */
function OfferCard({ e, canWrite, busy, admin, serving, onConnect }: {
  e: CatalogEntry; canWrite: boolean; busy: string | null; admin: boolean; serving: (h: string) => number; onConnect: () => void
}) {
  const harness = e.origin === 'harness' ? e.harness : null
  const key = e.origin === 'harness' ? e.base_url : e.origin === 'preset' ? (e.preset.keyed ? `vault:providers/${e.provider_id}` : 'no key needed') : e.slot.secret_ref || 'no key needed'
  const n = harness ? serving(harness.harness) : 0
  return (
    <article className="wb-pv off" data-lane={e.lane} data-entry={e.origin} {...(e.origin === 'preset' ? { 'data-preset': e.provider_id } : {})}>
      <div className="wb-pv-top">
        <BrandTile slug={providerSlug(e)} />
        <span className="wb-pv-t"><b>{e.display_name}</b><small>{e.hint}</small></span>
        <ProviderStatusPill status="unsaved" />
      </div>
      <p className="wb-pv-lane"><LaneBadge lane={e.lane} />{e.local && <span className="wb-tag">local</span>}{harness && <span className={`hx-state ${admin ? (n ? 's-online' : 's-offline') : 's-unknown'}`}>{admin ? `${n} worker${n === 1 ? '' : 's'}` : 'workers: admin only'}</span>}</p>
      <p className="wb-pv-key"><KeyRound size={13} aria-hidden="true" /><code>{key}</code>{harness && <span className="wb-tag wb-secret ok">Subscription · no key</span>}</p>
      {e.origin === 'preset' && <p className="ow-models">{e.preset.models.map((x) => <code key={x.model_id} className="wb-cap">{x.model_id}</code>)}</p>}
      <div className="wb-pv-foot">
        {harness
          ? <button type="button" className="btn sm primary" disabled={!canWrite || busy !== null} title={canWrite ? `Save ${harness.provider_id} and ${harness.model_id}` : ADMIN_ONLY} onClick={onConnect}><Zap size={14} aria-hidden="true" />{busy === `quick:${e.provider_id}` ? 'Connecting…' : 'Quick Connect'}</button>
          : <button type="button" className="btn sm" disabled={!canWrite} title={canWrite ? `Connect ${e.display_name}` : READ_ONLY} onClick={onConnect}><Plug size={14} aria-hidden="true" />Connect</button>}
      </div>
    </article>
  )
}

/** Spec 0049 + IA v4: Guardrails & Vault split into two single-screen views (?view=budgets|vault) so Secret Vault has one
 *  canonical home covering both vault:providers/* and vault:connectors/* references (never a secret value). */
function GuardrailsSection({
  view,
  vault,
  initialView = 'budgets',
}: {
  view: WorkbenchView
  vault: VaultView
  initialView?: ConnectGuardrailsView
}) {
  const [activeView, setActiveView] = useUrlSyncedView<ConnectGuardrailsView>(
    initialView,
    parseConnectGuardrailsView,
    'budgets',
  )
  const st = vault.status
  const BACKENDS = [
    { id: 'k8s-secret', label: 'Kubernetes Secret', note: 'one Secret in loop-engine\'s namespace, written through the API' },
    { id: 'openbao', label: 'OpenBao', note: 'a KV v2 mount on the OpenBao server' },
    { id: 'file', label: 'File', note: 'a folder of files only loop-engine reads (a local or test setup)' },
  ] as const
  const tabs = CONNECT_GUARDRAILS_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    badge: v.id === 'vault' ? (st ? st.refs.length : undefined) : (view.state === 'on' && view.agents ? view.agents.length : undefined),
  }))

  return (
    <>
      <ConnectViewSwitcher
        tabs={tabs}
        active={activeView}
        onSelect={setActiveView}
        ariaLabel="Guardrails and vault views"
        idPrefix="cx-grd"
        testId="guardrails-view-switcher"
      />
      <div
        role="tabpanel"
        id={`cx-grd-panel-${activeView}`}
        aria-labelledby={`cx-grd-tab-${activeView}`}
        className="cx-view-panel hub-sf-scroll"
        data-view-panel={activeView}
      >
        {activeView === 'budgets' && (
          <section className="wb-cpanel" data-testid="guardrails-budgets-view" aria-labelledby="cx-pol-title">
            <div className="cx-panel-h"><h2 id="cx-pol-title"><Activity size={17} aria-hidden="true" />Policy limits &amp; daily spend</h2></div>
            <div className="wb-cbody"><PoliciesTab view={view} /></div>
          </section>
        )}
        {activeView === 'vault' && (
          <section className="wb-cpanel cx-vault" data-testid="guardrails-vault-view" aria-labelledby="cx-vault-title">
            <div className="cx-panel-h"><h2 id="cx-vault-title"><Lock size={17} aria-hidden="true" />Secret Vault <span className="wb-tag ok">write-only</span></h2></div>
            <div className="wb-cbody">
              <p className="muted small">A key typed into a provider or connector form goes to loop-engine&apos;s vault and comes back only as its reference (vault:providers/&lt;id&gt;, vault:connectors/&lt;id&gt;) and a masked hint. No page, row or log ever holds the value.</p>
              {vault.state === 'off' && <p className="needs"><strong>Not connected.</strong> Loop control is off, so the vault&apos;s backend cannot be read.</p>}
              {vault.state === 'signed_out' && <p className="needs">Sign in to read the vault&apos;s status.</p>}
              {vault.state === 'viewer' && <p className="needs" role="status"><strong>An admin&apos;s.</strong> The vault&apos;s status is shown to admins (lab-admins) only.</p>}
              {vault.state === 'on' && !st && <p className="needs">The vault cannot be read: {vault.note ?? 'loop-engine could not be reached'}.</p>}
              <div className="cx-vault-grid">
                {BACKENDS.map((b) => (
                  <div key={b.id} className={`cx-vault-b${st?.backend === b.id ? ' on' : ''}`} data-backend={b.id}>
                    <b>{b.label}</b><small className="muted">{b.note}</small>
                    <span className={`wb-tag${st?.backend === b.id ? ' ok' : ''}`}>{st?.backend === b.id ? (st.writable ? 'in use · writable' : 'in use · read-only') : st ? 'not used' : '—'}</span>
                  </div>
                ))}
              </div>
              {st && <p className="cx-vault-refs"><KeyRound size={13} aria-hidden="true" />{st.backend === 'disabled' ? 'The vault is disabled: keys are named by openbao: or env: references only.' : `${st.refs.length} reference${st.refs.length === 1 ? '' : 's'} held`}{st.refs.slice(0, 16).map((r) => <code key={r}>{r}</code>)}</p>}
            </div>
          </section>
        )}
      </div>
    </>
  )
}

function ProviderModal({ form, vault, onVault, onClose, onSaved, onChanged }: {
  form: ProviderForm; vault: VaultView; onVault: (ref: string, present: boolean) => void; onClose: () => void
  onSaved: (p: WbProvider, note?: Feedback) => void; onChanged: (p: WbProvider) => void
}) {
  // Spec 0045: with the vault writable, a new provider starts with no reference: the key field fills it, and a custom
  // one is the Advanced disclosure's.
  const [f, setF] = useState(() => (vaultWritable(vault) && form.mode === 'create' ? { ...form, secret_ref: '' } : form))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // Spec 0045: the key typed into the password field, held only until Save & Test sends it, and cleared then.
  const [key, setKey] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const writable = vaultWritable(vault)
  const slug = f.provider_id.trim()
  const ownRef = slug ? vaultRef('providers', slug) : 'vault:providers/<id>'
  const stored = !replacing && f.secret_ref === ownRef && storedInVault(f.secret_ref, vault.status)
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => {
    first.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const set = <K extends keyof ProviderForm>(k: K, v: ProviderForm[K]) => { setF((x) => ({ ...x, [k]: v })); setErr(null) }
  const harness = isHarnessKind(f.kind)
  /** Spec 0044: a subscription harness's base_url is one of the acpx:// harnesses and it has no key; leaving it, https. */
  const setKind = (kind: ProviderKind) => {
    setF((x) => ({ ...x, kind, ...(isHarnessKind(kind) ? { base_url: x.base_url.startsWith('acpx://') ? x.base_url : `acpx://${ACPX_HARNESS_CHOICES[0]}`, secret_ref: '', key_hint: '' } : x.base_url.startsWith('acpx://') ? { base_url: 'https://' } : {}) }))
    setErr(null)
  }
  async function save(andTest: boolean) {
    const typed = writable && !harness ? key : ''
    setKey('') // spec 0045: the key leaves the page's state now, whatever happens next
    if (!harness && (looksLikeKey(f.secret_ref) || looksLikeKey(f.key_hint))) { setErr('That looks like a key. Raw API keys are never sent or stored: name where it is kept instead.'); return }
    let secretRef = harness ? null : f.secret_ref.trim() || null
    let keyHint = harness ? null : f.key_hint.trim() || null
    setBusy(true); setErr(null)
    if (typed) {
      if (!slug) { setBusy(false); setErr('Name the provider ID first: the key is kept under it.'); return }
      const s = await send<VaultStored>('POST', SECRETS_API, { namespace: 'providers', slug, value: typed })
      if (!s.ok) { setBusy(false); setErr(`The key was not saved: ${s.error}. Type it again to retry.`); return }
      secretRef = s.result.secret_ref; keyHint = maskedHint(s.result.hint)
      onVault(secretRef, true); setReplacing(false)
      setF((x) => ({ ...x, secret_ref: secretRef ?? '', key_hint: keyHint ?? '' }))
    }
    const body: Record<string, unknown> = { display_name: f.display_name.trim(), kind: f.kind, base_url: f.base_url.trim(), secret_ref: secretRef, key_hint: keyHint }
    // Spec 0047: the lane, sent for any provider but a harness (whose lane is always subscription).
    if (!harness) body.lane = f.lane
    if (f.mode === 'create') body.provider_id = slug
    const r = f.mode === 'create'
      ? await send<{ provider: WbProvider }>('POST', '/api/v1/workbench/providers', body)
      : await send<{ provider: WbProvider }>('PUT', providerPath(f.provider_id), body)
    if (!r.ok) { setBusy(false); setErr(sentence(r.status === 409 ? `a provider ${f.provider_id} already exists` : r.error)); return }
    const saved = r.result.provider
    if (!andTest) { setBusy(false); onSaved(saved); return }
    const t = await send<Probe>('POST', `${providerPath(saved.provider_id)}/test`, {})
    setBusy(false)
    if (!t.ok) { onSaved(saved, { kind: 'error', text: `Saved ${saved.provider_id}${typed ? ' with its key in the vault' : ''}, but the test failed: ${t.error}` }); return }
    onSaved({ ...saved, status: t.result.status, latency_ms: t.result.latency_ms, last_checked_at: t.result.checked_at },
      { kind: t.result.status === 'connected' ? 'ok' : 'error', text: `Saved${typed ? ' with its key in the vault' : ''}. ${probeText(saved.provider_id, t.result)}` })
  }
  /** Spec 0045: take the key out of the vault, then the reference off a saved provider. */
  async function removeKey() {
    setRemoving(true); setErr(null)
    const d = await send('DELETE', secretPath('providers', slug))
    if (!d.ok) { setRemoving(false); setErr(`The key was not removed: ${d.error}`); return }
    onVault(ownRef, false)
    setF((x) => ({ ...x, secret_ref: '', key_hint: '' }))
    if (f.mode === 'edit') {
      const r = await send<{ provider: WbProvider }>('PUT', providerPath(f.provider_id), { secret_ref: null, key_hint: null })
      if (r.ok) onChanged(r.result.provider)
      else setErr(`The key is out of the vault, but the provider still names it: ${r.error}`)
    }
    setRemoving(false)
  }
  return (
    <>
      <div className="wb-scrim" onClick={onClose} />
      <div className="wb-modal-wrap">
        <div className="wb-modal" role="dialog" aria-modal="true" aria-labelledby="wb-pm-title">
          <header className="wb-sh">
            <span className="icon-box"><Plug size={20} aria-hidden="true" /></span>
            <div><h2 id="wb-pm-title">{f.mode === 'create' ? 'Connect a provider' : `Configure ${f.provider_id}`}</h2><small className="muted">Saved in loop-engine&apos;s workbench; test it after saving.</small></div>
            <button type="button" className="wb-ibtn" aria-label="Close" onClick={onClose}><X size={18} aria-hidden="true" /></button>
          </header>
          <form className="wb-sb" onSubmit={(e) => { e.preventDefault(); save(writable && !harness) }}>
            <div className="wb-frow">
              <label className="wb-fld"><span>Provider ID</span><input ref={first} value={f.provider_id} disabled={f.mode === 'edit'} maxLength={64} onChange={(e) => set('provider_id', e.target.value)} placeholder="my-gateway" spellCheck={false} autoCapitalize="none" /></label>
              <label className="wb-fld"><span>Display Name</span><input value={f.display_name} maxLength={128} onChange={(e) => set('display_name', e.target.value)} placeholder="My Gateway" /></label>
            </div>
            <div className="wb-frow">
              <label className="wb-fld"><span>Kind</span><select value={f.kind} onChange={(e) => setKind(e.target.value as ProviderKind)}>{PROVIDER_KIND_CHOICES.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}</select></label>
              {harness ? (
                <label className="wb-fld"><span>Harness</span><select value={f.base_url} onChange={(e) => set('base_url', e.target.value)}>{ACPX_HARNESS_CHOICES.map((h) => <option key={h} value={`acpx://${h}`}>acpx://{h}</option>)}</select></label>
              ) : <label className="wb-fld"><span>Base URL</span><input value={f.base_url} maxLength={512} onChange={(e) => set('base_url', e.target.value)} placeholder="https://api.example.com" spellCheck={false} autoCapitalize="none" /></label>}
            </div>
            {!harness && (
              <div className="wb-frow">
                <label className="wb-fld"><span>Lane</span><select value={f.lane} onChange={(e) => set('lane', e.target.value as ProviderForm['lane'])}><option value="api">API</option><option value="open_weight_fast">Open-Weight · fast</option></select></label>
              </div>
            )}
            {harness ? (
              <p className="wb-note info wb-callout"><ShieldCheck size={16} aria-hidden="true" /><span><strong>A subscription harness has no API key.</strong> An acpx worker signed in to the subscription runs it off the cluster; loop-engine sends it each turn as a job. No secret_ref or key hint is kept.</span></p>
            ) : (
              <VaultKeyField vault={vault} stored={stored} storedRef={ownRef} keyHint={f.key_hint} value={key} onValue={(v) => { setKey(v); setErr(null) }}
                secretRef={f.secret_ref} onSecretRef={(v) => set('secret_ref', v)} onKeyHint={(v) => set('key_hint', v)}
                onReplace={() => setReplacing(true)} onRemove={removeKey} busy={removing || busy}
                refPlaceholder="openbao:c1/providers/<id> or env:VARIABLE" rule="Raw API keys are never sent to or stored in PostgreSQL; reference a secret in OpenBao or an environment variable." />
            )}
            {err && <p className="wb-note error" role="alert">{err}</p>}
            <footer className="wb-sf">
              <button type="button" className="btn sm" onClick={onClose}>Cancel</button>
              {writable && !harness ? (
                <>
                  <button type="button" className="btn sm" disabled={busy || removing} onClick={() => save(false)}>{f.mode === 'create' ? 'Save only' : 'Save without test'}</button>
                  <button type="submit" className="btn primary sm" disabled={busy || removing}>{busy ? 'Saving…' : 'Save & Test'}</button>
                </>
              ) : <button type="submit" className="btn primary sm" disabled={busy}>{busy ? 'Saving…' : f.mode === 'create' ? 'Connect provider' : 'Save changes'}</button>}
            </footer>
          </form>
        </div>
      </div>
    </>
  )
}

export function ModelsTab({ live, note, providers, models, setModels, canWrite }: {
  live: boolean; note: string | null; providers: WbProvider[]; models: WbModel[]; setModels: (f: (m: WbModel[]) => WbModel[]) => void; canWrite: boolean
}) {
  const [q, setQ] = useState('')
  const [pv, setPv] = useState<string[]>([])
  const [on, setOn] = useState(false)
  const [adding, setAdding] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [nm, setNm] = useState({ model_id: '', provider_id: providers[0]?.provider_id ?? '', display_name: '', context_window: '', capabilities: '', input_cost: '', output_cost: '' })
  if (!live) return <p className="wb-empty-s">Not connected: the models are read from loop-engine once loop control is on.</p>
  if (note) return <p className="needs">The models cannot be read: {note}.</p>
  const shown = filterModels(models, q, pv, on)
  const providerId = providers.some((p) => p.provider_id === nm.provider_id) ? nm.provider_id : providers[0]?.provider_id ?? ''

  async function flip(m: WbModel) {
    setBusy(m.model_id); setErr(null)
    const r = await send<{ model: WbModel }>('PATCH', modelPath(m.model_id), { enabled: !m.enabled })
    setBusy(null)
    if (r.ok) setModels((ms) => ms.map((x) => (x.model_id === m.model_id ? r.result.model : x)))
    else setErr(sentence(r.error))
  }
  async function drop(m: WbModel) {
    setBusy(m.model_id); setErr(null)
    const r = await send('DELETE', modelPath(m.model_id))
    setBusy(null)
    if (r.ok) setModels((ms) => ms.filter((x) => x.model_id !== m.model_id))
    else setErr(sentence(r.error))
  }
  async function add() {
    const cw = nm.context_window.trim()
    if (cw && !/^\d{1,9}$/.test(cw)) { setErr('Context window is a whole number of tokens, or empty'); return }
    const caps = nm.capabilities.split(/[\s,]+/).map((c) => c.trim().toLowerCase()).filter(Boolean)
    const prices = [nm.input_cost.trim(), nm.output_cost.trim()]
    if (prices.some((v) => v && !COST_RE.test(v))) { setErr('A price is US dollars a million tokens, up to 9999.999999, or empty (unpriced)'); return }
    setBusy('add'); setErr(null)
    const r = await send<{ model: WbModel }>('POST', '/api/v1/workbench/models', {
      model_id: nm.model_id.trim(), provider_id: providerId, display_name: nm.display_name.trim() || nm.model_id.trim(),
      ...(cw ? { context_window: Number(cw) } : {}), capabilities: caps,
      input_cost_per_mtok: prices[0] || null, output_cost_per_mtok: prices[1] || null,
    })
    setBusy(null)
    if (!r.ok) { setErr(sentence(r.status === 409 ? `a model ${nm.model_id} already exists` : r.error)); return }
    setModels((ms) => [...ms, r.result.model].sort((a, b) => a.provider_id.localeCompare(b.provider_id) || a.model_id.localeCompare(b.model_id)))
    setNm({ ...nm, model_id: '', display_name: '', context_window: '', capabilities: '', input_cost: '', output_cost: '' }); setAdding(false)
  }
  const name = (id: string) => providers.find((p) => p.provider_id === id)?.display_name ?? id

  return (
    <>
      <div className="wb-tools-bar">
        <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models…" aria-label="Search models" /></label>
        <div className="wb-chips" role="group" aria-label="Provider">
          {providers.map((p) => <button key={p.provider_id} type="button" className="wb-chip" aria-pressed={pv.includes(p.provider_id)} onClick={() => setPv((x) => (x.includes(p.provider_id) ? x.filter((y) => y !== p.provider_id) : [...x, p.provider_id]))}>{p.display_name}</button>)}
        </div>
        <button type="button" className="wb-chip" aria-pressed={on} onClick={() => setOn(!on)}>Enabled only</button>
        <span className="wb-cnt"><b>{models.filter((m) => m.enabled).length}</b> / {models.length} on</span>
        <button type="button" className="btn sm" disabled={!canWrite || !providers.length} title={!canWrite ? READ_ONLY : providers.length ? 'Add a model of a saved provider' : 'Save a provider first'} onClick={() => setAdding(!adding)}><Plus size={14} aria-hidden="true" />Add Model</button>
      </div>
      {adding && (
        <form className="wb-addmodel" onSubmit={(e) => { e.preventDefault(); add() }} aria-label="Add a model">
          <label className="wb-fld"><span>Model ID</span><input value={nm.model_id} maxLength={256} onChange={(e) => setNm({ ...nm, model_id: e.target.value })} placeholder="claude-sonnet-5-5" spellCheck={false} autoCapitalize="none" required /></label>
          <label className="wb-fld"><span>Provider</span><select value={providerId} onChange={(e) => setNm({ ...nm, provider_id: e.target.value })}>{providers.map((p) => <option key={p.provider_id} value={p.provider_id}>{p.display_name}</option>)}</select></label>
          <label className="wb-fld"><span>Display Name</span><input value={nm.display_name} maxLength={128} onChange={(e) => setNm({ ...nm, display_name: e.target.value })} placeholder="Claude Sonnet 5.5" /></label>
          <label className="wb-fld"><span>Context Window</span><input inputMode="numeric" value={nm.context_window} onChange={(e) => setNm({ ...nm, context_window: e.target.value })} placeholder="200000" /></label>
          <label className="wb-fld"><span>Capabilities</span><input value={nm.capabilities} onChange={(e) => setNm({ ...nm, capabilities: e.target.value })} placeholder="tools, vision" /></label>
          <label className="wb-fld"><span>$ / Mtok in</span><input inputMode="decimal" value={nm.input_cost} onChange={(e) => setNm({ ...nm, input_cost: e.target.value })} placeholder="Unpriced" /></label>
          <label className="wb-fld"><span>$ / Mtok out</span><input inputMode="decimal" value={nm.output_cost} onChange={(e) => setNm({ ...nm, output_cost: e.target.value })} placeholder="Unpriced" /></label>
          <button type="submit" className="btn primary sm" disabled={busy === 'add'}>{busy === 'add' ? 'Adding…' : 'Add'}</button>
        </form>
      )}
      {err && <p className="wb-note error" role="alert">{err}</p>}
      <div className="wb-table-scroll cx-single-table">
        <table className="wb-mt">
          <thead><tr><th>Model</th><th>Provider</th><th>Lane / speed</th><th className="num">Context</th><th className="num">$ / Mtok in / out</th><th>Capabilities</th><th>Enabled</th><th><span className="sr-only">Delete</span></th></tr></thead>
          <tbody>
            {shown.map((m) => (
              <tr key={m.model_id} className={m.enabled ? undefined : 'dis'}>
                <td><code className="wb-mid">{m.model_id}</code><small className="muted">{m.display_name}</small></td>
                <td><BrandTile xs slug={(() => { const p = providers.find((x) => x.provider_id === m.provider_id); return p ? providerSlug(p) : null })()} />{name(m.provider_id)}</td>
                <td>{(() => { const lane = modelLane(m, providers); return lane ? <LaneBadge lane={lane} latency_ms={m.latency_ms} tokens_per_sec={m.tokens_per_sec} /> : <span className="muted">—</span> })()}</td>
                <td className="num">{ctx(m.context_window)}</td>
                <td className={`num${priceText(m) === 'Unpriced' ? ' muted' : ''}`}>{priceText(m)}</td>
                <td><span className="wb-caps">{m.capabilities.length ? m.capabilities.map((c) => <span key={c} className="wb-cap">{c}</span>) : <span className="muted">—</span>}</span></td>
                <td><button type="button" role="switch" aria-checked={m.enabled} aria-label={`${m.enabled ? 'Disable' : 'Enable'} ${m.model_id}`} className="wb-switch" disabled={!canWrite || busy !== null} title={canWrite ? undefined : READ_ONLY} onClick={() => flip(m)} /></td>
                <td><button type="button" className="wb-ibtn x" aria-label={`Delete ${m.model_id}`} disabled={!canWrite || busy !== null} title={canWrite ? 'Delete' : READ_ONLY} onClick={() => drop(m)}><Trash2 size={14} aria-hidden="true" /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length === 0 && <p className="wb-empty-s">{models.length ? 'No model matches.' : 'No model yet. Save a provider, then add its models.'}</p>}
    </>
  )
}

const GATE_RULES = [
  { t: 'Deny-all by default', s: 'A call with no policy that allows it is refused (spec 0032).' },
  { t: 'Delegation only narrows', s: 'A delegate gets at most its parent\'s tools, models and ceilings, to the depth set per agent.' },
  { t: 'Budgets read from the ledger', s: 'Requests per minute, daily tokens and a daily USD cap, counted in loop.usage_ledger.' },
  { t: 'Fail-closed', s: 'If the ledger cannot be read the call is refused (budget_probe_error), never let through.' },
  { t: 'Gaps are counted', s: 'A usage row that could not be written is counted in usage_write_gaps, not hidden.' },
]

export function PoliciesTab({ view }: { view: WorkbenchView }) {
  const u = view.usage
  const agents: WbAgent[] = view.agents ?? []
  // Spec 0053: the gauge's cap is the sum of the agents' daily USD caps, null when none sets one.
  const caps = agents.map((a) => (a.daily_cost_usd_limit === null ? NaN : Number(a.daily_cost_usd_limit))).filter((n) => Number.isFinite(n))
  const cap = caps.length ? caps.reduce((a, b) => a + b, 0) : null
  return (
    <div className="wb-split">
      <section>
        <h3 className="wb-sub first"><Activity size={15} aria-hidden="true" /> Today&apos;s usage <small className="muted">{u ? `UTC day, as of ${u.as_of.slice(11, 16)} UTC` : ''}</small></h3>
        <SpendGauge spent={u?.cost_usd ?? null} cap={cap} known={Boolean(u)} />
        {!u ? <p className="needs"><strong>Unavailable.</strong> {view.state === 'off' ? 'Loop control is off: LOOP_ENGINE_API_URL is not set.' : view.state === 'signed_out' ? 'Sign in to read the usage.' : `The usage cannot be read: ${view.notes.usage ?? 'loop-engine could not be reached'}.`}</p> : (
          <>
            <div className="wb-kpis">
              <div className="tile"><div className="head">Calls today</div><div className="n">{num(u.calls)}</div><small className="muted">{u.principals} principal{u.principals === 1 ? '' : 's'}</small></div>
              <div className="tile"><div className="head">Tokens today</div><div className="n">{num(u.tokens_total)}</div><small className="muted">{num(u.tokens_in)} in, {num(u.tokens_out)} out</small></div>
              <div className="tile"><div className="head">Spend today</div><div className={`n${u.cost_usd === null ? ' absent' : ''}`}>{money(u.cost_usd)}</div><small className="muted">{u.priced_calls} priced, {u.unpriced_calls} unpriced</small></div>
            </div>
            {u.by_principal.length ? (
              <div className="wb-table-scroll">
                <table className="wb-mt">
                  <thead><tr><th>Principal</th><th className="num">Calls</th><th className="num">Tokens</th><th className="num">Spend</th></tr></thead>
                  <tbody>{u.by_principal.map((p) => <tr key={p.principal}><td><code className="wb-mid">{p.principal}</code></td><td className="num">{num(p.calls)}</td><td className="num">{num(p.tokens_total)}</td><td className="num">{money(p.cost_usd)}</td></tr>)}</tbody>
                </table>
              </div>
            ) : <p className="wb-empty-s">No calls yet today.</p>}
          </>
        )}
      </section>
      <section>
        <h3 className="wb-sub first"><ShieldCheck size={15} aria-hidden="true" /> Policy gate <span className="wb-tag ok">deny-all</span></h3>
        <PolicyGatePictogram />
        <ul className="wb-gate">{GATE_RULES.map((r) => <li key={r.t}><b>{r.t}</b><small className="muted">{r.s}</small></li>)}</ul>
        {agents.length > 0 && (
          <>
            <h3 className="wb-sub">Agent ceilings</h3>
            <div className="wb-table-scroll">
              <table className="wb-mt">
                <thead><tr><th>Agent</th><th className="num">RPM</th><th className="num">Tokens / day</th><th className="num">USD / day</th><th className="num">Depth</th></tr></thead>
                <tbody>{agents.map((a) => <tr key={a.agent_id}><td>{a.display_name}</td><td className="num">{a.rpm_limit}</td><td className="num">{num(a.daily_tokens_limit)}</td><td className="num">{a.daily_cost_usd_limit === null ? <span className="muted">Unset</span> : `$${costText(a.daily_cost_usd_limit)}`}</td><td className="num">{a.max_delegation_depth}</td></tr>)}</tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
