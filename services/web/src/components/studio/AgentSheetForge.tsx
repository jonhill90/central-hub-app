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
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 12,
        padding: compact ? 16 : 20,
        color: 'var(--text)',
        marginBottom: 20,
      }}
    >
      {/* Header Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 16,
          paddingBottom: 14,
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sliders size={16} color="var(--info)" />
            <span style={{ fontSize: 15, fontWeight: 650, letterSpacing: '-0.01em', color: 'var(--text)' }}>
              Composable Agent Profile Builder (v1)
            </span>
            <span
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
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--muted)' }}>
            Configure role, skills, hub-mcp tool access, knowledge retrieval backend, budgets, and execution guardrails in plain engineering terms.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {(['profile', 'matrix', 'json'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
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
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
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
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          gap: 10,
          marginBottom: 16,
        }}
      >
        {profiles.map((profile) => {
          const isSel = profile.id === active.id
          return (
            <button
              key={profile.id}
              type="button"
              onClick={() => setSelectedId(profile.id)}
              style={{
                textAlign: 'left',
                padding: '12px 14px',
                borderRadius: 10,
                cursor: 'pointer',
                background: isSel ? 'var(--raised)' : 'var(--bg-subtle)',
                border: isSel ? `1px solid ${profile.identity.color}` : '1px solid var(--border-subtle)',
                transition: 'border-color 140ms ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: profile.identity.color, fontSize: 12, fontWeight: 650 }}>
                  {ROLE_ICON[profile.identity.role]}
                  {profile.identity.role}
                </span>
                <span style={{ fontSize: 10, color: 'var(--muted)', fontFamily: 'monospace' }}>
                  {profile.guardrails.mode}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, lineHeight: 1.35 }}>
                {profile.identity.summary}
              </div>
            </button>
          )
        })}
      </div>

      {tab === 'profile' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 14 }}>
          {/* Left Column: Budgets + Empirical Telemetry + Skills + Tools */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                  <Cpu size={14} color={active.identity.color} /> Budgets &amp; Model Binding
                </span>
                <span style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--muted)' }}>
                  {active.model.binding}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
                <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border-subtle)' }}>
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Task Token Cap</div>
                  <div style={{ fontSize: 14, fontWeight: 650, color: 'var(--text)', marginTop: 2 }}>
                    {Math.round(active.budgets.maxTokensPerTask / 1000)}k
                  </div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border-subtle)' }}>
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Gated Writes/Day</div>
                  <div style={{ fontSize: 14, fontWeight: 650, color: 'var(--warn)', marginTop: 2 }}>
                    {active.budgets.dailyGatedWriteCap > 0 ? `${active.budgets.dailyGatedWriteCap} max` : '0 (RO)'}
                  </div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border-subtle)' }}>
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Verification</div>
                  <div style={{ fontSize: 13, fontWeight: 650, color: 'var(--accent)', marginTop: 2 }}>
                    {active.budgets.verificationRigor}
                  </div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border-subtle)' }}>
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Reasoning</div>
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
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 6, marginTop: 8 }}>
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
                    style={{
                      padding: '6px 6px',
                      borderRadius: 7,
                      background: 'var(--surface-subtle)',
                      border: '1px dashed var(--border)',
                      textAlign: 'center',
                    }}
                  >
                    <div style={{ fontSize: 10, fontWeight: 650, color: 'var(--text)' }}>{st.label}</div>
                    <div style={{ fontSize: 12, fontFamily: 'monospace', color: 'var(--muted)', marginTop: 1 }}>—</div>
                    <div style={{ fontSize: 9, color: 'var(--muted)' }}>{st.metric}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Loaded Skills */}
            <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                  <Layers size={14} color="var(--gl-violet)" /> On-Demand Skills
                </span>
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>~{totalSkillTokens} tok overhead</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {active.capabilities.skills.map((sk) => (
                  <div
                    key={sk.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--surface)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 12,
                    }}
                  >
                    <div>
                      <span style={{ fontFamily: 'monospace', color: 'var(--text)', fontWeight: 600 }}>{sk.id}</span>
                      <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--muted)' }}>{sk.provenance}</span>
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--gl-violet)', fontFamily: 'monospace' }}>
                      v{sk.version} · {sk.tokenCostEst}t
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* MCP Tool Permissions */}
            <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 14 }}>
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                  <Database size={14} color="var(--accent)" /> Primary Knowledge Method (Click to Swap)
                </span>
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>topK={active.knowledge.topK}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {KNOWLEDGE_METHODS.map((km) => {
                  const isPrim = active.knowledge.primary === km.id
                  const isFb = active.knowledge.fallback.includes(km.id)
                  return (
                    <button
                      key={km.id}
                      type="button"
                      onClick={() => updateKnowledge(km.id)}
                      style={{
                        textAlign: 'left',
                        padding: '10px 12px',
                        borderRadius: 8,
                        cursor: 'pointer',
                        background: isPrim ? 'var(--accent-soft)' : 'var(--surface)',
                        border: isPrim
                          ? '1px solid var(--accent)'
                          : isFb
                            ? '1px dashed var(--border-strong)'
                            : '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 12, fontWeight: 650, color: isPrim ? 'var(--accent)' : 'var(--text)' }}>
                          {km.label}
                        </span>
                        {isPrim && <span style={{ fontSize: 10, color: 'var(--accent)', fontWeight: 650 }}>PRIMARY</span>}
                        {!isPrim && isFb && <span style={{ fontSize: 10, color: 'var(--muted)' }}>FALLBACK</span>}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>{km.strength}</div>
                      <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 4, fontFamily: 'monospace' }}>
                        Exit: {km.exitArtifact}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                  <Lock size={14} color="var(--danger)" /> Guardrails &amp; Execution Governance
                </span>
                <span style={{ fontSize: 11, color: 'var(--danger)', fontFamily: 'monospace' }}>
                  WIP={active.guardrails.maxConcurrentTasks} · defaultDeny
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, marginBottom: 10 }}>
                <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border-subtle)' }}>
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Reviewer</div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', marginTop: 2 }}>
                    {active.guardrails.execution.reviewer ?? 'None'}
                  </div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border-subtle)' }}>
                  <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase' }}>Approver</div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--warn)', marginTop: 2 }}>
                    {active.guardrails.execution.approver ?? 'Read-Only'}
                  </div>
                </div>
                <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface)', border: '1px solid var(--border-subtle)' }}>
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
        <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 14, overflowX: 'auto' }}>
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
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginTop: 12 }}>
            {KNOWLEDGE_BENCHMARK_SUMMARY.map((item) => (
              <div
                key={item.method}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--surface)',
                  border: '1px solid var(--border-subtle)',
                  fontSize: 11,
                }}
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
