'use client'
import { useRef, useState, type CSSProperties } from 'react'
import {
  Bot,
  FileCode2,
  Hand,
  MessageSquare,
  Monitor,
  PanelLeft,
  Pause,
  Play,
  Plus,
  Send,
  Terminal,
  Workflow,
} from 'lucide-react'
import { useHubWorkspace } from './studio/HubWorkspaceProvider'

export interface ChatAgentItem {
  id: string
  name: string
  role: string
  model: string
  status: 'online' | 'idle'
}

interface ChatMsg {
  id: string
  who: 'user' | 'agent' | 'system'
  sender: string
  text: string
  ts: string
}

const DEFAULT_AGENTS: ChatAgentItem[] = [
  { id: 'builder', name: 'Builder', role: 'Code & PR execution', model: 'claude-subscription', status: 'online' },
  { id: 'operator', name: 'Operator', role: 'c1, VPS & Proxmox ops', model: 'claude-subscription', status: 'idle' },
  { id: 'planner', name: 'Planner', role: 'Specs & task breakdown', model: 'claude-subscription', status: 'idle' },
  { id: 'researcher', name: 'Researcher', role: 'Docs & evidence audit', model: 'claude-subscription', status: 'idle' },
  { id: 'reviewer', name: 'Reviewer', role: 'Diff & security check', model: 'codex-plus', status: 'idle' },
  { id: 'synthesizer', name: 'Synthesizer', role: 'Summaries & notebook', model: 'claude-subscription', status: 'idle' },
]

