// Rank #1 /chat vertical slice tests: live API contract (specs 0038/0043/0044),
// multi-thread state & workspace localStorage persistence, RichMessage Markdown rendering,
// and single-row desktop / wrapping mobile stage bar ergonomics.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { checkChat, messageOut } from '@/lib/workbench-chat'
import {
  appendLocalMessages,
  buildChatRequestBody,
  createLocalThread,
  deleteLocalThread,
  filterAndSortLocalThreads,
  formatChatErrorMessage,
  isServerThreadId,
  localThreadsStorageKey,
  makeWelcomeMessage,
  messageFromChatResult,
  messageFromHarnessJob,
  messageFromThreadRow,
  parseChatApiResponse,
  readLocalThreads,
  renameLocalThread,
  toApiHistory,
  toggleArchiveLocalThread,
  togglePinLocalThread,
  type TinkerChatMsg,
} from '@/lib/tinker-chat-state'
import { TinkerChat } from '@/components/TinkerChat'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

const TID = 'ct-0123456789abcdef'
const MID_U = 'cm-0123456789abcdef'
const MID_A = 'cm-fedcba9876543210'
const JID = 'hj-0123456789abcdef'

describe('TinkerChat live API request & response contract (specs 0038/0043/0044)', () => {
  it('builds a payload that passes workbench-chat.ts checkChat() and strips synthetic/refused turns and local thread ids', () => {
    const history: TinkerChatMsg[] = [
      makeWelcomeMessage('Builder'),
      { id: 'u1', who: 'user', sender: 'You', text: 'Check cluster pods', ts: '10:00', status: 'ok' },
      { id: 'a1', who: 'agent', sender: 'Builder', text: 'All pods healthy.', ts: '10:01', status: 'ok' },
      { id: 'u2', who: 'user', sender: 'You', text: 'Blocked turn', ts: '10:02', status: 'ok' },
      { id: 's2', who: 'system', sender: 'Refused', text: 'Policy denied', ts: '10:02', status: 'blocked', code: 'rpm_exceeded' },
    ]

    expect(toApiHistory(history)).toEqual([
      { role: 'user', content: 'Check cluster pods' },
      { role: 'assistant', content: 'All pods healthy.' },
    ])

    const serverBody = buildChatRequestBody({
      agentId: 'builder',
      history,
      nextText: 'Summarize the rollout',
      modelId: 'claude-max-acpx/default',
      threadId: TID,
    })
    expect(serverBody).toEqual({
      agent_id: 'builder',
      messages: [
        { role: 'user', content: 'Check cluster pods' },
        { role: 'assistant', content: 'All pods healthy.' },
        { role: 'user', content: 'Summarize the rollout' },
      ],
      model_id: 'claude-max-acpx/default',
      thread_id: TID,
    })
    // Must pass exact server-side validation without throwing
    expect(() => checkChat(serverBody as unknown as Record<string, unknown>)).not.toThrow()

    // Local synthetic thread IDs and invalid model IDs must NEVER be sent to loop-engine
    const localBody = buildChatRequestBody({
      agentId: 'builder',
      history,
      nextText: 'Next turn',
      modelId: 'bad model id with spaces',
      threadId: 'local-abc123',
    })
    expect(localBody.thread_id).toBeUndefined()
    expect(localBody.model_id).toBeUndefined()
    expect(() => checkChat(localBody as unknown as Record<string, unknown>)).not.toThrow()
    expect(isServerThreadId(TID)).toBe(true)
    expect(isServerThreadId('local-abc123')).toBe(false)
  })

  it('parses HTTP 200 reply, HTTP 202 async harness job, and refusal responses cleanly', () => {
    const okParsed = parseChatApiResponse(200, {
      ok: true,
      status: 200,
      result: {
        agent_id: 'builder',
        agent_name: 'Builder',
        provider_id: 'anthropic-main',
        provider_name: 'Anthropic',
        provider_kind: 'anthropic',
        model_id: 'claude-sonnet-4-6',
        reply: '## Status\n\nAll checks passed.',
        reply_truncated: false,
        finish_reason: 'end_turn',
        tokens_in: 120,
        tokens_out: 45,
        cost_usd: '0.0012',
        latency_ms: 820,
        usage_recorded: true,
        truncated: false,
        thread_id: TID,
        user_message_id: MID_U,
        assistant_message_id: MID_A,
        thread_created: true,
        history_recorded: true,
        context: { skills_injected: 2, facts_injected: 3, ontology_version: '2.0', skills: ['tdd', 'verify'] },
      },
    })
    expect(okParsed.kind).toBe('reply')
    if (okParsed.kind === 'reply') {
      const msg = messageFromChatResult(okParsed.result, 'Builder', '12:00')
      expect(msg.id).toBe(MID_A)
      expect(msg.text).toContain('## Status')
      expect(msg.receiptText).toContain('claude-sonnet-4-6')
      expect(msg.provenance).toContain('2 skills · 3 facts')
    }

    const queuedParsed = parseChatApiResponse(202, {
      ok: true,
      status: 202,
      result: {
        status: 'queued',
        job_id: JID,
        harness: 'claude-acpx',
        agent_id: 'builder',
        agent_name: 'Builder',
        model_id: 'claude-max-acpx/default',
        provider_id: 'claude-max-acpx',
        provider_name: 'Claude Max (acpx)',
        provider_kind: 'acpx_harness',
        thread_id: TID,
        user_message_id: MID_U,
        thread_created: false,
        history_recorded: true,
      },
    })
    expect(queuedParsed.kind).toBe('queued')
    if (queuedParsed.kind === 'queued') {
      expect(queuedParsed.queued.job_id).toBe(JID)
      expect(queuedParsed.queued.harness).toBe('claude-acpx')
    }

    const refusedParsed = parseChatApiResponse(429, {
      error: 'daily token ceiling reached',
      reason: 'budget_exceeded',
      code: 'daily_tokens_exceeded',
      detail: 'Agent reached daily limit.',
      provider_name: 'Anthropic',
      thread_id: TID,
      user_message_id: MID_U,
      assistant_message_id: MID_A,
      history_recorded: true,
    })
    expect(refusedParsed.kind).toBe('error')
    if (refusedParsed.kind === 'error') {
      expect(refusedParsed.error.history_recorded).toBe(true)
      expect(refusedParsed.error.thread_id).toBe(TID)
      expect(formatChatErrorMessage(refusedParsed.error)).toContain('Daily token ceiling reached')
      expect(formatChatErrorMessage(refusedParsed.error)).toContain('Agent reached daily limit.')
    }
  })

  it('maps persisted thread messages and completed harness jobs into UI messages', () => {
    const rowMsg = messageFromThreadRow(
      {
        message_id: MID_A,
        thread_id: TID,
        seq: 2,
        role: 'assistant',
        status: 'ok',
        content: '```bash\necho ok\n```',
        provider_id: 'claude-max-acpx',
        model_id: 'claude-max-acpx/default',
        usage_id: '42',
        tokens_in: 80,
        tokens_out: 20,
        cost_usd: null,
        created_at: '2026-12-10T15:30:00Z',
        metadata: { latency_ms: 410, harness: 'claude-acpx' },
      },
      'Builder',
    )
    expect(rowMsg.who).toBe('agent')
    expect(rowMsg.receiptText).toContain('claude-max-acpx/default')
    expect(rowMsg.provenance).toBe('via claude-acpx')
  })

  it('messageOut preserves metadata.harness for all 5 native harnesses and drops bogus', () => {
    const base = {
      message_id: 'cm-0123456789abcdef',
      thread_id: 'ct-0123456789abcdef',
      seq: 1,
      role: 'assistant',
      status: 'ok',
      content: 'ok',
      provider_id: 'p-1',
      model_id: 'p-1/default',
      usage_id: null,
      tokens_in: 1,
      tokens_out: 1,
      cost_usd: '0.000000',
      created_at: '2026-12-29T00:00:00Z',
    }
    for (const h of ['antigravity', 'hermes', 'openclaw', 'claude-code', 'codex']) {
      const out = messageOut({ ...base, metadata: { harness: h } })
      expect((out?.metadata as Record<string, unknown>)?.harness).toBe(h)
    }
    const bogus = messageOut({ ...base, metadata: { harness: 'bogus' } })
    expect((bogus?.metadata as Record<string, unknown>)?.harness).toBeUndefined()

    const jobMsg = messageFromHarnessJob(
      {
        job_id: JID,
        job_kind: 'chat',
        harness: 'codex-acpx',
        agent_id: 'reviewer',
        thread_id: null,
        run_id: null,
        step_id: null,
        status: 'completed',
        prompt_chars: 100,
        context: { skills_injected: 1, facts_injected: 0, ontology_version: '2.0', skills: ['audit'], model_hint: null },
        result_text: 'PASS: zero findings.',
        error_text: null,
        tokens_in: 50,
        tokens_out: 10,
        duration_ms: 1200,
        claimed_by: 'worker-1',
        progress_note: null,
        lease_expires_at: null,
        heartbeat_at: null,
        created_at: '2026-12-10T15:30:00Z',
        updated_at: '2026-12-10T15:31:00Z',
        completed_at: '2026-12-10T15:31:00Z',
      },
      'Reviewer',
      '15:31',
    )
    expect(jobMsg.who).toBe('agent')
    expect(jobMsg.text).toBe('PASS: zero findings.')
    expect(jobMsg.provenance).toContain('via codex-acpx')
  })
})

