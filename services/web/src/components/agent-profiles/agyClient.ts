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
