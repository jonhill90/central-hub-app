'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Monitor, Smartphone, Sparkles } from 'lucide-react'
import {
  STUDIO_OPTION_DIRECTIONS,
  STUDIO_PAGES,
  STUDIO_VIEWPORTS,
  buildVariantPrompt,
  findStudioPage,
  findStudioSection,
  type StudioOptionDirection,
  type StudioViewport,
} from '@/lib/studio-sections'
import { ACTIVE_JOB_STATUSES, type StudioJobStatus } from './StudioEditJobPanel'
import { StudioVariantCard, type StudioVariantState } from './StudioVariantCard'
import { StudioApproveModal } from './StudioApproveModal'

const SESSION_KEY = 'central-hub.studio-canvas.v1'

interface PersistedBoardState {
  pageId: string
  sectionId: string
  viewport: StudioViewport
  optionCount: 2 | 3
  prompt: string
  selectedOption: StudioOptionDirection['id'] | null
  variants: Record<StudioOptionDirection['id'], StudioVariantState>
}

function emptyVariants(): Record<StudioOptionDirection['id'], StudioVariantState> {
  return {
    a: { optionId: 'a', jobId: null, status: 'idle' },
    b: { optionId: 'b', jobId: null, status: 'idle' },
    c: { optionId: 'c', jobId: null, status: 'idle' },
  }
}

function CurrentLiveArtboard({ route, label, viewport }: { route: string; label: string; viewport: StudioViewport }) {
  const frameWrapRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0.28)
  const vp = STUDIO_VIEWPORTS[viewport]

  useEffect(() => {
    const el = frameWrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const w = el.clientWidth
      if (w > 0) setScale(Math.min(1, w / vp.width))
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [vp.width])

  const scaledHeight = Math.round(vp.height * scale)

  return (
    <article className="studio-artboard" data-testid="studio-current-artboard">
      <header className="studio-artboard-head">
        <div>
          <div className="studio-artboard-title">Current (Live)</div>
          <div className="studio-artboard-meta">
            <span>{label}</span>
            <span aria-hidden="true">·</span>
            <span>{vp.width}×{vp.height}</span>
          </div>
        </div>
        <span className="studio-artboard-badge">Live</span>
      </header>
      <div className="studio-iframe-stage" ref={frameWrapRef} style={{ height: `${Math.max(180, scaledHeight)}px` }}>
        <iframe
          src={`${route}?studioPreview=1`}
          title={`Live preview of ${label}`}
          className="studio-iframe"
          style={{
            width: `${vp.width}px`,
            height: `${vp.height}px`,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
            pointerEvents: 'none',
          }}
        />
      </div>
    </article>
  )
}