export function TinkerChat({
  agents,
  initialAgent,
  liveControl,
}: {
  agents: ChatAgentItem[]
  initialAgent?: string
  liveControl: boolean
}) {
  const { doc } = useHubWorkspace()
  const roster = agents.length > 0 ? agents : DEFAULT_AGENTS
  const [selectedId, setSelectedId] = useState(
    initialAgent && roster.some((a) => a.id === initialAgent) ? initialAgent : roster[0].id,
  )
  const [modelChoice, setModelChoice] = useState(roster[0].model)
  const [mode, setMode] = useState<'focus' | 'stage'>('stage')
  const [mobilePane, setMobilePane] = useState<'chat' | 'stage' | 'channels'>('chat')
  const [stageTab, setStageTab] = useState<'vnc' | 'terminal' | 'diff' | 'loop'>('vnc')
  const [showThreads, setShowThreads] = useState(true)
  const [stagePct, setStagePct] = useState(56)
  const splitRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)

  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [paused, setPaused] = useState(false)
  const [takingControl, setTakingControl] = useState(false)
  const [messages, setMessages] = useState<ChatMsg[]>([
    {
      id: 'welcome',
      who: 'agent',
      sender: roster[0].name,
      text: 'Ready. Switch between Live Stage (VNC / Terminal watch) and Focus anytime, or drag the divider to size your workspace.',
      ts: 'now',
    },
  ])

  const agent = roster.find((a) => a.id === selectedId) ?? roster[0]
  const toggleThreads = () => setShowThreads((prev) => !prev)

  const selectAgent = (a: ChatAgentItem, switchToChat = false) => {
    setSelectedId(a.id)
    setModelChoice(a.model)
    if (switchToChat) setMobilePane('chat')
  }

  const sendMessage = async () => {
    const text = input.trim()
    if (!text || sending) return
    const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, who: 'user', sender: 'You', text, ts: now }])
    setInput('')
    setSending(true)

    try {
      if (liveControl) {
        const res = await fetch('/api/v1/workbench/chat', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-Central-Hub-Action': '1' },
          body: JSON.stringify({ agent_id: agent.id, message: text }),
        })
        if (res.ok) {
          const data = await res.json()
          setMessages((prev) => [
            ...prev,
            { id: `a-${Date.now()}`, who: 'agent', sender: agent.name, text: data.reply ?? data.message ?? 'Done.', ts: now },
          ])
          setSending(false)
          return
        }
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          who: 'agent',
          sender: agent.name,
          text: liveControl
            ? 'Workbench returned an unavailable state (check provider toggle on Connect).'
            : `[Local Sandbox] Received for ${agent.name} (${modelChoice}): "${text}" — live turns route through loop-engine.`,
          ts: now,
        },
      ])
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          who: 'system',
          sender: 'Sandbox',
          text: 'Local sandbox preview — connect loop-engine to send live turns.',
          ts: now,
        },
      ])
    } finally {
      setSending(false)
    }
  }

  const renderStage = () => (
    <div className="tkr-stage">
      <div className="tkr-stage-bar">
        <div className="tkr-segmented tkr-stage-tabs" role="tablist" aria-label="Live stage view">
          <button type="button" className={`tkr-seg-btn${stageTab === 'vnc' ? ' active' : ''}`} onClick={() => setStageTab('vnc')}>
            <Monitor size={13} /> Desktop (VNC)
          </button>
          <button type="button" className={`tkr-seg-btn${stageTab === 'terminal' ? ' active' : ''}`} onClick={() => setStageTab('terminal')}>
            <Terminal size={13} /> Terminal
          </button>
          <button type="button" className={`tkr-seg-btn${stageTab === 'diff' ? ' active' : ''}`} onClick={() => setStageTab('diff')}>
            <FileCode2 size={13} /> Diff
          </button>
          <button type="button" className={`tkr-seg-btn${stageTab === 'loop' ? ' active' : ''}`} onClick={() => setStageTab('loop')}>
            <Workflow size={13} /> Loop
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="tkr-badge ok">
            <span className="tkr-dot live" />
            {paused ? 'Paused' : 'Live Stage'}
          </span>
          <button type="button" className="tkr-btn" style={{ height: 28, padding: '0 10px', fontSize: 12 }} onClick={() => setPaused(!paused)}>
            {paused ? <Play size={12} /> : <Pause size={12} />}
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            className={`tkr-btn${takingControl ? ' tkr-btn-primary' : ''}`}
            style={{ height: 28, padding: '0 10px', fontSize: 12 }}
            onClick={() => setTakingControl(!takingControl)}
          >
            <Hand size={12} />
            {takingControl ? 'Controlling' : 'Take Control'}
          </button>
        </div>
      </div>

      <div className="tkr-stage-viewport">
        {stageTab === 'vnc' && (
          <div className="tkr-vnc-frame">
            <div className="tkr-vnc-chrome">
              <span>{agent.name} · agent-box-1 · 1920×1080 · noVNC viewport</span>
              <span>{takingControl ? 'Mouse & keyboard interactive' : 'Watch-only (sandbox preview)'}</span>
            </div>
            <div className="tkr-vnc-screen">
              <div className="tkr-vnc-win">
                <div className="tkr-vnc-win-bar">
                  <Monitor size={12} /> Chromium — Central Hub
                </div>
                <div className="tkr-vnc-win-body">
                  {`GET /api/v1/health -> 200 OK\nViewport: 1920x1080 (Central Hub Dark)\nActive surface: Desktop VNC Stage\n\n[not tested live] Wire noVNC WebSocket from\nagent-box (Xvfb + x11vnc + websockify) to\nwatch real clicks & typing here.`}
                </div>
              </div>
              <div className="tkr-vnc-win">
                <div className="tkr-vnc-win-bar">
                  <Terminal size={12} /> zsh — {agent.id}@agent-box-1
                </div>
                <div className="tkr-vnc-win-body">
                  {`$ loop-worker status\nagent-box-1: registered (claude-acpx)\npoll: HTTP 204 (idle)\n\n$ ready for task or steer from chat →`}
                </div>
              </div>
            </div>
          </div>
        )}

        {stageTab === 'terminal' && (
          <div className="tkr-vnc-frame">
            <div className="tkr-vnc-chrome">
              <span>xterm.js stream · {agent.name}</span>
              <span>connected: sandbox preview</span>
            </div>
            <div style={{ padding: 16, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, color: 'var(--text)', lineHeight: 1.65 }}>
              <div><span style={{ color: 'var(--accent)' }}>agent@c1</span>:~$ kubectl get pods -n central-hub-app</div>
              <div>central-hub-app-ready   2/2   Running   0</div>
              <div style={{ marginTop: 8 }}><span style={{ color: 'var(--accent)' }}>agent@c1</span>:~$ hub-mcp smoke</div>
              <div>PASS healthz · PASS oauth_metadata · PASS 401 unauth · verdict: PASS</div>
            </div>
          </div>
        )}

        {stageTab === 'diff' && (
          <div className="tkr-vnc-frame">
            <div className="tkr-vnc-chrome">
              <span>Working tree diff · 0 pending approvals</span>
              <span>Workspace config view</span>
            </div>
            <div style={{ padding: 16, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, lineHeight: 1.65 }}>
              <div style={{ color: 'var(--muted)' }}>central-hub-workspace-v1.json</div>
              <div style={{ color: 'var(--accent)' }}>+ &quot;theme&quot;: &quot;{doc.theme}&quot;,</div>
              <div style={{ color: 'var(--accent)' }}>+ &quot;density&quot;: &quot;{doc.density}&quot;,</div>
              <div style={{ color: 'var(--accent)' }}>+ &quot;chat&quot;: {'{'} &quot;mode&quot;: &quot;{mode}&quot;, &quot;stageTab&quot;: &quot;{stageTab}&quot; {'}'}</div>
            </div>
          </div>
        )}

        {stageTab === 'loop' && (
          <div className="tkr-vnc-frame">
            <div className="tkr-vnc-chrome">
              <span>Active Loop State Machine</span>
              <span>19 bundled graphs</span>
            </div>
            <div style={{ padding: 20, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              {['Plan', 'Execute', 'Verify', 'Deliver'].map((step, idx) => (
                <div key={step} style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                  <span className={`tkr-badge${idx === 1 ? ' ok' : ''}`} style={{ padding: '8px 14px', fontSize: 13 }}>
                    {step}
                  </span>
                  {idx < 3 && <span style={{ color: 'var(--muted)' }}>→</span>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )

  const renderChatColumn = (focused: boolean) => (
    <div className="tkr-chat-col">
      <div className={`tkr-chat-stream${focused ? ' focused' : ''}`}>
        {messages.map((m) => (
          <div key={m.id} className={`tkr-msg${m.who === 'user' ? ' user' : ''}`}>
            <div className="tkr-msg-meta">
              <strong style={{ color: 'var(--text)' }}>{m.sender}</strong>
              <span>{m.ts}</span>
            </div>
            <div>{m.text}</div>
          </div>
        ))}
      </div>

      <div className={`tkr-composer-wrap${focused ? ' focused' : ''}`}>
        <div className="tkr-composer">
          <textarea
            placeholder={`Message ${agent.name}… (Enter to send, Shift+Enter for newline)`}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void sendMessage()
              }
            }}
          />
          <div className="tkr-composer-foot">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <select
                className="tkr-composer-select max-w-full"
                aria-label="Select agent"
                value={agent.id}
                onChange={(e) => {
                  const found = roster.find((a) => a.id === e.target.value)
                  if (found) selectAgent(found)
                }}
              >
                {roster.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <select
                className="tkr-composer-select max-w-full"
                aria-label="Select model"
                value={modelChoice}
                onChange={(e) => setModelChoice(e.target.value)}
              >
                <option value="claude-subscription">Claude (acpx)</option>
                <option value="codex-plus">Codex Plus</option>
                <option value="omniroute-fast">OmniRoute Fast</option>
              </select>
            </div>

            <button
              type="button"
              className="tkr-btn tkr-btn-primary shrink-0"
              style={{ height: 30, padding: '0 12px' }}
              disabled={sending || !input.trim()}
              onClick={() => void sendMessage()}
            >
              <Send size={13} /> Send
            </button>
          </div>
        </div>
      </div>
    </div>
  )

  return (
    <div className="tkr-chat-shell" data-mobile-pane={mobilePane}>
      <div className="tkr-chat-topbar">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <button
            type="button"
            className="tkr-btn tkr-chat-desktop-only shrink-0"
            style={{ height: 30, padding: '0 9px' }}
            onClick={toggleThreads}
            title="Toggle channels rail"
          >
            <PanelLeft size={15} />
          </button>
          <span className={`tkr-dot shrink-0${agent.status === 'online' ? ' live' : ''}`} />
          <strong className="shrink-0 truncate text-sm max-w-[140px] sm:max-w-none">{agent.name}</strong>
          <span className="tkr-page-sub min-w-0 truncate">{agent.role}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="tkr-badge tkr-chat-md-only">Web · Phone · Rex</span>
          <div className="tkr-segmented tkr-chat-desktop-only" role="group" aria-label="Chat layout mode">
            <button type="button" className={`tkr-seg-btn${mode === 'stage' ? ' active' : ''}`} onClick={() => setMode('stage')}>
              <Monitor size={13} /> Live Stage
            </button>
            <button type="button" className={`tkr-seg-btn${mode === 'focus' ? ' active' : ''}`} onClick={() => setMode('focus')}>
              <MessageSquare size={13} /> Focus
            </button>
          </div>
          <button
            type="button"
            className="tkr-btn tkr-chat-mobile-only"
            style={{ height: 28, padding: '0 8px', fontSize: 12 }}
            title="New conversation"
            onClick={() => {
              setMessages([
                { id: `new-${Date.now()}`, who: 'agent', sender: agent.name, text: `Started a fresh thread with ${agent.name}.`, ts: 'now' },
              ])
              setMobilePane('chat')
            }}
          >
            <Plus size={13} /> New
          </button>
        </div>
      </div>

      {/* Sticky mobile segmented view bar (<1024px): only one full-width pane renders at a time */}
      <div className="tkr-chat-mobile-bar" role="tablist" aria-label="Mobile chat workspace view">
        <div className="tkr-segmented tkr-chat-mobile-seg">
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'chat'}
            className={`tkr-seg-btn${mobilePane === 'chat' ? ' active' : ''}`}
            onClick={() => setMobilePane('chat')}
          >
            <MessageSquare size={13} /> Chat
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'stage'}
            className={`tkr-seg-btn${mobilePane === 'stage' ? ' active' : ''}`}
            onClick={() => setMobilePane('stage')}
          >
            <Monitor size={13} /> Stage
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === 'channels'}
            className={`tkr-seg-btn${mobilePane === 'channels' ? ' active' : ''}`}
            onClick={() => setMobilePane('channels')}
          >
            <PanelLeft size={13} /> Channels
          </button>
        </div>
      </div>

      <div className="tkr-chat-body">
        {(showThreads || mobilePane === 'channels') && (
          <aside
            className={`tkr-chat-rail-left tkr-pane-channels${!showThreads ? ' tkr-desktop-hidden' : ''}`}
            aria-label="Agent channels and threads"
          >
            <div className="tkr-rail-sec">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span className="tkr-rail-label" style={{ margin: 0 }}>Channels</span>
                <button
                  type="button"
                  className="tkr-nav-mini-btn"
                  title="New conversation"
                  onClick={() => {
                    setMessages([
                      { id: `new-${Date.now()}`, who: 'agent', sender: agent.name, text: `Started a fresh thread with ${agent.name}.`, ts: 'now' },
                    ])
                    setMobilePane('chat')
                  }}
                >
                  <Plus size={14} />
                </button>
              </div>
              {roster.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`tkr-agent-chan${a.id === agent.id ? ' active' : ''}`}
                  onClick={() => selectAgent(a, true)}
                >
                  <span className={`tkr-dot${a.status === 'online' ? ' live' : ''}`} />
                  <Bot size={14} />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
                </button>
              ))}
            </div>
            <div className="tkr-rail-sec" style={{ flex: 1, overflowY: 'auto', borderBottom: 0 }}>
              <div className="tkr-rail-label">Recent Threads</div>
              <div className="tkr-empty" style={{ padding: '4px 4px' }}>
                New conversation
              </div>
            </div>
          </aside>
        )}

        <div
          ref={splitRef}
          className="tkr-chat-split"
          style={{ '--stage-pct': `${stagePct}%` } as CSSProperties}
        >
          {(mode === 'stage' || mobilePane === 'stage') && (
            <div className={`tkr-pane-stage${mode !== 'stage' ? ' tkr-desktop-hidden' : ''}`}>
              {renderStage()}
            </div>
          )}
          {mode === 'stage' && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize live stage and chat"
              className="tkr-splitter"
              onPointerDown={(e) => {
                draggingRef.current = true
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                if (!draggingRef.current || !splitRef.current) return
                const rect = splitRef.current.getBoundingClientRect()
                if (rect.width <= 0) return
                const next = Math.min(76, Math.max(30, Math.round(((e.clientX - rect.left) / rect.width) * 100)))
                setStagePct(next)
              }}
              onPointerUp={() => {
                draggingRef.current = false
              }}
            />
          )}
          <div className={`tkr-pane-chat${mode === 'focus' ? ' focused' : ''}`}>
            {renderChatColumn(mode === 'focus')}
          </div>
        </div>
      </div>
    </div>
  )
}
