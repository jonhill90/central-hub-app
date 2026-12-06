---
id: SPEC-0018
kind: spec
title: hub-mcp OAuth discovery (RFC 9728) and a standard-library smoke client
status: done
date: 2026-12-02
created: 2026-12-02
updated: 2026-12-06
accepted-evidence: "PR #18, commit 5b5e830"
done-evidence: "PR #18, commit 5b5e830"
supersedes: []
superseded-by:
---

# Spec 0018: hub-mcp OAuth discovery and a smoke client

## Context

Over HTTP with sign-in on, `hub-mcp` tells a client where to sign in: it serves RFC 9728 protected resource metadata naming the Keycloak issuer, and every `WWW-Authenticate` challenge points at that metadata. A new module, `hub_mcp.smoke`, checks a running server from outside, read-only and with the standard library only. A runbook, [Connect a harness to hub-mcp](../runbooks/connect-harnesses-to-hub-mcp.md), uses both to connect each front end and prove it can see the hub.

### What and why

MCP clients that sign in by themselves (Claude Code, Codex CLI, VS Code, and others following the MCP authorization spec) start from a `401`: they read `resource_metadata` from its `WWW-Authenticate` header, fetch that document, find the authorization server in it, and run an OAuth code flow with PKCE against it. Until now `hub-mcp` answered `401` with only `Bearer realm="hub-mcp"`, so every client had to be given a token by hand. Separately, there was no one command to say whether a deployed `hub-mcp` is up, fail-closed and answering tools; each person checked with ad hoc `curl` calls.

## Approach

### Protected resource metadata

Only when OIDC is configured (`HUB_MCP_OIDC_ISSUER` and `HUB_MCP_OIDC_AUDIENCE`); with `--allow-insecure-local` and no OIDC the paths do not exist (`404`).

