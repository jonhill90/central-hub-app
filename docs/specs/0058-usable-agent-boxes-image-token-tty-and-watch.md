---
id: SPEC-0058
kind: spec
title: Usable agent boxes, with a real digest-pinned image, a scoped short-lived box token, an interactive terminal over a WebSocket relay and a loopback watch sidecar
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's Wave 6A brief, 2026-12-06: the four agent-box backlog items (BOX-IMAGE, BOX-TOKEN, BOX-TTY, BOX-VNC), each built and tested in CI, every image pinned by digest, no new Python dependency, xterm.js behind a flag with its STD-0001 row, and no ADR in this repository"
done-evidence: "This spec's pull request, feat/wave6a-spec0058-usable-agent-boxes"
supersedes: []
superseded-by:
---

# Spec 0058: usable agent boxes (image, token, terminal and watch)

## Context

Spec 0046 launched an agent's box as a hardened Kubernetes Job, and spec 0050 gave it templates and a keep-alive. The round-3 audit found that a box still could not do any work:

- **No tools.** The box ran the stock `python:3.12-slim` image with `sleep 1800`: no git, no ripgrep, no jq, nothing an agent needs.
- **No way back.** Every loop-engine route but `/healthz` needs a bearer token, and boxes are secretless (D-0014 rule 3). So even with the ingress open, a box could not report in.
- **No terminal.** `exec` was one-shot: no stdin and no tty, an 18-program allowlist, and a polling feed. There was no WebSocket relay and no terminal component.
- **No watch.** VNC was a documented profile only ("sidecar not included"), reached by port-forward. The image had no ttyd or VNC.

This spec closes all four items in this repository. The platform repository's switches stay with the owner (see Not in scope).

## Approach

### 1. BOX-IMAGE: the agent-box image

`services/agent-box/` is a new service folder (rule 9), with its own CI job (`agent-box`) and [build-and-test runbook](../runbooks/build-and-test-agent-box.md).

- **`Dockerfile`:**
  - **Base:** `python:3.12.12-slim-bookworm`, pinned by `@sha256:593bd06…`. This is the digest c1 already runs loop-engine and hub-mcp on, so the nodes need no new base.
  - **Tools:** bookworm's `bash`, `ca-certificates`, `curl`, `git`, `jq`, `openssh-client`, `ripgrep` and `tini`.
  - **User:** `agent` (UID and GID 1000), with `USER 1000:1000` and `HOME=/workspace`.
  - **Read-only root:** nothing the box needs to write is outside `/workspace` and `/tmp`.
  - **Secrets:** none baked in. `HUB_BOX_TOKEN_FILE` and `HUB_WATCH_DIR` hold paths only.
- **`agent-box-entrypoint.sh`** is installed as `/usr/local/bin/agent-box-entrypoint` and run under tini:
  - **With no argument:** it keeps the box alive (`sleep … & wait`) and handles SIGTERM and SIGINT by stopping its child and exiting 0. When a box token is mounted, it also POSTs a heartbeat every `HUB_BOX_HEARTBEAT_SECONDS` (default 60; 0 turns it off). The token reaches curl only on its standard input (`curl --config -`), never in argv, the environment or a log.
  - **`--self-check [--expect-read-only]`:** prints each tool's path and version, the user, whether `/workspace` and `/tmp` can be written, the root mount's own `ro` flag (read from `/proc/mounts`, not by a write probe), whether a box token is present (never its contents) and the watch transcript's state. It exits 1 if a tool is missing, the user is root, a work folder is read-only, or, with `--expect-read-only`, the root can be written.
  - **`--shell`:** the terminal's login shell. When `$HUB_WATCH_DIR` can be written, it runs under `script -f`, so its transcript lands where the watch sidecar reads it.
