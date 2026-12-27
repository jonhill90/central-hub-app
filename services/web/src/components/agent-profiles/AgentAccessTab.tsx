'use client'

import { useEffect, useState, type ReactNode } from 'react'
import type { NormalizedAgentProfile } from './AgentProfileData'
import {
  AGY_STATUS_OFFLINE,
  agyBadgeLabel,
  fetchAgyStatus,
  type AgyStatusResponse,
} from './agyClient'

type StopState = 'running' | 'paused' | 'draining' | 'killed' | 'quarantined'

export interface AgentAccessTabProps {
  profile: NormalizedAgentProfile
  stopState: StopState
  onChangeStopState: (next: StopState) => void
}

const STOP_BUTTONS: { id: StopState; label: string; effect: string }[] = [
  { id: 'running', label: 'Running', effect: 'Takes and works tasks.' },
  { id: 'paused', label: 'Pause', effect: 'Holds current work and takes no new tasks.' },
  { id: 'draining', label: 'Drain', effect: 'Finishes current work and takes no new tasks.' },
  { id: 'killed', label: 'Hard Kill', effect: 'Ends all lanes now.' },
  { id: 'quarantined', label: 'Quarantine', effect: 'Cuts access and keeps state for inspection.' },
]

const CHECK_DOT = { pass: 'is-ok', warn: 'is-warn', untested: '' } as const

const twoColumns = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 440px), 1fr))',
  gap: 12,
  alignItems: 'start',
  flexShrink: 0,
} as const

function Panel({ title, meta, tools, children }: { title: string; meta?: string; tools?: ReactNode; children: ReactNode }) {
  return (
    <section className="apg-panel is-static" aria-label={title}>
      <div className="apg-panel-head">
        <div className="apg-panel-titles">
          <h3 className="apg-panel-title">{title}</h3>
          {meta && <span className="apg-panel-meta">{meta}</span>}
        </div>
        {tools}
      </div>
      {children}
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="apg-kv-row">
      <span className="apg-muted">{label}</span>
      <span className="apg-kv-val">{children}</span>
    </div>
  )
}

export function AgentAccessTab(props: AgentAccessTabProps) {
  // Self-test times and rollbacks belong to one agent.
  return <AccessConsole key={props.profile.id} {...props} />
}

interface PreflightCheckItem {
  id: string
  label: string
  status: 'pass' | 'warn' | 'untested'
  detail: string
  latencyMs: number | null
}

interface ChannelBinding {
  channel_type: string
  target: string
  mode: 'read_only' | 'approval_gated' | 'notify' | 'full'
  enabled: boolean
  updated_at?: string
}

interface StopReceipt {
  state: string
  halted_boxes: number
  unreachable?: boolean
  audit_id?: string | null
  recorded_at?: string | null
  error?: string | null
}

