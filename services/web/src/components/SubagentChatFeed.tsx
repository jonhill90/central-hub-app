'use client'

import { useEffect, useState } from 'react'
import type { SubagentChatFeedResponse } from '@/lib/screen-wall'

export interface SubagentChatFeedProps {
  agentId?: string
  initialData?: SubagentChatFeedResponse | null
}

const OFFLINE_FEED: SubagentChatFeedResponse = {
  status: 'offline',
  measured_at: '',
  provenance_summary: { measured_live: 0, offline: 0, unmeasured: 0 },
  count: 0,
  streams: [],
  reason: 'not_loaded',
}

export function SubagentChatFeed({ agentId, initialData = null }: SubagentChatFeedProps) {
  const [feed, setFeed] = useState<SubagentChatFeedResponse>(initialData ?? OFFLINE_FEED)
  const [openStreamId, setOpenStreamId] = useState<string | null>(
    initialData?.streams[0]?.id ?? null,
  )

  useEffect(() => {
    if (initialData) return
    let active = true
    const query = agentId ? `?agent=${encodeURIComponent(agentId)}` : ''
    void fetch(`/api/v1/chat/subagents${query}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
      .then((res) => (res.ok ? (res.json() as Promise<SubagentChatFeedResponse>) : null))
      .then((data) => {
        if (!active || !data) return
        setFeed(data)
        if (data.streams[0]) setOpenStreamId(data.streams[0].id)
      })
      .catch(() => {
        if (!active) return
        setFeed({ ...OFFLINE_FEED, reason: 'network_error' })
      })
    return () => {
      active = false
    }
  }, [agentId, initialData])

  return (
    <details
      className="apg-chat-tool"
      data-testid="subagent-chat-feed"
      style={{ marginTop: 8, padding: '8px 12px', borderTop: '1px solid var(--border)' }}
    >
      <summary style={{ cursor: 'pointer', fontSize: 12 }}>
        Subagent &amp; acpx streams ({feed.count}) · {feed.status}
      </summary>
      {feed.streams.length === 0 ? (
        <p className="apg-muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
          No active subagent streams{feed.reason ? ` (${feed.reason})` : ''}.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
          {feed.streams.map((stream) => {
            const expanded = openStreamId === stream.id
            return (
              <div
                key={stream.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: 8,
                  background: 'var(--surface)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setOpenStreamId(expanded ? null : stream.id)}
                  style={{
                    font: 'inherit',
                    fontSize: 12,
                    color: 'var(--text)',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    width: '100%',
                    display: 'flex',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                  }}
                >
                  <strong>{stream.subagentName}</strong>
                  <span className="apg-muted">
                    {stream.source} · {stream.status} · {stream.provenance}
                  </span>
                </button>
                {expanded && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {stream.messages.length === 0 ? (
                      <p className="apg-muted" style={{ fontSize: 12, margin: 0 }}>
                        No transcript messages reported.
                      </p>
                    ) : (
                      stream.messages.map((msg) => (
                        <div
                          key={msg.id}
                          style={{
                            fontSize: 12,
                            padding: 6,
                            borderRadius: 4,
                            background: 'var(--bg)',
                            border: '1px solid var(--border)',
                          }}
                        >
                          <div className="apg-muted" style={{ fontSize: 11, marginBottom: 2 }}>
                            {msg.author} ({msg.role})
                          </div>
                          <div style={{ whiteSpace: 'pre-wrap' }}>{msg.text}</div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </details>
  )
}
