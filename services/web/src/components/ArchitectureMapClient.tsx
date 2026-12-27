'use client'

import { useEffect, useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, Layers, Server, X } from 'lucide-react'
import {
  filterC4View,
  layoutC4View,
  type C4ElementKind,
  type C4Model,
  type C4ViewId,
} from '@/lib/architecture-likec4'

const KIND_META: Record<C4ElementKind, { label: string; stroke: string; fill: string }> = {
  actor: { label: 'Actor', stroke: 'var(--cat-1, #60a5fa)', fill: 'var(--surface)' },
  system: { label: 'System', stroke: 'var(--accent, #38bdf8)', fill: 'var(--surface-2, var(--surface))' },
  container: { label: 'Container', stroke: 'var(--cat-2, #f59e0b)', fill: 'var(--surface)' },
  datastore: { label: 'Datastore', stroke: 'var(--cat-3, #34d399)', fill: 'var(--surface)' },
  external: { label: 'External', stroke: 'var(--muted)', fill: 'var(--surface)' },
}

export function ArchitectureMapClient({ model }: { model: C4Model }) {
  const [viewId, setViewId] = useState<C4ViewId>('containers')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const current = useMemo(() => filterC4View(model, viewId), [model, viewId])
  const layout = useMemo(() => layoutC4View(current.elements, viewId), [current.elements, viewId])
  const boxById = useMemo(() => new Map(layout.nodes.map((n) => [n.element.id, n])), [layout.nodes])
  const selected = selectedId ? boxById.get(selectedId)?.element ?? null : null

  const inbound = useMemo(
    () => (selectedId ? current.relationships.filter((r) => r.to === selectedId) : []),
    [current.relationships, selectedId],
  )
  const outbound = useMemo(
    () => (selectedId ? current.relationships.filter((r) => r.from === selectedId) : []),
    [current.relationships, selectedId],
  )

  const connectedNodes = useMemo(() => {
    if (!selectedId) return null
    const s = new Set<string>([selectedId])
    for (const r of current.relationships) {
      if (r.from === selectedId || r.to === selectedId) {
        s.add(r.from)
        s.add(r.to)
      }
    }
    return s
  }, [current.relationships, selectedId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const switchView = (next: C4ViewId) => {
    setViewId(next)
    setSelectedId(null)
  }

  const labelFor = (id: string) => boxById.get(id)?.element.label ?? id

  return (
    <section className="flex flex-col gap-4" data-testid="architecture-map">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1"
          role="tablist"
          aria-label="C4 Architecture Views"
        >
          <button
            type="button"
            role="tab"
            data-testid="arch-view-context"
            aria-selected={viewId === 'context'}
            className={`btn sm ${viewId === 'context' ? 'primary' : ''}`}
            onClick={() => switchView('context')}
          >
            <Layers size={14} aria-hidden="true" /> Context View
          </button>
          <button
            type="button"
            role="tab"
            data-testid="arch-view-containers"
            aria-selected={viewId === 'containers'}
            className={`btn sm ${viewId === 'containers' ? 'primary' : ''}`}
            onClick={() => switchView('containers')}
          >
            <Server size={14} aria-hidden="true" /> Container View
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
          <span className="pill">{current.elements.length} nodes</span>
          <span className="pill">{current.relationships.length} relationships</span>
          <span className="pill" data-testid="arch-source">
            source: {model.source === 'file' ? 'central-hub.likec4' : 'embedded snapshot'}
          </span>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'flex-start' }}>
        <div className="card overflow-hidden p-3" style={{ flex: '2 1 560px', minWidth: 0, width: '100%' }}>
          <h2 className="m-0 mb-2 text-sm font-semibold">{current.view.title}</h2>
          <svg
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="img"
            aria-label={current.view.title}
            data-testid="arch-svg"
            style={{ width: '100%', height: 'auto', display: 'block', maxWidth: '100%' }}
          >
            <defs>
              <marker
                id="c4-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--muted)" />
              </marker>
            </defs>

            {/* Relationships */}
            <g aria-label="Relationships">
              {current.relationships.map((rel) => {
                const a = boxById.get(rel.from)
                const b = boxById.get(rel.to)
                if (!a || !b) return null
                const x1 = a.x + a.w / 2
                const y1 = a.y + a.h / 2
                const x2 = b.x + b.w / 2
                const y2 = b.y + b.h / 2
                const dx = x2 - x1
                const dy = y2 - y1
                const sx = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? a.x + a.w : a.x) : x1
                const sy = Math.abs(dx) > Math.abs(dy) ? y1 : (dy > 0 ? a.y + a.h : a.y)
                const ex = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? b.x : b.x + b.w) : x2
                const ey = Math.abs(dx) > Math.abs(dy) ? y2 : (dy > 0 ? b.y : b.y + b.h)
                const active = !selectedId || rel.from === selectedId || rel.to === selectedId
                return (
                  <g key={rel.id} opacity={active ? 0.9 : 0.16}>
                    <line
                      x1={sx}
                      y1={sy}
                      x2={ex}
                      y2={ey}
                      stroke={selectedId && active ? 'var(--accent, #38bdf8)' : 'var(--border)'}
                      strokeWidth={selectedId && active ? 2.2 : 1.4}
                      markerEnd="url(#c4-arrow)"
                    />
                    {rel.technology && viewId === 'context' && (
                      <text
                        x={(sx + ex) / 2}
                        y={(sy + ey) / 2 - 6}
                        textAnchor="middle"
                        fontSize="10"
                        fill="var(--muted)"
                      >
                        {rel.technology}
                      </text>
                    )}
                  </g>
                )
              })}
            </g>

            {/* Nodes */}
            <g aria-label="Architecture nodes">
              {layout.nodes.map(({ element: el, x, y, w, h }) => {
                const km = KIND_META[el.kind]
                const isSelected = selectedId === el.id
                const dim = connectedNodes !== null && !connectedNodes.has(el.id)
                return (
                  <g
                    key={el.id}
                    role="button"
                    tabIndex={0}
                    data-testid={`arch-node-${el.id}`}
                    aria-pressed={isSelected}
                    aria-label={`${km.label}: ${el.label}`}
                    opacity={dim ? 0.25 : 1}
                    style={{ cursor: 'pointer', outline: 'none' }}
                    onClick={() => setSelectedId(isSelected ? null : el.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setSelectedId(isSelected ? null : el.id)
                      }
                    }}
                  >
                    <rect
                      x={x}
                      y={y}
                      width={w}
                      height={h}
                      rx={el.kind === 'datastore' ? 14 : 8}
                      fill={km.fill}
                      stroke={isSelected ? 'var(--accent, #38bdf8)' : km.stroke}
                      strokeWidth={isSelected ? 2.8 : 1.6}
                    />
                    <text
                      x={x + 12}
                      y={y + 22}
                      fontSize="10"
                      fontWeight="600"
                      fill={km.stroke}
                      style={{ textTransform: 'uppercase', letterSpacing: '0.04em' }}
                    >
                      {km.label}
                    </text>
                    <text
                      x={x + 12}
                      y={y + 44}
                      fontSize="12.5"
                      fontWeight="600"
                      fill="var(--text)"
                    >
                      {el.label.length > 26 ? `${el.label.slice(0, 25)}…` : el.label}
                    </text>
                    {el.technology && (
                      <text x={x + 12} y={y + 66} fontSize="10.5" fill="var(--muted)">
                        {el.technology.length > 28 ? `${el.technology.slice(0, 27)}…` : el.technology}
                      </text>
                    )}
                  </g>
                )
              })}
            </g>
          </svg>
        </div>

        <aside
          className="card flex flex-col gap-3 p-4"
          aria-label="Architecture node inspector"
          data-testid="arch-inspector"
          style={{ minWidth: 0 }}
        >
          {selected ? (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="pill">{KIND_META[selected.kind].label}</span>
                  <h3 className="m-0 mt-1 text-base font-semibold">{selected.label}</h3>
                  {selected.technology && (
                    <p className="m-0 mt-0.5 text-xs text-[var(--muted)]">{selected.technology}</p>
                  )}
                </div>
                <button
                  type="button"
                  className="tool"
                  aria-label="Clear selection"
                  onClick={() => setSelectedId(null)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <p className="m-0 text-sm text-[var(--text)]">{selected.description}</p>
              <div>
                <h4 className="m-0 mb-1.5 flex items-center gap-1 text-xs font-semibold uppercase text-[var(--muted)]">
                  <ArrowDownLeft size={13} aria-hidden="true" /> Inbound ({inbound.length})
                </h4>
                {inbound.length ? (
                  <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs">
                    {inbound.map((r) => (
                      <li key={r.id} className="rounded border border-[var(--border)] p-2">
                        <button
                          type="button"
                          className="link text-left font-medium"
                          onClick={() => setSelectedId(r.from)}
                        >
                          {labelFor(r.from)}
                        </button>
                        <div className="text-[var(--muted)]">
                          {r.label}
                          {r.technology ? ` · ${r.technology}` : ''}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 text-xs text-[var(--muted)]">No inbound links in this view.</p>
                )}
              </div>
              <div>
                <h4 className="m-0 mb-1.5 flex items-center gap-1 text-xs font-semibold uppercase text-[var(--muted)]">
                  <ArrowUpRight size={13} aria-hidden="true" /> Outbound ({outbound.length})
                </h4>
                {outbound.length ? (
                  <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs">
                    {outbound.map((r) => (
                      <li key={r.id} className="rounded border border-[var(--border)] p-2">
                        <button
                          type="button"
                          className="link text-left font-medium"
                          onClick={() => setSelectedId(r.to)}
                        >
                          {labelFor(r.to)}
                        </button>
                        <div className="text-[var(--muted)]">
                          {r.label}
                          {r.technology ? ` · ${r.technology}` : ''}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 text-xs text-[var(--muted)]">No outbound links in this view.</p>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-2">
              <h3 className="m-0 text-sm font-semibold">Select a node</h3>
              <p className="m-0 text-xs text-[var(--muted)]">
                Click or focus any C4 element in the diagram to inspect its technology, description, and inbound or outbound relationships. Press Escape to clear selection.
              </p>
              <ul className="m-0 mt-1 flex list-none flex-col gap-1.5 p-0 text-xs">
                {current.elements.map((el) => (
                  <li key={el.id}>
                    <button
                      type="button"
                      className="btn sm w-full justify-start"
                      onClick={() => setSelectedId(el.id)}
                    >
                      {el.label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </section>
  )
}
