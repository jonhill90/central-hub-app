'use client'

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { BrandIcon } from '../BrandIcon'
import { RichMessage } from '../ChatWorkspace'
import { roleOf } from '../RolePictogram'
import { AgentAvatar } from './AgentAvatar'
import { SubagentChatFeed } from '../SubagentChatFeed'
import type { NormalizedAgentProfile } from './AgentProfileData'
import {
  AGY_CONVERSATIONS_OFFLINE,
  AGY_STATUS_OFFLINE,
  agyBadgeLabel,
  compilePromptWithApi,
  fetchAgyConversations,
  fetchAgyStatus,
  type AgyConversationsResponse,
  type AgyStatusResponse,
  type PromptCompileResponse,
} from './agyClient'

export interface AgentChatTabProps {
  profile: NormalizedAgentProfile
  activeLaneId: string
  onSelectLane: (laneId: string) => void
}

type Thread = NormalizedAgentProfile['chat']['directThreads'][number]
type Message = Thread['messages'][number]

const DELIVERY_DOT = { connected: 'is-ok', degraded: 'is-warn', muted: '' } as const

export function AgentChatTab(props: AgentChatTabProps) {
  // Local messages belong to one agent, so a different agent starts clean.
  return <ChatConsole key={props.profile.id} {...props} />
}

/** Messages in a row from one sender are one group: the name and avatar are drawn once. */
function groupBySender(messages: Message[]): Message[][] {
  const groups: Message[][] = []
  for (const m of messages) {
    const last = groups[groups.length - 1]
    if (last && last[0].sender === m.sender) last.push(m)
    else groups.push([m])
  }
  return groups
}

