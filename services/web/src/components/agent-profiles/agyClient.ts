// Client helpers for W30-S1 (Antigravity adapter) and W30-S2 (Prompt Compiler).
// Every call degrades cleanly to `not_connected` when unavailable (e.g. on c1 without a local agy runtime).

export type AgyConnectionStatus = 'connected' | 'cli_available' | 'not_connected'

export interface AgyStatusResponse {
  harness: 'antigravity'
  status: AgyConnectionStatus
  measured: boolean
  cli: { installed: boolean; binary: string | null }
  conversations_api: { status: string; measured: boolean; count: number }
  usage: { status: string; measured: boolean; summary: string | null }
  reason?: string
}

export interface AgyConversation {
  id: string
  title: string
  status: string
  updated_at: string | null
}

export interface AgyConversationsResponse {
  status: AgyConnectionStatus | 'invalid_url'
  measured: boolean
  count: number
  conversations: AgyConversation[]
  reason?: string
}

export interface PromptCompileResponse {
  ok: boolean
  status: 'ok' | 'not_connected'
  clean_prompt: string | null
  grounded_pointers: { kind: string; id: string; label: string; reason: string }[]
  recommended_model: string | null
  recommended_effort: string | null
  downshift_warning: string | null
  compiler_backend: string
  reason?: string
}

export const AGY_STATUS_OFFLINE: AgyStatusResponse = {
  harness: 'antigravity',
  status: 'not_connected',
  measured: false,
  cli: { installed: false, binary: null },
  conversations_api: { status: 'not_connected', measured: false, count: 0 },
  usage: { status: 'not_connected', measured: false, summary: null },
}

export const AGY_CONVERSATIONS_OFFLINE: AgyConversationsResponse = {
  status: 'not_connected',
  measured: false,
  count: 0,
  conversations: [],
}

export function agyBadgeLabel(status: AgyConnectionStatus): string {
  if (status === 'connected') return 'connected'
  if (status === 'cli_available') return 'cli available'
  return 'not connected'
}