export function StudioCanvas({ initialPage }: { initialPage?: string | null }) {
  const defaultPage = useMemo(() => findStudioPage(initialPage), [initialPage])
  const [pageId, setPageId] = useState(defaultPage.id)
  const [sectionId, setSectionId] = useState(defaultPage.sections[0].id)
  const [viewport, setViewport] = useState<StudioViewport>('desktop')
  const [optionCount, setOptionCount] = useState<2 | 3>(2)
  const [prompt, setPrompt] = useState('')
  const [selectedOption, setSelectedOption] = useState<StudioOptionDirection['id'] | null>(null)
  const [variants, setVariants] = useState<Record<StudioOptionDirection['id'], StudioVariantState>>(emptyVariants)
  const [mobileTab, setMobileTab] = useState<'current' | 'a' | 'b' | 'c'>('current')
  const [approveOpen, setApproveOpen] = useState(false)
  const [dispatching, setDispatching] = useState(false)
  const [hydrated, setHydrated] = useState(false)

  const page = useMemo(() => findStudioPage(pageId), [pageId])
  const section = useMemo(() => findStudioSection(page, sectionId), [page, sectionId])
  const visibleDirections = STUDIO_OPTION_DIRECTIONS.slice(0, optionCount)

  // Restore active board + running job IDs from sessionStorage on mount.
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(SESSION_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedBoardState>
        if (!initialPage && parsed.pageId) setPageId(findStudioPage(parsed.pageId).id)
        if (parsed.sectionId) setSectionId(parsed.sectionId)
        if (parsed.viewport === 'desktop' || parsed.viewport === 'phone') setViewport(parsed.viewport)
        if (parsed.optionCount === 2 || parsed.optionCount === 3) setOptionCount(parsed.optionCount)
        if (typeof parsed.prompt === 'string') setPrompt(parsed.prompt)
        if (parsed.selectedOption === 'a' || parsed.selectedOption === 'b' || parsed.selectedOption === 'c') {
          setSelectedOption(parsed.selectedOption)
        }
        if (parsed.variants) {
          setVariants({ ...emptyVariants(), ...parsed.variants })
        }
      }
    } catch {
      /* ignore corrupted storage */
    } finally {
      setHydrated(true)
    }
  }, [initialPage])

  // Persist board + job IDs to sessionStorage.
  useEffect(() => {
    if (!hydrated) return
    try {
      const payload: PersistedBoardState = {
        pageId,
        sectionId,
        viewport,
        optionCount,
        prompt,
        selectedOption,
        variants,
      }
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(payload))
    } catch {
      /* ignore quota errors */
    }
  }, [hydrated, pageId, sectionId, viewport, optionCount, prompt, selectedOption, variants])

  // Poll active jobs.
  useEffect(() => {
    const activeEntries = (Object.values(variants) as StudioVariantState[]).filter(
      (v) => v.jobId && ACTIVE_JOB_STATUSES.includes(v.status as StudioJobStatus),
    )
    if (activeEntries.length === 0) return

    const timer = window.setInterval(async () => {
      await Promise.all(
        activeEntries.map(async (entry) => {
          if (!entry.jobId) return
          try {
            const res = await fetch(`/api/v1/studio/code-edit/${encodeURIComponent(entry.jobId)}`, {
              cache: 'no-store',
              headers: { 'x-central-hub-action': '1' },
            })
            if (!res.ok) {
              const errBody = (await res.json().catch(() => ({}))) as Record<string, unknown>
              const msg = typeof errBody.error === 'string' ? errBody.error : `Job status check failed (HTTP ${res.status})`
              setVariants((prev) => ({
                ...prev,
                [entry.optionId]: {
                  ...prev[entry.optionId],
                  status: res.status === 401 || res.status === 403 || res.status === 404 ? 'failed' : prev[entry.optionId].status,
                  error: msg,
                  endedAt: res.status === 401 || res.status === 403 || res.status === 404 ? Date.now() : prev[entry.optionId].endedAt,
                },
              }))
              return
            }
            const data = (await res.json()) as Record<string, unknown>
            const status = (typeof data.status === 'string' ? data.status : entry.status) as StudioVariantState['status']
            setVariants((prev) => ({
              ...prev,
              [entry.optionId]: {
                ...prev[entry.optionId],
                status,
                workerId: typeof data.workerId === 'string' ? data.workerId : prev[entry.optionId].workerId,
                diff: typeof data.diff === 'string' ? data.diff : prev[entry.optionId].diff,
                diffSha256: typeof data.diffSha256 === 'string' ? data.diffSha256 : typeof data.diff_sha256 === 'string' ? data.diff_sha256 : prev[entry.optionId].diffSha256,
                baseSha: typeof data.baseSha === 'string' ? data.baseSha : typeof data.base_sha === 'string' ? data.base_sha : prev[entry.optionId].baseSha,
                truncated: typeof data.truncated === 'boolean' ? data.truncated : prev[entry.optionId].truncated,
                error: typeof data.error === 'string' ? data.error : prev[entry.optionId].error,
                endedAt: !ACTIVE_JOB_STATUSES.includes(status as StudioJobStatus) ? Date.now() : undefined,
              },
            }))
          } catch {
            /* keep polling */
          }
        }),
      )
    }, 3000)
    return () => window.clearInterval(timer)
  }, [variants])

  const dispatchOption = async (direction: StudioOptionDirection, userPrompt: string) => {
    const compiled = buildVariantPrompt({ page, section, direction, userPrompt })
    setVariants((prev) => ({
      ...prev,
      [direction.id]: {
        optionId: direction.id,
        jobId: null,
        status: 'queued',
        startedAt: Date.now(),
      },
    }))
    try {
      const res = await fetch('/api/v1/studio/code-edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Central-Hub-Action': '1' },
        body: JSON.stringify({
          prompt: compiled,
          routePath: page.route,
          optionLabel: direction.label,
        }),
      })
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) {
        setVariants((prev) => ({
          ...prev,
          [direction.id]: {
            ...prev[direction.id],
            status: 'failed',
            error: typeof body.error === 'string' ? body.error : `Request failed (HTTP ${res.status})`,
            endedAt: Date.now(),
          },
        }))
        return
      }
      const jobId = typeof body.jobId === 'string' ? body.jobId : typeof body.job_id === 'string' ? body.job_id : null
      const status = (typeof body.status === 'string' ? body.status : jobId ? 'queued' : 'completed') as StudioVariantState['status']
      setVariants((prev) => ({
        ...prev,
        [direction.id]: {
          ...prev[direction.id],
          jobId,
          status,
          diff: typeof body.diff === 'string' ? body.diff : undefined,
          diffSha256: typeof body.diffSha256 === 'string' ? body.diffSha256 : typeof body.diff_sha256 === 'string' ? body.diff_sha256 : undefined,
          baseSha: typeof body.baseSha === 'string' ? body.baseSha : typeof body.base_sha === 'string' ? body.base_sha : undefined,
          truncated: typeof body.truncated === 'boolean' ? body.truncated : undefined,
        },
      }))
    } catch {
      setVariants((prev) => ({
        ...prev,
        [direction.id]: {
          ...prev[direction.id],
          status: 'failed',
          error: 'Could not reach the studio edit endpoint.',
          endedAt: Date.now(),
        },
      }))
    }
  }

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!prompt.trim() || dispatching) return
    setDispatching(true)
    setSelectedOption(null)
    try {
      await Promise.all(visibleDirections.map((d) => dispatchOption(d, prompt)))
    } finally {
      setDispatching(false)
    }
  }

  const activeVariant = selectedOption ? variants[selectedOption] : null
  const activeDirection = selectedOption
    ? STUDIO_OPTION_DIRECTIONS.find((d) => d.id === selectedOption) ?? STUDIO_OPTION_DIRECTIONS[0]
    : STUDIO_OPTION_DIRECTIONS[0]
  const canOpenApprove = Boolean(
    activeVariant && activeVariant.status === 'completed' && activeVariant.diff && activeVariant.diffSha256 && !activeVariant.truncated,
  )

  return (
    <div className="studio-canvas" data-testid="studio-canvas">
      {/* Top Bar */}
      <header className="studio-topbar">
        <div className="studio-topbar-group">
          <label className="sr-only" htmlFor="studio-page-picker">Page</label>
          <select
            id="studio-page-picker"
            className="studio-select"
            value={page.id}
            data-testid="studio-page-picker"
            onChange={(e) => {
              const next = findStudioPage(e.target.value)
              setPageId(next.id)
              setSectionId(next.sections[0].id)
            }}
          >
            {STUDIO_PAGES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>

          <div className="studio-segmented" role="group" aria-label="Viewport size">
            <button
              type="button"
              className={viewport === 'desktop' ? 'is-active' : undefined}
              aria-pressed={viewport === 'desktop'}
              data-testid="studio-viewport-desktop"
              onClick={() => setViewport('desktop')}
            >
              <Monitor size={13} aria-hidden="true" />
              <span>Desktop</span>
            </button>
            <button
              type="button"
              className={viewport === 'phone' ? 'is-active' : undefined}
              aria-pressed={viewport === 'phone'}
              data-testid="studio-viewport-phone"
              onClick={() => setViewport('phone')}
            >
              <Smartphone size={13} aria-hidden="true" />
              <span>Phone</span>
            </button>
          </div>

          <div className="studio-segmented" role="group" aria-label="Option count">
            <button
              type="button"
              className={optionCount === 2 ? 'is-active' : undefined}
              aria-pressed={optionCount === 2}
              data-testid="studio-options-2"
              onClick={() => setOptionCount(2)}
            >
              2 Options
            </button>
            <button
              type="button"
              className={optionCount === 3 ? 'is-active' : undefined}
              aria-pressed={optionCount === 3}
              data-testid="studio-options-3"
              onClick={() => setOptionCount(3)}
            >
              3 Options
            </button>
          </div>
        </div>

        <button
          type="button"
          className="studio-btn is-primary"
          disabled={!canOpenApprove}
          data-testid="studio-approve-open"
          onClick={() => setApproveOpen(true)}
        >
          Approve &amp; Open PR
        </button>
      </header>

      {/* Logical Section Strip */}
      <nav className="studio-section-strip" aria-label="Page sections">
        <span className="studio-editing-label" data-testid="studio-editing-label">
          Editing: <strong>{section.label}</strong>
        </span>
        <div className="studio-section-pills">
          {page.sections.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`studio-section-pill${section.id === s.id ? ' is-active' : ''}`}
              aria-pressed={section.id === s.id}
              data-testid={`studio-section-${s.id}`}
              onClick={() => setSectionId(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </nav>

      {/* Mobile Tab Switcher (<768px) */}
      <div className="studio-mobile-tabs" role="tablist" aria-label="Artboards">
        <button type="button" role="tab" aria-selected={mobileTab === 'current'} onClick={() => setMobileTab('current')}>
          Current
        </button>
        {visibleDirections.map((d) => (
          <button key={d.id} type="button" role="tab" aria-selected={mobileTab === d.id} onClick={() => setMobileTab(d.id)}>
            {d.id.toUpperCase()}
          </button>
        ))}
      </div>

      {/* Side-by-Side Visual Artboards */}
      <section className={`studio-board cols-${optionCount + 1}`} aria-label="Design artboards">
        <div className={`studio-board-slot${mobileTab === 'current' ? ' is-mobile-active' : ''}`}>
          <CurrentLiveArtboard route={page.route} label={page.label} viewport={viewport} />
        </div>
        {visibleDirections.map((d) => (
          <div key={d.id} className={`studio-board-slot${mobileTab === d.id ? ' is-mobile-active' : ''}`}>
            <StudioVariantCard
              direction={d}
              variant={variants[d.id]}
              viewport={viewport}
              selected={selectedOption === d.id}
              onPick={() => setSelectedOption(d.id)}
              onRefine={() => {
                setSelectedOption(d.id)
                setPrompt((prev) => prev || `Refine ${d.label} for ${page.label} (${section.label}): `)
              }}
            />
          </div>
        ))}
      </section>

      {/* Plain-English Prompt Bar */}
      <form className="studio-prompt-bar" onSubmit={handleGenerate}>
        <Sparkles size={15} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
        <input
          type="text"
          className="studio-prompt-input"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe what you want to change in plain English..."
          aria-label="Describe design change"
          data-testid="studio-prompt-input"
        />
        <button
          type="submit"
          className="studio-btn is-primary"
          disabled={!prompt.trim() || dispatching}
          data-testid="studio-generate-btn"
        >
          {dispatching ? 'Drafting…' : `Show ${optionCount} options`}
        </button>
      </form>

      {activeVariant && (
        <StudioApproveModal
          open={approveOpen}
          page={page}
          section={section}
          direction={activeDirection}
          variant={activeVariant}
          prompt={prompt}
          onClose={() => setApproveOpen(false)}
        />
      )}
    </div>
  )
}