describe('Multi-thread localStorage state, search, pin, rename, archive & delete', () => {
  it('persists workspace-scoped threads with per-thread agent binding, auto-naming, search, pin, rename, archive, and delete', () => {
    expect(localThreadsStorageKey('studio-overview')).toBe('hub.chat.local.threads.v1:studio-overview')
    expect(localThreadsStorageKey('  My Space / 1 ')).toBe('hub.chat.local.threads.v1:my-space---1')

    const t1 = createLocalThread('builder', 'Builder', new Date('2026-12-10T10:00:00Z'), 'local-1')
    const t2 = createLocalThread('reviewer', 'Reviewer', new Date('2026-12-10T11:00:00Z'), 'local-2')
    let list = [t1, t2]

    // Auto-names thread from first user prompt while keeping per-thread agent binding
    list = appendLocalMessages(
      list,
      'local-1',
      [
        { id: 'u-1', who: 'user', sender: 'You', text: 'Audit ingress TLS config', ts: '10:01' },
        { id: 'a-1', who: 'agent', sender: 'Builder', text: 'Checked cert-manager issuer.', ts: '10:01' },
      ],
      'Builder',
      new Date('2026-12-10T10:01:00Z'),
    )
    expect(list.find((t) => t.id === 'local-1')?.title).toBe('Audit ingress TLS config')
    expect(list.find((t) => t.id === 'local-1')?.agentId).toBe('builder')
    expect(list.find((t) => t.id === 'local-2')?.agentId).toBe('reviewer')

    // Pin moves local-1 ahead of newer local-2
    list = togglePinLocalThread(list, 'local-1')
    const sorted = filterAndSortLocalThreads(list, { query: '', includeArchived: false })
    expect(sorted.map((t) => t.id)).toEqual(['local-1', 'local-2'])

    // Inline rename updates title
    list = renameLocalThread(list, 'local-2', 'PR security pass', new Date('2026-12-10T11:05:00Z'))
    expect(list.find((t) => t.id === 'local-2')?.title).toBe('PR security pass')

    // Search filters by title and message body
    expect(filterAndSortLocalThreads(list, { query: 'cert-manager', includeArchived: false }).map((t) => t.id)).toEqual(['local-1'])
    expect(filterAndSortLocalThreads(list, { query: 'security', includeArchived: false }).map((t) => t.id)).toEqual(['local-2'])

    // Archive hides thread unless includeArchived=true
    list = toggleArchiveLocalThread(list, 'local-2', new Date('2026-12-10T11:10:00Z'))
    expect(filterAndSortLocalThreads(list, { query: '', includeArchived: false }).map((t) => t.id)).toEqual(['local-1'])
    expect(filterAndSortLocalThreads(list, { query: '', includeArchived: true }).map((t) => t.id)).toEqual(['local-1', 'local-2'])

    // JSON round-trip via readLocalThreads preserves valid threads and drops corrupted items
    const serialized = JSON.stringify([...list, { broken: true }, 'bad'])
    const restored = readLocalThreads(serialized)
    expect(restored).toHaveLength(2)
    expect(restored[0].title).toBe('Audit ingress TLS config')
    expect(restored[1].archived).toBe(true)

    // Delete removes the target thread
    list = deleteLocalThread(list, 'local-2')
    expect(list.map((t) => t.id)).toEqual(['local-1'])
  })
})

