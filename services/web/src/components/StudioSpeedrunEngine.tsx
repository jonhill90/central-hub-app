'use client'
// The Design Speedrun engine in /studio (design spec fnv1a-7e19f85e 16Y): one round at a time, picked from the keyboard
// (A/B/C/D or Y/N, Backspace steps back, R restarts) inside the 1.00x Screenfit cockpit. Each option's wireframe renders
// only inside an iframe with an empty `sandbox` (no scripts, no same-origin, no forms), so pack HTML never touches this
// page's DOM. The answers compile through `src/lib/design-spec.ts` into a design-spec.json document with a deterministic
// FNV-1a hash, which can be copied or downloaded. A custom pack can be loaded from a JSON file; it is schema-checked first.
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { Check, ClipboardCopy, Download, FileUp, RotateCcw, Undo2, Zap } from 'lucide-react'
import packJson from '@/lib/speedrun-pack-v1.json'
import {
  DESIGN_SPEC,
  compileDesignSpec,
  parseAnswers,
  speedrunStep,
  startSpeedrun,
  validateSpeedrunPack,
  type SpeedrunPack,
  type SpeedrunState,
} from '@/lib/design-spec'

/** The bundled pack the committed design spec was compiled from. */
export const DEFAULT_SPEEDRUN_PACK = packJson as SpeedrunPack

const PACK_MAX_BYTES = 4 * 1024 * 1024

/** True when a key press belongs to a text field, so the speedrun keys never steal typing. */
function typingInto(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.tagName !== 'string') return false
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}

