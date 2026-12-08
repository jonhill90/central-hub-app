'use client'
// Spec 0077: /chat's command workspace parts, used by ChatWorkspaceClient.tsx. A reply's rich body (Markdown read by
// marked's lexer and drawn as React elements, never as HTML, so nothing a model writes runs on the page: headings, lists,
// tables, a fenced block with a Copy button, a Mermaid flowchart drawn as a small SVG), the action cards under a reply,
// the slash-command chips above the composer, one row of the threads rail (pin, rename, archive) and the channels strip
// (Web · Phone · Rex). Pure helpers are in chat-workspace.ts.
import Link from 'next/link'
import { Fragment, useState, type ReactNode } from 'react'
import { marked, type Token, type Tokens } from 'marked'
import { Archive, ArchiveRestore, Check, Copy, Globe, Lightbulb, ListChecks, Pencil, Pin, PinOff, Radio, ShieldAlert, Smartphone, Workflow, Wrench, X } from 'lucide-react'
import {
  CHAT_CHANNELS, SLASH_COMMANDS, channelsLine, layoutFlow, parseFlow, safeHref, threadPills, threadTitle,
  type ChatRunState, type SlashCommand, type TurnCard,
} from '@/lib/chat-workspace'
import { threadWhen, type WbChatThread } from '@/lib/chat-threads'

// --- a reply's rich body ---------------------------------------------------------------------------------------------------

function inline(tokens: readonly Token[] | undefined, key = 'i'): ReactNode {
  return (tokens ?? []).map((t, i) => {
    const k = `${key}.${i}`
    switch (t.type) {
      case 'strong': return <strong key={k}>{inline((t as Tokens.Strong).tokens, k)}</strong>
      case 'em': return <em key={k}>{inline((t as Tokens.Em).tokens, k)}</em>
      case 'del': return <del key={k}>{inline((t as Tokens.Del).tokens, k)}</del>
      case 'codespan': return <code key={k}>{(t as Tokens.Codespan).text}</code>
      case 'br': return <br key={k} />
      case 'link': {
        const l = t as Tokens.Link
        const href = safeHref(l.href)
        return href ? <a key={k} href={href} target={href.startsWith('/') || href.startsWith('#') ? undefined : '_blank'} rel="noreferrer">{inline(l.tokens, k)}</a> : <Fragment key={k}>{inline(l.tokens, k)}</Fragment>
      }
      case 'image': return <Fragment key={k}>{(t as Tokens.Image).text}</Fragment>
      case 'text': { const x = t as Tokens.Text; return x.tokens ? <Fragment key={k}>{inline(x.tokens, k)}</Fragment> : <Fragment key={k}>{x.text}</Fragment> }
      default: return <Fragment key={k}>{'text' in t ? String(t.text) : t.raw}</Fragment>
    }
  })
}

function blocks(tokens: readonly Token[], key = 'b'): ReactNode {
  return tokens.map((t, i) => {
    const k = `${key}.${i}`
    switch (t.type) {
      case 'space': return null
      case 'heading': { const h = t as Tokens.Heading; const H = `h${Math.min(6, h.depth + 2)}` as 'h3'; return <H key={k} className="chm-h">{inline(h.tokens, k)}</H> }
      case 'paragraph': return <p key={k}>{inline((t as Tokens.Paragraph).tokens, k)}</p>
      case 'blockquote': return <blockquote key={k}>{blocks((t as Tokens.Blockquote).tokens, k)}</blockquote>
      case 'hr': return <hr key={k} />
      case 'code': { const c = t as Tokens.Code; return <CodeBlock key={k} lang={c.lang ?? ''} text={c.text} /> }
      case 'list': {
        const l = t as Tokens.List
        const items = l.items.map((it, j) => (
          <li key={`${k}.${j}`} className={it.task ? 'chm-task' : undefined}>
            {it.task && <input type="checkbox" checked={Boolean(it.checked)} readOnly disabled aria-label={it.checked ? 'done' : 'not done'} />}
            {blocks(it.tokens.filter((x) => x.type !== 'checkbox'), `${k}.${j}`)}
          </li>
        ))
        return l.ordered ? <ol key={k} start={typeof l.start === 'number' ? l.start : undefined}>{items}</ol> : <ul key={k}>{items}</ul>
      }
      case 'table': {
        const tb = t as Tokens.Table
        const align = (a: string | null) => (a ? { textAlign: a as 'left' | 'center' | 'right' } : undefined)
        return (
          <div key={k} className="chm-table"><table>
            <thead><tr>{tb.header.map((c, j) => <th key={j} style={align(tb.align[j])}>{inline(c.tokens, `${k}.h${j}`)}</th>)}</tr></thead>
            <tbody>{tb.rows.map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j} style={align(tb.align[j])}>{inline(c.tokens, `${k}.${ri}.${j}`)}</td>)}</tr>)}</tbody>
          </table></div>
        )
      }
      case 'text': { const x = t as Tokens.Text; return <p key={k}>{x.tokens ? inline(x.tokens, k) : x.text}</p> }
      default: return <p key={k}>{'text' in t ? String(t.text) : t.raw}</p>
    }
  })
}