describe('TinkerChat RichMessage rendering, thread rail, stage bar & hygiene', () => {
  it('renders assistant replies with RichMessage (headings, code blocks with copy, tables, lists) and real thread rail controls', () => {
    const md = [
      '## Verification Summary',
      '',
      '- First item',
      '- Second item',
      '',
      '| Check | Result |',
      '| --- | --- |',
      '| Typecheck | PASS |',
      '',
      '```ts',
      'const ok = true',
      '```',
    ].join('\n')

    const rendered = html(
      createElement(TinkerChat, {
        agents: [
          { id: 'builder', name: 'Builder', role: 'Code', model: 'claude-subscription', status: 'online' },
          { id: 'verifier', name: 'Verifier', role: 'Audit', model: 'codex-plus', status: 'idle' },
        ],
        initialAgent: 'builder',
        liveControl: false,
        initialMessages: [
          { id: 'u1', who: 'user', sender: 'You', text: 'Run checks', ts: '10:00' },
          { id: 'a1', who: 'agent', sender: 'Builder', text: md, ts: '10:01' },
        ],
      }),
    )

    // RichMessage HTML output (not raw Markdown)
    expect(rendered).toContain('class="chm"')
    expect(rendered).toContain('<h4 class="chm-h">Verification Summary</h4>')
    expect(rendered).toContain('<li><p>First item</p></li>')
    expect(rendered).toContain('class="chm-table"')
    expect(rendered).toContain('<table>')
    expect(rendered).toContain('class="chm-code"')
    expect(rendered).toContain('aria-label="Copy code"')
    expect(rendered).toContain('aria-label="Copy message"')

    // Real thread rail controls (not dead placeholder)
    expect(rendered).toContain('New Chat')
    expect(rendered).toContain('New Channel')
    expect(rendered).toContain('>Direct Messages</span>')
    expect(rendered).toContain('tkr-pane-chat focused')
    expect(rendered).toContain('aria-label="Search threads"')
    expect(rendered).toContain('data-thread-id="local-initial"')
    expect(rendered).toContain('aria-label="Pin Chat with Builder"')
    expect(rendered).toContain('aria-label="Rename Chat with Builder"')
    expect(rendered).toContain('aria-label="Archive Chat with Builder"')
    expect(rendered).toContain('aria-label="Delete Chat with Builder"')

    // Preserved Spec 0081 / 0043 / 0044 hooks
    expect(rendered).toContain('tkr-chat-shell')
    expect(rendered).toContain('data-mobile-pane="chat"')
    // Default is Focus: stage pane + splitter are code-present but not rendered until Live Stage is toggled on.
    expect(rendered).not.toContain('role="separator"')
    expect(rendered).not.toContain('tkr-stage-actions')
    const code = src('src/components/TinkerChat.tsx')
    expect(code).toContain('role="separator"')
    expect(code).toContain('tkr-stage-actions')
  })

  it('keeps live API contract strings, single-row desktop stage bar CSS, zero hex literals, and zero private leaks', () => {
    const LEAK = new RegExp(
      ['/' + 'Users/', 'agent-' + 'notebook', '~/\\.hermes', 'hill90\\.com', 'ts\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'),
    )
    const files = [
      'src/components/TinkerChat.tsx',
      'src/lib/tinker-chat-state.ts',
      'src/app/chat/page.tsx',
      'src/styles/tinker-v2.css',
    ]
    for (const f of files) {
      const content = src(f)
      expect(LEAK.test(content), f).toBe(false)
      expect(content, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    const chatSrc = src('src/components/TinkerChat.tsx')
    expect(chatSrc).toContain("'/api/v1/workbench/chat'")
    expect(chatSrc).toContain("'X-Central-Hub-Action': '1'")
    expect(chatSrc).toContain('harnessJobPath')
    expect(chatSrc).toContain('RichMessage')

    const css = src('src/styles/tinker-v2.css')
    expect(css).toContain('.tkr-stage-actions')
    expect(css).toContain('flex-wrap: nowrap;')
    expect(css).toContain('.tkr-thread-row')
    expect(css).toContain('.tkr-msg-copy')
  })
})
