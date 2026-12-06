---
id: SPEC-0038
kind: spec
title: A safe secret-ref resolver, a policy-gated live POST /workbench/chat written to loop.usage_ledger, and the web app's /chat workspace
status: done
created: 2026-12-05
updated: 2026-12-06
accepted-evidence: "PR #44, commit 66d3cfd"
done-evidence: "PR #44, commit 66d3cfd"
supersedes: []
superseded-by:
---

# Spec 0038: the secret resolver, the gated chat and `/chat`

## Context

Spec 0035 keeps the workbench's agents, providers and models, each provider naming where its key is kept (`secret_ref`) and never the key, and spec 0036 edits them on `/agents` and `/connect`. Spec 0032's policy gate and usage ledger can limit and count a model call. Nothing yet makes one: no code reads a key from a `secret_ref`, no route sends an agent's words to its model, and no page lets a person talk to an agent.

### What and why

On 2026-12-05 the owner asked for slice C5d: the first live model call from the workbench, safe before it is useful, with no new dependency (Python's standard library and psycopg; React 19, TypeScript and `lucide-react`) and the three services kept apart (AGENTS.md rule 9):

- **loop-engine** reads a provider's key at the moment of a call from an allowlisted environment variable or a file under a mounted secrets directory, never stores or returns it, and says per provider whether it can find it;
- **loop-engine** answers `POST /workbench/chat`: the agent's own policy asked first, then the provider called through the pinned fetcher (or straight to a loopback or cluster gateway), then the call written to `loop.usage_ledger`, priced only when the model has prices;
- **the web app** proxies it as `/api/v1/workbench/chat` (admins only, from its own pages) and adds `/chat`, a workspace that shows which agents can talk now and why not, and every refusal exactly as loop-engine gave it.

## Approach

### 1. The secret resolver (`services/loop-engine/src/loop_engine/secret_resolver.py`)

`resolve_provider_secret(kind, base_url, secret_ref)` returns the key or None:

- **No `secret_ref`:** None for `ollama`, and for `openai_compatible` on loopback (`localhost`, `127.0.0.1`, `::1`) or a `*.svc.cluster.local` Service; any other kind or host is refused `secret_ref_missing` before a call.
- **`env:<VARIABLE>`:** only `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `OMNIROUTE_API_KEY`, or a name starting `LOOP_ENGINE_PROVIDER_` or `HUB_PROVIDER_`; anything else (`LOOP_ENGINE_API_TOKEN`, a DSN, `PGPASSWORD`) is `secret_ref_disallowed`, so a provider row cannot send another secret to a provider. Unset or blank is `secret_not_mounted`.
- **`openbao:<path>`:** a file under the directory `LOOP_ENGINE_PROVIDER_SECRETS_DIR` names (the platform's OpenBao agent or a Kubernetes Secret volume renders it there): `<path>`'s segments as directories, or the one file named by the path with each `/` as `__`, since a Secret's keys cannot hold `/`. The walk goes one segment at a time on directory file descriptors (`openat`), each opened with `O_NOFOLLOW`, so nothing can be swapped between a check and the open; a symbolic link on the way is followed only when its target is relative and only descends (not absolute, no `..` segment, at most 8 links), as a Secret volume's own `<key>` to `..data/<key>` and `..data` to its timestamped folder are, and any other link is `secret_ref_disallowed`. No directory is `secret_not_mounted`.
- **The key itself,** from a file or a variable: at most 4,096 bytes of UTF-8, one token with no space or control character once trimmed (else `secret_invalid`), so it can never fold a header.

Every refusal is `SecretResolutionError(code, detail)`; no detail names a path, a variable's value or the key. `describe_provider_secret_status` answers one of `ready`, `not_required`, `not_mounted`, `missing_ref` and `disallowed`, and `serve` adds it as `secret_status` to every provider it answers (`GET /workbench/providers`, and the provider a `POST` or `PUT` answers).

### 2. The chat turn (`services/loop-engine/src/loop_engine/workbench_chat.py`)

`run_workbench_chat` takes `{"agent_id", "messages", "model_id"?}` and, in order:

1. checks the request: 1 to 40 messages, each `user` or `assistant` with 1 to 32,000 characters (200,000 in all, no control character but tab and line breaks), the last the user's (`400 bad_request` naming the field, never its value; an unknown field is refused with a fixed sentence, as its name is the caller's text);
2. reads the agent (`404 agent_not_found`) and picks the model asked for, else its primary (`400 no_model_configured`);
3. builds its `PolicySpec` (principal `agent:<id>`, allowed models its primary and fallback only, its RPM, daily token and daily USD ceilings, no tool) and asks `PolicyGate.admit_model` **before anything else is read or called**: `rpm_exceeded`, `daily_tokens_exceeded` and `daily_cost_exceeded` are `429` with the gate's counts; `budget_probe_error` is `503` (fail-closed); `model_not_allowed`, `rpm_denied`, `tokens_denied` and `policy_invalid` are `403`;
4. reads the model and its provider (`422 model_not_available` or `provider_disabled` when missing or switched off; a model id is the table's key, so one model id names one provider), then the key (`503` with the resolver's code, the provider and its `secret_ref`);
5. builds the agent's system prompt (name, role, SOUL.md, rules, skills, tools and MCP, box, and that it cannot act from a chat), cut at 16 KiB with `truncated` saying so, and posts the kind's request: `openai` and `openai_compatible` to `<base_url>/chat/completions` (`Authorization: Bearer`), `anthropic` to `<base_url>/v1/messages` (`x-api-key`, `anthropic-version: 2023-06-01`, `max_tokens` 1024), `ollama` to `<base_url>/api/chat` (`stream: false`), with a 90 second timeout;
6. reads the reply's text, finish reason and token counts (null when not reported) or answers `502 provider_error` with the provider's sentence redacted (`providers.redact`, any word that looks like a key masked again, and any URL, address or file path replaced by `[url]`, `[address]` or `[path]`);
7. prices the call only when the model has both prices and the provider reported both counts, rounded up to the micro-dollar (else `cost_usd` null, never 0), writes it with `PolicyGate.record_usage` (`usage_recorded` false, and one more `usage_write_gaps`, when the write is lost), and answers `agent_id`, `agent_name`, `provider_id`, `provider_name`, `provider_kind`, `model_id`, `reply` (at most 32,000 characters, `reply_truncated` saying so, the key redacted if a provider echoed it), `finish_reason`, `tokens_in`, `tokens_out`, `cost_usd`, `latency_ms`, `usage_recorded` and `truncated`.

The transport is a parameter, so no test leaves loopback. The default sends a public provider through `safe_fetch.safe_request`, which this spec adds: `safe_fetch`'s resolution, public-address check, pinning, TLS name check, size limit and refused redirect, with a `POST` body and the caller's headers (never `Host`, `Content-Length`, `Connection` or a line break). A provider whose kind may be local (below) on loopback or a cluster Service is called straight, still with no redirect.

### 3. What spec 0035 and 0036 gain

- **A local OpenAI-compatible provider:** `check_base_url` (and the web app's `checkBaseUrl`) let an `openai_compatible` provider, like an `ollama` one, name loopback or a cluster Service over `http`, for a gateway beside the engine; any other kind still may not. The probe treats it as local too.
- **A model's price:** `loop.workbench_models` gains `input_cost_per_mtok` and `output_cost_per_mtok` (`NUMERIC(10,6)`, null when unpriced), added with `ADD COLUMN IF NOT EXISTS` (and to an older SQLite file by `ALTER TABLE`); `POST /workbench/models` takes them; every model answer carries them.
- **The provider slots on `/connect`:** an OpenAI-style base URL ends at its API version (`https://api.openai.com/v1`, `https://openrouter.ai/api/v1`), as the chat posts to `<base_url>/chat/completions`.
- **`/connect`** shows each provider's `secret_status` beside its `secret_ref`, and each model's price (or "Unpriced"), with two price fields on Add Model.

### 4. `serve` (`api.py`, `cli.py`)

`POST /workbench/chat` is a workbench route behind `serve`'s bearer token, with a 1 MiB body limit. `serve` builds one `WorkbenchChat`: one policy gate (one lock, one `usage_write_gaps` count) over the usage ledger on the same database as the workbench (`loop.usage_ledger` through `--pg-dsn-env`, or the `--db` file's `usage_ledger`), opened per read or write. A refusal is `{"error": <sentence>, "refusal": {"code", "detail", ...}}` with the status above. A lost ledger write is logged as a count only, and `serve`'s access log now shows each request as its method, its route (the server's own path names, every id or other segment as `*`, a path with no route as `/*`) and its HTTP version, never the query or anything else the caller typed.