/** A reply's Markdown, drawn as elements. A long reply is still one bubble; its blocks scroll inside it only sideways. */
export function RichMessage({ text }: { text: string }) {
  let tokens: Token[]
  try { tokens = marked.lexer(text) } catch { return <p>{text}</p> }
  return <div className="chm">{blocks(tokens)}</div>
}

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState(false)
  const flow = /^mermaid$/i.test(lang) ? parseFlow(text) : null
  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { setCopied(false) }
  }
  return (
    <figure className={`chm-code${/^mermaid$/i.test(lang) ? ' mermaid' : ''}`}>
      <figcaption>
        <span>{/^mermaid$/i.test(lang) ? 'Mermaid' : lang || 'code'}</span>
        <button type="button" className="chm-copy" onClick={copy} aria-label={copied ? 'Copied' : 'Copy code'}>{copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}{copied ? 'Copied' : 'Copy'}</button>
      </figcaption>
      {flow ? <FlowPreview text={text} /> : null}
      {/^mermaid$/i.test(lang) && !flow ? <p className="chm-note">Preview drawn for plain flowcharts only; the source is below.</p> : null}
      <pre><code>{text}</code></pre>
    </figure>
  )
}

/** A Mermaid flowchart's small drawing: boxes on layers and arrows between them (chat-workspace.ts layoutFlow). */
export function FlowPreview({ text }: { text: string }) {
  const g = parseFlow(text)
  if (!g) return null
  const l = layoutFlow(g)
  return (
    <div className="chm-flow-wrap">
      <svg className="chm-flow" viewBox={`-1 -1 ${l.width + 2} ${l.height + 2}`} width={l.width + 2} height={l.height + 2} role="img" aria-label={`Flowchart: ${g.nodes.length} steps, ${g.edges.length} links`}>
        <defs><marker id="chm-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" /></marker></defs>
        {l.lines.map((e, i) => (
          <g key={i} className="chm-edge">
            <line x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2} markerEnd="url(#chm-arrow)" />
            {e.label && <text x={(e.x1 + e.x2) / 2 + 4} y={(e.y1 + e.y2) / 2}>{e.label}</text>}
          </g>
        ))}
        {l.boxes.map((b) => (
          <g key={b.id} className="chm-node">
            <rect x={b.x} y={b.y} width={b.w} height={b.h} rx="6" />
            <text x={b.x + b.w / 2} y={b.y + b.h / 2 + 4} textAnchor="middle">{b.label.length > 18 ? `${b.label.slice(0, 17)}…` : b.label}</text>
          </g>
        ))}
      </svg>
    </div>
  )
}

const CARD_ICON = { fact: Lightbulb, tool: Wrench, approval: ShieldAlert } as const
/** The structured cards under a reply: facts it was given, the tool or harness that ran it, an approval it waits on. */
export function TurnCards({ cards }: { cards: readonly TurnCard[] }) {
  if (!cards.length) return null
  return (
    <ul className="chm-cards" aria-label="What this reply used">
      {cards.map((c) => {
        const Icon = CARD_ICON[c.kind]
        return (
          <li key={c.kind} className={`chm-card k-${c.kind}`} data-card={c.kind}>
            <Icon size={15} aria-hidden="true" />
            <span><b>{c.title}</b><small>{c.detail}</small></span>
            <Link href={c.href}>{c.action}</Link>
          </li>
        )
      })}
    </ul>
  )
}

// --- the composer's slash chips --------------------------------------------------------------------------------------------

/** The five commands as chips: a link goes to its page, a prompt fills the composer. /approve counts the asks waiting. */
export function SlashChips({ onPrompt, disabled, asks }: { onPrompt: (c: SlashCommand) => void; disabled: boolean; asks: number | null }) {
  return (
    <div className="chw-slash" role="group" aria-label="Slash commands">
      {SLASH_COMMANDS.map((c) => c.kind === 'link'
        ? <Link key={c.cmd} className="chw-chip" href={c.href} title={c.hint} data-slash={c.cmd}>{c.cmd}{c.cmd === '/approve' && asks ? <span className="chw-chip-n">{asks}</span> : null}</Link>
        : <button key={c.cmd} type="button" className="chw-chip" title={c.hint} data-slash={c.cmd} disabled={disabled} onClick={() => onPrompt(c)}>{c.cmd}</button>)}
    </div>
  )
}