- **loop-engine** (`box_runner.py`):
  - **Default image:** the agent-box image. It stays an explicit unpinned placeholder, `registry.invalid/central-hub/agent-box:unpinned`, until the deployment names a digest in `LOOP_ENGINE_BOX_IMAGE`.
  - **Command:** an agent-box image runs `["/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint"]`. An agent-box image is one whose repository's last name ends in `agent-box`. A stock image keeps the legacy `["sleep", "1800"]`, so a deployment that still names one (c1 today) is not broken.
  - **Answers:** `box-spec` answers `image_kind` (`agent-box` or `stock`), and a stock image's readiness says it has no tools.
  - **Templates:** a template's default command follows its image the same way.

### 2. BOX-TOKEN: a scoped, short-lived box token

`box_auth.py` is standard library only. It is off unless `LOOP_ENGINE_BOX_TOKENS=1`.

- **Format:** `chbx1.<claims>.<signature>`. The claims are canonical JSON in unpadded base64url; the signature is HMAC-SHA256 of `chbx1.<claims>`.
- **Claims:** exactly `v`, `box_id`, `agent_id`, `run_id` (or null), `scopes`, `iat`, `exp` and `jti` (16 random bytes).
- **Scopes:** a subset of `box:heartbeat`, `box:events`, `box:read` and `work:read`. Minting refuses anything else, an admin or a vault scope above all.
- **Lifetime:** `LOOP_ENGINE_BOX_TOKEN_TTL_SECONDS`, default 1800, from 60 to 14,400 (4 hours at most).
- **Key:**
  - `LOOP_ENGINE_BOX_TOKEN_SECRET`: at least 32 characters, and never serve's bearer token.
  - Without it, a key derived from the bearer token (HMAC-SHA256 of a fixed label under it). The box key is then never the API token, and it rotates with it.
  - With tokens on and neither key, `serve` refuses to start (exit 2).
- **Checking a token:**
  1. The signature, compared in constant time.
  2. The exact claim set and each claim's shape.
  3. `iat`, at most 60 s ahead of this server's clock.
  4. `exp`.
  5. The revocation list.

  Every refusal is a fixed code: `malformed`, `bad_signature`, `not_yet_valid`, `expired` or `revoked`.