function AccessConsole({ profile, stopState, onChangeStopState }: AgentAccessTabProps) {
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const [liveChecks, setLiveChecks] = useState<PreflightCheckItem[] | null>(null)
  const [preflightBusy, setPreflightBusy] = useState(false)
  const [preflightError, setPreflightError] = useState<string | null>(null)
  const [stopBusy, setStopBusy] = useState(false)
  const [stopReceipt, setStopReceipt] = useState<StopReceipt | null>(null)
  const [channels, setChannels] = useState<ChannelBinding[]>([])
  const [newChannelType, setNewChannelType] = useState('github')
  const [newChannelTarget, setNewChannelTarget] = useState('')
  const [newChannelMode, setNewChannelMode] = useState<ChannelBinding['mode']>('read_only')
  const [channelStatus, setChannelStatus] = useState<string | null>(null)
  const [rolledBack, setRolledBack] = useState<string[]>([])
  const [agyStatus, setAgyStatus] = useState<AgyStatusResponse>(AGY_STATUS_OFFLINE)
  const [refreshingAgy, setRefreshingAgy] = useState(false)

  useEffect(() => {
    let active = true
    void fetchAgyStatus().then((status) => {
      if (active) setAgyStatus(status)
    })
    fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/emergency-stop`, { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json().catch(() => null)
        if (!active) return
        if (res.status === 503 || data?.unreachable === true || data?.state === 'unknown') {
          setStopReceipt({
            state: 'unknown',
            halted_boxes: Number(data?.halted_boxes ?? 0),
            unreachable: true,
            recorded_at: data?.updated_at ?? null,
          })
          return
        }
        if (!res.ok || !data || typeof data.state !== 'string') return
        const validStates: readonly StopState[] = ['running', 'paused', 'draining', 'killed', 'quarantined']
        if (validStates.includes(data.state as StopState)) {
          onChangeStopState(data.state as StopState)
        }
        setStopReceipt({
          state: data.state,
          halted_boxes: Number(data.halted_boxes ?? 0),
          recorded_at: data.updated_at ?? null,
        })
      })
      .catch(() => {
        if (!active) return
        setStopReceipt({ state: 'unknown', halted_boxes: 0, unreachable: true })
      })
    fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/channels`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data || !Array.isArray(data.channels)) return
        setChannels(data.channels)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [profile.id])

  async function refreshAgy() {
    setRefreshingAgy(true)
    try {
      setAgyStatus(await fetchAgyStatus())
    } finally {
      setRefreshingAgy(false)
    }
  }

  async function handleStopState(next: StopState) {
    onChangeStopState(next)
    setStopBusy(true)
    setStopReceipt(null)
    try {
      const res = await fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/emergency-stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
        body: JSON.stringify({ state: next }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStopReceipt({ state: next, halted_boxes: 0, error: data.error ?? `HTTP ${res.status}` })
        return
      }
      setStopReceipt({
        state: String(data.state ?? next),
        halted_boxes: Number(data.halted_boxes ?? 0),
        audit_id: data.audit_id ?? null,
        recorded_at: data.recorded_at ?? null,
      })
    } catch {
      setStopReceipt({ state: next, halted_boxes: 0, error: 'Request failed' })
    } finally {
      setStopBusy(false)
    }
  }

  async function handlePreflight() {
    setPreflightBusy(true)
    setPreflightError(null)
    try {
      const res = await fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/preflight`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
        body: '{}',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setPreflightError(data.error ?? `HTTP ${res.status}`)
        return
      }
      if (Array.isArray(data.checks)) {
        setLiveChecks(data.checks)
      }
      setCheckedAt(data.checked_at ? String(data.checked_at) : new Date().toISOString())
    } catch {
      setPreflightError('Preflight request failed')
    } finally {
      setPreflightBusy(false)
    }
  }

  async function saveChannels(next: ChannelBinding[]) {
    setChannelStatus('Saving…')
    try {
      const res = await fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/channels`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
        body: JSON.stringify({ channels: next }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setChannelStatus(data.error ?? `Error HTTP ${res.status}`)
        return
      }
      setChannels(Array.isArray(data.channels) ? data.channels : next)
      setChannelStatus('Saved')
    } catch {
      setChannelStatus('Failed to save channel bindings')
    }
  }

  async function addChannelBinding() {
    const target = newChannelTarget.trim()
    if (!target) return
    const next = [...channels, { channel_type: newChannelType.trim().toLowerCase(), target, mode: newChannelMode, enabled: true }]
    setNewChannelTarget('')
    await saveChannels(next)
  }

  const { identity, governance } = profile
  const { runtime, policies } = profile.harness
  const login = identity.loginHealth
  const keyOverride = login.status === 'api-key-override'
  const git = identity.gitIdentity

  return (
    <div className="apg-tab-layout">
      <div className="apg-overview-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(keyOverride || login.warning) && (
          <div
            role="alert"
            style={{
              padding: '8px 12px', borderRadius: 6, fontSize: 12,
              border: `1px solid ${keyOverride ? 'var(--danger)' : 'var(--warn)'}`,
              color: keyOverride ? 'var(--danger)' : 'var(--warn)',
            }}
          >
            <strong>{keyOverride ? 'An API key is overriding the subscription login.' : 'Login warning.'}</strong>{' '}
            {login.warning}
          </div>
        )}

        <Panel
          title="Emergency stop"
          meta={
            stopReceipt?.unreachable === true || stopReceipt?.state === 'unknown'
              ? 'Unknown — loop-engine unreachable'
              : `Current: ${stopReceipt?.state ?? stopState}`
          }
        >
          <div className="apg-pad">
            {(stopReceipt?.unreachable === true || stopReceipt?.state === 'unknown') && (
              <span className="apg-badge apg-badge-amber" data-testid="emergency-stop-unknown-badge">
                Unknown — loop-engine unreachable
              </span>
            )}
            <div className="apg-stop-controls" role="group" aria-label="Stop state">
              {STOP_BUTTONS.map((b) => {
                const isUnknown = stopReceipt?.unreachable === true || stopReceipt?.state === 'unknown'
                return (
                  <button
                    key={b.id}
                    type="button"
                    className="apg-btn apg-btn-sm"
                    aria-pressed={!isUnknown && b.id === stopState}
                    disabled={stopBusy}
                    onClick={() => void handleStopState(b.id)}
                  >
                    {b.label}
                  </button>
                )
              })}
            </div>
            <span className="apg-muted">
              {stopReceipt?.unreachable === true || stopReceipt?.state === 'unknown'
                ? 'Live stop state unknown while loop-engine is unreachable.'
                : STOP_BUTTONS.find((b) => b.id === stopState)?.effect}
              {stopReceipt?.error
                ? ` Backend error: ${stopReceipt.error}`
                : stopReceipt?.audit_id
                  ? ` Persisted (${stopReceipt.audit_id}, halted boxes: ${stopReceipt.halted_boxes}${stopReceipt.recorded_at ? ` at ${stopReceipt.recorded_at}` : ''}).`
                  : stopReceipt?.unreachable === true || stopReceipt?.state === 'unknown'
                    ? ''
                    : ' Persisted via /api/v1/agents/:id/emergency-stop.'}
            </span>
          </div>
        </Panel>

        <Panel
          title="Antigravity (agy) harness"
          meta={agyBadgeLabel(agyStatus.status)}
          tools={
            <button type="button" className="apg-btn apg-btn-sm" onClick={refreshAgy} disabled={refreshingAgy}>
              {refreshingAgy ? 'Checking…' : 'Refresh'}
            </button>
          }
        >
          <Row label="Status">
            <span className="apg-state" data-testid="agy-access-status">
              <span className={`apg-dot ${agyStatus.status === 'connected' ? 'is-ok' : agyStatus.status === 'cli_available' ? 'is-warn' : ''}`} />
              {agyBadgeLabel(agyStatus.status)}
            </span>
          </Row>
          <Row label="CLI">{agyStatus.cli.installed ? (agyStatus.cli.binary ?? 'agy') : 'not connected'}</Row>
          <Row label="Conversations API">
            {agyStatus.conversations_api.status === 'connected'
              ? `connected (${agyStatus.conversations_api.count})`
              : 'not connected'}
          </Row>
          <Row label="Usage">{agyStatus.usage.measured && agyStatus.usage.summary ? agyStatus.usage.summary : 'not connected'}</Row>
        </Panel>

        <Panel
          title="Preflight self-test"
          meta={checkedAt ? `Live run at ${checkedAt}` : 'Not run yet'}
          tools={
            <button type="button" className="apg-btn apg-btn-sm" disabled={preflightBusy} onClick={() => void handlePreflight()}>
              {preflightBusy ? 'Running…' : 'Run self-test'}
            </button>
          }
        >
          {(liveChecks ?? governance.preflightChecks).map((check) => (
            <div key={check.id} className="apg-list-row">
              <span className="apg-state"><span className={`apg-dot ${CHECK_DOT[check.status]}`} />{check.label}</span>
              <span className="apg-grow apg-muted">{check.detail}</span>
              <span className="apg-num apg-muted">
                {check.status === 'untested' ? 'not tested' : check.status}
                {' · '}
                {check.latencyMs === null ? 'unmeasured' : `${check.latencyMs} ms`}
                {checkedAt && check.status !== 'untested' ? ` · ${checkedAt}` : ''}
              </span>
            </div>
          ))}
          <div className="apg-card-foot">
            {preflightError
              ? `Preflight error: ${preflightError}`
              : liveChecks
                ? 'Measured live against governance store, stop state, box tokens, and channel bindings.'
                : 'Click Run self-test to execute live governance readiness checks and record an audit event.'}
          </div>
        </Panel>

        <Panel title="Channel bindings" meta={channelStatus ?? `${channels.length} bound`}>
          {channels.length === 0 && <div className="apg-list-row apg-muted">No channel bindings configured.</div>}
          {channels.map((ch, idx) => (
            <div key={`${ch.channel_type}:${ch.target}:${idx}`} className="apg-list-row">
              <span className="apg-mono">{ch.channel_type}</span>
              <span className="apg-grow">{ch.target}</span>
              <span className="apg-badge">{ch.mode}</span>
              <button
                type="button"
                className="apg-btn apg-btn-sm"
                onClick={() => void saveChannels(channels.filter((_, i) => i !== idx))}
              >
                Remove
              </button>
            </div>
          ))}
          <div className="apg-pad" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <input
              type="text"
              aria-label="Channel type"
              value={newChannelType}
              onChange={(e) => setNewChannelType(e.target.value)}
              placeholder="github"
              style={{ width: 120 }}
            />
            <input
              type="text"
              aria-label="Channel target"
              value={newChannelTarget}
              onChange={(e) => setNewChannelTarget(e.target.value)}
              placeholder="#ops-alerts or repo"
              style={{ flex: 1, minWidth: 160 }}
            />
            <select
              aria-label="Channel mode"
              value={newChannelMode}
              onChange={(e) => setNewChannelMode(e.target.value as ChannelBinding['mode'])}
            >
              <option value="read_only">read_only</option>
              <option value="approval_gated">approval_gated</option>
              <option value="notify">notify</option>
              <option value="full">full</option>
            </select>
            <button type="button" className="apg-btn apg-btn-sm" onClick={() => void addChannelBinding()}>
              Add binding
            </button>
          </div>
        </Panel>

        <div style={twoColumns}>
          <Panel title="Identity and auth on the box">
            <Row label="Immutable UUID"><span className="apg-mono">{identity.immutableId}</span></Row>
            <Row label="Slug"><span className="apg-mono">{identity.slug}</span></Row>
            <Row label="Aliases">
              <span className="apg-mono">{identity.aliases.join(', ') || 'none'}</span>{' '}
              <span className={`apg-badge ${identity.selfNamingEnabled ? 'apg-badge-amber' : ''}`}>
                Self-naming {identity.selfNamingEnabled ? 'on' : 'off'}
              </span>
            </Row>
            <Row label="Origin lens">{identity.originLens}</Row>
            <Row label="Management mode">{identity.managementMode}</Row>
            <Row label="State mode">{identity.stateMode}</Row>
            <Row label="Env ring">{identity.envRing}{identity.sandbox ? ' · sandbox' : ''}</Row>
            <Row label="Accountable human sponsor">
              {identity.sponsor.name} · {identity.sponsor.role}. Escalates to {identity.sponsor.escalationSink}
            </Row>
            <Row label="Auth mode">{identity.authMode}</Row>
            <Row label="Login health">
              <span className="apg-state">
                <span className={`apg-dot ${login.status === 'healthy' ? 'is-ok' : login.status === 'expiring' ? 'is-warn' : 'is-bad'}`} />
                {login.status}
              </span>{' '}
              · {login.account} · expires in {login.expiresIn}
            </Row>
            <Row label="Git identity">{git.author} &lt;{git.email}&gt;</Row>
            <Row label="Push repos">{git.pushRepos.join(', ') || 'none'}</Row>
            <Row label="Protected branches">{git.protectedBranches.join(', ') || 'none'}</Row>
            <Row label="Signing key ref"><span className="apg-mono">{git.signingKeyRef}</span></Row>
            {policies.secretRefs.map((ref) => (
              <Row key={ref.name} label="Secret ref">
                <span className="apg-mono">{ref.name}</span> · {ref.vault} · lease {ref.lease}
              </Row>
            ))}
            <Row label="A2A version">{identity.a2aVersion}</Row>
          </Panel>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
            <Panel title="Harness and execution backend">
              <Row label="Harness">{runtime.harness}</Row>
              <Row label="Execution backend">{runtime.isolation}</Row>
              <Row label="Host">{runtime.host}</Row>
            </Panel>

            <Panel title="Live target reachability">
              <table className="apg-table">
                <thead>
                  <tr><th>Target</th><th>Access</th><th>Verify</th><th>Probed</th></tr>
                </thead>
                <tbody>
                  {governance.reachabilityMatrix.map((row) => (
                    <tr key={row.target}>
                      <td className="apg-wrap">{row.target} <span className="apg-muted">{row.kind}</span></td>
                      <td style={{ color: row.access === 'W' ? 'var(--warn)' : row.access === 'R' ? 'var(--info)' : 'var(--muted)' }}>{row.access}</td>
                      <td style={{ color: row.verifyReach === 'Blind' ? 'var(--warn)' : undefined }}>{row.verifyReach}</td>
                      <td className="apg-wrap">{row.lastProbed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>

            <Panel title="Data classification and egress">
              <Row label="Max read">{governance.clearance.maxRead}</Row>
              <Row label="Max emit">{governance.clearance.maxEmit}</Row>
              <Row label="Taint policy">{governance.clearance.taintPolicy}</Row>
              <table className="apg-table">
                <thead>
                  <tr><th>Allowed host</th><th>Port / layer</th><th className="apg-num">Hits 24h</th><th className="apg-num">Denied</th></tr>
                </thead>
                <tbody>
                  {governance.egressAllowlist.map((row) => (
                    <tr key={row.host}>
                      <td className="apg-wrap apg-mono">{row.host}</td>
                      <td className="apg-wrap">{row.ports} · {row.via}</td>
                      <td className="apg-num">{row.hits24h}</td>
                      <td className={`apg-num ${row.deniedHits24h ? 'apg-bad' : ''}`}>{row.deniedHits24h}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Row label="L4 firewall">{policies.egressPolicy.firewall}</Row>
              <Row label="L7 proxy">{policies.egressPolicy.proxy}</Row>
            </Panel>
          </div>
        </div>

        <div style={twoColumns}>
          <Panel title="Effective config" meta="Provenance and drift">
            <table className="apg-table">
              <thead>
                <tr><th>Field</th><th>Value</th><th>Source layer</th><th>State</th></tr>
              </thead>
              <tbody>
                {governance.effectiveConfig.map((row) => (
                  <tr key={row.field}>
                    <td className="apg-wrap">{row.field}</td>
                    <td className="apg-wrap">{row.value}</td>
                    <td>{row.sourceLayer}</td>
                    <td>
                      <span className="apg-state">
                        <span className={`apg-dot ${row.drift === 'synced' ? 'is-ok' : 'is-warn'}`} />{row.drift}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel title="Change history" meta="Human and agent">
            {governance.changeHistory.length === 0 ? (
              <div className="apg-list-row" data-testid="access-change-history-empty">
                <span className="apg-muted">No governance events recorded</span>
              </div>
            ) : (
              governance.changeHistory.map((change) => {
                const undone = rolledBack.includes(change.id)
                return (
                  <div key={change.id} className="apg-list-row">
                    <div className="apg-grow">
                      <strong>{change.target}</strong>{' '}
                      <span className="apg-muted">{change.actor === 'operator' ? 'Human' : 'Agent'} · {change.when}</span>
                      <div>{change.summary}</div>
                      {undone && <div style={{ color: 'var(--warn)' }}>Marked for rollback in this view only.</div>}
                    </div>
                    {change.reversible ? (
                      <button
                        type="button"
                        className="apg-btn apg-btn-sm"
                        onClick={() => setRolledBack((p) => (undone ? p.filter((id) => id !== change.id) : [...p, change.id]))}
                      >
                        {undone ? 'Undo' : 'Roll back'}
                      </button>
                    ) : (
                      <span className="apg-muted">Not reversible</span>
                    )}
                  </div>
                )
              })
            )}
          </Panel>
        </div>
      </div>
    </div>
  )
}