export async function fetchAgyStatus(fetcher: typeof fetch = fetch): Promise<AgyStatusResponse> {
  try {
    const res = await fetcher('/api/v1/harnesses/agy/status', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
    if (!res.ok) return { ...AGY_STATUS_OFFLINE, reason: `http_${res.status}` }
    const data = (await res.json()) as Partial<AgyStatusResponse>
    const status: AgyConnectionStatus =
      data.status === 'connected' || data.status === 'cli_available' ? data.status : 'not_connected'
    return {
      harness: 'antigravity',
      status,
      measured: Boolean(data.measured),
      cli: {
        installed: Boolean(data.cli?.installed),
        binary: typeof data.cli?.binary === 'string' ? data.cli.binary : null,
      },
      conversations_api: {
        status: typeof data.conversations_api?.status === 'string' ? data.conversations_api.status : 'not_connected',
        measured: Boolean(data.conversations_api?.measured),
        count: typeof data.conversations_api?.count === 'number' ? data.conversations_api.count : 0,
      },
      usage: {
        status: typeof data.usage?.status === 'string' ? data.usage.status : 'not_connected',
        measured: Boolean(data.usage?.measured),
        summary: typeof data.usage?.summary === 'string' ? data.usage.summary : null,
      },
      ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
    }
  } catch {
    return { ...AGY_STATUS_OFFLINE, reason: 'network_error' }
  }
}

export async function fetchAgyConversations(fetcher: typeof fetch = fetch): Promise<AgyConversationsResponse> {
  try {
    const res = await fetcher('/api/v1/harnesses/agy/conversations', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
    if (!res.ok) return { ...AGY_CONVERSATIONS_OFFLINE, reason: `http_${res.status}` }
    const data = (await res.json()) as Partial<AgyConversationsResponse>
    const conversations = Array.isArray(data.conversations)
      ? data.conversations
          .filter((item): item is AgyConversation => Boolean(item && typeof item.id === 'string'))
          .map((item) => ({
            id: item.id,
            title: typeof item.title === 'string' ? item.title : item.id,
            status: typeof item.status === 'string' ? item.status : 'unknown',
            updated_at: typeof item.updated_at === 'string' ? item.updated_at : null,
          }))
      : []
    const status: AgyConversationsResponse['status'] =
      data.status === 'connected' || data.status === 'cli_available' || data.status === 'invalid_url'
        ? data.status
        : 'not_connected'
    return {
      status,
      measured: Boolean(data.measured),
      count: typeof data.count === 'number' ? data.count : conversations.length,
      conversations,
      ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
    }
  } catch {
    return { ...AGY_CONVERSATIONS_OFFLINE, reason: 'network_error' }
  }
}

export async function compilePromptWithApi(
  text: string,
  fetcher: typeof fetch = fetch,
): Promise<PromptCompileResponse> {
  const trimmed = text.trim()
  if (!trimmed) {
    return {
      ok: false,
      status: 'not_connected',
      clean_prompt: null,
      grounded_pointers: [],
      recommended_model: null,
      recommended_effort: null,
      downshift_warning: null,
      compiler_backend: 'not_connected',
      reason: 'empty_text',
    }
  }
  try {
    const res = await fetcher('/api/v1/prompt/compile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ text: trimmed }),
    })
    if (!res.ok) {
      return {
        ok: false,
        status: 'not_connected',
        clean_prompt: null,
        grounded_pointers: [],
        recommended_model: null,
        recommended_effort: null,
        downshift_warning: null,
        compiler_backend: 'not_connected',
        reason: `http_${res.status}`,
      }
    }
    const data = (await res.json()) as Partial<PromptCompileResponse>
    if (typeof data.clean_prompt !== 'string' || !data.clean_prompt.trim()) {
      return {
        ok: false,
        status: 'not_connected',
        clean_prompt: null,
        grounded_pointers: [],
        recommended_model: null,
        recommended_effort: null,
        downshift_warning: null,
        compiler_backend: 'not_connected',
        reason: typeof data.reason === 'string' ? data.reason : 'invalid_response',
      }
    }
    return {
      ok: true,
      status: 'ok',
      clean_prompt: data.clean_prompt,
      grounded_pointers: Array.isArray(data.grounded_pointers) ? data.grounded_pointers : [],
      recommended_model: typeof data.recommended_model === 'string' ? data.recommended_model : null,
      recommended_effort: typeof data.recommended_effort === 'string' ? data.recommended_effort : null,
      downshift_warning: typeof data.downshift_warning === 'string' ? data.downshift_warning : null,
      compiler_backend: typeof data.compiler_backend === 'string' ? data.compiler_backend : 'deterministic_local',
    }
  } catch {
    return {
      ok: false,
      status: 'not_connected',
      clean_prompt: null,
      grounded_pointers: [],
      recommended_model: null,
      recommended_effort: null,
      downshift_warning: null,
      compiler_backend: 'not_connected',
      reason: 'network_error',
    }
  }
}

export interface AgyTurnResult {
  dispatched: boolean
  status?: 'completed' | 'failed' | 'cancelled' | 'running'
  jobId?: string
  reply?: string
  error?: string
}

const KNOWN_STREAM_EVENTS = new Set([
  'init',
  'tool_use',
  'tool_result',
  'thinking',
  'system',
  'ping',
  'heartbeat',
  'status',
  'meta',
  'metadata',
  'step_start',
  'step_finish',
  'message',
  'assistant',
  'content',
  'result',
  'text',
  'delta',
  'response',
  'error',
])

const IGNORED_STREAM_EVENTS = new Set([
  'init',
  'tool_use',
  'tool_result',
  'thinking',
  'system',
  'ping',
  'heartbeat',
  'status',
  'meta',
  'metadata',
  'step_start',
  'step_finish',
])

function extractTextFromContent(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      if (typeof item === 'string') {
        parts.push(item)
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>
        if (rec.type === 'thinking' || rec.type === 'tool_use' || rec.type === 'tool_result') continue
        if (typeof rec.text === 'string') parts.push(rec.text)
      }
    }
    return parts.join('')
  }
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>
    if (typeof rec.text === 'string') return rec.text
    if (rec.content !== undefined) return extractTextFromContent(rec.content)
  }
  return ''
}

