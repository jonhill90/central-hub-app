---
id: SPEC-0025
kind: spec
title: The web app's opt-in, admin-only loop control, start, steer, approve and resume on /runs
status: done
date: 2026-12-03
created: 2026-12-03
updated: 2026-12-06
accepted-evidence: "PR #28, commit 57d39a5"
done-evidence: "PR #28, commit 57d39a5"
supersedes: []
superseded-by:
---

# Spec 0025: the web app's opt-in, admin-only loop control

## Context

[Spec 0022](0022-loop-runs-view.md) gave the web app a read-only view of loop-engine's runs at `/runs`. [Spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md) and [spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md) gave `loop-engine serve` an HTTP API to start, steer, answer and resume runs, and [spec 0024](0024-hub-mcp-loop-control-tools.md) let an agent do those four things through hub-mcp. This slice lets a person do them from the runs pages: four `POST` routes in the web app that call `serve`'s API, and small forms on `/runs` and `/runs/<runId>`. They are off unless a setting turns them on, and only an admin may use them. It deploys nothing: no host, chart, role or grant changes.

### What and why

A person watching a run at `/runs/<runId>` should be able to answer its question, steer it or resume it there, and start a dry run of a graph from `/runs`, without a shell on the controller's machine or an MCP client. The web app already signs people in and knows their groups, so it can hold the same rule as hub-mcp: off for the whole app unless set, and admin-only per caller. With the setting off the app is the read-only app it was: the routes answer `503` and make no call, and the pages show no control.

The owner's brief for this slice, on 2026-12-03, asked for these four routes and their forms in `services/web/`, talking to `serve` only over HTTP (never importing loop-engine, AGENTS.md rule 9), with no new npm package, failing closed: off by default with no outbound call, a cross-site request and a viewer refused before any call, no redirect followed, and no leak of the URL, the token or the token file's path.

## Approach

### 1. The routes

| Route | Calls | Body sent to loop-engine |
|---|---|---|
| `POST /api/v1/runs` `{"graph", "run_id"?, "inputs"?, "dry_run"?}` | `POST /runs` | `{"graph", "dry_run", "run_id"?, "inputs"?}`; `dry_run` defaults to `true` |
| `POST /api/v1/runs/<runId>/steer` `{"message"}` | `POST /runs/<runId>/steer` | `{"message"}` |
| `POST /api/v1/runs/<runId>/approve` `{"answer"}` | `POST /runs/<runId>/answer` | `{"answer"}` |
| `POST /api/v1/runs/<runId>/resume` `{}` or `{"dry_run"}` | `POST /runs/<runId>/resume` | `{"dry_run"}`, `true` unless given |

All four are in `openapi/hub-api.yaml`. One module, `src/lib/loop-control.ts`, does the work; each route file is one call to it. Each answer is one of:

- `2xx`, `{"ok": true, "status": <loop-engine's 2xx>, "result": <its JSON object>}`, with the token, the URL, its host and the token file's path replaced by `[redacted]` in every string and key, however deep (`LoopControlResult`).
- Any other status, `{"error": <sentence>, "reason": <code>, "status"?: <loop-engine's status>, "errors"?: [...]}` (`LoopControlError`). Codes, all fixed (`REASONS`), none built from an exception, a URL or a path:

| Status | `reason` | When |
|---|---|---|
| `503` | `loop_control_not_configured` | `LOOP_ENGINE_API_URL` unset or empty; no call |
| `403` | `forbidden_cross_origin` | not a same-origin request (rule 2); no call |
| `401` | `sign_in_required` | no valid `hub_session`; no call |
| `403` | `forbidden_admin_required` | the caller has no group in `LOOP_ENGINE_ADMIN_GROUPS`; no call |
| `400` | `bad_request` | a run id or body that is not allowed (rule 4); no call |
| `503` | `loop_control_misconfigured` | the setting is not allowed (rule 5); no call |
| `502` | `loop_api_unreachable`, `loop_api_redirect_refused`, `loop_api_bad_response` | no answer, a `3xx`, or an answer that is not a JSON object or is over 256 KiB |
| `504` | `loop_api_timeout` | no answer in 10 seconds |
| as loop-engine's | `bad_request` (400), `loop_api_forbidden` (403), `not_found` (404), `conflict` (409), `invalid_graph` (422, with `errors`, at most 20), `too_many_runs` (429), `loop_api_unavailable` (503) | loop-engine refused; `error` is its sentence, clipped to 300 characters and redacted |
| `502` | `loop_api_unauthorized` (its 401), `loop_api_error` (any other) | loop-engine refused the token, or failed |

### 2. The order of a request

