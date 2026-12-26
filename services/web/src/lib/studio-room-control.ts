// /api/v1/studio/rooms/[roomId]/layout (SPEC-0091 / SPEC-0097):
// Thin BFF controller reusing lib/loop-control.ts (LOOP_ENGINE_API_TOKEN_FILE, redirect blocking,
// secret redaction, sameOrigin, sessionFrom, isAdmin) and ACTOR_HEADER from lib/workbench-control.ts.
import { SESSION_COOKIE } from './auth/guard'
import {
  Refused,
  call,
  callDeps,
  configured,
  cookieValue,
  isAdmin,
  sameOrigin,
  sessionFrom,
  type Answer,
  type Deps,
} from './loop-control'
import { ACTOR_HEADER, WB_REASONS, changeActor } from './workbench-control'
import { ALLOWED_STUDIO_OPS, ROOM_SLUG_RE } from './studio-presets'

const ROOM_REASONS: Record<string, string> = {
  ...WB_REASONS,
  loop_control_not_configured: 'room layouts run in local preview mode: LOOP_ENGINE_API_URL is not set',
  forbidden_admin_required: 'only an admin may modify a Studio room layout',
  bad_request: 'the room layout request is invalid',
  not_found: 'widget not found in room layout',
  loop_api_unavailable: 'loop-engine room layout store is unavailable',
}

function refusal(e: unknown): Answer {
  if (!(e instanceof Refused) || !(e.reason in ROOM_REASONS)) {
    return { status: 502, body: { available: false, error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  }
  return {
    status: e.status,
    body: { available: false, error: e.detail ?? ROOM_REASONS[e.reason], reason: e.reason },
  }
}

export async function roomLayoutRequest(
  req: Request,
  method: 'GET' | 'POST',
  roomId: string,
  deps: Deps = {},
): Promise<Answer> {
  const env = deps.env ?? process.env
  const write = method === 'POST'
  try {
    if (!ROOM_SLUG_RE.test(roomId)) {
      throw new Refused(400, 'bad_request', 'invalid room_id')
    }
    if (!configured(env)) {
      if (!write) {
        return {
          status: 200,
          body: {
            available: false,
            reason: 'loop_control_not_configured',
            room_id: roomId,
            revision: 0,
            widgets: [],
            history_depth: 0,
            updated_at: null,
          },
        }
      }
      throw new Refused(503, 'loop_control_not_configured')
    }
    if (write && !sameOrigin(req.headers, req.url, env)) {
      throw new Refused(403, 'forbidden_cross_origin')
    }
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) {
      throw new Refused(401, 'sign_in_required')
    }
    if (write && !isAdmin(session, env)) {
      throw new Refused(403, 'forbidden_admin_required')
    }

    let body: Record<string, unknown> | null = null
    if (write) {
      let parsed: unknown
      try {
        parsed = await req.json()
      } catch {
        throw new Refused(400, 'bad_request', 'invalid JSON body')
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Refused(400, 'bad_request', 'body must be a JSON object')
      }
      const obj = parsed as Record<string, unknown>
      if (typeof obj.op !== 'string' || !(ALLOWED_STUDIO_OPS as readonly string[]).includes(obj.op)) {
        throw new Refused(400, 'bad_request', `op must be one of: ${ALLOWED_STUDIO_OPS.join(', ')}`)
      }
      body = obj
    }

    const a = await call(
      `/api/v1/studio/rooms/${encodeURIComponent(roomId)}/layout`,
      body,
      callDeps(env, deps),
      method,
      write ? { [ACTOR_HEADER]: changeActor(session) } : {},
    )
    if (a.body.ok !== true) {
      const reason = typeof a.body.reason === 'string' && a.body.reason in ROOM_REASONS ? a.body.reason : 'loop_api_error'
      return {
        status: a.status,
        body: {
          available: a.status !== 503,
          error: typeof a.body.error === 'string' ? a.body.error : ROOM_REASONS[reason],
          reason,
        },
      }
    }
    const result = a.body.result as Record<string, unknown>
    return { status: a.status, body: { available: true, ...result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondRoomLayout(
  req: Request,
  method: 'GET' | 'POST',
  roomId: string,
): Promise<Response> {
  const a = await roomLayoutRequest(req, method, roomId)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}