export function parseAgentStreamReply(raw: string): { text: string; error?: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { text: '' }

  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length === 0) return { text: '' }

  // Only enter NDJSON stream parsing if the first non-empty line is a known stream event object.
  // Plain text replies that happen to include JSON (e.g. code blocks) are returned unchanged.
  const firstLine = lines[0]
  if (!firstLine.startsWith('{') || !firstLine.endsWith('}')) return { text: trimmed }
  try {
    const firstParsed = JSON.parse(firstLine) as unknown
    if (!firstParsed || typeof firstParsed !== 'object' || Array.isArray(firstParsed)) return { text: trimmed }
    const firstObj = firstParsed as Record<string, unknown>
    const firstEvent =
      typeof firstObj.event === 'string'
        ? firstObj.event.toLowerCase()
        : typeof firstObj.type === 'string'
          ? firstObj.type.toLowerCase()
          : ''
    if (!firstEvent || !KNOWN_STREAM_EVENTS.has(firstEvent)) return { text: trimmed }
  } catch {
    return { text: trimmed }
  }

  const textChunks: string[] = []
  let resultFallback = ''
  let streamError: string | undefined

  for (const line of lines) {
    if (!line.startsWith('{') || !line.endsWith('}')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const obj = parsed as Record<string, unknown>
    const eventName =
      typeof obj.event === 'string'
        ? obj.event.toLowerCase()
        : typeof obj.type === 'string'
          ? obj.type.toLowerCase()
          : ''

    if (!eventName || !KNOWN_STREAM_EVENTS.has(eventName)) continue
    if (IGNORED_STREAM_EVENTS.has(eventName)) continue

    if (eventName === 'error') {
      const errObj = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : null
      const errMsg =
        (typeof errObj?.message === 'string' ? errObj.message : '') ||
        (typeof obj.error === 'string' ? obj.error : '') ||
        extractTextFromContent(obj.message) ||
        extractTextFromContent(obj.text) ||
        'worker error'
      streamError = errMsg.trim() || 'worker error'
      continue
    }

    if (eventName === 'result') {
      if (obj.is_error === true) {
        const errMsg =
          (typeof obj.error === 'string' ? obj.error : '') ||
          extractTextFromContent(obj.result) ||
          extractTextFromContent(obj.message) ||
          'worker error'
        streamError = errMsg.trim() || 'worker error'
        continue
      }
      const candidate =
        extractTextFromContent(obj.result) ||
        extractTextFromContent(obj.text) ||
        extractTextFromContent(obj.reply) ||
        extractTextFromContent(obj.response) ||
        extractTextFromContent(obj.output) ||
        extractTextFromContent(obj.content)
      if (candidate.trim()) resultFallback = candidate.trim()
      continue
    }

    if (obj.message && typeof obj.message === 'object' && !Array.isArray(obj.message)) {
      const msg = obj.message as Record<string, unknown>
      if (typeof msg.role === 'string' && msg.role !== 'assistant' && msg.role !== 'model') continue
      const msgText = extractTextFromContent(msg.content ?? msg.text)
      if (msgText) textChunks.push(msgText)
      continue
    }

    if (typeof obj.role === 'string' && obj.role !== 'assistant' && obj.role !== 'model') continue

    const extracted =
      extractTextFromContent(obj.text) ||
      extractTextFromContent(obj.reply) ||
      extractTextFromContent(obj.delta) ||
      extractTextFromContent(obj.content) ||
      extractTextFromContent(obj.message) ||
      extractTextFromContent(obj.response) ||
      extractTextFromContent(obj.output)
    if (extracted) textChunks.push(extracted)
  }

  const text = resultFallback || textChunks.join('').trim()
  return streamError ? { text, error: streamError } : { text }
}

export function extractAgentReplyText(raw: string): string {
  return parseAgentStreamReply(raw).text
}

export async function dispatchAgyTurn(
  prompt: string,
  onQueued?: (jobId: string) => void,
  fetcher: typeof fetch = fetch,
  pollIntervalMs = 800,
): Promise<AgyTurnResult> {
  try {
    const dispatchRes = await fetcher('/api/v1/harnesses/agy/conversations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Central-Hub-Action': '1',
      },
      body: JSON.stringify({ prompt }),
    })
    if (!dispatchRes.ok) return { dispatched: false }
    const dispatched = (await dispatchRes.json()) as {
      job_id?: string
      job?: { job_id?: string }
      result_text?: string
    }
    if (typeof dispatched.result_text === 'string' && dispatched.result_text.trim()) {
      const parsed = parseAgentStreamReply(dispatched.result_text)
      if (parsed.error) return { dispatched: true, status: 'failed', error: parsed.error }
      if (!parsed.text) return { dispatched: true, status: 'failed', error: 'empty_reply' }
      return { dispatched: true, status: 'completed', reply: parsed.text }
    }
    const jobId = dispatched.job_id || dispatched.job?.job_id
    if (!jobId) return { dispatched: false }
    onQueued?.(jobId)
    const deadline = Date.now() + 60_000
    let pollError: string | undefined
    while (Date.now() < deadline) {
      if (pollIntervalMs > 0) {
        await new Promise((r) => setTimeout(r, pollIntervalMs))
      }
      try {
        const pollRes = await fetcher(`/api/v1/harnesses/agy/jobs/${encodeURIComponent(jobId)}`, {
          cache: 'no-store',
        })
        if (!pollRes.ok) {
          pollError = `poll_http_${pollRes.status}`
          break
        }
        const polled = (await pollRes.json()) as {
          status?: string
          result_text?: string
          error_text?: string
          job?: { status?: string; result_text?: string; error_text?: string }
        }
        const st = polled.status || polled.job?.status
        const reply = polled.result_text ?? polled.job?.result_text
        const err = polled.error_text ?? polled.job?.error_text
        if (st === 'completed') {
          const rawReply = typeof reply === 'string' ? reply.trim() : ''
          if (!rawReply) {
            return { dispatched: true, status: 'failed', jobId, error: 'empty_reply' }
          }
          const parsed = parseAgentStreamReply(rawReply)
          if (parsed.error) {
            return { dispatched: true, status: 'failed', jobId, error: parsed.error }
          }
          if (!parsed.text) {
            return { dispatched: true, status: 'failed', jobId, error: 'empty_reply' }
          }
          return { dispatched: true, status: 'completed', jobId, reply: parsed.text }
        }
        if (st === 'failed' || st === 'cancelled') {
          return { dispatched: true, status: st, jobId, error: err || 'worker error' }
        }
        if (st === 'expired') {
          return { dispatched: true, status: 'failed', jobId, error: err || 'job_expired' }
        }
      } catch {
        pollError = 'poll_unreachable'
        break
      }
    }
    if (pollError) {
      return { dispatched: true, status: 'failed', jobId, error: pollError }
    }
    return { dispatched: true, status: 'running', jobId }
  } catch {
    return { dispatched: false }
  }
}