- **At launch** (`box_live.py`), a live box with tokens on goes through these steps:
  1. Its token is minted.
  2. The NetworkPolicy is created first. Then Secret `<job>-token` is created: immutable, `Opaque`, one key `box-token`, labelled for the box. Only then is the Job created.
  3. The Job mounts the Secret as a **projected volume, mode 0400** (`defaultMode` and the item's `mode`), read-only at `/var/run/secrets/central-hub/box-token`. With the pod's `fsGroup` 1000, kubelet makes the file group-readable for UID 1000 and nobody else.
  4. `HUB_BOX_TOKEN_FILE` names the path, and `HUB_BOX_ID` the box.
  5. A refused Secret takes back the NetworkPolicy. A refused Job takes back both, and the token is revoked.
- **What a box's events show:** the token is never in a line, an answer, a row, a refusal or the manifest YAML. A lifecycle line names only its `jti`, scopes and expiry. Anything shaped like a box token is redacted from every stored line (`<redacted box token>`).
- **Revocation:**
  - **At stop:** stop revokes every token of the box and deletes its Secret.
  - **When the pod ends:** a refresh that sees the pod end revokes them too.
  - **After a restart:** the in-memory list is gone, but api.py also refuses a token whose box no longer exists, belongs to another agent, or is not `queued`, `creating` or `running`, so the box's database row makes the revocation durable.
- **Routes** (api.py). A `Bearer chbx1.…` header is checked as a box token, and only when tokens are on; without tokens it is an ordinary `401`. A box token reaches only:

  | Route | Scope | Answer |
  |---|---|---|
  | `POST /workbench/boxes/<its id>/heartbeat` `{}` | `box:heartbeat` | `{"box_id", "status", "received_at", "token_expires_at"}`; the first one a lifecycle line |
  | `POST /workbench/boxes/<its id>/events` `{"lines": [{"kind": "stdout"\|"stderr", "line"}]}` (1 to 50) | `box:events` | `{"box_id", "appended", "last_seq"}`, each line redacted and cut as a log line |
  | `GET /workbench/boxes/<its id>` | `box:read` | the box and its events |
  | `GET /runs/<its run id>` | `work:read` | the run |

  - **Refused with 403:**
    - every other route: `box_token_route`;
    - another box: `box_token_wrong_box`;
    - another run: `box_token_wrong_run`;
    - a missing scope: `box_token_scope`.
  - **Refused with 401:** an expired, revoked, forged or malformed token, or one whose box has ended, answers `box_token_<code>` with `WWW-Authenticate: … error="invalid_token"`.
  - **The admin token** never posts a box's heartbeat or events (`403 box_token_required`): those lines are the box's own.

### 3. BOX-TTY: an interactive terminal over a WebSocket relay

`ws.py` is RFC 6455 in the standard library: frames in all three length forms, masking, fragments joined, and ping, pong and close. The server's handshake answer and a client's handshake work over any byte stream. Frame parsing is atomic: a timeout mid-frame loses no byte. A server refuses an unmasked client frame (`1002`) and one past its maximum (`1009`).

`box_tty.py`. `LOOP_ENGINE_BOX_TTY` names the transport:

- **`off`:** the default. Every terminal route answers `503 tty_disabled`.
- **`k8s`:** needs live boxes. The box pod's `exec` subresource with `stdin=true&tty=true` and no stderr, over the API server's `v4.channel.k8s.io` WebSocket (`K8sClient.open_ws`). Channel 0 is stdin, 1 stdout, 3 the exit status and 4 resize (`{"Width", "Height"}`). The command is fixed: the agent-box entrypoint's `--shell` when the image has it, else `/bin/sh -i`.
- **`local`:** a developer's machine and CI only; `serve` refuses it on a host other than loopback. It runs a PTY (`os.openpty`) on this machine with `LOOP_ENGINE_BOX_TTY_SHELL` (default `/bin/sh`), in a fresh temporary folder. Its environment is only `PATH`, `HOME`, `TERM`, `LANG` and `PS1`, never this server's, which holds tokens.

A session:

- **Opening:** at most 2 a box and 8 in all (`409 too_many_sessions`). `k8s` needs the box `running`; `local` needs it not `stopped` or `failed`.
- **Output:** a pump thread copies the terminal's output into a 256 KiB ring, where each byte has an offset that only grows.
- **Ending:** a session closes when the terminal ends (its exit code kept), on `DELETE`, after 300 s idle, after a 1-hour lifetime, when its box stops, or when serve stops.
- **Audit:**
  - `opened` and `closed` lifecycle lines in `box_events`: who, the transport, the size, why it closed, the bytes each way and the exit code;
  - a `box` row of the change trail;
  - **the keys typed are never stored.** The closing line is written before anyone can see the session closed.

| Route (admin bearer token) | What it does |
|---|---|
| `POST /workbench/boxes/<id>/tty` `{"cols"?, "rows"?}` | `201 {"session"}` and `Location` (the session's `ws_path`) |
| `GET /workbench/boxes/<id>/tty/<sid>` with `Upgrade: websocket` | the relay. Client frames: binary is stdin; text is `{"type":"input","data"}` or `{"type":"resize","cols","rows"}`. Server frames: binary is output; at the end a text frame `{"type":"exit","exit_code","reason"}`, then close 1000. Frames are at most 64 KiB |
| `GET /workbench/boxes/<id>/tty/<sid>?after&wait_ms` | `{"session", "output_b64", "offset", "next_offset", "closed", "truncated"}`: the output after byte `after`, waiting up to 5 s |
| `POST /workbench/boxes/<id>/tty/<sid>` `{"input"?, "cols"?, "rows"?}` | input (at most 8,192 characters and bytes), a size (1 to 500 × 1 to 200), or both |
| `DELETE /workbench/boxes/<id>/tty/<sid>` | closes the session |

`GET /workbench/boxes/status` also answers:

- `tty_transport`;
- `box_tokens_enabled`;
- `watch_default_enabled`;
- `watch_available`.

**The web app.** Next's route handlers cannot upgrade to a WebSocket, so the app uses the plain-HTTP forms. They are:

- `POST /api/v1/workbench/boxes/{boxId}/tty`;
- `GET`, `POST` and `DELETE /api/v1/workbench/boxes/{boxId}/tty/{sessionId}`;
- `GET /api/v1/workbench/boxes/{boxId}/watch`.

They are admin only, from the app's own pages, under loop control's settings, and every answer is rebuilt field by field. They sit behind **`HUB_ENABLE_BOX_TTY`**: only `1` or `true` turns it on; it is read on the server for each request, not at build time, and is off by default. When it is off, the routes answer `404 box_tty_off` after the caller is checked, and call nothing.

On the Box tab of `/agents`:

- `BoxTerminal.tsx` is `@xterm/xterm` 6.0.0 with `@xterm/addon-fit` 0.11.0 (MIT; STD-0001 row). It is loaded by a dynamic `import()` in the browser only, opened by a button, with keystrokes batched for 20 ms and resizes sent as the panel changes size.
- `BoxWatchPanel.tsx` is the read-only view: it polls `?snapshot=1` every 3 s and shows the text with escape codes taken out.
- With the flag off, both panels say how to turn them on. The one-shot command bar stays either way.

### 4. BOX-VNC: a loopback watch sidecar and a read-only relay

- **The image (`Dockerfile.watch`):**
  - **Base:** the same pinned base.
  - **ttyd 1.7.7 (MIT):** Debian bookworm has no ttyd package, so a build stage runs `fetch-ttyd.py`. It downloads the upstream static release for the build's architecture and checks it against that release's SHA256SUMS, copied into the script; a changed file fails the build.
  - **User:** UID 1000.
  - **`agent-box-watch`:** runs `ttyd --interface 127.0.0.1 --port 7681`, read-only (ttyd 1.7 takes no input without `--writable`), with at most 4 clients. It follows `$HUB_WATCH_DIR/tty.log`, and refuses any bind address but `127.0.0.1` or `::1` before ttyd starts.
- **The template:** a launch's `"watch": true`, or every launch's with `LOOP_ENGINE_BOX_WATCH=1`, adds a `watch` container to the Job. It needs `LOOP_ENGINE_BOX_WATCH_IMAGE` pinned by digest (`409 watch_unavailable` otherwise; serve refuses an unpinned one). The container has:
  - the same hardened `securityContext`: `runAsNonRoot`, UID 1000, a read-only root, `allowPrivilegeEscalation: false` and every capability dropped;
  - small CPU and memory limits;
  - no port, Service or ingress;
  - `HUB_WATCH_BIND=127.0.0.1`;
  - the `watch` emptyDir, mounted **read-only** (the box mounts it read-write for the transcript).

  The checklist gains `watch_loopback_only`. A box with the sidecar has a command summary that starts with `[watch] `, so the relay knows it without a schema change.
- **The relay (`box_watch.py`):**
  - **`k8s`:** the pod's `portforward` subresource for port 7681, over a `v4.channel.k8s.io` WebSocket. Each channel's first frame carries a 2-byte port, and channel 1 is the error channel.
  - **`local`:** a TCP connection to `LOOP_ENGINE_BOX_WATCH_TARGET` (default `127.0.0.1:7681`). It must be a loopback address: any other is refused when serve starts and by every call (`watch_target_not_loopback`).
  - **The client:** over either stream, the relay is ttyd's WebSocket client (`/ws`, protocol `tty`, ttyd's opening JSON). It keeps only output messages (`0…`), dropping titles and preferences.
  - **`GET /workbench/boxes/<id>/watch[?snapshot=1]`** answers `{"box_id", "enabled", "status", "bind", "port", "detail", "snapshot_b64"}`. The status is `disabled`, `box_not_running`, `unreachable` or `ready`; a snapshot reads for up to 1.5 s and at most 64 KiB.
  - **With `Upgrade: websocket`,** the relay streams the sidecar's output as binary frames and **never forwards a byte the other way**: it answers only ping and close.

### Security boundaries

| Boundary | Holds because |
|---|---|
| A box holds one credential, and it is narrow | 4 routes by scope, its own box and run only, at most 4 hours, revoked at stop and when the box ends; never admin, vault, exec, stop, terminal or any list |
| The token never leaks | A projected 0400 file and an immutable Secret; never in env, argv, YAML, an answer or an event; anything shaped like one is redacted from every line; the heartbeat hands it to curl on stdin |
| Terminal and watch are admin only | Both need serve's bearer token. The web routes need an admin from the app's own pages, `HUB_ENABLE_BOX_TTY` and loop-engine's `LOOP_ENGINE_BOX_TTY`. A box token is refused on them |
| The terminal runs as the box | `k8s` is the pod's own container, UID 1000, read-only root, every capability dropped. `local` exists only on loopback, with no inherited environment |
| The watch is read-only and loopback-only | ttyd has no `--writable`; the relay drops every client byte; the bind is 127.0.0.1 (checked in the manifest, in the script and in CI's `/proc/net/tcp`); the relay dials loopback or the API server's portforward, nothing else |
| Bounded resources | Sessions 2 a box and 8 in all; frames 64 KiB; input 8 KiB a call; output ring 256 KiB; 300 s idle; 1 h lifetime; snapshot 1.5 s and 64 KiB |
| Nothing new in the database | No table or column is added. Revocation is in memory and the box's row; the watch flag is in the command summary; heartbeats are in memory, the first one a lifecycle line |

## Rules

1. Every container base image is pinned by `@sha256:`, and CI fails on a `FROM` that is not. ttyd is pinned by version and SHA-256.
2. The box image has no secret, key or token; CI exports its filesystem and looks.
3. A box token's scopes are a subset of the four box scopes, its lifetime at most 4 hours, and it is never written anywhere but the Secret's data.
4. `LOOP_ENGINE_BOX_TOKENS`, `LOOP_ENGINE_BOX_TTY`, `LOOP_ENGINE_BOX_WATCH` and `HUB_ENABLE_BOX_TTY` are all off by default, so c1 changes nothing until the owner turns each on.
5. The watch sidecar binds loopback only and has no port; nothing the watch viewer sends reaches it.
6. No new Python dependency: `ws.py`, `box_auth.py`, `box_tty.py` and `box_watch.py` are standard library only.

## Not in scope

These are owner gates in the platform repository (`jonhill90/central-hub`), named here so they are not lost:

- **Publishing the image.** CI builds both images and pushes neither. Once a registry holds them, `liveBoxes.image` (and `LOOP_ENGINE_BOX_WATCH_IMAGE`) name their digests.
- **RBAC.** Box tokens need `create` and `delete` on `secrets` in `hub-agents` for loop-engine's Role. The `k8s` watch relay needs `create` on `pods/portforward`. Until then, a live launch with tokens on is refused at the Secret, and taken back cleanly.
- **The ingress.** `clients += {namespace: hub-agents, name: hub-agent-box}` in loop-engine's NetworkPolicy, so a box's heartbeat reaches serve.
- **D-0014 rule 3.** A box held no credential. Its amendment, one narrow box token, is a decision record in the platform repository; none is written here.
- **noVNC and a desktop.** The watch is a terminal view; a graphical desktop sidecar is later work.
- **A WebSocket proxy in front of Next.** The browser uses the HTTP forms; loop-engine's WebSocket relay serves direct clients.

## Acceptance criteria

### Automated

In `services/loop-engine/tests/test_spec0058.py`:

1. **The frames:**
   - `test_frames_round_trip_masked_and_not_in_each_length_form_and_fragments_join`;
   - `test_a_server_refuses_an_unmasked_or_oversized_frame_and_a_client_a_masked_one`;
   - `test_a_timeout_in_the_middle_of_a_frame_loses_no_byte`.
2. **BOX-TOKEN:**
   - `test_a_token_carries_exactly_its_box_s_claims_and_is_refused_forged_expired_early_or_revoked`;
   - `test_a_token_never_takes_an_admin_or_vault_scope_and_lives_at_most_four_hours`;
   - `test_box_tokens_are_off_by_default_and_fail_closed_without_a_key`;
   - `test_the_token_is_a_read_only_0400_projected_file_and_the_watch_sidecar_binds_loopback_only`;
   - `test_a_box_s_manifests_name_its_own_token_secret_and_box_id`;
   - `test_a_live_launch_mints_the_token_into_a_secret_between_the_policy_and_the_job_and_never_shows_it`, against spec 0046's TLS mock of the Kubernetes API;
   - `test_a_refused_secret_or_job_takes_back_what_was_made_and_revokes_the_token`;
   - `test_a_box_token_reaches_its_own_heartbeat_events_box_and_run_only`: the four routes; thirteen forbidden routes with their codes; a missing scope; another agent; expired; revoked at stop and after a restart forgets the list; forged; malformed;
   - `test_without_box_tokens_a_box_shaped_bearer_is_just_unauthorized`.
3. **BOX-TTY:**
   - `test_the_terminal_relays_stdin_output_resize_and_a_clean_close_over_a_websocket`: a real PTY through serve's WebSocket. `echo hello-$((6*7))` answers `hello-42`; a resize to 100×30 makes `stty size` answer `30 100`; a ping; `exit 3` ends in an exit frame with code 3 and close 1000. The audit lines are there, and no keystroke is;
   - `test_the_terminal_also_reads_and_writes_over_plain_http_and_closes_on_delete`;
   - `test_the_terminal_is_off_by_default_bounded_and_closes_with_its_box`: 503 off; the session limits; close 1009 for a frame past 64 KiB; close 1002 for an unmasked frame; the admin token on the upgrade;
   - `test_an_idle_session_closes_itself`;
   - `test_the_k8s_terminal_is_the_pod_s_exec_stream_with_stdin_and_a_tty`: the mock cluster's exec with `tty=true`, input echoed, the opening and changed sizes on channel 4, exit 0;
   - `test_serve_refuses_a_local_terminal_off_loopback_and_box_tokens_without_a_key`;
   - `test_the_box_routes_log_only_their_own_names`.
4. **BOX-VNC:**
   - `test_the_watch_relay_shows_the_sidecar_s_output_and_never_forwards_a_byte_to_it`: a loopback ttyd stub, its handshake and opening JSON, the snapshot without the title, and nothing the viewer typed reaching the stub;
   - `test_the_watch_is_off_by_default_unavailable_without_its_image_and_unreachable_when_the_sidecar_is_down`;
   - `test_the_watch_relay_refuses_every_target_but_loopback`: `0.0.0.0`, a TEST-NET address, a name, `::`, link-local and empty;
   - `test_the_portforward_stream_strips_each_channel_s_port_prefix_and_ends_on_an_error`.
5. **No schema change:** `test_spec_0058_needs_no_schema_change`.
6. **Earlier specs, with the new default command and status fields:** `test_spec0042.py`, `test_spec0046.py` and `test_spec0050_boxes.py`. Their stock-image case still runs `sleep 1800`.

In `services/web/tests/spec0058.test.ts`:

- **The routes:**
  - `opens, polls, types, resizes and closes a session for an admin, with the actor, and drops ws_path`;
  - `reads the watch view with ?snapshot=1`;
  - `off by default: 404 box_tty_off after the caller is checked, and nothing is called`;
  - `is admins only and refuses a bad id, query or body before any call`;
  - `passes on loop-engine's known code with the app's sentence; a bad answer is 502`;
  - `the status read passes on loop-engine's three new fields when it names them`.
- **The helpers:**
  - `the flag is exactly "1" or "true"`;
  - `the batcher gathers keystrokes for 20 ms and sends them in order, one request at a time`.
- **The panels:**
  - `the terminal and watch panel render on the server without loading xterm.js, labelled for assistive technology`;
  - `xterm.js is only ever loaded by a dynamic import, in the browser`.

The contract (`contract/openapi.test.ts`) lists the three new paths.

In CI (`.github/workflows/ci.yml`):

- **The `agent-box` job:**
  - every `FROM` is pinned by digest;
  - the box's `--self-check --expect-read-only` names git, rg, jq, curl, python3, ssh and bash, as UID 1000 on a read-only root;
  - a writable root fails that check;
  - git, rg, jq, python3's TLS and curl do real work;
  - SIGTERM stops the box in under 10 s with exit 0;
  - the exported filesystem holds no key or token;
  - the sidecar listens on `0100007F:1E01` (127.0.0.1:7681) and on nothing else on 7681, as UID 1000 and read-only;
  - the sidecar answers 200 from a container sharing its network namespace and nothing from outside it;
  - `HUB_WATCH_BIND=0.0.0.0` is refused.
- **The `app` job:** the new web routes answer 503 with loop control off and 401 with no session.

### Manual

1. **On c1, after the owner's platform gates:**
   - **How:**
     1. Publish both images and set their digests.
     2. Grant `secrets` and `pods/portforward` in `hub-agents`, and admit `hub-agents` in loop-engine's ingress.
     3. Set `LOOP_ENGINE_BOX_TOKENS=1`, `LOOP_ENGINE_BOX_TTY=k8s`, `LOOP_ENGINE_BOX_WATCH_IMAGE` and `HUB_ENABLE_BOX_TTY=1`.
   - **Expect:**
     - a launched box's log shows `agent-box: ready … box token present`, and its events the first heartbeat;
     - the Box tab's terminal runs `git --version`;
     - the watch panel shows the same session, read-only.

## Verification

Run from the repository root and each service's folder, as CI does:

| Check | Command | Result on this change |
|---|---|---|
| Docs standards | `python3 -I scripts/check_docs.py` | 81 documents, 0 violations |
| Links | `scripts/check-links.py` | ok |
| The doc checker's own tests | `python3 -m unittest discover -s scripts -p 'test_*.py'` | 45 tests, OK |
| Every other `ci/docs` step | the job's inline checks, run in order | all pass: topology fixtures 19, 0 differences; the runs fixture's tables all in loop-engine; 36 brand marks; 1,453 words and 996 PDF terms; hygiene clean |
| hub-mcp's schema copy | `tail -n +3 services/mcp/tests/loop_schema.sql \| cmp - services/loop-engine/sql/loop_schema.sql` | identical (no schema change) |
| loop-engine | `LOOP_ENGINE_REQUIRE_PG=1 pytest` (a throwaway PostgreSQL 16.16 cluster) | 2,167 passed, none skipped; `test_spec0058.py` 29 |
| hub-mcp | `HUB_MCP_REQUIRE_PG=1 pytest` with `TEST_PG_DSN` (PostgreSQL 16.16, en_US.UTF-8, scram) | 806 passed |
| Web app | `npm audit --omit=dev`, `npm run lint`, `npm test`, `npm run build`, `npm run contract` against the built app | 0 vulnerabilities; clean; 700 passed (15 skipped: the PostgreSQL reader cases without `HUB_FACTS_TEST_DSN`); build clean; 63 contract tests passed |
| The app job's sign-in step | its 3002 and 3004 servers with the new terminal and watch lines | passed |
| agent-box | CI's `agent-box` job | runs on the pull request; the authoring machine had no Docker daemon, so locally only the scripts' syntax and `fetch-ttyd.py`'s download and sha256 check (amd64 and arm64) were run |
