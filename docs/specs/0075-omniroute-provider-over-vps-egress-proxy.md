---
id: SPEC-0075
kind: spec
title: OmniRoute as an openai_compatible model provider through the VPS egress proxy, for an allowlisted host only, and honest about it on /connect
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "Finding F5 of the Tier 2 cutover audit: loop-engine on c1 cannot call OmniRoute, the openai_compatible gateway on the VPS, because a provider's base_url may not be http to a tailnet host and provider calls never use the VPS egress proxy that spec 0059 gave Paperclip"
done-evidence: "This spec's pull request, feat/spec0075-omniroute-vps-egress-provider"
supersedes: []
superseded-by:
---

# Spec 0075: OmniRoute through the VPS egress proxy

## Context

OmniRoute runs on the VPS, on the tailnet, on port 20128. It speaks the OpenAI API, so the workbench saves it as an `openai_compatible` provider.

loop-engine's NetworkPolicy on c1 allows DNS, facts-db and public HTTPS on 443 only. Every RFC 6890 range is refused, the tailnet's CGNAT range included. Spec 0059 added the one sanctioned path to the VPS, the `vps-egress` proxy (`egress_proxy.py`). It is used only when the deployment sets both:

- `LOOP_ENGINE_VPS_EGRESS_PROXY`, the proxy, `http://` to loopback or a cluster Service;
- `LOOP_ENGINE_VPS_EGRESS_HOSTS`, an allowlist of host names (the VPS's tailnet name).

Only Paperclip's connector used that proxy. A model provider could not, in three places:

- **Save.** `check_base_url` refused `http` to any host that is not loopback or a cluster Service. The web app's `checkBaseUrl` did the same.
- **Call.** `workbench_chat.default_transport` sent every provider that is not local through `safe_request`. That resolves the tailnet name to a CGNAT address and refuses it (`ssrf_blocked`).
- **Probe.** `default_probe` did the same through `safe_fetch`.

So the cutover could not move loop-engine's model calls to OmniRoute (Finding F5).

## Approach

The provider path reuses spec 0059's proxy and its allowlist as they are. Nothing about the proxy's own rules changes: what it takes as a proxy, what it takes as a host, the ports, and that it re-checks the allowlist in `send`.

### loop-engine

- **`workbench.check_base_url`.** An `openai_compatible` base_url, `http` or `https`, whose target `egress_proxy.proxy_for` allows is accepted and kept as typed (`http://<vps-name>:20128/v1`). That means:
  - the proxy is set and well formed;
  - the host is a NAME on the allowlist, never an address;
  - the port is one of `LOOP_ENGINE_VPS_EGRESS_PORTS` (default 3100, 20128 and 18789).

  No other kind is ever proxied. Every other refusal is unchanged, and the two that are about reaching a host are now `EgressNotAllowed`, a subclass of `WorkbenchInvalid`, so every existing caller still sees a `WorkbenchInvalid`. The two are:
  - `http` to a host that is neither local nor allowlisted;
  - an address that is not public.
- **`workbench_chat.provider_call`** marks the call `proxied` when an `openai_compatible` provider's URL is on the allowlist.
- **`workbench_chat.default_transport`.** A proxied call reads the allowlist again and goes through `egress_proxy.send`, a POST in absolute form (or CONNECT for `https`), with:
  - the same 90 s timeout;
  - the same 4 MiB cap (`response_too_large`);
  - the key in the `Authorization` header only;
  - no redirect followed (`redirect_refused`).

  `send` checks the allowlist a third time. With no proxy, or a target off the list, the call is `FetchError("egress_not_allowed")` and nothing is dialled. A call not marked proxied goes to `safe_request` or the local path, as before.
- **`workbench.default_probe`** (Test on `/connect`). For a target on the allowlist it is one keyless `GET <base_url>/models` through `egress_proxy.send(..., truncate=True)`. A long model list is cut at 64 KiB, as `safe_fetch(allow_truncated=True)` cuts one, never refused. The probe of a connector on the allowlist, such as Paperclip's, now goes the same way.
- **`workbench.probe_provider`.** A saved base_url that `check_base_url` now refuses with `EgressNotAllowed` is recorded `not_connected` with reason `egress_not_allowed`, not answered 400. This happens when the proxy was unset after the provider was saved.
- **Chat and live runs.**
  - A chat turn on such a provider is `409 egress_not_allowed`. Its fixed detail names the two settings, never the host.
  - A live run's node crashes with the same code in its reason (`workbench_live.py`).
- **`reachability.provider_c1_egress(kind, base_url)`** is a model provider's c1 verdict, and `GET /workbench/providers` carries it on each provider as `c1_egress`.

### The web app (`/connect`)

- **`c1-egress.ts`:**
  - `proxiedTarget(url, env)` restates `proxy_for`: a listed host name, never an address, on one of `egressPorts(env)`, while the proxy is set. An allowlist that names an address, loopback or a cluster Service opens nothing.
  - `providerC1Egress(kind, baseUrl, env)` restates loop-engine's provider verdict.
- **`workbench-control.ts`:**
  - `checkBaseUrl(kind, v, env)` accepts an `openai_compatible` base_url, or one in a change that names no kind, when `proxiedTarget` allows it. loop-engine checks it again against the stored kind.
  - `checkProvider` passes the request's env through, so `/api/v1/workbench/providers` judges by the deployment's own settings.
  - `providerOut` passes loop-engine's `c1_egress` on, checked. A malformed one refuses the row.
- **`workbench-chat.ts`** maps `egress_not_allowed` to `409` and the `model_not_available` sentence. The code and loop-engine's detail are passed on.
- **The provider card** (`ConnectClient.tsx`) wears `C1EgressBadge`, as Paperclip's card does. An `openai_compatible` card shows **Reachable from c1** too (`showReachable`, on the accent fill), so a VPS provider wired through the proxy says so. Without the proxy it shows **Needs egress switch** (warn). The fallback for an older loop-engine is the app's own verdict, judged with no settings.

## The security boundary

A model provider reaches the tailnet only when all of these hold, each checked where the call is made:

1. its kind is `openai_compatible`;
2. `LOOP_ENGINE_VPS_EGRESS_PROXY` (or, unset, `HTTP_PROXY`) is `http://` to loopback or a `*.svc.cluster.local` Service, with a port and nothing else;
3. its base_url's host is a NAME exactly on `LOOP_ENGINE_VPS_EGRESS_HOSTS`, and the list itself names no address, loopback or cluster Service;
4. its port is on `LOOP_ENGINE_VPS_EGRESS_PORTS`;
5. `egress_proxy.send` finds the target on the allowlist again.

The allowlist is read at save, at each call and in `send`, so removing a host takes effect at the next call. `safe_request`, `safe_fetch` and `validate_public_ip` are not changed: every host off the allowlist meets exactly the rules it met before this spec.

### Refusal matrix

With the proxy set and the VPS name allowlisted:

| base_url (openai_compatible) | Save | Call | `c1_egress` |
|---|---|---|---|
| `http://<vps-name>:20128/v1` | accepted | through the proxy | reachable |
| `https://<vps-name>:20128/v1` | accepted | CONNECT through the proxy, TLS to the VPS name | reachable |
| `http://<vps-name>:22/v1`, or `:80` | refused (`EgressNotAllowed`) | not made | unreachable_from_c1 |
| `http://` a lab address (`10.x`) | refused | not made | unreachable_from_c1 |
| `http://<link-local-metadata>/...` (metadata) | refused | not made | unreachable_from_c1 |
| `http://` the VPS's own tailnet address (`100.x`) | refused: an address is never proxied | not made | unreachable_from_c1 |
| `http://<an unlisted tailnet name>:20128/v1` | refused | not made | needs_egress_switch |
| `https://<an unlisted tailnet name>/v1` | accepted (a name) | `safe_request`: its CGNAT address is `ssrf_blocked` | needs_egress_switch |
| the VPS name, with kind `openai`, `anthropic` or `ollama` | refused | not made | not proxied |

Without the proxy, or with an allowlist that does not name the host:

| Case | Answer |
|---|---|
| Saving `http://<vps-name>:20128/v1` | refused (`EgressNotAllowed`, 400 from `/api/v1/workbench/providers` with no call) |
| A provider saved earlier, at chat | `409 egress_not_allowed`, nothing dialled |
| A provider saved earlier, at Test | `not_connected`, reason `egress_not_allowed`, nothing dialled |
| `c1_egress` | needs_egress_switch |

## Rules

- No new dependency. Standard library only in loop-engine.
- No setting changes its default. With neither egress variable set, every provider behaves exactly as before.
- No sentence, refusal or `c1_egress` reason names a host, address or URL.
- Nothing in git names the VPS, a tailnet name or a private address. The tests join their private addresses and the tailnet suffix at run time, as spec 0059's do.
- The seam (spec 0001) is unchanged: the badge's verdict comes from `lib/`.

## Not in scope

- Allowing a keyless `openai_compatible` provider on the VPS. `secret_resolver.keyless` still means loopback or a cluster Service, so OmniRoute is saved with a `secret_ref` such as `env:OMNIROUTE_API_KEY` or `vault:providers/<slug>`.
- The platform side: granting loop-engine the `vps-egress` client and setting the two variables in central-hub's chart.
- Embeddings (`embeddings.py`) through the proxy.

## Acceptance criteria

1. **loop-engine**, `services/loop-engine/tests/test_spec0075_omniroute_egress.py`:
   - `check_base_url` admits the allowlisted VPS URL, `http` and `https`, for `openai_compatible` only and only while the proxy is set;
   - it refuses a lab address, the metadata address, a tailnet address literal, an unlisted tailnet name, the VPS name on another port, and any allowlist that names an address, loopback or a cluster Service;
   - a chat turn goes through a loopback stub proxy in absolute form with the key in its header, and answers the parsed reply, tokens and finish reason;
   - a proxied answer keeps no-redirect, the size cap and key redaction;
   - with the proxy unset after saving, or an allowlist without the host, a turn is `409 egress_not_allowed` and the stub proxy sees nothing;
   - the transport and `send` refuse a target off the allowlist even when a call is marked proxied;
   - an `https` unlisted tailnet name meets `safe_request`'s `ssrf_blocked`;
   - the probe asks `/models` through the proxy with no key, reads a long list, and reports `auth_required` and `redirect_refused`; without the proxy it records `egress_not_allowed` and dials nothing;
   - `provider_c1_egress`'s matrix, and `GET /workbench/providers` carrying `c1_egress`.

   The whole loop-engine suite passes.
2. **The web app**, `services/web/tests/spec0075.test.ts`:
   - `checkBaseUrl` and `checkProvider` accept the allowlisted provider with the proxy set and refuse it without;
   - they refuse every row of the refusal matrix;
   - `proxiedTarget` refuses an allowlist naming an address, and `egressPorts` reads the ports;
   - `providerC1Egress` gives reachable, needs_egress_switch and unreachable_from_c1, with Paperclip's verdict unchanged beside it;
   - the badge renders **Reachable from c1** and **Needs egress switch**, with its style and its place on the provider card;
   - `providerOut` passes `c1_egress` on and refuses a bad one;
   - `egress_not_allowed` maps to 409;
   - `POST /api/v1/workbench/providers` saves the provider with the proxy and is 400 with no call without it.

   `npm run lint` and `npm test` pass.
3. **The docs:** `python3 scripts/check_docs.py` and `python3 scripts/check-links.py` pass.

## Decision log

- 2026-12-07: Only `openai_compatible` is proxied. OmniRoute is that kind. `openai` and `anthropic` are pinned to their own public hosts (spec 0040), and `ollama` is keyless on loopback or a cluster Service. Widening any of them would let a key or an unauthenticated call reach the tailnet for no need.
- 2026-12-07: The proxy decision is made from the URL again at each call, not stored with the provider. Unsetting the proxy or dropping the host from the allowlist then closes the path at once, with no row to migrate.
- 2026-12-07: `EgressNotAllowed` subclasses `WorkbenchInvalid`. Every existing caller and refusal keeps its behaviour, and a chat turn can tell "c1 cannot reach this" (`409 egress_not_allowed`, as Paperclip's connector answers) from a malformed base_url (`502 provider_error`).
- 2026-12-07: The default probe sends any target on the allowlist through the proxy, not only a provider's. A Paperclip connector's endpoint already passes `check_endpoint_url` by the same allowlist, and its probe failing with `ssrf_blocked` while its actions succeed was not true.
- 2026-12-07: An `openai_compatible` provider card shows **Reachable from c1** as well as the bad news. That provider kind is the one whose reachability depends on the deployment's switches. A connector card still shows only the bad news.