- `GET` (or `HEAD`) `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource<path>` (`<path>` is `--path`, `/mcp` by default; RFC 9728 section 3.1 puts a resource's metadata there when the resource has a path) answer without a token:
  ```json
  {
    "resource": "<origin><path>",
    "authorization_servers": ["<HUB_MCP_OIDC_ISSUER>"],
    "bearer_methods_supported": ["header"],
    "scopes_supported": ["openid", "profile", "email"]
  }
  ```
  with `Cache-Control: no-store`. Any other method is `405`. No other path under `/.well-known/` is opened; each still needs a token.
- The document holds the issuer only: never the JWKS URL (which may be a cluster Service name), the CA bundle path, the audience's allowed groups or any secret.
- `<origin>` is `HUB_MCP_PUBLIC_URL` when set. That setting must be a bare origin, `https://host[:port]` (or `http://` on a loopback host), with no path, query, fragment, user or surrounding whitespace (nothing is trimmed); anything else stops the server at start. Unset, the origin is built from the request: the scheme from `X-Forwarded-Proto` when present (only exactly `https` or `http`, no spaces, are accepted), else the connection's, and the `Host` header, which must be a plain DNS name, IPv4 address or bracketed IPv6 address (checked as one) with an optional port 1 to 65535. Plain `http` is accepted only for a loopback host. A request that fails any of this gets `400 {"error": "bad host"}` from the metadata paths, and a challenge without `resource_metadata`; header text never reaches a response unless it passed the pattern, so a `CR`/`LF`, quote, space, path, user or non-ASCII byte cannot be injected.
- Every challenge from `BearerAuthMiddleware` (the `401` for no token or a bad one, and the `403` for a missing group) is `Bearer realm="hub-mcp"`, then `error="..."` as before when there is one, then `resource_metadata="<origin>/.well-known/oauth-protected-resource<path>"` whenever the origin is known (always, with `HUB_MCP_PUBLIC_URL` set). When the request's `Host` or `X-Forwarded-Proto` is refused as above, the challenge leaves `resource_metadata` out rather than name a URL built from rejected text; the request is still refused. Bodies are unchanged: `{"error": "unauthorized"}` and `{"error": "forbidden"}`.
- `--path` may not be under `/.well-known/`.

### The smoke client

`python -m hub_mcp.smoke --url URL [--path P] [--token-env NAME] [--ca-bundle PATH] [--expect-oidc | --no-expect-oidc] [--allow-unauth] [--json] [--timeout S]`, in `src/hub_mcp/smoke.py`, standard library only (`urllib.request`, `json`, `ssl`), following no redirect and reading at most 1 MiB per answer.

- `--url` is `https://`, or `http://` only on a loopback host; a path in it is the MCP endpoint's (default `/mcp`). A token is read only from the environment variable `--token-env` names; there is no option that takes a token, so one never appears in a process list or shell history. `--allow-unauth` runs the session without a token and is refused off loopback. `--expect-oidc` is on by default for `https://`.
- Steps, each `PASS`, `FAIL` or `SKIP`:
  1. `healthz`: `GET /healthz` is `200` with `{"status": "ok", "mode": "read-only"}` (or `"read+loop-control"` since [spec 0024](0024-hub-mcp-loop-control-tools.md), which the smoke client accepts too).
  2. `oauth_metadata` (with `--expect-oidc`): `GET /.well-known/oauth-protected-resource` is `200`, `authorization_servers` is a non-empty list of `https://` URLs, `resource` is on the same host and port, `bearer_methods_supported` holds `header`.
  3. `mcp_refuses_unauth` (with `--expect-oidc`): `POST <path>` `initialize` without a token is `401` with a `Bearer` challenge naming `resource_metadata`.
  4. With a token or `--allow-unauth`: `initialize` (server name `hub-mcp`, then `notifications/initialized`), `tools_list` (at least `hub_orient`, `graph_stats`, `graph_query`, `notebook_search`, `notebook_read`, `c1_read`, `github_read`), `hub_orient` (`schema_version` is `hub-orient/v1`, and both the text the server sent and the compact JSON are at most 6,000 bytes, [spec 0017](0017-hub-mcp-orient-tool.md)) and `graph_stats` (either `available: true` with the counts `graph_stats` returns, `entities`, `evidence`, `facts`, `active_facts`, `superseded_facts` and `by_trust`, or `available: false` with a reason). After a failed `initialize` the later session steps fail without being sent.
- It prints a receipt, a table or with `--json` an object `{target, verdict, steps}`. A step's detail is the client's own words (an HTTP status, a JSON-RPC error code, an exception's class name), never a server's body or the token. Exit `0` when no step failed, `1` when one did, `2` on a usage error (argparse's code).

### Seam and read-only

- No new dependency: `smoke.py` imports the standard library only, not even `auth.py` (which loads PyJWT and anyio); it keeps its own copies of `LOOPBACK_HOSTS` and `METADATA_PATH`, which a test holds equal to `auth.py`'s. `requirements.txt` and `uv.lock` are unchanged.
- The smoke client sends only `GET` and the MCP reads above; every tool it calls is read-only, and it never calls spec 0024's loop control tools.

## Acceptance criteria

### Automated

All in `services/mcp/tests/test_oauth_metadata_and_smoke.py`, run by CI's `hub-mcp` job ([`ci.yml`](../../.github/workflows/ci.yml)) and by [its runbook](../runbooks/run-and-test-mcp.md):

- [ ] With OIDC, both metadata paths answer the document above with `no-store`: `test_metadata_with_oidc` (2 paths); naming no JWKS URL, cluster Service, CA path or group: `test_metadata_leaks_no_jwks_url_or_ca_path`; without OIDC both are `404`: `test_metadata_without_oidc_is_404`; only `GET`/`HEAD`: `test_metadata_only_answers_get`; no other `/.well-known/` path opens: `test_metadata_does_not_open_other_well_known_paths`.
- [ ] The `401` keeps its body and names the metadata: `test_401_names_the_metadata_and_keeps_the_body`; so do the bad-token `401` and the `403`: `test_bad_token_and_missing_group_challenges_name_the_metadata`; the existing challenge tests still pass: `tests/test_http_auth.py::test_missing_header_401`, `test_bad_token_401_without_echo`.
- [ ] Behind a TLS edge, `X-Forwarded-Proto: https` and `Host` give the public origin: `test_forwarded_https_host_is_the_public_origin`; plain `http` to a public host gives none: `test_plain_http_on_a_public_host_is_refused`; `HUB_MCP_PUBLIC_URL` wins over `Host`: `test_public_url_overrides_the_request_headers`.
- [ ] A `Host` or `X-Forwarded-Proto` with CR/LF, a quote, a space, a path, a user, a bad or zero port, a leading hyphen, brackets around something that is not an IPv6 address, non-ASCII bytes, an unknown or listed scheme, or plain http off loopback gives `400` and a challenge without `resource_metadata`: `test_bad_host_or_proto_gives_no_origin` (23 cases); good hosts, IPv6 loopback and upper case included, give the right origin: `test_good_host_gives_origin` (5 cases).
- [ ] `HUB_MCP_PUBLIC_URL` accepts only an origin: `test_public_url_refuses_anything_but_an_origin` (14 cases), `test_public_url_accepts_an_origin` (4 cases), and a bad one stops the server: `test_main_refuses_a_bad_public_url`; `--path` under `/.well-known/` is refused: `test_build_http_app_refuses_a_well_known_path`.
- [ ] Against a live loopback `hub-mcp` with OIDC and an RSA-signed test token, every smoke step passes and the token is not printed: `test_smoke_passes_against_oidc_server_with_a_token`, `test_smoke_table_receipt`, `test_smoke_module_runs_as_a_script`; without a token only the first three run: `test_smoke_without_a_token_checks_only_the_door`; a token signed by another key, expired, without a group or not a JWT fails with exit 1: `test_smoke_fails_on_a_bad_token` (4 cases).
- [ ] Against an unauthenticated loopback `hub-mcp`, `--allow-unauth` passes the session: `test_smoke_passes_against_unauth_loopback`; expecting OIDC there fails: `test_smoke_expecting_oidc_fails_on_an_open_server`; a dead server fails: `test_smoke_reports_a_dead_server`. With a SQLite graph in `HUB_MCP_GRAPH_DB`, `graph_stats` passes with `available: true` and reports its fact counts: `test_smoke_passes_graph_stats_against_a_configured_graph`.
- [ ] Usage errors exit 2: http off loopback, a user, query or other scheme in `--url`, `--allow-unauth` off loopback or with a token, an unset token variable, a `--token` option, a missing CA bundle, a relative `--path`, no `--url`: `test_smoke_usage_errors_exit_2` (11 cases); defaults: `test_smoke_expect_oidc_defaults_on_for_https_only`; SSE replies: `test_smoke_reads_sse_replies`; importing it loads no third-party package, and its copied constants equal `auth.py`'s: `test_smoke_uses_only_the_standard_library`.

### Manual (what the owner checks)

- [ ] `uv run python -m hub_mcp.smoke --url https://mcp.<zone>` from a tailnet machine passes its first three steps, and with `--token-env` all seven. (Its `tools_list` step expects nine tools since [spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md), thirteen since [spec 0024](0024-hub-mcp-loop-control-tools.md).)
- [ ] One harness from [the runbook](../runbooks/connect-harnesses-to-hub-mcp.md) signs in through discovery and passes its `FE-READ-PROOF` checklist.

## Not tested

- `[not tested]` A live c1 deployment: whether c1's Gateway sends `X-Forwarded-Proto: https` was not checked; if it does not, set `HUB_MCP_PUBLIC_URL` in the platform's chart.
- `[not tested]` A real client signing in through this metadata against the realm. Many clients first try dynamic client registration at the issuer, which a Keycloak realm refuses by default for anonymous callers; the runbook says how each client is given the `hub-mcp` client ID instead.
- `[not tested]` The `resource` value at the bare `/.well-known/oauth-protected-resource` path is the MCP endpoint, not the bare origin RFC 9728 section 3.3 would have there; a client that checks section 3.3 strictly reads the path-suffixed document, which the challenge names.

## Exit path

The metadata is one dataclass and two branches in `auth.py`'s middleware, and the smoke client one module. Removing them: delete `ProtectedResource`, `load_public_url`, the metadata branch and `_challenge`'s `resource_metadata` part in `auth.py`, the `public_url` argument in `server.py`, `smoke.py` and the test file. Clients then need a token by hand again, as before. Another MCP server replacing `hub-mcp` keeps the runbook usable if it serves RFC 9728 metadata too.

## Points to (read when)

- [hub-mcp's README](../../services/mcp/README.md): read for every setting, `HUB_MCP_PUBLIC_URL` included.
- [Connect a harness to hub-mcp](../runbooks/connect-harnesses-to-hub-mcp.md): read to connect a front end and prove it reads.
- RFC 9728, OAuth 2.0 Protected Resource Metadata: <https://www.rfc-editor.org/rfc/rfc9728>.

## Decision log

- 2026-12-02: the challenge names the path-suffixed metadata (`.../oauth-protected-resource/mcp`), whose `resource` matches the URL it was fetched from as RFC 9728 section 3.3 requires; the bare path is also served with the same document for clients that look only there.
- 2026-12-02: `X-Forwarded-Proto` is read directly, not only through uvicorn's trusted-proxy list, because on c1 TLS ends at the Gateway, whose address is not in that list; what it can change is limited to `https` or `http`, plain `http` only on loopback, and the answer is `no-store`. `HUB_MCP_PUBLIC_URL` removes the dependence on headers altogether.
- 2026-12-02: the smoke client has no option that takes a token, only `--token-env`, so a token never lands in argv.
- 2026-12-02: `scopes_supported` lists the OIDC scopes the realm's `hub-mcp` client asks for; access is decided by audience and group, not scope, as before.
