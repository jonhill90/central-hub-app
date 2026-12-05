// The workbench pages' one way to change anything (spec 0036): a JSON request to the app's own /api/v1/workbench/*,
// with the X-Central-Hub-Action header those routes require for a change. The route answers the app's fixed sentence
// or the field a check refused, and that sentence is what the pages show.

export type Sent<T> = { ok: true; result: T } | { ok: false; status: number; error: string; reason: string | null }

export async function send<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: object): Promise<Sent<T>> {
  try {
    const res = await fetch(path, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: { accept: 'application/json', ...(method === 'GET' ? {} : { 'x-central-hub-action': '1' }), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.ok && data.ok === true) return { ok: true, result: data.result as T }
    return { ok: false, status: res.status, error: typeof data.error === 'string' ? data.error : 'the action failed', reason: typeof data.reason === 'string' ? data.reason : null }
  } catch {
    return { ok: false, status: 0, error: 'the app could not be reached', reason: null }
  }
}

export const agentPath = (id: string) => `/api/v1/workbench/agents/${encodeURIComponent(id)}`
export const providerPath = (id: string) => `/api/v1/workbench/providers/${encodeURIComponent(id)}`
export const modelPath = (id: string) => `/api/v1/workbench/models/${encodeURIComponent(id)}`

/** A sentence starting with a capital, for a notice. */
export const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
