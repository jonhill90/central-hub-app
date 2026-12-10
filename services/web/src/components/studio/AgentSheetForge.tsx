'use client'

import React, { useState } from 'react'
import {
  Shield,
  Wrench,
  Search,
  BookOpen,
  Cpu,
  Database,
  Check,
  Copy,
  Layers,
  Lock,
  Sliders,
  FlaskConical,
} from 'lucide-react'
import {
  STARTER_AGENT_PROFILES,
  KNOWLEDGE_METHODS,
  KNOWLEDGE_BENCHMARK_SUMMARY,
  KNOWLEDGE_PROVE_IT_MATRIX,
  type AgentProfileV1,
  type KnowledgeMethod,
} from '@/lib/agent-sheet-v1'

const ROLE_ICON: Record<AgentProfileV1['identity']['role'], React.ReactNode> = {
  Researcher: <Search size={15} />,
  Builder: <Wrench size={15} />,
  Verifier: <Shield size={15} />,
  'Knowledge Steward': <BookOpen size={15} />,
}

export function AgentSheetForge({ compact = false }: { compact?: boolean }) {
  const [profiles, setProfiles] = useState<AgentProfileV1[]>(STARTER_AGENT_PROFILES)
  const [selectedId, setSelectedId] = useState<string>(STARTER_AGENT_PROFILES[0].id)
  const [tab, setTab] = useState<'profile' | 'matrix' | 'json'>('profile')
  const [copied, setCopied] = useState(false)

  const active = profiles.find((s) => s.id === selectedId) ?? profiles[0]

  const updateKnowledge = (primary: KnowledgeMethod) => {
    setProfiles((prev) =>
      prev.map((s) =>
        s.id === active.id
          ? {
              ...s,
              knowledge: {
                ...s.knowledge,
                primary,
                fallback: KNOWLEDGE_METHODS.map((k) => k.id).filter((k) => k !== primary).slice(0, 2),
              },
            }
          : s,
      ),
    )
  }

  const updateEffort = (reasoningEffort: 'low' | 'medium' | 'high') => {
    setProfiles((prev) =>
      prev.map((s) => (s.id === active.id ? { ...s, budgets: { ...s.budgets, reasoningEffort } } : s)),
    )
  }

  const copyJson = () => {
    navigator.clipboard?.writeText(JSON.stringify(active, null, 2))
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const totalSkillTokens = active.capabilities.skills.reduce((acc, s) => acc + s.tokenCostEst, 0)

  return (
    <section
      className={`mb-5 min-w-0 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] ${
        compact ? 'p-3.5 sm:p-4' : 'p-3.5 sm:p-5'
      }`}
    >
      {/* Header Bar */}
      <div
        className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Sliders size={16} color="var(--info)" className="shrink-0" />
            <span style={{ fontSize: 15, fontWeight: 650, letterSpacing: '-0.01em', color: 'var(--text)' }}>
              Composable Agent Profile Builder (v1)
            </span>
            <span
              className="whitespace-nowrap"
              style={{
                fontSize: 11,
                padding: '2px 8px',
                borderRadius: 999,
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
                border: '1px solid var(--border)',
              }}
            >
              Apache-2.0 · Zero Lock-In
            </span>
          </div>
          <p className="mt-1 mb-0 text-xs text-[var(--muted)] line-clamp-3 sm:line-clamp-none">
            Configure role, skills, hub-mcp tool access, knowledge retrieval backend, budgets, and execution guardrails in plain engineering terms.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(['profile', 'matrix', 'json'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className="shrink-0 whitespace-nowrap"
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 550,
                cursor: 'pointer',
                border: tab === t ? '1px solid var(--info)' : '1px solid var(--border)',
                background: tab === t ? 'var(--info-bg)' : 'var(--bg-subtle)',
                color: tab === t ? 'var(--info)' : 'var(--muted)',
              }}
            >
              {t === 'profile' ? 'Agent Profile' : t === 'matrix' ? 'Knowledge Benchmark Matrix' : 'Portable JSON'}
            </button>
          ))}
          <button
            type="button"
            onClick={copyJson}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap"
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              fontSize: 12,
              cursor: 'pointer',
              border: '1px solid var(--border)',
              background: 'var(--bg-subtle)',
              color: copied ? 'var(--accent)' : 'var(--text)',
            }}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? 'Copied' : 'Export JSON'}
          </button>
        </div>
      </div>

      {/* Role Selector Strip */}
      <div
        className={`mb-4 grid gap-2.5 ${
          profiles.length >= 5 ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5' : 'grid-cols-2 lg:grid-cols-4'
        }`}
      >
        {profiles.map((profile) => {
          const isSel = profile.id === active.id
          return (
            <button
              key={profile.id}
              type="button"
              onClick={() => setSelectedId(profile.id)}
              className="forge-role-btn min-w-0 transition-colors"
              style={{
                cursor: 'pointer',
                background: isSel ? 'var(--raised)' : 'var(--bg-subtle)',
                border: isSel ? `1px solid ${profile.identity.color}` : '1px solid var(--border-subtle)',
              }}
            >
              <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
                <span
                  className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold"
                  style={{ color: profile.identity.color }}
                >
                  <span className="shrink-0">{ROLE_ICON[profile.identity.role]}</span>
                  <span className="break-words">{profile.identity.role}</span>
                </span>
                <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">
                  {profile.guardrails.mode}
                </span>
              </div>
              <div className="mt-0.5 text-xs leading-snug text-[var(--muted)]">
                {profile.identity.summary}
              </div>
            </button>
          )
        })}
      </div>

      {tab === 'profile' && (
        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-[1.15fr_1fr]">
          {/* Left Column: Budgets + Empirical Telemetry + Skills + Tools */}
          <div className="flex min-w-0 flex-col gap-3">
            <div className="min-w-0 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 sm:p-3.5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                  <Cpu size={14} color={active.identity.color} /> Budgets &amp; Model Binding
                </span>
                <span className="break-all font-mono text-[11px] text-[var(--muted)]">
                  {active.model.binding}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-2">
                  <div className="text-[10px] uppercase text-[var(--muted)]">Task Token Cap</div>
                  <div style={{ fontSize: 14, fontWeight: 650, color: 'var(--text)', marginTop: 2 }}>
                    {Math.round(active.budgets.maxTokensPerTask / 1000)}k
                  </div>
                </div>
                <div className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-2">
                  <div className="text-[10px] uppercase text-[var(--muted)]">Gated Writes/Day</div>
                  <div style={{ fontSize: 14, fontWeight: 650, color: 'var(--warn)', marginTop: 2 }}>
                    {active.budgets.dailyGatedWriteCap > 0 ? `${active.budgets.dailyGatedWriteCap} max` : '0 (RO)'}
                  </div>
                </div>
                <div className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-2">
                  <div className="text-[10px] uppercase text-[var(--muted)]">Verification</div>
                  <div className="mt-0.5 break-words text-[13px] font-semibold text-[var(--accent)]">
                    {active.budgets.verificationRigor}
                  </div>
                </div>
                <div className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-2">
                  <div className="text-[10px] uppercase text-[var(--muted)]">Reasoning</div>
                  <div style={{ display: 'flex', gap: 4, marginTop: 3 }}>
                    {(['low', 'medium', 'high'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => updateEffort(lvl)}
                        style={{
                          padding: '1px 5px',
                          fontSize: 10,
                          borderRadius: 4,
                          cursor: 'pointer',
                          border: 'none',
                          background: active.budgets.reasoningEffort === lvl ? active.identity.color : 'var(--raised)',
                          color: active.budgets.reasoningEffort === lvl ? 'var(--bg)' : 'var(--muted)',
                          fontWeight: 650,
                        }}
                      >
                        {lvl[0].toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Evidence-Backed Evaluation Metrics (unmeasured until n >= 50 benchmark runs) */}
              <div className="mt-2 flex flex-wrap gap-1.5 sm:grid sm:grid-cols-6">
                {[
                  { label: 'Success', metric: 'task %' },
                  { label: 'Latency', metric: 'p50 ms' },
                  { label: 'Endurance', metric: 'steps' },
                  { label: 'Retrieval', metric: 'p@5' },
                  { label: 'Accuracy', metric: 'halluc %' },
                  { label: 'Handoff', metric: 'accept %' },
                ].map((st) => (
                  <div
                    key={st.label}
                    title={`${st.label} (${st.metric}) — unmeasured until benchmark runs (n >= 50)`}
                    className="min-w-[92px] flex-1 rounded-[7px] border border-dashed border-[var(--border)] bg-[var(--surface-subtle)] p-1.5 text-center sm:min-w-0"
                  >
                    <div style={{ fontSize: 10, fontWeight: 650, color: 'var(--text)' }}>{st.label}</div>
                    <div style={{ fontSize: 12, fontFamily: 'monospace', color: 'var(--muted)', marginTop: 1 }}>—</div>
                    <div style={{ fontSize: 9, color: 'var(--muted)' }}>{st.metric}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Loaded Skills */}
            <div className="min-w-0 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 sm:p-3.5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                  <Layers size={14} color="var(--gl-violet)" /> On-Demand Skills
                </span>
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>~{totalSkillTokens} tok overhead</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {active.capabilities.skills.map((sk) => (
                  <div
                    key={sk.id}
                    className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-semibold text-[var(--text)]">{sk.id}</span>
                      <span className="ml-2 text-[11px] text-[var(--muted)]">{sk.provenance}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px]" style={{ color: 'var(--gl-violet)' }}>
                      v{sk.version} · {sk.tokenCostEst}t
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* MCP Tool Permissions */}
            <div className="min-w-0 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 sm:p-3.5">
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', marginBottom: 8 }}>
                MCP Tool Permissions ({active.capabilities.mcp.server})
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {active.capabilities.mcp.read.map((tool) => (
                  <span
                    key={tool}
                    style={{
                      fontSize: 11,
                      fontFamily: 'monospace',
                      padding: '3px 8px',
                      borderRadius: 6,
                      background: 'var(--info-bg)',
                      color: 'var(--info)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    {tool}
                  </span>
                ))}
                {active.capabilities.mcp.approvalGated.map((tool) => (
                  <span
                    key={tool}
                    style={{
                      fontSize: 11,
                      fontFamily: 'monospace',
                      padding: '3px 8px',
                      borderRadius: 6,
                      background: 'var(--warn-bg)',
                      color: 'var(--warn)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    🔒 {tool}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Right Column: Knowledge Method Swapper + Execution Governance */}
          <div className="flex min-w-0 flex-col gap-3">
            <div className="min-w-0 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 sm:p-3.5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                  <Database size={14} color="var(--accent)" /> Primary Knowledge Method (Click to Swap)
                </span>
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>topK={active.knowledge.topK}</span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {KNOWLEDGE_METHODS.map((km) => {
                  const isPrim = active.knowledge.primary === km.id
                  const isFb = active.knowledge.fallback.includes(km.id)
                  return (
                    <button
                      key={km.id}
                      type="button"
                      onClick={() => updateKnowledge(km.id)}
                      className="forge-km-btn min-w-0"
                      style={{
                        cursor: 'pointer',
                        background: isPrim ? 'var(--accent-soft)' : 'var(--surface)',
                        border: isPrim
                          ? '1px solid var(--accent)'
                          : isFb
                            ? '1px dashed var(--border-strong)'
                            : '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span style={{ fontSize: 12, fontWeight: 650, color: isPrim ? 'var(--accent)' : 'var(--text)' }}>
                          {km.label}
                        </span>
                        {isPrim && <span style={{ fontSize: 10, color: 'var(--accent)', fontWeight: 650 }}>PRIMARY</span>}
                        {!isPrim && isFb && <span style={{ fontSize: 10, color: 'var(--muted)' }}>FALLBACK</span>}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>{km.strength}</div>
                      <div className="mt-1 break-words font-mono text-[10px] text-[var(--muted)]">
                        Exit: {km.exitArtifact}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="min-w-0 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 sm:p-3.5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                  <Lock size={14} color="var(--danger)" /> Guardrails &amp; Execution Governance
                </span>
                <span style={{ fontSize: 11, color: 'var(--danger)', fontFamily: 'monospace' }}>
                  WIP={active.guardrails.maxConcurrentTasks} · defaultDeny
                </span>
              </div>
              <div className="mb-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                <div className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-2">
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Reviewer</div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', marginTop: 2 }}>
                    {active.guardrails.execution.reviewer ?? 'None'}
                  </div>
                </div>
                <div className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-2">
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Approver</div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--warn)', marginTop: 2 }}>
                    {active.guardrails.execution.approver ?? 'Read-Only'}
                  </div>
                </div>
                <div className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-2">
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Watchdog</div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--info)', marginTop: 2 }}>
                    {active.guardrails.execution.watchdog ?? 'None'}
                  </div>
                </div>
              </div>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                <strong style={{ color: 'var(--text)' }}>Hard Denies:</strong>{' '}
                {active.guardrails.denyResources.join(' · ')}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'matrix' && (
        <div className="min-w-0 overflow-x-auto rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 sm:p-3.5">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
              <FlaskConical size={14} color="var(--warn)" /> Knowledge Method Benchmark Matrix (3,495 Markdown files · 13,190 graph edges · live c1 fact graph: 887 facts)
            </span>
            <span style={{ fontSize: 11, color: 'var(--accent)' }}>
              Fact Graph: 253ms / 4,252 tok (5.3x leaner) / R@5 0.125 / MRR 0.200 (0.800 in-graph) / 100% abstention · Markdown Vault: 1815ms / ~120k tok · BM25+Graph: 53ms / ~23k tok / 100% abstention · Episodic Skills: not tested
            </span>
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--muted)', textAlign: 'left' }}>
                <th style={{ padding: '8px 10px' }}>Test</th>
                <th style={{ padding: '8px 10px' }}>Central Hub Task</th>
                <th style={{ padding: '8px 10px' }}>Fact Graph</th>
                <th style={{ padding: '8px 10px' }}>Markdown Vault</th>
                <th style={{ padding: '8px 10px' }}>BM25+Graph</th>
                <th style={{ padding: '8px 10px' }}>Episodic Skills</th>
              </tr>
            </thead>
            <tbody>
              {KNOWLEDGE_PROVE_IT_MATRIX.map((row) => (
                <tr key={row.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  <td style={{ padding: '10px', fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap' }}>
                    {row.id} · {row.name}
                  </td>
                  <td style={{ padding: '10px', color: 'var(--muted)', maxWidth: 280 }}>{row.task}</td>
                  {(['fact-graph', 'obsidian-vault', 'hybrid-bm25-vector-rag', 'episodic-skills'] as const).map((m) => {
                    const val = row.results[m].precisionAt5
                    const measured = val !== 'not tested'
                    return (
                      <td
                        key={m}
                        style={{
                          padding: '10px',
                          fontFamily: 'monospace',
                          fontSize: 11,
                          color: measured ? 'var(--text)' : 'var(--muted)',
                        }}
                      >
                        {val}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {KNOWLEDGE_BENCHMARK_SUMMARY.map((item) => (
              <div
                key={item.method}
                className="min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-2 text-[11px]"
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span style={{ fontWeight: 650, color: 'var(--text)' }}>{item.label}</span>
                  <span
                    style={{
                      fontSize: 10,
                      fontFamily: 'monospace',
                      color: item.status === 'measured' ? 'var(--accent)' : 'var(--muted)',
                    }}
                  >
                    {item.status === 'measured' ? 'measured live' : 'not tested'}
                  </span>
                </div>
                {item.status === 'measured' && item.recallAt5 !== null && item.mrr !== null ? (
                  <div style={{ fontFamily: 'monospace', color: 'var(--text)', marginBottom: 4 }}>
                    R@5 {item.recallAt5.toFixed(3)} · MRR {item.mrr.toFixed(3)}
                    {item.inGraphMrr != null ? ` (${item.inGraphMrr.toFixed(3)} in-graph)` : ''} · {item.latencyMs}ms ·{' '}
                    {item.tokensPerQuery} tok · {Math.round((item.abstentionRate ?? 0) * 100)}% abstain
                  </div>
                ) : (
                  <div style={{ fontFamily: 'monospace', color: 'var(--muted)', marginBottom: 4 }}>not tested</div>
                )}
                <div style={{ color: 'var(--muted)', lineHeight: 1.35 }}>{item.note}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'json' && (
        <pre
          style={{
            margin: 0,
            padding: 14,
            borderRadius: 10,
            background: 'var(--bg)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--info)',
            fontSize: 11.5,
            maxHeight: 380,
            overflow: 'auto',
          }}
        >
          {JSON.stringify(active, null, 2)}
        </pre>
      )}
    </section>
  )
}
