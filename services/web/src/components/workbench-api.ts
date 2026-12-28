// The workbench pages' one way to change anything (spec 0036): a JSON request to the app's own /api/v1/workbench/*,
// with the X-Central-Hub-Action header those routes require for a change. The route answers the app's fixed sentence
// or the field a check refused, and that sentence is what the pages show.
import type { ChatMessage, WbChatError, WbChatQueued, WbChatResult } from '@/lib/workbench-catalog'

export type Sent<T> = { ok: true; result: T } | { ok: false; status: number; error: string; reason: string | null; code?: string | null }

export async function send<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: object, signal?: AbortSignal): Promise<Sent<T>> {
  try {
    const res = await fetch(path, {
      method, credentials: 'same-origin', cache: 'no-store', signal,
      headers: { accept: 'application/json', ...(method === 'GET' ? {} : { 'x-central-hub-action': '1' }), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.ok && data.ok === true) return { ok: true, result: data.result as T }
    return {
      ok: false, status: res.status, error: typeof data.error === 'string' ? data.error : 'the action failed',
      reason: typeof data.reason === 'string' ? data.reason : null, ...(typeof data.code === 'string' ? { code: data.code } : {}),
    }
  } catch {
    return { ok: false, status: 0, error: 'the app could not be reached', reason: null }
  }
}

export const agentPath = (id: string) => `/api/v1/workbench/agents/${encodeURIComponent(id)}`
export const providerPath = (id: string) => `/api/v1/workbench/providers/${encodeURIComponent(id)}`
export const modelPath = (id: string) => `/api/v1/workbench/models/${encodeURIComponent(id)}`
export const connectorPath = (id: string) => `/api/v1/workbench/connectors/${encodeURIComponent(id)}`
export const pluginPath = (id: string) => `/api/v1/workbench/plugins/${encodeURIComponent(id)}`
export const boxSpecPath = (agentId: string) => `/api/v1/workbench/agents/${encodeURIComponent(agentId)}/box-spec`

/** A sentence starting with a capital, for a notice. */
export const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)

export const CHAT_API = '/api/v1/workbench/chat'

/** One chat turn (spec 0038): the reply and its receipt, or the refusal with everything the route said about it. Spec
 *  0044: or, from a harness still running its job (202), the job to follow. */
export async function sendChat(body: { agent_id: string; messages: ChatMessage[]; model_id?: string; thread_id?: string }): Promise<{ ok: true; result: WbChatResult } | { ok: true; queued: WbChatQueued } | { ok: false; error: WbChatError }> {
  try {
    const res = await fetch(CHAT_API, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'x-central-hub-action': '1' },
      body: JSON.stringify(body),
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.status === 202 && data.ok === true) return { ok: true, queued: data.result as WbChatQueued }
    if (res.ok && data.ok === true) return { ok: true, result: data.result as WbChatResult }
    const pick = (k: string) => (typeof data[k] === 'string' ? data[k] as string : undefined)
    return {
      ok: false,
      error: {
        status: res.status, error: pick('error') ?? 'the turn failed', reason: pick('reason') ?? null, code: pick('code'), detail: pick('detail'),
        provider_id: pick('provider_id'), provider_name: pick('provider_name'), secret_ref: pick('secret_ref'), model_id: pick('model_id'),
        // Spec 0043: where the refusal was kept, as the prompt and a system receipt.
        thread_id: pick('thread_id'), user_message_id: pick('user_message_id'), assistant_message_id: pick('assistant_message_id'),
        thread_created: data.thread_created === true, history_recorded: data.history_recorded === true,
        policy: typeof data.policy === 'object' && data.policy !== null ? data.policy as WbChatError['policy'] : undefined,
      },
    }
  } catch {
    return { ok: false, error: { status: 0, error: 'the app could not be reached', reason: null } }
  }
}