1. **Off by default.** With `LOOP_ENGINE_API_URL` unset or empty, every route answers `503` `loop_control_not_configured` and makes no call, whatever the caller, origin or body, and reads no cookie or body. The sign-in proxy (spec 0007) lets exactly these four `POST`s through while the setting is unset, so this holds with `HUB_AUTH=oidc` too; once it is set, the proxy answers `401` for them without a session, as on every `/api/v1` path, before the route's own checks.
2. **Same origin.** The request carries `X-Central-Hub-Action: 1`, which the app's own forms send and a plain cross-site form cannot (a script on another site would need a CORS preflight the app never answers); an `Origin` header, when present, is compared whole, scheme included: with `HUB_AUTH=oidc` it is exactly one of `HUB_PUBLIC_URLS`, otherwise this request's own scheme and host (`X-Forwarded-Proto` and `X-Forwarded-Host` first); and `Sec-Fetch-Site`, when present, is `same-origin`. Else `403` `forbidden_cross_origin`. The session cookie is also `SameSite=Lax`.
3. **The caller.** The `hub_session` cookie must unseal with the session key (spec 0007), else `401` `sign_in_required`; with `HUB_AUTH` not `oidc` there is no session, so no one may act. The session's groups must hold one of `LOOP_ENGINE_ADMIN_GROUPS` (comma-separated, default `lab-admins`; a leading `/` is dropped on both sides, and an empty list admits nobody), else `403` `forbidden_admin_required`. A `lab-viewers` caller is refused before the body is read.
4. **The run id and body**, checked as hub-mcp's `loop_control.py` checks them: the body is `application/json`, at most 16 KiB, one JSON object with no other key; `graph` matches `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$` with no `..`; `runId` and `run_id` `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`; `inputs` at most 32 names matching `^[a-z][a-z0-9_]{0,63}$`, each a string of at most 4,000 characters with no NUL; `dry_run` a boolean, `true` when left out; `message` 1 to 2,000 characters, not only spaces, no NUL; `answer` exactly `YES` or `NO`. Else `400` `bad_request` naming the rule.
5. **The setting**, read on each request: `LOOP_ENGINE_API_URL` is `https://`, or `http://` to a loopback host (`127.0.0.1`, `localhost`, `[::1]`) or a cluster Service (a host ending `.svc` or `.svc.cluster.local`), with no user, password, query or fragment; a path is kept as a prefix. `LOOP_ENGINE_API_TOKEN_FILE` names a file holding the bearer token (visible ASCII, at most 4,096 bytes, surrounding whitespace dropped), sent as `Authorization: Bearer <token>`; it is required for any host but loopback. Else `503` `loop_control_misconfigured`.
6. **One request**: `fetch` with `redirect: "manual"` (a `3xx` is `loop_api_redirect_refused`, so the token never goes where a redirect points), `AbortSignal.timeout(10_000)`, `cache: "no-store"`, and at most 256 KiB read back. No log line holds the token or URL. Node's `fetch` uses no proxy from the environment unless `NODE_USE_ENV_PROXY` is set; leave it unset.

### 3. The pages

`/runs` and `/runs/<runId>` show controls only when loop control is on (the URL set and the setting allowed, token file included) and the signed-in person is an admin, decided on the server in `src/app/runs/control.ts`; everyone else, and every deployment without the setting, sees the read-only pages of spec 0022 with no control at all. With the setting unset the pages do not even read the session cookie.

- `/runs`: a "Start a run" form, a graph file name, an optional run id and a dry-run box checked by default. On `202` it opens the new run's page; else it shows the refusal inline.
- `/runs/<runId>`, by the run's status and events: **Approve (YES)** and **Reject (NO)** while it is `PAUSED_ASK` and its newest `ask` has no `answer`; **Resume (dry run)** once that ask is answered, or when it is `FAILED` (the only two states loop-engine resumes); a **Steer** note and send button while it is `RUNNING` or `PAUSED_ASK`. Nothing for `DELIVERED` or `ABORTED`. Each action shows its answer inline and reloads the page on success.

The forms are one client component, `src/components/RunControls.tsx`, with no library: `fetch` to the app's own routes with `X-Central-Hub-Action: 1`, and the theme's existing parts (`.facts-filter`, `.btn.primary` for Approve, the warn pair for a refusal).

## Components (STD-0006)

None added. `package.json` and `package-lock.json` are unchanged; `loop-control.ts` uses Node's `fetch`, `node:fs` (the token file) and the app's own sign-in modules. `tests/seam.test.ts` lists `loop-control.ts` beside `auth/config.ts` as a module that reads a mounted file.

## Out of scope