export function StudioSpeedrunEngine({ switcher }: { switcher?: ReactNode }) {
  const [pack, setPack] = useState<SpeedrunPack>(DEFAULT_SPEEDRUN_PACK)
  const [run, setRun] = useState<SpeedrunState>(() => startSpeedrun(DEFAULT_SPEEDRUN_PACK))
  const { answers, index } = run
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string; errors?: string[] } | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const compiled = useMemo(() => compileDesignSpec(pack, answers), [pack, answers])
  const json = useMemo(() => JSON.stringify(compiled, null, 2), [compiled])
  const round = pack.rounds[Math.min(index, pack.rounds.length - 1)]
  const done = compiled.complete
  const answered = answers.filter(Boolean).length

  const step = (key: string) => setRun((prev) => speedrunStep(pack, prev, key))
  const back = () => step('Backspace')
  const restart = () => {
    step('R')
    setNote(null)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typingInto(e.target)) return
      const k = e.key === 'Backspace' ? e.key : e.key.toUpperCase()
      if (k !== 'Backspace' && !(k.length === 1 && 'ABCDYNR'.includes(k))) return
      e.preventDefault()
      if (k === 'R') setNote(null)
      setRun((prev) => speedrunStep(pack, prev, k))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pack])

  const loadCommitted = () => {
    if (pack.packId !== DESIGN_SPEC.pack.id) {
      setNote({ kind: 'error', text: `The committed spec belongs to the ${DESIGN_SPEC.pack.name} pack, not ${pack.packName}.` })
      return
    }
    setRun({ answers: parseAnswers(pack, DESIGN_SPEC.answers), index: pack.rounds.length })
    setNote({ kind: 'ok', text: `Loaded the committed answers (${DESIGN_SPEC.speedrunCode}).` })
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json)
      setNote({ kind: 'ok', text: 'Design spec JSON copied.' })
    } catch {
      setNote({ kind: 'error', text: 'This browser would not copy to the clipboard; use Download instead.' })
    }
  }

  const download = () => {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'design-spec.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    if (f.size > PACK_MAX_BYTES) {
      setNote({ kind: 'error', text: `That file is over ${PACK_MAX_BYTES / 1024 / 1024} MB.` })
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(await f.text())
    } catch {
      setNote({ kind: 'error', text: 'That file is not valid JSON.' })
      return
    }
    const checked = validateSpeedrunPack(parsed)
    if (!checked.ok) {
      setNote({ kind: 'error', text: 'That pack does not match central-hub-speedrun-pack/v1:', errors: checked.errors.slice(0, 8) })
      return
    }
    setPack(checked.pack)
    setRun(startSpeedrun(checked.pack))
    setNote({ kind: 'ok', text: `Loaded ${checked.pack.packName} (${checked.pack.rounds.length} rounds).` })
  }

  return (
    <section className="hub-sf-page srx" data-testid="speedrun-engine" aria-label="Design Speedrun">
      <header className="hub-sf-head srx-head">
        <div className="srx-title">
          <h1><Zap size={18} aria-hidden="true" /> Design Speedrun</h1>
          <span className="muted small">{pack.packName} · {answered}/{pack.rounds.length} answered</span>
        </div>
        {switcher}
      </header>

      <div className="srx-progress" aria-hidden="true">
        {pack.rounds.map((r, i) => (
          <span key={r.id} className={`srx-tick${answers[i] ? ' on' : ''}${i === index ? ' cur' : ''}`} />
        ))}
      </div>

      <div className="hub-sf-split srx-body">
        <div className="srx-stage" data-testid="speedrun-stage">
          {done && index >= pack.rounds.length ? (
            <div className="srx-done" role="status">
              <Check size={20} aria-hidden="true" />
              <strong>All {pack.rounds.length} rounds answered.</strong>
              <span className="muted">Copy or download the compiled spec, press Backspace to change the last answer, or R to start again.</span>
            </div>
          ) : (
            <>
              <div className="srx-q">
                <span className="srx-n">Round {round.n} · {round.category}</span>
                <h2>{round.prompt}</h2>
                {round.why && <p className="muted small">{round.why}</p>}
              </div>
              <div className={`srx-cards srx-${round.kind}`} role="group" aria-label={`Options for round ${round.n}`}>
                {round.options.map((o) => (
                  <div key={o.key} className={`srx-card${answers[index] === o.key ? ' on' : ''}`} data-option={o.key}>
                    <button type="button" className="srx-pick" onClick={() => step(o.key)} aria-keyshortcuts={o.key}>
                      <kbd>{o.key}</kbd>
                      <span className="srx-label">{o.label}</span>
                      {o.inspiration && <span className="muted small">{o.inspiration}</span>}
                    </button>
                    <iframe className="srx-frame" sandbox="" srcDoc={o.wireframeHtml} title={`Round ${round.n} option ${o.key}: ${o.label}`} loading="lazy" />
                  </div>
                ))}
              </div>
            </>
          )}
          <p className="srx-keys muted small">
            <kbd>{round.kind === 'yn' ? 'Y / N' : 'A–D'}</kbd> pick · <kbd>Backspace</kbd> back · <kbd>R</kbd> restart
          </p>
        </div>

        <aside className="srx-out" aria-label="Compiled design spec">
          <dl className="kv">
            <dt>Speedrun code</dt>
            <dd><code data-testid="speedrun-code">{compiled.speedrunCode || '—'}</code></dd>
            <dt>Spec hash</dt>
            <dd><code data-testid="speedrun-hash">{compiled.specHash}</code></dd>
            <dt>Committed spec</dt>
            <dd><code>{DESIGN_SPEC.specHash}</code> <span className="muted small">{DESIGN_SPEC.speedrunCode}</span></dd>
          </dl>
          <div className="srx-actions">
            <button type="button" className="btn" onClick={copy}><ClipboardCopy size={14} aria-hidden="true" />Copy JSON</button>
            <button type="button" className="btn" onClick={download}><Download size={14} aria-hidden="true" />Export JSON</button>
            <button type="button" className="btn" onClick={back} disabled={index === 0}><Undo2 size={14} aria-hidden="true" />Back</button>
            <button type="button" className="btn" onClick={restart}><RotateCcw size={14} aria-hidden="true" />Restart</button>
            <button type="button" className="btn" onClick={loadCommitted}>Load committed answers</button>
            <input ref={file} type="file" accept="application/json,.json" hidden onChange={upload} data-testid="speedrun-pack-upload" />
            <button type="button" className="btn" onClick={() => file.current?.click()}><FileUp size={14} aria-hidden="true" />Load pack JSON</button>
          </div>
          {note && (
            <div className={`run-control-note ${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>
              {note.text}
              {note.errors && <ul>{note.errors.map((x) => <li key={x}>{x}</li>)}</ul>}
            </div>
          )}
          <ol className="srx-decisions">
            {compiled.decisions.map((d) => (
              <li key={d.round}><strong>{d.n}{d.key}</strong> {d.label}</li>
            ))}
          </ol>
          <pre className="srx-json" data-testid="speedrun-json">{json}</pre>
        </aside>
      </div>
    </section>
  )
}
