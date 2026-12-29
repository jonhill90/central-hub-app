import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { proxyAgyGet, proxyAgyPostConversation, proxyHarnessJobGet, proxyPromptCompile, sanitizeAgyStatus } from '@/lib/agy-proxy'
import {
  AGY_CONVERSATIONS_OFFLINE,
  AGY_STATUS_OFFLINE,
  agyBadgeLabel,
  compilePromptWithApi,
  dispatchAgyTurn,
  dispatchHarnessTurn,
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

  describe('agy-proxy redirect guard and field allowlisting', () => {
    const prevEnv = process.env.LOOP_ENGINE_API_URL
    afterEach(() => {
      vi.unstubAllGlobals()
      if (prevEnv === undefined) delete process.env.LOOP_ENGINE_API_URL
      else process.env.LOOP_ENGINE_API_URL = prevEnv
    })

    it('passes redirect: error and strips unexpected keys from status, conversations, and prompt compile responses', async () => {
      process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:8080'
      const calls: Array<{ url: string; init?: RequestInit }> = []
      vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
        const target = String(url)
        calls.push({ url: target, init })
        if (target.endsWith('/api/v1/harnesses/agy/status')) {
          return new Response(
            JSON.stringify({
              harness: 'antigravity',
              status: 'connected',
              measured: true,
              cli: { installed: true, binary: 'agy', secret: 'drop-me' },
              conversations_api: { status: 'connected', measured: true, count: 3, extra: 'drop-me' },
              usage: { status: 'ok', measured: true, summary: 'ok', token: 'drop-me' },
              unexpected_top_level: 'must-strip',
            }),
            { status: 200 },
          )
        }
        if (target.endsWith('/api/v1/harnesses/agy/conversations')) {
          return new Response(
            JSON.stringify({
              status: 'connected',
              measured: true,
              count: 1,
              conversations: [{ id: 'c1', title: 'Test', status: 'active', updated_at: null, secret: 'drop-me' }],
              extra_token: 'must-strip',
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            clean_prompt: '## Objective\nCheck',
            grounded_pointers: [{ kind: 'pack', id: 'agy', label: 'Agy', reason: 'match', secret: 'drop-me' }],
            recommended_model: 'gemini-helium-low',
            recommended_effort: 'low',
            downshift_warning: null,
            pillar_checks: { security: 'ok' },
            compiler_backend: 'deterministic_local',
            api_key: 'must-strip',
          }),
          { status: 200 },
        )
      })

      const statusRes = await proxyAgyGet('/api/v1/harnesses/agy/status', { ...AGY_STATUS_OFFLINE })
      const statusJson = (await statusRes.json()) as Record<string, unknown>
      expect(statusJson).not.toHaveProperty('unexpected_top_level')
      expect(statusJson.cli).not.toHaveProperty('secret')
      expect(statusJson.conversations_api).not.toHaveProperty('extra')
      expect(statusJson.usage).not.toHaveProperty('token')

      const convRes = await proxyAgyGet('/api/v1/harnesses/agy/conversations', { ...AGY_CONVERSATIONS_OFFLINE })
      const convJson = (await convRes.json()) as Record<string, unknown>
      expect(convJson).not.toHaveProperty('extra_token')
      expect((convJson.conversations as Array<Record<string, unknown>>)[0]).not.toHaveProperty('secret')

      const compileReq = new Request('http://127.0.0.1:3000/api/v1/prompt/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'check' }),
      })
      const compileRes = await proxyPromptCompile(compileReq)
      const compileJson = (await compileRes.json()) as Record<string, unknown>
      expect(compileJson).not.toHaveProperty('api_key')
      expect((compileJson.grounded_pointers as Array<Record<string, unknown>>)[0]).not.toHaveProperty('secret')

      expect(calls).toHaveLength(3)
      for (const call of calls) {
        expect(call.init?.redirect).toBe('error')
      }
    })

    it('strictly allowlists live_telemetry keys and caps string lengths to 240 chars', () => {
      const longSummary = 'x'.repeat(400)
      const sanitized = sanitizeAgyStatus({
        harness: 'antigravity',
        status: 'connected',
        measured: true,
        connected: true,
        mode: 'remote_worker',
        worker_id: 'worker-1',
        workers_online: 1,
        models: ['gemini-helium-low'],
        live_telemetry: {
          pack_id: 'pack-1',
          status: 'ok',
          checked_at: '2026-12-26T22:00:00Z',
          latency_ms: 42,
          summary: longSummary,
          worker_id: 'worker-1',
          source: 'probe',
          age_seconds: 5,
          fresh: true,
          secret_token: 'must-strip',
          arbitrary_nested: { nope: true },
        },
      })
      const lt = sanitized.live_telemetry as Record<string, unknown>
      expect(lt).toBeDefined()
      expect(lt).not.toHaveProperty('secret_token')
      expect(lt).not.toHaveProperty('arbitrary_nested')
      expect((lt.summary as string).length).toBe(240)
      expect(lt.pack_id).toBe('pack-1')
      expect(lt.latency_ms).toBe(42)
      expect(lt.fresh).toBe(true)
    })

    it('enforces sameOrigin and rejects non-admin/unauthenticated POST /api/v1/harnesses/agy/conversations with 403/401', async () => {
      process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:8080'
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)

      // Missing X-Central-Hub-Action header -> 403 forbidden_cross_origin
      const crossOriginRes = await proxyAgyPostConversation(
        new Request('http://127.0.0.1:3000/api/v1/harnesses/agy/conversations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: 'hi' }),
        }),
      )
      expect(crossOriginRes.status).toBe(403)
      expect(((await crossOriginRes.json()) as { reason?: string }).reason).toBe('forbidden_cross_origin')

      // Valid same-origin header, no session -> 401 sign_in_required
      const unauthRes = await proxyAgyPostConversation(
        new Request('http://127.0.0.1:3000/api/v1/harnesses/agy/conversations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-central-hub-action': '1' },
          body: JSON.stringify({ prompt: 'hi' }),
        }),
      )
      expect(unauthRes.status).toBe(401)
      expect(((await unauthRes.json()) as { reason?: string }).reason).toBe('sign_in_required')
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('refuses plain HTTP non-loopback non-svc LOOP_ENGINE_API_URL without calling fetch', async () => {
      process.env.LOOP_ENGINE_API_URL = 'http://example.com:8080'
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)

      const res = await proxyAgyGet('/api/v1/harnesses/agy/status', { ...AGY_STATUS_OFFLINE })
      expect(res.status).toBe(200)
      expect(((await res.json()) as { reason?: string }).reason).toBe('loop_control_not_configured')
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('dispatches Hermes/OpenClaw via /api/v1/harnesses/dispatch and polls /api/v1/harnesses/jobs/:jobId for live reply', async () => {
      const seenUrls: string[] = []
      const queuedIds: string[] = []
      let pollCount = 0
      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input)
        seenUrls.push(url)
        if (url === '/api/v1/harnesses/dispatch') {
          return new Response(
            JSON.stringify({ dispatched: true, harness: 'openclaw', job: { job_id: 'hj-openclaw01', status: 'queued' } }),
            { status: 202 },
          )
        }
        if (url === '/api/v1/harnesses/jobs/hj-openclaw01') {
          pollCount += 1
          if (pollCount === 1) {
            return new Response(JSON.stringify({ job_id: 'hj-openclaw01', status: 'running' }), { status: 200 })
          }
          return new Response(
            JSON.stringify({ job_id: 'hj-openclaw01', status: 'completed', result_text: 'OpenClaw gateway healthy' }),
            { status: 200 },
          )
        }
        return new Response('not found', { status: 404 })
      }

      const result = await dispatchHarnessTurn(
        'openclaw',
        'check gateway',
        { route_path: '/studio' },
        (jobId) => queuedIds.push(jobId),
        fakeFetch,
        0,
      )
      expect(result).toEqual({
        dispatched: true,
        status: 'completed',
        jobId: 'hj-openclaw01',
        reply: 'OpenClaw gateway healthy',
      })
      expect(queuedIds).toEqual(['hj-openclaw01'])
      expect(seenUrls).toEqual([
        '/api/v1/harnesses/dispatch',
        '/api/v1/harnesses/jobs/hj-openclaw01',
        '/api/v1/harnesses/jobs/hj-openclaw01',
      ])
    })

    it('fails honestly on empty completed reply, expired job, HTTP poll error, and unreachable poll error', async () => {
      const makeDispatch = (jobId: string) =>
        new Response(JSON.stringify({ dispatched: true, job: { job_id: jobId, status: 'queued' } }), { status: 202 })

      const emptyRes = await dispatchHarnessTurn(
        'openclaw',
        'ping',
        undefined,
        undefined,
        async (input) =>
          String(input) === '/api/v1/harnesses/dispatch'
            ? makeDispatch('hj-empty')
            : new Response(JSON.stringify({ job_id: 'hj-empty', status: 'completed', result_text: '   ' }), {
                status: 200,
              }),
        0,
      )
      expect(emptyRes).toEqual({ dispatched: true, status: 'failed', jobId: 'hj-empty', error: 'empty_reply' })

      const expiredRes = await dispatchHarnessTurn(
        'hermes',
        'ping',
        undefined,
        undefined,
        async (input) =>
          String(input) === '/api/v1/harnesses/dispatch'
            ? makeDispatch('hj-expired')
            : new Response(JSON.stringify({ job_id: 'hj-expired', status: 'expired' }), { status: 200 }),
        0,
      )
      expect(expiredRes).toEqual({ dispatched: true, status: 'failed', jobId: 'hj-expired', error: 'job_expired' })

      const httpErrRes = await dispatchHarnessTurn(
        'hermes',
        'ping',
        undefined,
        undefined,
        async (input) =>
          String(input) === '/api/v1/harnesses/dispatch'
            ? makeDispatch('hj-http')
            : new Response('boom', { status: 502 }),
        0,
      )
      expect(httpErrRes).toEqual({ dispatched: true, status: 'failed', jobId: 'hj-http', error: 'poll_http_502' })

      const netErrRes = await dispatchHarnessTurn(
        'hermes',
        'ping',
        undefined,
        undefined,
        async (input) => {
          if (String(input) === '/api/v1/harnesses/dispatch') return makeDispatch('hj-net')
          throw new Error('ECONNRESET')
        },
        0,
      )
      expect(netErrRes).toEqual({ dispatched: true, status: 'failed', jobId: 'hj-net', error: 'poll_unreachable' })
    })

    it('dispatchAgyTurn fails honestly on empty reply, expired job, HTTP poll error, and unreachable poll error', async () => {
      const makeDispatch = (jobId: string) =>
        new Response(JSON.stringify({ job_id: jobId }), { status: 202 })

      const emptyRes = await dispatchAgyTurn(
        'ping',
        undefined,
        async (input) =>
          String(input) === '/api/v1/harnesses/agy/conversations'
            ? makeDispatch('agy-empty')
            : new Response(JSON.stringify({ status: 'completed', result_text: '   ' }), { status: 200 }),
        0,
      )
      expect(emptyRes).toEqual({ dispatched: true, status: 'failed', jobId: 'agy-empty', error: 'empty_reply' })

      const expiredRes = await dispatchAgyTurn(
        'ping',
        undefined,
        async (input) =>
          String(input) === '/api/v1/harnesses/agy/conversations'
            ? makeDispatch('agy-expired')
            : new Response(JSON.stringify({ status: 'expired' }), { status: 200 }),
        0,
      )
      expect(expiredRes).toEqual({ dispatched: true, status: 'failed', jobId: 'agy-expired', error: 'job_expired' })

      const httpErrRes = await dispatchAgyTurn(
        'ping',
        undefined,
        async (input) =>
          String(input) === '/api/v1/harnesses/agy/conversations'
            ? makeDispatch('agy-http')
            : new Response('boom', { status: 503 }),
        0,
      )
      expect(httpErrRes).toEqual({ dispatched: true, status: 'failed', jobId: 'agy-http', error: 'poll_http_503' })

      const netErrRes = await dispatchAgyTurn(
        'ping',
        undefined,
        async (input) => {
          if (String(input) === '/api/v1/harnesses/agy/conversations') return makeDispatch('agy-net')
          throw new Error('ECONNRESET')
        },
        0,
      )
      expect(netErrRes).toEqual({ dispatched: true, status: 'failed', jobId: 'agy-net', error: 'poll_unreachable' })
    })

    it('rejects unauthenticated GET /api/v1/harnesses/jobs/:jobId with 401 sign_in_required', async () => {
      process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:8080'
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)

      const unauthRes = await proxyHarnessJobGet(
        'hj-openclaw01',
        '/api/v1/harnesses/jobs',
        new Request('http://127.0.0.1:3000/api/v1/harnesses/jobs/hj-openclaw01', { method: 'GET' }),
      )
      expect(unauthRes.status).toBe(401)
      expect(((await unauthRes.json()) as { reason?: string }).reason).toBe('sign_in_required')
      expect(fetchSpy).not.toHaveBeenCalled()
    })
  })
})