### 5. The web app (`services/web/`)

- **`/api/v1/workbench/chat`** (`src/lib/workbench-chat.ts`, `src/app/api/v1/workbench/chat/route.ts`): off with no call while `LOOP_ENGINE_API_URL` is unset; from the app's own pages (`X-Central-Hub-Action: 1`, same origin); a session of a group in `LOOP_ENGINE_ADMIN_GROUPS`, since a turn spends money; the body checked as loop-engine checks it (`400`); one call with a 120 second timeout. A success is kept to the contract's fields; a refusal answers the app's status, reason and sentence for loop-engine's code (`policy_denied` 403, `budget_exceeded` 429, `budget_unavailable` 503, `model_not_available` 422, `secret_unavailable` 503, `provider_error` 502, `not_found` 404, `bad_request` 400), with the `code`, the `detail` (one line, any key-like word masked) and, each checked or left out, `provider_id`, `provider_name`, `secret_ref`, `model_id` and the gate's counts. `loop-control.ts`'s `call` passes a chat `refusal` through, redacted. `openapi/hub-api.yaml` names the path, `WorkbenchChatInput`, `WorkbenchChatResult`, `WorkbenchChatError`, `WorkbenchSecretStatus` and the prices.
- **`/chat`** (`src/app/chat/page.tsx`, `src/components/ChatWorkspaceClient.tsx`): read on the server as `/agents` is. On the left, the agents with a filter, each with its role, primary model and readiness: **Ready** (its model on, its provider on, its key `ready` or `not_required`), **Key needed** (`not_mounted`, `missing_ref`, `disallowed`) or **No model**, from what loop-engine said, never a guess; `?agent=<id>` picks one. On the right, the agent's header (name, role, **Edit in Studio**, **Clear**) and a strip with its model and readiness, skills, tools and MCP, box, and policy ceiling; an amber notice naming the provider and `secret_ref` with a link to `/connect` when its key is not there; the conversation with three one-click starters when empty, each reply with a receipt (`model · in / out tokens · ms · $cost` or `unpriced`, and `not recorded in the ledger` or `prompt cut at 16 KiB` when so); and a composer with the agent's primary and fallback models, `Enter` to send and `Shift+Enter` for a line. A refused turn goes back into the composer and its refusal is shown above it. Read-only for anyone but an admin with loop control on; **Not connected** with loop control off. Under 900px the agents become a picker above the conversation. The conversation lives in the page only.
- **Entry points:** **Chat** in the menu's Operate section after Loops (`MessageSquare`), in the `⌘K` search and the Command Center's Workspaces; **Open in Chat** on `/agents` for the selected agent.

