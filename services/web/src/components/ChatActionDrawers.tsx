'use client'
// /chat's one-click bridges from a reply (spec 0043): Create Task posts to the task board (/api/v1/workbench/tasks) and
// links the new task back onto the thread (PATCH /api/v1/workbench/chat/threads/<id>); Assert Fact appends a runtime fact
// (/api/v1/workbench/facts) against the live ontology (/api/v1/workbench/ontology, or the bundled copy, saying which).
// Each is a drawer prefilled from the reply, which the person edits before anything is sent.
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { ExternalLink, Lightbulb, ListPlus, X } from 'lucide-react'
import { BUNDLED_ONTOLOGY, CREDENTIAL_RE, EVIDENCE_REF_MAX, OBJECT_MAX, evidenceFor, isOntology, type Ontology } from '@/lib/ontology'
import { factDraftFrom, factReady, taskBody, taskDraftFrom, threadPath, type FactDraft, type TaskDraft, type WbChatThread } from '@/lib/chat-threads'
import { DESCRIPTION_MAX, TITLE_MAX } from '@/lib/work-board-catalog'
import type { WbAgent } from '@/lib/workbench-catalog'
import { send, sentence } from './workbench-api'

export interface ReplyRef { content: string; message_id: string | null; agent: WbAgent; thread: WbChatThread | null }
type Note = { kind: 'ok' | 'error'; text: string } | null

function Drawer({ id, title, sub, onClose, children }: { id: string; title: string; sub: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  return (
    <>
      <div className="wb-scrim" onClick={onClose} />
      <aside className="wb-slide ch-drawer" role="dialog" aria-modal="true" aria-labelledby={id}>
        <header className="wb-sh">
          <div><h2 id={id}>{title}</h2><small className="muted">{sub}</small></div>
          <button type="button" className="tool" aria-label="Close" onClick={onClose}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="wb-sb">{children}</div>
      </aside>
    </>
  )
}

function Quote({ text }: { text: string }) {
  return <blockquote className="ch-quote" aria-label="The reply">{text.length > 420 ? `${text.slice(0, 419)}…` : text}</blockquote>
}

/** Create Task: the reply's first line as the title, the reply as the description, the agent as the assignee. */
export function CreateTaskDrawer({ reply, agents, onClose, onLinked }: {
  reply: ReplyRef; agents: readonly WbAgent[]; onClose: () => void; onLinked: (thread: WbChatThread) => void
}) {
  const [d, setD] = useState<TaskDraft>(() => taskDraftFrom(reply.content, reply.agent.agent_id, reply.thread, reply.message_id))
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)
  const [made, setMade] = useState<string | null>(null)
  const body = taskBody(d)
  const set = <K extends keyof TaskDraft>(k: K, v: TaskDraft[K]) => setD((x) => ({ ...x, [k]: v }))

  async function submit() {
    if (!body) return
    setBusy(true); setNote(null)
    const r = await send<{ task: { id: string } }>('POST', '/api/v1/workbench/tasks', body)
    if (!r.ok) { setBusy(false); setNote({ kind: 'error', text: sentence(r.error) }); return }
    const id = r.result.task.id
    setMade(id)
    if (reply.thread) {
      const linked = await send<{ thread: WbChatThread }>('PATCH', threadPath(reply.thread.thread_id), { task_id: id })
      if (linked.ok) { onLinked(linked.result.thread); setNote({ kind: 'ok', text: `Created ${id} and linked it to this thread.` }) }
      else setNote({ kind: 'error', text: `Created ${id}, but the thread could not be linked: ${linked.error}.` })
    } else setNote({ kind: 'ok', text: `Created ${id}.` })
    setBusy(false)
  }

  return (
    <Drawer id="ch-task-title" title="Create a task from this reply" sub={<>Posted to the shared board as you; the task is linked back to this thread.</>} onClose={onClose}>
      <Quote text={reply.content} />
      <label className="wb-fld"><span>Title</span><input value={d.title} maxLength={TITLE_MAX} onChange={(e) => set('title', e.target.value)} /></label>
      <label className="wb-fld"><span>Description</span><textarea rows={8} value={d.description} maxLength={DESCRIPTION_MAX} onChange={(e) => set('description', e.target.value)} /></label>
      <div className="kg-row">
        <label className="wb-fld"><span>Assignee</span><select value={d.assignee_agent_id} onChange={(e) => set('assignee_agent_id', e.target.value)}>
          <option value="">Unassigned</option>
          {agents.map((a) => <option key={a.agent_id} value={a.agent_id}>{a.display_name} ({a.agent_id})</option>)}
        </select></label>
        <label className="wb-fld"><span>Priority</span><select value={d.priority} onChange={(e) => set('priority', e.target.value as TaskDraft['priority'])}>
          {(['p0', 'p1', 'p2', 'p3'] as const).map((p) => <option key={p} value={p}>{p}</option>)}
        </select></label>
      </div>
      <p className="wb-hint">Labelled <code>from-chat</code>, status ready. {reply.thread ? <>Links to <code>{reply.thread.thread_id}</code>.</> : 'This reply has no thread to link.'}</p>
      {!body && <p className="wb-note error">A task needs a title of 1 to {TITLE_MAX} characters.</p>}
      {note && <p className={`wb-note ${note.kind}`} role="status">{note.text}</p>}
      <div className="wb-sf">
        {made ? <Link className="btn sm" href={`/work?task=${encodeURIComponent(made)}`}><ExternalLink size={14} aria-hidden="true" />Open in /work</Link> : <span className="wb-hint">Nothing is sent until you create it.</span>}
        <button type="button" className="btn sm" onClick={onClose}>{made ? 'Done' : 'Cancel'}</button>
        {!made && <button type="button" className="btn primary sm" disabled={!body || busy} onClick={submit}><ListPlus size={14} aria-hidden="true" />{busy ? 'Creating…' : 'Create task'}</button>}
      </div>
    </Drawer>
  )
}