export async function dispatchHarnessTurn(
  harness: string,
  prompt: string,
  context?: Record<string, unknown>,
  onQueued?: (jobId: string) => void,
  fetcher: typeof fetch = fetch,
  pollIntervalMs = 800,
): Promise<AgyTurnResult> {
  try {
    const dispatchRes = await fetcher('/api/v1/harnesses/dispatch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Central-Hub-Action': '1',
      },
      body: JSON.stringify({
        harness,
        prompt,
        ...(context ? { context } : {}),
      }),
    })
    const dispatched = (await dispatchRes.json().catch(() => null)) as {
      dispatched?: boolean
      job_id?: string
      job?: { job_id?: string }
      result_text?: string
      error?: string
    } | null
    if (!dispatchRes.ok || !dispatched?.dispatched) {
      return {
        dispatched: false,
        error: dispatched?.error || `HTTP ${dispatchRes.status}`,
      }
    }
    if (typeof dispatched.result_text === 'string' && dispatched.result_text.trim()) {
      const parsed = parseAgentStreamReply(dispatched.result_text)
      if (parsed.error) return { dispatched: true, status: 'failed', error: parsed.error }
      if (!parsed.text) return { dispatched: true, status: 'failed', error: 'empty_reply' }
      return { dispatched: true, status: 'completed', reply: parsed.text }
    }
    const jobId = dispatched.job_id || dispatched.job?.job_id
    if (!jobId) return { dispatched: false, error: 'missing_job_id' }
    onQueued?.(jobId)
    const deadline = Date.now() + 60_000
    let pollError: string | undefined
    while (Date.now() < deadline) {
      if (pollIntervalMs > 0) {
        await new Promise((r) => setTimeout(r, pollIntervalMs))
      }
      try {
        const pollRes = await fetcher(`/api/v1/harnesses/jobs/${encodeURIComponent(jobId)}`, {
          cache: 'no-store',
        })
        if (!pollRes.ok) {
          pollError = `poll_http_${pollRes.status}`
          break
        }
        const polled = (await pollRes.json()) as {
          status?: string
          result_text?: string
          error_text?: string
          job?: { status?: string; result_text?: string; error_text?: string }
        }
        const st = polled.status || polled.job?.status
        const reply = polled.result_text ?? polled.job?.result_text
        const err = polled.error_text ?? polled.job?.error_text
        if (st === 'completed') {
          const rawReply = typeof reply === 'string' ? reply.trim() : ''
          if (!rawReply) {
            return { dispatched: true, status: 'failed', jobId, error: 'empty_reply' }
          }
          const parsed = parseAgentStreamReply(rawReply)
          if (parsed.error) {
            return { dispatched: true, status: 'failed', jobId, error: parsed.error }
          }
          if (!parsed.text) {
            return { dispatched: true, status: 'failed', jobId, error: 'empty_reply' }
          }
          return { dispatched: true, status: 'completed', jobId, reply: parsed.text }
        }
        if (st === 'failed' || st === 'cancelled') {
          return { dispatched: true, status: st, jobId, error: err || 'worker error' }
        }
        if (st === 'expired') {
          return { dispatched: true, status: 'failed', jobId, error: err || 'job_expired' }
        }
      } catch {
        pollError = 'poll_unreachable'
        break
      }
    }
    if (pollError) {
      return { dispatched: true, status: 'failed', jobId, error: pollError }
    }
    return { dispatched: true, status: 'running', jobId }
  } catch {
    return { dispatched: false, error: 'unreachable' }
  }
}