## Components (STD-0006)

None added. `services/web/package.json`, `package-lock.json` and `services/loop-engine/requirements.txt` are byte for byte the same; `MessageSquare` is `lucide-react`'s.

## Out of scope

- Streaming a reply, tools or MCP calls from a chat, and keeping a conversation anywhere but the page.
- Dispatching an agent's box (its runtime, target and GUI are still stored only).
- Reading OpenBao itself: loop-engine reads only what the platform renders into the secrets directory.
- Reserving budget: admission does not reserve, as spec 0032 says, so two processes may both be admitted on the last request.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/`, each web test in `services/web/tests/` unless named otherwise.

1. The resolver, in `test_secret_resolver.py`: `test_a_keyless_provider_needs_no_secret_ref`, `test_any_other_provider_without_a_secret_ref_is_refused_before_a_call`, `test_an_allowed_env_variable_is_read_and_trimmed`, `test_an_env_variable_off_the_allowlist_is_never_read_so_no_row_can_exfiltrate_another_secret`, `test_a_key_of_more_than_one_line_is_refused_so_it_can_never_fold_a_header`, `test_an_env_key_is_held_to_the_same_4096_bytes_as_a_file`, `test_a_nested_or_flat_file_under_the_directory_is_read`, `test_a_kubernetes_secret_volume_with_its_own_data_links_is_read`, `test_a_link_that_leaves_the_directory_is_refused_and_the_target_never_read`, `test_a_link_loop_is_refused_not_followed_forever`, `test_a_file_that_is_empty_too_large_not_text_or_not_one_line_is_refused`, `test_the_status_is_only_ever_one_of_five_words`.
2. The chat turn, in `test_workbench_chat.py`: `test_each_kind_gets_its_own_request_and_its_reply_is_read` (all four kinds), `test_the_ledger_gets_one_row_for_the_agent_and_the_cost_is_priced_from_both_prices`, `test_a_model_without_both_prices_is_unpriced_never_zero`, `test_a_refusal_by_the_gate_calls_no_provider_and_reads_no_key`, `test_the_requests_a_minute_and_daily_token_ceilings_are_read_from_the_ledger`, `test_a_ledger_that_cannot_be_read_refuses_the_call_fail_closed`, `test_a_lost_usage_write_is_counted_and_answered_not_hidden`, `test_a_model_or_provider_that_is_missing_or_off_is_422`, `test_a_key_that_is_not_mounted_is_503_naming_the_provider_and_its_ref_never_a_key`, `test_a_provider_error_is_502_and_its_text_never_holds_the_key`, `test_a_transport_failure_or_malformed_reply_is_502_with_a_fixed_sentence`, `test_a_request_outside_the_rules_is_400_naming_the_field_not_the_value`, `test_a_field_name_is_never_echoed_since_it_could_carry_anything`, `test_a_provider_error_names_no_url_or_address`, `test_serve_logs_no_query_string`, `test_the_log_keeps_each_route_name_only_in_its_own_place`, `test_the_system_prompt_names_the_agent_and_says_it_cannot_act_and_a_long_one_is_cut_and_said_so`, `test_the_real_transport_reaches_a_keyless_loopback_gateway_and_follows_no_redirect`, `test_the_real_transport_sends_a_public_provider_through_the_pinned_fetcher_which_refuses_loopback`, `test_safe_request_posts_its_body_and_headers_to_the_pinned_address_only`.
3. On PostgreSQL 16 and through `serve`, in `test_workbench_chat.py`: `test_a_chat_turn_writes_loop_usage_ledger_on_postgres`, `test_serve_answers_a_chat_turn_and_its_usage_and_each_providers_secret_status`, `test_serve_answers_a_refusal_with_its_status_code_and_detail`, `test_serve_without_a_ledger_has_chat_off`, `test_serve_builds_its_chat_on_the_same_database`; the prices in `test_a_models_price_is_null_or_an_amount_a_million_tokens` and `test_a_sqlite_file_made_before_the_prices_gains_their_columns_and_keeps_its_models`; and spec 0035's `test_workbench.py` with an `openai_compatible` provider on loopback now taken.
4. Across the services, `scripts/e2e_loop_mcp_facts.py`'s check "workbench chat" in CI's `e2e` job: `serve` on PostgreSQL 16, a keyless loopback gateway answering a turn priced from its model and written to `loop.usage_ledger`, `503 secret_not_mounted` and `429 rpm_exceeded` with no provider call.
5. The route, in `workbench-chat.test.ts` "/api/v1/workbench/chat (spec 0038)": `is off with no call while loop control is off, and the sign-in proxy lets it through to say so`, `needs this site, a session and an admin, before any call`, `refuses a body outside the rules with 400 naming the field, never the value, before any call`, `an admin's turn reaches loop-engine once with the token, and its answer is kept to the contract`, `a chat refusal answers the app's status and sentence for loop-engine's code, with what to fix, each field checked`, `waits up to 120 seconds for a model, and times out as loop_api_timeout`; and "the workbench answers spec 0038 adds to": `a provider keeps its secret_status when sent, one of five words; a model its prices`, `an openai_compatible provider may be on loopback or a cluster Service, as an ollama may; no other kind`.
6. The workspace, in `workbench-chat.test.ts` "the /chat workspace (spec 0038)": `says whether each agent can chat, from its model, provider and key status: never a guess`, `offers the primary then the fallback model, sends a history within loop-engine's limits, and writes an honest receipt`, `shows the agents rail with readiness, the selected agent's header strip, starters and an enabled composer`, `an agent whose key is not mounted gets an amber notice naming the provider and secret_ref, and a link to /connect`, `a viewer reads the workspace but cannot send; with loop control off it says Not connected and sends nothing`, `/chat reads the workbench on the server for a signed-in admin and honours ?agent=`, `the entry points: Chat in the menu after Loops, a Workspaces card, Open in Chat in Studio, key status and prices on /connect`; `nav.test.ts` `groups the workspaces as Operate, Build, Connect and Account, in order, each page once`; `harness.test.ts` `its copy of the API operations is what the OpenAPI file says`.
7. The contract, in `services/web/contract/`: `openapi.test.ts` (the chat path, `post` only) and `workbench.test.ts` "/api/v1/workbench/chat (spec 0038)" (`503` while off, `405` for another method, and the request, result, refusal, `secret_status` and price schemas taking good input and refusing a key, a 0 for an unknown cost and an unknown field).
8. The theme and boundaries: `slate.test.ts` and `contrast.test.ts` (no hex colour outside `tokens.css`, `--accent` only where allowed, corners through `--radius`), and `seam.test.ts`.
9. The built app, in `.github/workflows/ci.yml`: the `app` job's lint, tests, build and contract tests; the `docs` job's checks, among them that hub-mcp's copy of `loop_schema.sql` is the same file; the `loop-engine` and `hub-mcp` jobs' tests on PostgreSQL 16.

