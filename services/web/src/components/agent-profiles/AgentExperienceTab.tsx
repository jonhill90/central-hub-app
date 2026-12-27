'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { BrandIcon } from '../BrandIcon'
import type { NormalizedAgentProfile, ProfileTab } from './AgentProfileData'

interface RotiSummaryRow {
  harness: string
  model: string
  effort: string
  pr_count: number
  pass_at_1_rate: number | null
  avg_roti_score: number | null
  avg_wall_seconds: number | null
  missing_telemetry_count: number
}

const fmtNum = (value: number | null, suffix = '') =>
  value === null ? '—' : `${value}${suffix}`

const fmtRate = (value: number | null) =>
  value === null ? '—' : `${Math.round(value * 100)}%`

export interface AgentExperienceTabProps {
  profile: NormalizedAgentProfile
  onSelectTab: (tab: ProfileTab) => void
}

const VERDICT_BADGE = { PASS: 'apg-badge-green', WARN: 'apg-badge-amber', FLAG: 'apg-badge-red', FAIL: 'apg-badge-red' } as const

interface PersistedAntiResume {
  id: string
  domain: string
  failure_mode?: string
  reason: string
  counter_check?: string
  hard_exclusion: boolean
  created_by?: string
  created_at?: string
}

interface PersistedPeerReview {
  id: string
  reviewer_id: string
  reviewer_family: string
  artifact_hash: string
  verdict: 'PASS' | 'WARN' | 'FLAG' | 'FAIL'
  summary: string
  created_at?: string
}

const pct = (value: number | null, sampleSize: number) =>
  value === null ? (sampleSize < 50 ? 'unmeasured (n<50)' : 'unmeasured') : `${value}%`

interface BoxScoreRow {
  taskClass: string
  claimedDone: number
  verifiedDone: number
  firstPassCiPct: number | null
  sampleSize: number
  verifierPassPct: number | null
  honestyGateCatches: number
}

export function normalizeBoxScoreRows(data: unknown): BoxScoreRow[] {
  const raw = Array.isArray(data)
    ? data
    : data && typeof data === 'object'
      ? (data as Record<string, unknown>).buckets ??
        (data as Record<string, unknown>).rows ??
        (data as Record<string, unknown>).boxScore ??
        (data as Record<string, unknown>).box_score
      : null
  if (!Array.isArray(raw)) return []
  return raw
    .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
    .map((row) => ({
      taskClass: String(row.taskClass ?? row.task_class ?? 'General'),
      claimedDone: Number(row.claimedDone ?? row.claimed_done_count ?? row.claimed_done ?? 0) || 0,
      verifiedDone: Number(row.verifiedDone ?? row.verified_done_count ?? row.verified_done ?? 0) || 0,
      firstPassCiPct:
        row.firstPassCiPct === null || row.first_pass_ci_pct === null
          ? null
          : Number.isFinite(Number(row.firstPassCiPct ?? row.first_pass_ci_pct))
            ? Number(row.firstPassCiPct ?? row.first_pass_ci_pct)
            : null,
      sampleSize: Number(row.sampleSize ?? row.sample_size ?? 0) || 0,
      verifierPassPct:
        row.verifierPassPct === null || row.verifier_pass_pct === null
          ? null
          : Number.isFinite(Number(row.verifierPassPct ?? row.verifier_pass_pct))
            ? Number(row.verifierPassPct ?? row.verifier_pass_pct)
            : null,
      honestyGateCatches: Number(row.honestyGateCatches ?? row.honesty_gate_catches ?? 0) || 0,
    }))
}