- Deploying anything: the setting on c1, a Service for `serve`, its token as a Secret, a network policy.
- Live runs from the forms: the start form's box and the resume button send `dry_run: true`; the command line's `serve` answers `dry_run: false` with `403` anyway (spec 0023).
- Cancelling a run, per-graph or per-person permissions, a list of graphs to pick from (`serve` has none), and an audit trail in the web app beyond loop-engine's own events.
- `HUB_API_MODE=http`: the routes always call loop-engine from this app; `HubApi` stays read-only.

## Acceptance criteria

### Automated

All in `services/web/`, run by CI's `app` job and by [its runbook](../runbooks/build-and-test-web.md); the unit tests in `tests/loop-control.test.ts` unless named otherwise:

- [ ] Unset, all four routes answer `503` `loop_control_not_configured` with no `fetch` and no request to the mock, whatever the session, origin or body, and `GET /api/v1/runs` is unchanged: `off by default > with LOOP_ENGINE_API_URL unset every route answers 503 loop_control_not_configured and makes no call`. Against the built app, `contract/loop-control.test.ts` checks the same `503`, valid against `LoopControlError`, and `405` for other methods on the action paths.
- [ ] With `HUB_AUTH=oidc`, the sign-in proxy lets exactly the four `POST`s through while the setting is unset and needs a session for them once it is set: `the sign-in proxy and the control POSTs (rule 1) > lets the four POSTs through to their 503 while loop control is off, and needs a session for them once it is on`; CI's step "Sign-in is enforced by the built app" checks `503` with the setting unset and `401` with it set (to a closed loopback port), without a session.
- [ ] A cross-site `Origin` (`https://evil.example`, a look-alike host, `null`), `Sec-Fetch-Site: cross-site` or `same-site`, or a missing or wrong `X-Central-Hub-Action` is `403` `forbidden_cross_origin` with no call: `refuses a cross-site request 403 forbidden_cross_origin with no call`; the same host over another scheme or port, or the request's own host while sign-in names the public URLs, is refused too: `with sign-in on, an Origin must be one of HUB_PUBLIC_URLS exactly, scheme included`; the rule in pieces: `a same-origin request: the action header, and an Origin and Sec-Fetch-Site that name this site when present`.
- [ ] No session, a junk cookie, a session sealed with another secret, a login cookie, or sign-in off is `401` `sign_in_required` with no call: `answers 401 sign_in_required without a valid session, with no call`.
- [ ] A `lab-viewers` session is `403` `forbidden_admin_required` on all four, even with a bad body, with no call: `answers a lab-viewers session 403 forbidden_admin_required, with no call, even for a bad payload`; `LOOP_ENGINE_ADMIN_GROUPS` decides, a leading `/` is dropped and an empty list admits nobody: `LOOP_ENGINE_ADMIN_GROUPS decides who is an admin; an empty list admits nobody`.
- [ ] Bad `graph` (`../evil.json`, `a/b.json`, absolute, `..`, not `.json`, too long, not a string), `run_id`, `dry_run`, extra keys, `inputs`, a non-JSON or non-object or over-16-KiB body, a wrong content type, `message` and `answer`, and bad run ids in the path are `400` `bad_request` with no call: `refuses a bad run id or body 400 bad_request with no call`; the limits are inclusive: `the limits are inclusive`.
- [ ] Against a live loopback mock of `serve`, a `lab-admins` session starts (`202`, `dry_run` true by default), steers, approves `YES` and `NO`, and resumes (`202`), each with `Authorization: Bearer <token>`, the exact path and body: `starts, steers, approves YES and NO and resumes, with the bearer token, exact paths and bodies`.
- [ ] loop-engine's `409`, `422` (with at most 20 `errors`), `429`, `404`, `503` and `403` come back with their status and fixed reason; `401`, `500` and others are `502`: `passes 409, 422, 429, 404 and 503 on with fixed reasons, and maps 401 and 500 to 502`.
- [ ] A backend echoing the token, URL, host or token path, in a refusal or in a `2xx` result (in a key, however deep), is redacted: `never shows the token, the URL or the token path, in a refusal or a success, however deep`.
- [ ] `301`, `302`, `303`, `307` and `308` are `502` `loop_api_redirect_refused` and the redirect's target gets no request: `refuses 301, 302, 307 and 308 without following them, so the token never reaches the redirect target`; a closed port, a hang (with a short timeout), non-JSON and an answer over 256 KiB map to their fixed reasons: `a closed port is loop_api_unreachable, a hang is loop_api_timeout, non-JSON or oversized is loop_api_bad_response`.
- [ ] `https`, loopback and cluster Service URLs are accepted with a path prefix kept: `accepts https, loopback http and cluster Service http, and keeps a path prefix`; any other URL is `503` `loop_control_misconfigured` with no call: `refuses any other URL as loop_control_misconfigured, with no call`; a host off loopback needs a readable, well-formed token file and loopback needs none (and sends no `Authorization`): `a host off loopback needs a readable, well-formed token file; loopback needs none`.
- [ ] The run page offers Approve and Reject, Resume and Steer by status and events: `what the run page offers (rule 7) > answers while a question waits, resumes once answered or failed, steers while not final`.
- [ ] In `tests/runs-control-page.test.ts`: with the setting unset an admin sees the read-only pages and no cookie is read (`stays read-only with LOOP_ENGINE_API_URL unset, even for an admin, without reading the cookie`); a viewer, no one or a junk cookie sees no control (`shows a viewer, or no one signed in, the read-only pages while loop control is on`); an admin sees the start form with dry run checked and each run's allowed actions (`shows an admin the start form, with dry run checked, and each run the actions its status allows`); a misconfigured setting shows no control (`shows no controls while the setting is misconfigured`).
- [ ] The OpenAPI file has the four `POST`s and only those besides the `GET`s: `contract/openapi.test.ts`; its new schemas reject wrong answers and bodies: `contract/mutation.test.ts` "the schema check rejects wrong loop control answers (spec 0025)"; every earlier unit and contract test passes, `contract/runs.test.ts` now checking `405` with `PUT` and with `POST` on `/api/v1/runs/{runId}`.