// --- one row of the threads rail ------------------------------------------------------------------------------------------

export function ThreadRow({ t, on, pinned, runs, onOpen, onPin, onRename, onArchive }: {
  t: WbChatThread; on: boolean; pinned: boolean; runs: ChatRunState
  onOpen: () => void; onPin: () => void; onRename: (title: string) => Promise<boolean>; onArchive: () => void
}) {
  const title = threadTitle(t)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(title)
  const pills = threadPills(t, runs)
  async function save() {
    const v = name.trim()
    if (!v || v === t.title) { setEditing(false); return }
    if (await onRename(v)) setEditing(false)
  }
  return (
    <li className={`${t.archived ? 'arch' : ''}${pinned ? ' pinned' : ''}`.trim() || undefined} data-thread={t.thread_id}>
      {editing ? (
        <form className="chw-rename" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <input value={name} maxLength={120} autoFocus aria-label="Thread name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false) }} />
          <button type="submit" className="tool" aria-label="Save name"><Check size={14} aria-hidden="true" /></button>
          <button type="button" className="tool" aria-label="Cancel rename" onClick={() => setEditing(false)}><X size={14} aria-hidden="true" /></button>
        </form>
      ) : (
        <button type="button" className={`ch-th${on ? ' on' : ''}`} aria-current={on ? 'true' : undefined} onClick={onOpen} title={title}>
          <span className="ch-th-t">
            <b>{pinned && <Pin size={11} aria-label="Pinned" />}{title}</b>
            <small>{t.message_count} message{t.message_count === 1 ? '' : 's'} · {threadWhen(t.last_message_at)}{t.archived ? ' · archived' : ''}</small>
          </span>
        </button>
      )}
      {(pills.length > 0 || t.task_id || t.run_id) && (
        <span className="ch-th-pills">
          {pills.filter((p) => p.kind !== 'archived').map((p) => <span key={p.kind} className={`chw-pill p-${p.kind}`}>{p.label}</span>)}
          {t.task_id && <Link className="ch-pill task" href={`/work?task=${encodeURIComponent(t.task_id)}`} title={`Task ${t.task_id} on /work`}><ListChecks size={11} aria-hidden="true" />{t.task_id}</Link>}
          {t.run_id && <Link className="ch-pill run" href={`/runs/${encodeURIComponent(t.run_id)}`} title={`Run ${t.run_id}`}><Workflow size={11} aria-hidden="true" />{t.run_id}</Link>}
        </span>
      )}
      <span className="chw-th-acts">
        <button type="button" className="tool" aria-label={pinned ? `Unpin ${title}` : `Pin ${title}`} title={pinned ? 'Unpin (this device)' : 'Pin (this device)'} onClick={onPin}>{pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}</button>
        <button type="button" className="tool" aria-label={`Rename ${title}`} title="Rename" disabled={t.archived} onClick={() => { setName(title); setEditing(true) }}><Pencil size={14} aria-hidden="true" /></button>
        <button type="button" className="tool ch-th-act" aria-label={t.archived ? `Restore ${title}` : `Archive ${title}`} title={t.archived ? 'Restore' : 'Archive'} onClick={onArchive}>
          {t.archived ? <ArchiveRestore size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
        </button>
      </span>
    </li>
  )
}

// --- the channels strip ----------------------------------------------------------------------------------------------------

const CHANNEL_ICON = { web: Globe, phone: Smartphone, rex: Radio } as const
/** Channels: Web · Phone · Rex, folded to one line; open, what each reaches and how it stands. */
export function ChannelsStrip() {
  return (
    <details className="chw-channels" data-testid="chat-channels">
      <summary><span className="chw-ch-k">Channels:</span> {CHAT_CHANNELS.map((c, i) => <Fragment key={c.id}>{i > 0 && ' · '}<span className={`chw-ch s-${c.state}`}><i aria-hidden="true" />{c.label}</span></Fragment>)}
        <span className="chw-ch-line muted">{channelsLine()}</span></summary>
      <div className="chw-ch-body">
        <p className="muted">One thread store and one approval queue: the same loop-engine threads and <Link href="/runs?status=PAUSED_ASK">/runs asks</Link>, reached from each channel.</p>
        <ul>
          {CHAT_CHANNELS.map((c) => {
            const Icon = CHANNEL_ICON[c.id]
            return <li key={c.id} data-channel={c.id} className={`s-${c.state}`}><Icon size={15} aria-hidden="true" /><span><b>{c.label}</b> · {c.status}<small>{c.detail}</small></span></li>
          })}
        </ul>
      </div>
    </details>
  )
}