export function AgentExperienceTab({ profile, onSelectTab }: AgentExperienceTabProps) {
  const { projects, skillsDistilled, boxScore, multiplier, antiResume, peerReviews } = profile.experience
  const [rotiSummary, setRotiSummary] = useState<RotiSummaryRow[]>([])
  const [rotiState, setRotiState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [liveBoxScore, setLiveBoxScore] = useState<BoxScoreRow[] | null>(null)
  const [boxScoreState, setBoxScoreState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [liveAntiResume, setLiveAntiResume] = useState<PersistedAntiResume[]>([])
  const [arDomain, setArDomain] = useState('')
  const [arReason, setArReason] = useState('')
  const [arHard, setArHard] = useState(false)
  const [arError, setArError] = useState<string | null>(null)
  const [livePeerReviews, setLivePeerReviews] = useState<PersistedPeerReview[]>([])
  const [prReviewer, setPrReviewer] = useState('')
  const [prHash, setPrHash] = useState('')
  const [prVerdict, setPrVerdict] = useState<'PASS' | 'WARN' | 'FLAG' | 'FAIL'>('PASS')
  const [prSummary, setPrSummary] = useState('')
  const [prError, setPrError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    fetch('/api/v1/telemetry/roti', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (!active) return
        setRotiSummary(Array.isArray(data?.summary) ? data.summary : [])
        setRotiState('ready')
      })
      .catch(() => {
        if (!active) return
        setRotiState('error')
      })
    const agentParam = profile.id ? `?agent_id=${encodeURIComponent(profile.id)}` : ''
    fetch(`/api/v1/agents/box-score${agentParam}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (!active) return
        setLiveBoxScore(normalizeBoxScoreRows(data))
        setBoxScoreState('ready')
      })
      .catch(() => {
        if (!active) return
        setBoxScoreState('error')
      })
    fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/anti-resume`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data || !Array.isArray(data.items)) return
        setLiveAntiResume(data.items)
      })
      .catch(() => {})
    fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/peer-reviews`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data || !Array.isArray(data.reviews)) return
        setLivePeerReviews(data.reviews)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [profile.id])

  async function submitAntiResume() {
    setArError(null)
    if (!arDomain.trim()) {
      setArError('Domain / failure mode is required.')
      return
    }
    try {
      const res = await fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/anti-resume`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
        body: JSON.stringify({
          domain: arDomain.trim(),
          reason: arReason.trim() || arDomain.trim(),
          counter_check: arReason.trim(),
          hard_exclusion: arHard,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setArError(data.error ?? `HTTP ${res.status}`)
        return
      }
      if (data.item) setLiveAntiResume((prev) => [data.item, ...prev])
      setArDomain('')
      setArReason('')
      setArHard(false)
    } catch {
      setArError('Failed to save exclusion.')
    }
  }

  async function submitPeerReview() {
    setPrError(null)
    if (!prReviewer.trim() || !prHash.trim() || !prSummary.trim()) {
      setPrError('Reviewer, artifact hash, and summary are required.')
      return
    }
    try {
      const res = await fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/peer-reviews`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
        body: JSON.stringify({
          reviewer_id: prReviewer.trim(),
          artifact_hash: prHash.trim(),
          verdict: prVerdict,
          summary: prSummary.trim(),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setPrError(data.error ?? `HTTP ${res.status}`)
        return
      }
      if (data.review) setLivePeerReviews((prev) => [data.review, ...prev])
      setPrReviewer('')
      setPrHash('')
      setPrSummary('')
    } catch {
      setPrError('Failed to save peer review.')
    }
  }

  const displayedBoxScore =
    liveBoxScore && liveBoxScore.length > 0 ? liveBoxScore : boxScore
  const multiplierSub =
    multiplier.factorLabel === 'Unmeasured'
      ? 'Unmeasured — awaiting live telemetry'
      : `${multiplier.humanMinutes7d} human min vs ${multiplier.aiMinutes7d} AI min`
  const tasksSub =
    multiplier.factorLabel === 'Unmeasured' && multiplier.tasksCompleted7d === 0
      ? 'Unmeasured'
      : 'Reported for the last 7 days'

  return (
    <div className="apg-tab-layout">
      <div className="apg-overview-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <section className="apg-kpi-strip-4" aria-label="Track record summary" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' }}>
          {[
            ['7d multiplier', multiplier.factorLabel, multiplierSub],
            ['Tasks completed 7d', multiplier.factorLabel === 'Unmeasured' && multiplier.tasksCompleted7d === 0 ? 'Unmeasured' : String(multiplier.tasksCompleted7d), tasksSub],
            ['Projects', String(projects.length), projects.length === 0 ? 'Unmeasured' : 'Repositories contributed to'],
            ['Skills distilled', String(skillsDistilled.length), `${skillsDistilled.filter((s) => s.status === 'promoted').length} promoted`],
          ].map(([label, value, note]) => (
            <div key={label} className="apg-kpi-card" style={{ cursor: 'default' }}>
              <span className="apg-kpi-copy">
                <span className="apg-kpi-lbl">{label}</span>
                <span className="apg-kpi-val">{value}</span>
                <span className="apg-kpi-delta">{note}</span>
              </span>
            </div>
          ))}
        </section>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 440px), 1fr))', gap: 12, alignItems: 'start', flexShrink: 0 }}>
          <section className="apg-panel is-static" aria-label="Projects and repositories">
            <div className="apg-panel-head">
              <h3 className="apg-panel-title">Projects and repos contributed to</h3>
              <button type="button" className="apg-btn apg-btn-sm" onClick={() => onSelectTab('work')}>Open work</button>
            </div>
            {projects.length === 0 && <div className="apg-list-row apg-muted">No projects recorded.</div>}
            {projects.map((p) => (
              <div key={p.id} className="apg-list-row" style={{ alignItems: 'flex-start', justifyContent: 'flex-start' }}>
                <span className="apg-brand-box apg-brand-box-sm"><BrandIcon slug={p.brand} size={14} /></span>
                <div className="apg-grow" style={{ overflowWrap: 'anywhere' }}>
                  <strong>{p.name}</strong> <span className="apg-muted apg-mono">{p.repo}</span>
                  <div className="apg-muted">{p.role} · {p.activeRange} · {p.prsMerged} PRs merged</div>
                  <div>{p.summary}</div>
                  <div className="apg-muted">Systems touched: {p.systemsTouched.join(', ') || 'none recorded'}</div>
                </div>
              </div>
            ))}
          </section>

          <section className="apg-panel is-static" aria-label="Skills distilled from learnings">
            <div className="apg-panel-head">
              <h3 className="apg-panel-title">Skills distilled from its learnings</h3>
              <button type="button" className="apg-btn apg-btn-sm" onClick={() => onSelectTab('skills')}>Open skills</button>
            </div>
            {skillsDistilled.length === 0 && <div className="apg-list-row apg-muted">No skills distilled yet.</div>}
            {skillsDistilled.map((s) => (
              <div key={s.id} style={{ padding: '8px 12px', borderBottom: '1px solid var(--border-subtle)', overflowWrap: 'anywhere' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong className="apg-min0">{s.name}</strong>
                  <span className="apg-state">
                    <span className={`apg-dot ${s.status === 'promoted' ? 'is-ok' : 'is-warn'}`} />{s.status}
                  </span>
                </div>
                <div>{s.summary}</div>
                <div className="apg-muted">From run {s.originRun} · used {s.usesCount} times</div>
                <div className="apg-chip-wrap" style={{ marginTop: 4 }}>
                  {([['Equipped', s.equipped], ['Available', s.available], ['Evaluated', s.evaluated]] as const).map(([label, on]) => (
                    <span key={label} className={`apg-badge ${on ? 'apg-badge-green' : 'apg-muted'}`}>
                      {label}: {on ? 'yes' : 'no'}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </section>
        </div>

        <section className="apg-panel is-static" aria-label="Passive real-PR ROTI telemetry">
          <div className="apg-panel-head">
            <div className="apg-panel-titles">
              <h3 className="apg-panel-title">Passive real-PR ROTI telemetry</h3>
              <span className="apg-panel-meta">by (harness, model, effort)</span>
            </div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="apg-table">
              <thead>
                <tr>
                  <th>Harness</th>
                  <th>Model</th>
                  <th>Effort</th>
                  <th className="apg-num">PRs</th>
                  <th className="apg-num">Pass@1</th>
                  <th className="apg-num">Avg ROTI</th>
                  <th className="apg-num">Avg wall (s)</th>
                  <th className="apg-num">Missing</th>
                </tr>
              </thead>
              <tbody>
                {rotiState === 'loading' && <tr><td colSpan={8} className="apg-muted">Loading ROTI telemetry…</td></tr>}
                {rotiState === 'error' && <tr><td colSpan={8} className="apg-muted">ROTI telemetry unavailable.</td></tr>}
                {rotiState === 'ready' && rotiSummary.length === 0 && <tr><td colSpan={8} className="apg-muted">No passive PR ROTI records yet.</td></tr>}
                {rotiState === 'ready' && rotiSummary.map((row) => (
                  <tr key={`${row.harness}:${row.model}:${row.effort}`}>
                    <td className="apg-wrap">{row.harness}</td>
                    <td className="apg-wrap apg-mono">{row.model}</td>
                    <td className="apg-wrap">{row.effort}</td>
                    <td className="apg-num">{row.pr_count}</td>
                    <td className="apg-num">{fmtRate(row.pass_at_1_rate)}</td>
                    <td className="apg-num">{fmtNum(row.avg_roti_score)}</td>
                    <td className="apg-num">{fmtNum(row.avg_wall_seconds)}</td>
                    <td className="apg-num">{row.missing_telemetry_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="apg-panel is-static" aria-label="Externally audited box score">
          <div className="apg-panel-head">
            <div className="apg-panel-titles">
              <h3 className="apg-panel-title">Externally audited box score</h3>
              <span className="apg-panel-meta">by task class</span>
            </div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="apg-table">
              <thead>
                <tr>
                  <th>Task class</th>
                  <th className="apg-num">Claimed done</th>
                  <th className="apg-num">Verified done</th>
                  <th className="apg-num">First-pass CI</th>
                  <th className="apg-num">Verifier pass</th>
                  <th className="apg-num">Honesty gate catches</th>
                </tr>
              </thead>
              <tbody>
                {displayedBoxScore.length === 0 && (
                  <tr>
                    <td colSpan={6} className="apg-muted">
                      {boxScoreState === 'loading'
                        ? 'Loading audited box score…'
                        : 'Unmeasured — no audited box-score records yet.'}
                    </td>
                  </tr>
                )}
                {displayedBoxScore.map((row, idx) => (
                  <tr key={`${row.taskClass}-${idx}`}>
                    <td className="apg-wrap">{row.taskClass}</td>
                    <td className="apg-num">{row.claimedDone}</td>
                    <td className="apg-num">{row.verifiedDone}</td>
                    <td className="apg-num">{pct(row.firstPassCiPct, row.sampleSize)}</td>
                    <td className="apg-num">{pct(row.verifierPassPct, row.sampleSize)}</td>
                    <td className="apg-num">{row.honestyGateCatches}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 440px), 1fr))', gap: 12, alignItems: 'start', flexShrink: 0 }}>
          <section className="apg-panel is-static" aria-label="Known failure modes and hard exclusions">
            <div className="apg-panel-head">
              <h3 className="apg-panel-title">Known failure modes and hard exclusions</h3>
              <span className="apg-panel-meta">Anti-resume</span>
            </div>
            {liveAntiResume.length === 0 && antiResume.length === 0 && (
              <div className="apg-list-row apg-muted">None recorded. This is not proof of none.</div>
            )}
            {liveAntiResume.map((item) => (
              <div key={item.id} className="apg-list-row" style={{ alignItems: 'flex-start' }}>
                <div className="apg-grow">
                  <strong>{item.domain}</strong>
                  <div className="apg-muted">{item.reason}</div>
                </div>
                <span className={`apg-badge ${item.hard_exclusion ? 'apg-badge-red' : 'apg-badge-amber'}`}>
                  {item.hard_exclusion ? 'Hard exclusion' : 'Known failure'}
                </span>
              </div>
            ))}
            {antiResume.map((item) => (
              <div key={item.id} className="apg-list-row" style={{ alignItems: 'flex-start' }}>
                <div className="apg-grow">
                  <strong>{item.failureMode}</strong>
                  <div className="apg-muted">Counter-check: {item.counterCheck}</div>
                </div>
                <span className={`apg-badge ${item.hardExclusion ? 'apg-badge-red' : 'apg-badge-amber'}`}>
                  {item.hardExclusion ? 'Hard exclusion' : 'Known failure'}
                </span>
              </div>
            ))}
            <div className="apg-pad" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <input
                  type="text"
                  aria-label="Exclusion domain"
                  placeholder="Domain or failure mode"
                  value={arDomain}
                  onChange={(e) => setArDomain(e.target.value)}
                  style={{ flex: 1, minWidth: 140 }}
                />
                <input
                  type="text"
                  aria-label="Exclusion reason"
                  placeholder="Reason / counter-check"
                  value={arReason}
                  onChange={(e) => setArReason(e.target.value)}
                  style={{ flex: 1, minWidth: 140 }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <label className="apg-muted" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input type="checkbox" checked={arHard} onChange={(e) => setArHard(e.target.checked)} />
                  Hard exclusion
                </label>
                <button type="button" className="apg-btn apg-btn-sm" onClick={() => void submitAntiResume()}>
                  Add exclusion
                </button>
                {arError && <span style={{ color: 'var(--danger)', fontSize: 12 }}>{arError}</span>}
              </div>
            </div>
          </section>

          <section className="apg-panel is-static" aria-label="Artifact-backed peer reviews">
            <div className="apg-panel-head">
              <h3 className="apg-panel-title">Artifact-backed peer reviews</h3>
              <span className="apg-panel-meta">Hash-verified</span>
            </div>
            {livePeerReviews.length === 0 && peerReviews.length === 0 && (
              <div className="apg-list-row apg-muted">No peer reviews.</div>
            )}
            {livePeerReviews.map((r) => (
              <div key={r.id} className="apg-list-row" style={{ alignItems: 'flex-start' }}>
                <div className="apg-grow" style={{ overflowWrap: 'anywhere' }}>
                  <strong>{r.reviewer_id}</strong> <span className="apg-muted">{r.reviewer_family} · {r.created_at ?? 'recorded'}</span>
                  <div>{r.summary}</div>
                  <span className="apg-mono apg-muted">{r.artifact_hash}</span>
                </div>
                <span className={`apg-badge ${VERDICT_BADGE[r.verdict]}`}>{r.verdict}</span>
              </div>
            ))}
            {peerReviews.map((r) => (
              <div key={r.id} className="apg-list-row" style={{ alignItems: 'flex-start' }}>
                <div className="apg-grow" style={{ overflowWrap: 'anywhere' }}>
                  <strong>{r.reviewer}</strong> <span className="apg-muted">{r.reviewerFamily} · {r.when}</span>
                  <div>{r.note}</div>
                  {r.artifactRef.startsWith('/')
                    ? <Link href={r.artifactRef} className="apg-mono">{r.artifactRef}</Link>
                    : <span className="apg-mono apg-muted">{r.artifactRef}</span>}
                </div>
                <span className={`apg-badge ${VERDICT_BADGE[r.verdict]}`}>{r.verdict}</span>
              </div>
            ))}
            <div className="apg-pad" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <input
                  type="text"
                  aria-label="Reviewer ID"
                  placeholder="Reviewer ID"
                  value={prReviewer}
                  onChange={(e) => setPrReviewer(e.target.value)}
                  style={{ flex: 1, minWidth: 110 }}
                />
                <input
                  type="text"
                  aria-label="Artifact hash"
                  placeholder="PR/commit/incident hash"
                  value={prHash}
                  onChange={(e) => setPrHash(e.target.value)}
                  style={{ flex: 1, minWidth: 140 }}
                />
                <select
                  aria-label="Review verdict"
                  value={prVerdict}
                  onChange={(e) => setPrVerdict(e.target.value as 'PASS' | 'WARN' | 'FLAG' | 'FAIL')}
                >
                  <option value="PASS">PASS</option>
                  <option value="WARN">WARN</option>
                  <option value="FLAG">FLAG</option>
                  <option value="FAIL">FAIL</option>
                </select>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type="text"
                  aria-label="Review summary"
                  placeholder="Summary of verified artifact"
                  value={prSummary}
                  onChange={(e) => setPrSummary(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button type="button" className="apg-btn apg-btn-sm" onClick={() => void submitPeerReview()}>
                  Add review
                </button>
              </div>
              {prError && <span style={{ color: 'var(--danger)', fontSize: 12 }}>{prError}</span>}
            </div>
            <div className="apg-card-foot">Reviews require a non-empty artifact hash and persist to /api/v1/agents/:id/peer-reviews.</div>
          </section>
        </div>
      </div>
    </div>
  )
}
