'use client'

import { useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Play, Plus, Save, Trash2 } from 'lucide-react'
import {
  DEFAULT_AUTHOR_GRAPH,
  canonicalGraphFilename,
  extractSavedGraphFilename,
  validateAuthorGraph,
  type AuthorEdge,
  type AuthorGraph,
  type AuthorNode,
  type EdgeCondition,
} from '@/lib/graph-author'

interface ActionFeedback {
  tone: 'ok' | 'warn' | 'danger'
  message: string
  detail?: string
}

const CONDITIONS: readonly EdgeCondition[] = ['PASS', 'FAIL', 'ALWAYS']
const EFFORTS: readonly AuthorNode['effort'][] = ['low', 'medium', 'high']

export function VisualGraphAuthor({
  initialGraph = DEFAULT_AUTHOR_GRAPH,
  onSaved,
}: {
  initialGraph?: AuthorGraph
  onSaved?: (graph: AuthorGraph) => void
}) {
  const [graph, setGraph] = useState<AuthorGraph>(initialGraph)
  const [savedFilename, setSavedFilename] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [launching, setLaunching] = useState(false)
  const [dryRun, setDryRun] = useState(true)
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null)
  const [launchFeedback, setLaunchFeedback] = useState<ActionFeedback | null>(null)

  const validation = useMemo(() => validateAuthorGraph(graph), [graph])

  function updateNode(index: number, patch: Partial<AuthorNode>) {
    setGraph((prev) => {
      const nextNodes = prev.nodes.map((node, i) => (i === index ? { ...node, ...patch } : node))
      const oldId = prev.nodes[index]?.id
      const newId = patch.id
      const nextEntry = newId && prev.entry === oldId ? newId : prev.entry
      const nextEdges =
        newId && oldId && newId !== oldId
          ? prev.edges.map((e) => ({
              ...e,
              from: e.from === oldId ? newId : e.from,
              to: e.to === oldId ? newId : e.to,
            }))
          : prev.edges
      return { ...prev, entry: nextEntry, nodes: nextNodes, edges: nextEdges }
    })
  }

  function addNode() {
    setGraph((prev) => {
      let idx = prev.nodes.length + 1
      while (prev.nodes.some((n) => n.id === `step-${idx}`)) idx += 1
      const newNode: AuthorNode = {
        id: `step-${idx}`,
        label: `Step ${idx}`,
        role: 'Builder',
        model: 'default',
        effort: 'low',
        tool_scope: 'read-only',
      }
      return {
        ...prev,
        entry: prev.entry || newNode.id,
        nodes: [...prev.nodes, newNode],
      }
    })
  }

  function removeNode(index: number) {
    setGraph((prev) => {
      const target = prev.nodes[index]
      if (!target) return prev
      const nextNodes = prev.nodes.filter((_, i) => i !== index)
      const nextEdges = prev.edges.filter((e) => e.from !== target.id && e.to !== target.id)
      const nextEntry = prev.entry === target.id ? nextNodes[0]?.id ?? '' : prev.entry
      return { ...prev, entry: nextEntry, nodes: nextNodes, edges: nextEdges }
    })
  }

  function updateEdge(index: number, patch: Partial<AuthorEdge>) {
    setGraph((prev) => ({
      ...prev,
      edges: prev.edges.map((edge, i) => (i === index ? { ...edge, ...patch } : edge)),
    }))
  }

  function addEdge() {
    setGraph((prev) => {
      const from = prev.nodes[0]?.id ?? ''
      const to = prev.nodes[1]?.id ?? from
      if (!from) return prev
      return {
        ...prev,
        edges: [...prev.edges, { from, to, condition: 'PASS', max_loops: 1 }],
      }
    })
  }

  function removeEdge(index: number) {
    setGraph((prev) => ({
      ...prev,
      edges: prev.edges.filter((_, i) => i !== index),
    }))
  }

  async function saveGraph() {
    if (saving) return
    if (!validation.valid) {
      setFeedback({ tone: 'danger', message: validation.errors[0] ?? 'Fix validation errors before saving.' })
      return
    }
    setSaving(true)
    setFeedback(null)
    try {
      const requestedFilename = canonicalGraphFilename(graph.id)
      const payload: AuthorGraph & { filename: string } = {
        ...graph,
        id: graph.id.trim(),
        name: requestedFilename,
        filename: requestedFilename,
      }
      const res = await fetch('/api/v1/graphs', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-central-hub-action': '1',
        },
        body: JSON.stringify(payload),
      })
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (res.ok && data.ok === true) {
        const actualFilename = extractSavedGraphFilename(data, requestedFilename)
        setSavedFilename(actualFilename)
        setFeedback({ tone: 'ok', message: `Saved graph "${actualFilename}" to loop-engine.` })
        onSaved?.({ ...graph, id: graph.id.trim(), name: actualFilename })
      } else if (data.status === 'offline') {
        setFeedback({
          tone: 'warn',
          message: 'Validated locally (loop-engine offline).',
          detail: typeof data.error === 'string' ? data.error : 'Set LOOP_ENGINE_API_URL to persist graphs.',
        })
      } else {
        setFeedback({
          tone: 'danger',
          message: typeof data.error === 'string' ? data.error : 'Failed to save graph.',
        })
      }
    } catch {
      setFeedback({ tone: 'danger', message: 'Could not reach /api/v1/graphs.' })
    } finally {
      setSaving(false)
    }
  }

  async function launchRun() {
    if (launching) return
    setLaunching(true)
    setLaunchFeedback(null)
    try {
      const filename = savedFilename ?? canonicalGraphFilename(graph.id)
      const res = await fetch('/api/v1/runs', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-central-hub-action': '1',
        },
        body: JSON.stringify({ graph: filename, dry_run: dryRun, inputs: {} }),
      })
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (res.ok && (data.run_id || data.ok === true)) {
        const runId = typeof data.run_id === 'string' ? data.run_id : 'started'
        setLaunchFeedback({ tone: 'ok', message: `Run launched: ${runId}` })
      } else {
        setLaunchFeedback({
          tone: res.status === 503 ? 'warn' : 'danger',
          message:
            typeof data.error === 'string'
              ? data.error
              : `Run launch unavailable (HTTP ${res.status}).`,
        })
      }
    } catch {
      setLaunchFeedback({ tone: 'danger', message: 'Could not reach /api/v1/runs.' })
    } finally {
      setLaunching(false)
    }
  }

  return (
    <section
      className="apg-panel is-static"
      data-testid="visual-graph-author"
      aria-label="Visual Graph Authoring"
      style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 16 }}>Visual Graph Authoring</h2>
          <p className="apg-muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Define DAG nodes, conditional verdict edges, and bounded retry caps with live cycle and reachability checks.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span
            data-testid="graph-validation-badge"
            className="apg-state"
            style={{
              padding: '4px 10px',
              borderRadius: 999,
              border: `1px solid ${validation.valid ? 'var(--accent)' : 'var(--danger)'}`,
              background: validation.valid ? 'var(--accent-soft)' : 'var(--danger-bg)',
              color: validation.valid ? 'var(--accent)' : 'var(--danger)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {validation.valid ? <CheckCircle2 size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />}
            {validation.valid ? 'DAG Valid' : 'Validation Errors'}
          </span>
          <button
            type="button"
            className="btn sm primary"
            data-testid="graph-save-btn"
            onClick={() => {
              void saveGraph()
            }}
            disabled={saving}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Save size={13} aria-hidden="true" />
            <span>{saving ? 'Saving…' : 'Save Graph'}</span>
          </button>
          <label
            data-testid="graph-dry-run-toggle"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              padding: '3px 8px',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: dryRun ? 'var(--bg)' : 'var(--warn-bg)',
              color: dryRun ? 'var(--text)' : 'var(--warn)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={!dryRun}
              onChange={(e) => setDryRun(!e.target.checked)}
              aria-label="Run live instead of dry run"
            />
            <span>{dryRun ? 'Dry Run' : 'Live Run'}</span>
          </label>
          <button
            type="button"
            className="btn sm"
            data-testid="graph-launch-btn"
            onClick={() => {
              void launchRun()
            }}
            disabled={launching}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Play size={13} aria-hidden="true" />
            <span>{launching ? 'Launching…' : dryRun ? 'Launch Run' : 'Launch Live'}</span>
          </button>
        </div>
      </div>

      {/* Graph metadata */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
          gap: 10,
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span className="apg-muted">Graph ID</span>
          <input
            type="text"
            aria-label="Graph ID"
            data-testid="graph-id-input"
            value={graph.id}
            onChange={(e) => {
              const nextId = e.target.value
              setSavedFilename(null)
              setGraph((prev) => ({
                ...prev,
                id: nextId,
                name: canonicalGraphFilename(nextId),
              }))
            }}
            style={{
              padding: '6px 8px',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: 'var(--bg)',
              color: 'var(--text)',
              font: 'inherit',
            }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span className="apg-muted">Entry Node</span>
          <select
            aria-label="Entry node"
            data-testid="graph-entry-select"
            value={graph.entry}
            onChange={(e) => setGraph((prev) => ({ ...prev, entry: e.target.value }))}
            style={{
              padding: '6px 8px',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: 'var(--bg)',
              color: 'var(--text)',
              font: 'inherit',
            }}
          >
            {graph.nodes.map((node) => (
              <option key={node.id} value={node.id}>
                {node.id}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Validation summary */}
      {(validation.errors.length > 0 || validation.warnings.length > 0 || validation.boundedLoops.length > 0) && (
        <div
          data-testid="graph-validation-details"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: 10,
            borderRadius: 6,
            border: `1px solid ${validation.errors.length > 0 ? 'var(--danger)' : 'var(--warn)'}`,
            background: validation.errors.length > 0 ? 'var(--danger-bg)' : 'var(--warn-bg)',
            fontSize: 12,
          }}
        >
          {validation.errors.map((err) => (
            <div key={err} style={{ color: 'var(--danger)' }}>
              Error: {err}
            </div>
          ))}
          {validation.warnings.map((warn) => (
            <div key={warn} style={{ color: 'var(--warn)' }}>
              Warning: {warn}
            </div>
          ))}
          {validation.boundedLoops.length > 0 && (
            <div className="apg-muted">Bounded retry loops: {validation.boundedLoops.join(', ')}</div>
          )}
        </div>
      )}

      {feedback && (
        <div
          role="status"
          data-testid="graph-save-feedback"
          style={{
            padding: '8px 10px',
            borderRadius: 6,
            border: `1px solid ${feedback.tone === 'ok' ? 'var(--accent)' : feedback.tone === 'warn' ? 'var(--warn)' : 'var(--danger)'}`,
            background: feedback.tone === 'ok' ? 'var(--accent-soft)' : feedback.tone === 'warn' ? 'var(--warn-bg)' : 'var(--danger-bg)',
            fontSize: 12.5,
          }}
        >
          <strong>{feedback.message}</strong>
          {feedback.detail && <div className="apg-muted">{feedback.detail}</div>}
        </div>
      )}

      {launchFeedback && (
        <div
          role="status"
          data-testid="graph-launch-feedback"
          style={{
            padding: '8px 10px',
            borderRadius: 6,
            border: `1px solid ${launchFeedback.tone === 'ok' ? 'var(--accent)' : launchFeedback.tone === 'warn' ? 'var(--warn)' : 'var(--danger)'}`,
            background:
              launchFeedback.tone === 'ok'
                ? 'var(--accent-soft)'
                : launchFeedback.tone === 'warn'
                  ? 'var(--warn-bg)'
                  : 'var(--danger-bg)',
            fontSize: 12.5,
          }}
        >
          <strong>{launchFeedback.message}</strong>
        </div>
      )}

      {/* Nodes editor */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>Nodes ({graph.nodes.length})</h3>
          <button
            type="button"
            className="btn sm"
            data-testid="graph-add-node-btn"
            onClick={addNode}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            <Plus size={13} aria-hidden="true" />
            <span>Add Node</span>
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {graph.nodes.map((node, idx) => {
            const inCycle = validation.cycleNodes.includes(node.id)
            const unreachable = validation.unreachableNodes.includes(node.id)
            return (
              <div
                key={`node-${idx}`}
                data-testid={`graph-node-row-${idx}`}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 130px), 1fr))',
                  gap: 8,
                  padding: 10,
                  borderRadius: 6,
                  border: `1px solid ${inCycle ? 'var(--danger)' : unreachable ? 'var(--warn)' : 'var(--border)'}`,
                  background: 'var(--surface)',
                  alignItems: 'end',
                }}
              >
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                  <span className="apg-muted">ID</span>
                  <input
                    type="text"
                    aria-label={`Node ${idx + 1} ID`}
                    value={node.id}
                    onChange={(e) => updateNode(idx, { id: e.target.value })}
                    style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                  <span className="apg-muted">Label / Prompt</span>
                  <input
                    type="text"
                    aria-label={`Node ${idx + 1} label`}
                    value={node.label}
                    onChange={(e) => updateNode(idx, { label: e.target.value })}
                    style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                  <span className="apg-muted">Role</span>
                  <input
                    type="text"
                    aria-label={`Node ${idx + 1} role`}
                    value={node.role}
                    onChange={(e) => updateNode(idx, { role: e.target.value })}
                    style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                  <span className="apg-muted">Model</span>
                  <input
                    type="text"
                    aria-label={`Node ${idx + 1} model`}
                    value={node.model}
                    onChange={(e) => updateNode(idx, { model: e.target.value })}
                    style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                  <span className="apg-muted">Effort</span>
                  <select
                    aria-label={`Node ${idx + 1} effort`}
                    value={node.effort}
                    onChange={(e) => updateNode(idx, { effort: e.target.value as AuthorNode['effort'] })}
                    style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                  >
                    {EFFORTS.map((eff) => (
                      <option key={eff} value={eff}>
                        {eff}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                  <span className="apg-muted">Tool Scope</span>
                  <input
                    type="text"
                    aria-label={`Node ${idx + 1} tool scope`}
                    value={node.tool_scope}
                    onChange={(e) => updateNode(idx, { tool_scope: e.target.value })}
                    style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                  />
                </label>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn sm"
                    aria-label={`Remove node ${node.id}`}
                    onClick={() => removeNode(idx)}
                    disabled={graph.nodes.length <= 1}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Edges editor */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>Conditional Edges ({graph.edges.length})</h3>
          <button
            type="button"
            className="btn sm"
            data-testid="graph-add-edge-btn"
            onClick={addEdge}
            disabled={graph.nodes.length < 1}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            <Plus size={13} aria-hidden="true" />
            <span>Add Edge</span>
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {graph.edges.map((edge, idx) => (
            <div
              key={`edge-${idx}`}
              data-testid={`graph-edge-row-${idx}`}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 120px), 1fr))',
                gap: 8,
                padding: 10,
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                alignItems: 'end',
              }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                <span className="apg-muted">From</span>
                <select
                  aria-label={`Edge ${idx + 1} from`}
                  value={edge.from}
                  onChange={(e) => updateEdge(idx, { from: e.target.value })}
                  style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                >
                  {graph.nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.id}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                <span className="apg-muted">To</span>
                <select
                  aria-label={`Edge ${idx + 1} to`}
                  value={edge.to}
                  onChange={(e) => updateEdge(idx, { to: e.target.value })}
                  style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                >
                  {graph.nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.id}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                <span className="apg-muted">Condition</span>
                <select
                  aria-label={`Edge ${idx + 1} condition`}
                  value={edge.condition}
                  onChange={(e) => updateEdge(idx, { condition: e.target.value as EdgeCondition })}
                  style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                >
                  {CONDITIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 }}>
                <span className="apg-muted">Max Loops</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  aria-label={`Edge ${idx + 1} max loops`}
                  value={edge.max_loops}
                  onChange={(e) => updateEdge(idx, { max_loops: Math.max(1, Number(e.target.value) || 1) })}
                  style={{ padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', font: 'inherit' }}
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn sm"
                  aria-label={`Remove edge ${edge.from} to ${edge.to}`}
                  onClick={() => removeEdge(idx)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