function ChatConsole({ profile, activeLaneId, onSelectLane }: AgentChatTabProps) {
  const [newThreads, setNewThreads] = useState<Thread[]>([])
  const [sent, setSent] = useState<Record<string, Message[]>>({})
  const [pickedByLane, setPickedByLane] = useState<Record<string, string>>({})
  const [draftByThread, setDraftByThread] = useState<Record<string, string>>({})
  const [agyStatus, setAgyStatus] = useState<AgyStatusResponse>(AGY_STATUS_OFFLINE)
  const [agyConversations, setAgyConversations] = useState<AgyConversationsResponse>(AGY_CONVERSATIONS_OFFLINE)
  const [compileResult, setCompileResult] = useState<PromptCompileResponse | null>(null)
  const [compiling, setCompiling] = useState(false)
  const stream = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    void Promise.all([fetchAgyStatus(), fetchAgyConversations()]).then(([status, convs]) => {
      if (!active) return
      setAgyStatus(status)
      setAgyConversations(convs)
    })
    return () => {
      active = false
    }
  }, [])

  async function onCompileBrief() {
    if (!draft.trim() || compiling) return
    setCompiling(true)
    try {
      const res = await compilePromptWithApi(draft)
      setCompileResult(res)
      if (res.ok && res.clean_prompt && thread) {
        setDraftByThread((prev) => ({ ...prev, [thread.id]: res.clean_prompt ?? prev[thread.id] ?? '' }))
      }
    } finally {
      setCompiling(false)
    }
  }

  const threads = [...newThreads, ...profile.chat.directThreads]
  const laneThreads = threads.filter((t) => t.laneId === activeLaneId)
  const thread = laneThreads.find((t) => t.id === pickedByLane[activeLaneId]) ?? laneThreads[0]
  const draft = thread ? (draftByThread[thread.id] ?? '') : ''
  const messages = thread ? [...thread.messages, ...(sent[thread.id] ?? [])] : []
  const lane = profile.lanes.find((l) => l.id === activeLaneId)

  // The newest message stays in view when the thread changes or one is added.
  useEffect(() => {
    const el = stream.current
    if (el) el.scrollTop = el.scrollHeight
  }, [thread?.id, messages.length])

  function openThread(t: Thread) {
    const laneId = t.laneId ?? activeLaneId
    setPickedByLane((prev) => ({ ...prev, [laneId]: t.id }))
    if (laneId !== activeLaneId) onSelectLane(laneId)
  }

  function addThread() {
    const id = `local-${newThreads.length + 1}`
    setNewThreads((prev) => [
      { id, title: `New thread ${prev.length + 1}`, laneId: activeLaneId, updatedAt: 'now', preview: 'No messages yet', messages: [] },
      ...prev,
    ])
    setPickedByLane((prev) => ({ ...prev, [activeLaneId]: id }))
  }

  function send(event?: FormEvent) {
    event?.preventDefault()
    const text = draft.trim()
    if (!text || !thread) return
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const count = sent[thread.id]?.length ?? 0
    const reply = lane
      ? `Simulated reply. Not delivered to the agent. ${lane.code} is ${lane.status}: ${lane.stepText}`
      : 'Simulated reply. Not delivered to the agent.'
    setSent((prev) => ({
      ...prev,
      [thread.id]: [
        ...(prev[thread.id] ?? []),
        { id: `${thread.id}-s${count}`, sender: 'operator', time, text },
        { id: `${thread.id}-r${count}`, sender: 'agent', time, text: reply, toolTag: 'Simulated' },
      ],
    }))
    setDraftByThread((prev) => ({ ...prev, [thread.id]: '' }))
  }

  function onComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends, Shift+Enter is a new line; an Enter that confirms an input-method composition is neither.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    send()
  }

  return (
    <div className="apg-tab-layout">
      <div className="apg-chat">
        <aside className="apg-chat-rail" aria-label="Threads and chat apps">
          <div className="apg-chat-rail-head">
            <h3>Threads</h3>
            <button type="button" className="apg-btn apg-btn-sm" onClick={addThread}>+ New</button>
          </div>
          {threads.length === 0 && <p className="apg-chat-empty">No direct threads.</p>}
          <ul className="apg-chat-threads">
            {threads.map((t) => (
              <li key={t.id}>
                <button type="button" className="apg-chat-thread" aria-pressed={thread?.id === t.id} onClick={() => openThread(t)}>
                  <span className="apg-chat-thread-title">{t.title}</span>
                  <span className="apg-chat-thread-time">{t.updatedAt}</span>
                  <span className="apg-chat-thread-preview">{sent[t.id]?.at(-1)?.text ?? t.preview}</span>
                </button>
              </li>
            ))}
          </ul>

          <div className="apg-chat-rail-head">
            <h3>agy conversations</h3>
            <span className="apg-state" data-testid="agy-chat-status">
              <span className={`apg-dot ${agyStatus.status === 'connected' ? 'is-ok' : agyStatus.status === 'cli_available' ? 'is-warn' : ''}`} />
              {agyBadgeLabel(agyStatus.status)}
            </span>
          </div>
          {agyConversations.conversations.length === 0 ? (
            <p className="apg-chat-empty">
              {agyConversations.status === 'connected' ? 'No active agy conversations.' : 'not connected'}
            </p>
          ) : (
            <ul className="apg-chat-threads">
              {agyConversations.conversations.slice(0, 5).map((conv) => (
                <li key={conv.id}>
                  <div className="apg-chat-thread">
                    <span className="apg-chat-thread-title">{conv.title}</span>
                    <span className="apg-chat-thread-time">{conv.status}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="apg-chat-rail-head">
            <h3>Bound chat apps</h3>
            <span>{profile.chat.chatApps.length}</span>
          </div>
          {profile.chat.chatApps.length === 0 && <p className="apg-chat-empty">No chat apps bound.</p>}
          {profile.chat.chatApps.map((app) => (
            <details key={app.id} className="apg-chat-app">
              <summary>
                <BrandIcon slug={app.brand} size={14} />
                <span className="apg-chat-app-name">{app.name}</span>
                <span className="apg-chat-app-state">
                  <span className={`apg-dot ${DELIVERY_DOT[app.deliveryStatus]}`} />
                  {app.deliveryStatus}
                </span>
              </summary>
              <dl>
                {[
                  ['route', app.route],
                  ['allowFrom', app.allowFrom],
                  ['requireMention', app.requireMention ? 'yes' : 'no'],
                  ['platform_toolsets', app.toolsetScope],
                  ['quiet hours', app.quietHours],
                  ['bot_loop_guard', app.botLoopGuard ? 'on' : 'off'],
                  ['failed deliveries 24h', String(app.failedDeliveries24h)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ))}
        </aside>

        <section className="apg-chat-main" aria-label="Direct chat">
          <header className="apg-chat-head">
            <h3>{thread?.title ?? 'Direct chat'}</h3>
            <span>1:1 with {profile.name}</span>
          </header>

          <div className="apg-chat-stream" ref={stream} aria-live="polite">
            {messages.length === 0 && (
              <p className="apg-chat-empty">{thread ? 'No messages yet.' : 'No thread for this lane. Start one with + New.'}</p>
            )}
            {groupBySender(messages).map((group) => {
              const agent = group[0].sender === 'agent'
              return (
                <div key={group[0].id} className={`apg-chat-group ${agent ? 'is-agent' : 'is-operator'}`}>
                  <span className="apg-chat-avatar" aria-hidden="true">
                    {agent ? <AgentAvatar agentId={profile.id} name={profile.name} defaultRole={roleOf(profile.id, profile.name)} size={28} /> : 'Y'}
                  </span>
                  <div className="apg-chat-body">
                    <div className="apg-chat-who">
                      <strong>{agent ? profile.name : 'You'}</strong>
                      <time>{group[0].time}</time>
                    </div>
                    {group.map((m) => (
                      <div key={m.id} className="apg-chat-msg">
                        <RichMessage text={m.text} />
                        {m.toolTag && (
                          <details className="apg-chat-tool">
                            <summary>{m.toolTag}</summary>
                            {m.toolTag === 'Simulated' || !lane ? (
                              <p>Made in this view. Nothing was sent to the agent.</p>
                            ) : (
                              <p>{lane.code} · {lane.paneOrContainer} · <code>{lane.worktree}</code></p>
                            )}
                          </details>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>

          <form className="apg-chat-composer" onSubmit={send}>
            <textarea
              rows={2}
              value={draft}
              onChange={(e) => thread && setDraftByThread((prev) => ({ ...prev, [thread.id]: e.target.value }))}
              onKeyDown={onComposerKey}
              disabled={!thread}
              aria-label={`Message ${profile.name}`}
              placeholder={`Message ${profile.name}`}
            />
            <div className="apg-chat-composer-bar">
              <select aria-label="Lane" value={activeLaneId} onChange={(e) => onSelectLane(e.target.value)}>
                {profile.lanes.map((l) => <option key={l.id} value={l.id}>{l.label} · {l.code}</option>)}
              </select>
              <span className="apg-chat-hint">Messages stay in this view. Replies are simulated.</span>
              {compileResult && (
                <span className="apg-chat-hint" data-testid="agy-compile-status">
                  {compileResult.ok
                    ? `Compiled (${compileResult.compiler_backend})${compileResult.recommended_model ? ` · ${compileResult.recommended_model}` : ''}${compileResult.recommended_effort ? ` (${compileResult.recommended_effort})` : ''}`
                    : 'Prompt compiler: not connected'}
                </span>
              )}
              <span className="apg-chat-keys">Enter to send · Shift+Enter for a new line</span>
              <button type="button" className="apg-btn apg-btn-sm" disabled={!thread || !draft.trim() || compiling} onClick={onCompileBrief}>
                {compiling ? 'Compiling…' : 'Compile brief'}
              </button>
              <button type="submit" className="apg-btn apg-btn-primary apg-btn-sm" disabled={!thread || !draft.trim()}>Send</button>
            </div>
          </form>
          <SubagentChatFeed agentId={profile.id} />
        </section>
      </div>
    </div>
  )
}