/** Assert Fact: the agent as the subject, the reply's first line as the object, graded inferred, the reply as evidence. */
export function AssertFactDrawer({ reply, onClose }: { reply: ReplyRef; onClose: () => void }) {
  const [ontology, setOntology] = useState<{ o: Ontology; live: boolean } | null>(null)
  const [d, setD] = useState<FactDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)
  const [made, setMade] = useState<string | null>(null)

  useEffect(() => {
    let gone = false
    send<unknown>('GET', '/api/v1/workbench/ontology').then((r) => {
      if (gone) return
      const o = r.ok && isOntology(r.result) ? { o: r.result, live: true } : { o: BUNDLED_ONTOLOGY, live: false }
      setOntology(o)
      setD(factDraftFrom(reply.content, reply.agent.agent_id, reply.thread?.thread_id ?? null, reply.message_id, o.o))
    })
    return () => { gone = true }
  }, [reply])

  const o = ontology?.o ?? BUNDLED_ONTOLOGY
  const set = (k: keyof FactDraft, v: string) => setD((x) => (x ? { ...x, [k]: v, ...(k === 'trust_grade' && !evidenceFor(v, o).includes(x.evidence_kind) ? { evidence_kind: evidenceFor(v, o)[0] ?? '' } : {}) } : x))
  const pred = d ? o.predicates.find((p) => p.predicate === d.predicate) : undefined
  const credential = d ? [d.slug, d.object, d.evidence_ref].some((v) => CREDENTIAL_RE.test(v)) : false

  async function submit() {
    if (!d || !factReady(d, o)) return
    setBusy(true); setNote(null)
    const r = await send<{ fact: { fact_id: string } }>('POST', '/api/v1/workbench/facts', {
      subject: `${d.kind}:${d.slug}`, predicate: d.predicate, object: d.object, trust_grade: d.trust_grade, evidence_kind: d.evidence_kind,
      evidence_ref: d.evidence_ref, evidence_text: d.evidence_text,
    })
    setBusy(false)
    if (r.ok) { setMade(r.result.fact.fact_id); setNote({ kind: 'ok', text: `Asserted ${r.result.fact.fact_id}.` }) } else setNote({ kind: 'error', text: sentence(r.error) })
  }

  return (
    <Drawer id="ch-fact-title" title="Assert a fact from this reply" sub={ontology ? <>Checked against ontology v{o.version} ({ontology.live ? 'live from loop-engine' : 'the bundled copy: loop-engine\'s could not be read'}); appended, never changed after.</> : 'Reading the ontology…'} onClose={onClose}>
      <Quote text={reply.content} />
      {!d ? <p className="muted">Reading the ontology…</p> : (
        <>
          <div className="kg-row">
            <label className="wb-fld kg-kind"><span>Kind</span><select value={d.kind} onChange={(e) => set('kind', e.target.value)}>{o.entity_kinds.map((k) => <option key={k.kind} value={k.kind}>{k.kind}:</option>)}</select></label>
            <label className="wb-fld"><span>Subject slug</span><input value={d.slug} maxLength={128} onChange={(e) => set('slug', e.target.value.trim())} /></label>
          </div>
          <label className="wb-fld"><span>Predicate</span><select value={d.predicate} onChange={(e) => set('predicate', e.target.value)}>
            {o.predicates.map((p) => <option key={p.predicate} value={p.predicate}>{p.predicate}{p.single_valued ? ' (single-valued)' : ''}</option>)}
          </select></label>
          {pred && <p className="wb-hint">{pred.description}.</p>}
          <label className="wb-fld"><span>Object</span><input value={d.object} maxLength={OBJECT_MAX} onChange={(e) => set('object', e.target.value)} /></label>
          <div className="kg-row">
            <label className="wb-fld"><span>Trust grade</span><select value={d.trust_grade} onChange={(e) => set('trust_grade', e.target.value)}>{o.trust_grades.map((g) => <option key={g.grade} value={g.grade}>{g.grade}</option>)}</select></label>
            <label className="wb-fld"><span>Evidence kind</span><select value={d.evidence_kind} onChange={(e) => set('evidence_kind', e.target.value)}>{evidenceFor(d.trust_grade, o).map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
          </div>
          <label className="wb-fld"><span>Evidence reference</span><input value={d.evidence_ref} maxLength={EVIDENCE_REF_MAX} onChange={(e) => set('evidence_ref', e.target.value)} /></label>
          <p className="wb-hint">The reply is the evidence: loop-engine keeps its sha256, not its text.</p>
          {credential && <p className="wb-note error">That text looks like a credential; name where it is kept instead.</p>}
          {note && <p className={`wb-note ${note.kind}`} role="status">{note.text}</p>}
          <div className="wb-sf">
            {made ? <Link className="btn sm" href="/facts"><ExternalLink size={14} aria-hidden="true" />Open /facts</Link> : <span className="wb-hint">Written as you, through loop-engine.</span>}
            <button type="button" className="btn sm" onClick={onClose}>{made ? 'Done' : 'Cancel'}</button>
            {!made && <button type="button" className="btn primary sm" disabled={!factReady(d, o) || busy} onClick={submit}><Lightbulb size={14} aria-hidden="true" />{busy ? 'Asserting…' : 'Assert fact'}</button>}
          </div>
        </>
      )}
    </Drawer>
  )
}
