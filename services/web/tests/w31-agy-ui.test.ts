import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  agyBadgeLabel,
  compilePromptWithApi,
  fetchAgyConversations,
  fetchAgyStatus,
} from '@/components/agent-profiles/agyClient'
import { AgentChatTab } from '@/components/agent-profiles/AgentChatTab'
import { AgentAccessTab } from '@/components/agent-profiles/AgentAccessTab'
import { buildAgentProfileData } from '@/components/agent-profiles/AgentProfileData'
import type { AgentCharacter } from '@/lib/agent-character'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

describe('W31-S3 in-app agy client and graceful fallback', () => {
  it('formats status badges consistently', () => {
    expect(agyBadgeLabel('connected')).toBe('connected')
    expect(agyBadgeLabel('cli_available')).toBe('cli available')
    expect(agyBadgeLabel('not_connected')).toBe('not connected')
  })

  it('degrades cleanly to not_connected on HTTP 503 and network errors for agy status', async () => {
    const httpErr = await fetchAgyStatus(async () => new Response('down', { status: 503 }))
    expect(httpErr.status).toBe('not_connected')
    expect(httpErr.measured).toBe(false)
    expect(httpErr.reason).toBe('http_503')

    const netErr = await fetchAgyStatus(async () => {
      throw new Error('ECONNREFUSED')
    })
    expect(netErr.status).toBe('not_connected')
    expect(netErr.reason).toBe('network_error')
  })

  it('parses live agy status and conversations payloads', async () => {
    const status = await fetchAgyStatus(async () =>
      new Response(
        JSON.stringify({
          harness: 'antigravity',
          status: 'connected',
          measured: true,
          cli: { installed: true, binary: 'agy' },
          conversations_api: { status: 'connected', measured: true, count: 2 },
          usage: { status: 'ok', measured: true, summary: 'healthy' },
        }),
        { status: 200 },
      ),
    )
    expect(status.status).toBe('connected')
    expect(status.measured).toBe(true)
    expect(status.cli.installed).toBe(true)
    expect(status.conversations_api.count).toBe(2)

    const convs = await fetchAgyConversations(async () =>
      new Response(
        JSON.stringify({
          status: 'connected',
          measured: true,
          count: 1,
          conversations: [{ id: 'c-1', title: 'Wave 31 UI', status: 'active', updated_at: '2026-12-26T09:00:00Z' }],
        }),
        { status: 200 },
      ),
    )
    expect(convs.status).toBe('connected')
    expect(convs.count).toBe(1)
    expect(convs.conversations[0]?.title).toBe('Wave 31 UI')
  })

  it('degrades cleanly and parses live responses for POST /api/v1/prompt/compile', async () => {
    const offline = await compilePromptWithApi('tighten nav', async () => new Response('off', { status: 503 }))
    expect(offline.ok).toBe(false)
    expect(offline.status).toBe('not_connected')
    expect(offline.reason).toBe('http_503')

    const live = await compilePromptWithApi('tighten nav', async () =>
      new Response(
        JSON.stringify({
          clean_prompt: '## Objective\nTighten nav',
          grounded_pointers: [{ kind: 'pack', id: 'antigravity', label: 'Antigravity', reason: 'matched keywords: nav' }],
          recommended_model: 'gemini-helium-low',
          recommended_effort: 'low',
          downshift_warning: null,
          compiler_backend: 'deterministic_local',
        }),
        { status: 200 },
      ),
    )
    expect(live.ok).toBe(true)
    expect(live.clean_prompt).toContain('Tighten nav')
    expect(live.recommended_model).toBe('gemini-helium-low')
    expect(live.compiler_backend).toBe('deterministic_local')
  })

  it('renders AgentChatTab and AgentAccessTab with not connected fallback and Compile brief control', () => {
    const character: AgentCharacter = {
      id: 'builder',
      name: 'Builder',
      subtitle: 'Code & PR execution',
      role: 'Builder',
      status: 'running',
      sandbox: true,
      owner: 'owner',
      hash: 'sha256:test',
      sections: [],
      activity: [],
    } as unknown as AgentCharacter
    const profile = buildAgentProfileData(character, [], true)
    const chatHtml = html(
      createElement(AgentChatTab, {
        profile,
        activeLaneId: profile.lanes[0]!.id,
        onSelectLane: () => {},
      }),
    )
    expect(chatHtml).toContain('data-testid="agy-chat-status"')
    expect(chatHtml).toContain('not connected')
    expect(chatHtml).toContain('Compile brief')

    const accessHtml = html(
      createElement(AgentAccessTab, {
        profile,
        stopState: 'running',
        onChangeStopState: () => {},
      }),
    )
    expect(accessHtml).toContain('Antigravity (agy) harness')
    expect(accessHtml).toContain('data-testid="agy-access-status"')
    expect(accessHtml).toContain('not connected')
  })
})