### Manual (what the owner checks)

- [ ] Run `loop-engine serve --graphs-dir graphs` on loopback and the web app with `HUB_AUTH=oidc` and `LOOP_ENGINE_API_URL` set; signed in as an admin, start a starter graph's dry run from `/runs`, and see a viewer get the read-only pages.

## Not tested

- `[not tested]` `LOOP_ENGINE_API_URL` over `https` with a real certificate, or to a cluster Service on c1; only loopback was served.
- `[not tested]` A real Keycloak session; the tests seal their own cookies, as spec 0007's do.
- `[not tested]` The forms in a real browser; their HTML is checked by rendering, and the routes by calling them.

## Exit path

Removing this slice: delete `src/lib/loop-control.ts`, `src/app/runs/control.ts`, `src/components/RunControls.tsx`, the three `src/app/api/v1/runs/[runId]/{steer,approve,resume}/` folders, the `POST` in `src/app/api/v1/runs/route.ts`, the controls in the two `/runs` pages, the `.run-control` styles, the four operations and their schemas in `openapi/hub-api.yaml`, `tests/loop-control.test.ts`, `tests/runs-control-page.test.ts`, `contract/loop-control.test.ts`, the spec 0025 block in `contract/mutation.test.ts`, the `loop-control.ts` entry in `tests/seam.test.ts` and the `isControlPost` pass-through in `src/proxy.ts`, the loop control lines and the port 3004 server in CI's sign-in step; set `contract/openapi.test.ts` back to `GET` only. Unsetting `LOOP_ENGINE_API_URL` turns it off without a change. Replacing it: any client of `serve`'s routes, such as hub-mcp's four tools (spec 0024) or `curl`.

## Points to (read when)

- [The web app reference](../reference/web-app.md): read to turn loop control on.
- [Spec 0024](0024-hub-mcp-loop-control-tools.md): read for the same rule in hub-mcp.
- [Spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md) and [spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md): read for the routes and their refusals.
- [Build and test the web app](../runbooks/build-and-test-web.md): read to run the checks CI runs.

## Decision log

- 2026-12-03: the routes answer `503` before anything else when off, so an unconfigured deployment says the same thing to everyone and never reads a cookie or body; the sign-in proxy lets the four `POST`s through only while the setting is unset, so once it is set they need a session in the proxy and again in the route.
- 2026-12-03: an `Origin` is compared with its scheme, and with sign-in on only to `HUB_PUBLIC_URLS`, so a same-host page over plain `http` is another site.
- 2026-12-03: the same-origin rule needs the app's own header always, not only when `Origin` is missing, so a cross-site form post is refused whatever the browser sends; the origin is checked before the session, so a cross-site request learns nothing about the caller.
- 2026-12-03: the caller is checked before the body, as in hub-mcp, so a viewer learns nothing from argument errors.
- 2026-12-03: loop-engine's `401` is the app's `502`, not `401`: the person is signed in; it is the app's token that was refused.
- 2026-12-03: the pages decide what to show from the run's status and events alone; the routes and loop-engine still check, and a stale page gets a `409` shown inline.