### Manual (what the owner checks)

- [ ] At 1440 by 900, dark and light, against `loop-engine serve` on PostgreSQL 16 with a keyless stub gateway on loopback: `/chat` after a turn with `builder-core` shows the reply and its receipt; `/chat?agent=architect-opus` shows the amber key notice naming `openbao:c1/providers/anthropic`; `/connect` shows each provider's key status and the ledger row the turn wrote; `/agents` shows **Open in Chat**; `/` shows Chat in Operate and today's spend.
- [ ] At 390 by 844, `/chat` with the agent picker above the conversation and nothing wider than the screen.

## Not tested

- `[not tested]` A call to a real provider over the internet: every test stays on loopback (conftest refuses any other connection); the request each kind sends is checked against its documented shape instead.
- `[not tested]` Typing and pressing Enter in a browser in CI: the workspace is rendered on the server in the tests and the composer's handler is in the source; the screenshot run sends a real turn.

## Exit path

- **The chat:** drop `POST /workbench/chat` from `WORKBENCH_ROUTES` and `serve`'s `chat=`; `workbench_chat.py` and `secret_resolver.py` are then unused, and no table needs to change (the price columns stay null).
- **The resolver:** another secret source (reading OpenBao's API, say) is one function with the same codes; nothing else reads a key.
- **The web app:** removing `/chat`, its route and the menu link leaves spec 0036's pages; `secret_status` and the prices are optional fields of the provider and model answers.
- **The price columns:** `ALTER TABLE loop.workbench_models DROP COLUMN input_cost_per_mtok, DROP COLUMN output_cost_per_mtok` (and remove the two `ADD COLUMN` lines) undoes them.

## Points to (read when)

- [Spec 0035](0035-workbench-agents-providers-models-api.md): read for the workbench store, `secret_ref` and the probe this builds on.
- [Spec 0032](0032-ai-policy-budget-and-delegation-gate.md): read for the policy gate, the ledger and `usage_write_gaps`.
- [Spec 0033](0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md): read for the pinned fetcher `safe_request` extends.
- [Spec 0036](0036-a1-agents-studio-and-c1-connect-ui.md): read for `/agents` and `/connect`.
- [loop-engine's README](../../services/loop-engine/README.md): read for `serve`'s settings and routes.
- [The web app reference](../reference/web-app.md): read for what `/chat` shows and its route's rules.

## Decision log

- 2026-12-05: a symbolic link in the secrets directory is followed when its target is relative and only descends, rather than refused outright, because a Kubernetes Secret volume's every key is such a link (`<key>` to `..data/<key>`, `..data` to a timestamped folder); any other link is refused. The first build checked a link's resolved path and then opened it, which the review found a parent directory could be swapped between; the walk is now on directory descriptors with `O_NOFOLLOW` at each step, so there is no gap.
- 2026-12-05: a key from a variable is held to the same 4,096 bytes as one from a file (found in review).
- 2026-12-05: the second review found three leaks of the caller's or the provider's text: an unknown field's name echoed in a 400, a URL or address kept in a provider's error, and a query string in `serve`'s access log. The chat now refuses an unknown field with a fixed sentence, masks URLs and addresses in both services, and the log drops every query. The third review found a file path kept in a provider's error and a query with a quote still logged after it; paths are now masked too, and the log rebuilds the request line from its parts. The fourth found a path after a colon unmasked and a client's arbitrary path still logged; the mask now takes a path after a colon, and the log writes only the route's own names. The fifth found such a name kept in an id's place (`/workbench/providers/chat`); each name is now kept only in its own place (`test_the_log_keeps_each_route_name_only_in_its_own_place`).
- 2026-12-05: `openai_compatible` joins `ollama` as a kind that may name loopback or a cluster Service, so a gateway beside the engine (and the screenshot run's stub) can be called with no key; public kinds still may not.
- 2026-12-05: a model id is `loop.workbench_models`' key, so the brief's choice among several providers offering the same model id cannot arise; the turn reads the one row.
- 2026-12-05: the request totals at most 200,000 characters, and a reply at most 32,000, so a reply fits back into the next turn and the app's 256 KiB answer limit holds.
- 2026-12-05: `tokens_in` and `tokens_out` are null when a provider reports none (the ledger gets 0, its column being `NOT NULL`), and such a call is unpriced, rather than priced on a count nobody gave.
- 2026-12-05: a chat turn is admins only, as every workbench change is: it spends money and writes the ledger.
- 2026-12-05: the OpenAI slots' base URLs end at `/v1`, since the turn posts to `<base_url>/chat/completions` as the brief names, and `/connect`'s probe then asks `/v1/models`.
