"""loop-engine's read and control API over HTTP (spec 0021). Standard library only (`http.server`).

    GET  /healthz                 200 {"status": "ok", "live_enabled": bool}; never needs a token
    GET  /graphs                  the graphs in --graphs-dir, validated and summed up, no path (spec 0026), and
                                  whether this server starts live runs (`live_enabled`, spec 0040)
    GET  /graphs/<file>.json      one graph's entry, nodes, panels and edges, to draw it; no path (spec 0028)
    GET  /runs?limit=N&status=S   the newest runs (limit 1 to 50, default 20)
    GET  /runs/<run id>           one run: status, steps, events, frontier, pending ask, receipt and (spec 0040) its
                                  `diagnostics`: stall and fault localization (fault_localization.py)
    POST /runs/<run id>/steer     {"message": "..."}: a note for the run's next worker (enqueue_steer)
    POST /runs/<run id>/answer    {"answer": "YES" | "NO"}: the person's answer to a PAUSED_ASK run (answer_ask)
    POST /runs                    {"graph": "<file>.json", "run_id"?, "inputs"?, "dry_run"?, "changed_files"?,
                                  "force_reason"?}: start a run (spec 0023); changed_files, a dry run's paths, is
                                  checked in dispatch.py, as are the collision check and pressure gate (spec 0028)
    POST /runs/<run id>/resume    {} or {"dry_run": ...}: run an answered PAUSED_ASK or a FAILED run again (spec 0023)
    POST /runs/<run id>/reclaim   {} or {"evidence": {...}}: free an UNKNOWN run's slot on evidence (spec 0031)
    POST /runs/<run id>/heartbeat {"lease_owner", "ttl_seconds"?}: take or renew the run's lease for its controller
                                  (spec 0044): 200 with the lease, 409 lease_held while another owner's has not run
                                  out, 409 run_not_open for a DELIVERED, ABORTED or FAILED run
    GET  /pressure                the pressure gate's verdict now, or enabled false and ok null when it is off
    POST /runs/<run id>/fork      {"step": N, "run_id"?, "start"?}: a new run holding the run's settled steps 0 to N,
                                  resumed from N + 1; the run itself is never changed (spec 0056)
    GET  /runs/<run id>/effects?limit=N  the run's effect ledger, oldest first (limit 1 to 500, default 200), and its
                                  child runs (spec 0056)
    GET  /runs/<run id>/lessons   read-only trajectory distillation: structured procedural lessons, candidate SKILL.md,
                                  and fail-closed verification (skill_distill.py); never writes to skills_catalog.json

The workbench (spec 0035), on the store's own database (`workbench.py`), each answer the row as stored:

    GET    /workbench/agents                 every agent;  POST: a new one (201; 409 when its id is taken)
    GET    /workbench/agents/<id>            one agent;    PUT: change the fields named (version + 1); DELETE
    GET    /workbench/providers              every provider (a secret_ref and masked key_hint, never a key); POST
    PUT    /workbench/providers/<id>         change the fields named;  DELETE: it and its models
    POST   /workbench/providers/<id>/test    {}: probe its model list once, record status and latency_ms
    GET    /workbench/models                 every model;  POST: a new one of a provider that exists
    PATCH  /workbench/models/<id>            {"enabled": true | false};  DELETE
    GET    /workbench/usage                  today's (UTC) calls, tokens and reported cost from loop.usage_ledger
    GET    /workbench/changes?kind&id&limit  the append-only trail of agent, provider and model changes (spec 0040)
    POST   /workbench/chat                   {"agent_id", "messages", "model_id"?, "thread_id"?}: one live chat turn
                                             behind the policy gate, written to the usage ledger (spec 0038,
                                             workbench_chat.py) and kept in its thread (spec 0043)

Spec 0043 & 0083, on the same store: /chat's threads (chat_threads.py), each a direct 1:1 conversation (`mode='direct'`)
or a multi-agent topic room (`mode='room'`) scoped to `project_id`, its messages append-only with optional per-thread
`idempotency_key` deduplication:

    GET    /workbench/chat/threads?agent_id&include_archived&project_id&mode&limit
                                             {"threads", "count", "total", "limit", "filters"}, the last changed first
    POST   /workbench/chat/threads           {"agent_id", "title"?, "task_id"?, "run_id"?, "project_id"?, "mode"?,
                                              "parent_thread_id"?, "participants"?}: a new, empty thread (201)
    GET    /workbench/chat/threads/<id>      {"thread", "messages", "messages_total", "truncated"}, messages in order
    PATCH  /workbench/chat/threads/<id>      {"title"?, "archived"?, "task_id"?, "run_id"?, "project_id"?, "mode"?,
                                              "parent_thread_id"?, "participants"?}: rename, archive, move or link

Spec 0044, on the same store: the subscription meta-harness's pull queue (harness_dispatch.py). An off-cluster worker
(harness_worker.py) runs acpx_harness turns and steps:

    POST   /workbench/harness/workers/register  {"worker_id", "harnesses", "display_name"?, "host_label"?, "status"?}
    GET    /workbench/harness/workers         {"workers", "count", "online", "stale_after_seconds", "queue"}
    POST   /workbench/harness/poll            {"worker_id", "harnesses"?}: 200 {"job"} (claimed, with its prompt) or 204
    POST   /workbench/harness/jobs/<id>/heartbeat  {"worker_id", "status"?, "note"?}: the lease renewed
    POST   /workbench/harness/jobs/<id>/complete   {"worker_id", "status", "result_text"?, "error_text"?, "tokens_in"?,
                                                  "tokens_out"?, "duration_ms"?}
    GET    /workbench/harness/jobs/<id>       {"job"}: its status and result, never its prompt
    *      /workbench/harness/auth-sessions*  spec 0130's in-memory CLI sign-in broker (harness_auth_broker.py): the API
                                              token starts/reads/feeds a code; the worker token alone claims, reports the
                                              URL, takes the code once and completes. Never stored, never logged.

With `worker_token` (serve's --worker-token-env), that second bearer token reaches the four worker routes only (register,
poll, heartbeat, complete) and every other path answers it 403, so the worker's box never holds the admin token. A
refused heartbeat or completion is 409 with `reason` lease_lost or job_ended. POST /workbench/chat answers 202 for a
harness turn still running (workbench_chat.py), and POST /workbench/providers/<id>/test of an acpx_harness provider asks
the queue whether a worker that runs it is online.

Spec 0042, on the same store: the systems agents may reach, the skills and plugins installed for them, and an agent's box:

    GET    /workbench/connectors             every connector, each with `secret_status`;  POST: a new one (201)
    PATCH  /workbench/connectors/<id>        change the fields named (version + 1; a stale `version` is 409);  DELETE
    POST   /workbench/connectors/<id>/test   {}: ask its kind's keyless path once, record status and latency
    GET    /workbench/plugins                every installed skill and plugin;  POST: install one (201)
    PATCH  /workbench/plugins/<id>           change the fields named (`enabled`, the pin, ...);  DELETE: uninstall
    GET    /workbench/marketplace            the pinned skills catalog merged with what is installed (marketplace.py)
    GET    /workbench/agents/<id>/box-spec   the agent's Job and NetworkPolicy, YAML and checklist (box_runner.py)

The task board (spec 0039, `work_store.py`), on the same database: every write answers `{"task", "events"}`, the task as
stored and the events it appended, and every refusal is 400 (a field, never its value), 404 (no such task) or 409 (the
task changed since `expected_version`, or another agent holds it):

    GET    /workbench/tasks?status&assignee&priority&repo&label&limit   {"tasks", "count", "total", "limit",
                                             "counts_by_status"}, p0 first, then the last changed first
    POST   /workbench/tasks                  a new task and its `created` event (201)
    GET    /workbench/tasks/<id>             {"task", "events", "events_total"}: its newest 200 events, in order
    PATCH  /workbench/tasks/<id>             {"expected_version", ...the fields to change}: status_changed,
                                             run_linked or updated events
    POST   /workbench/tasks/<id>/claim       {"actor", "expected_version"?, "force"?, "force_reason"?}
    POST   /workbench/tasks/<id>/release     {"actor", "expected_version"?, "note"?, "force"?, "force_reason"?}
    POST   /workbench/tasks/<id>/handoff     {"actor", "to_agent", "note", "status"?, "expected_version"?}
    POST   /workbench/tasks/<id>/comment     {"actor", "body"} (201)

The knowledge graph (spec 0041), on the same database:

    GET    /workbench/ontology               the versioned ontology (ontology.py), the same JSON every time
    GET    /workbench/facts?subject&predicate&trust_grade&include_superseded&limit
                                             the runtime facts, newest first, each with superseded_at, superseded_by,
                                             active and source "runtime" (runtime_facts.py)
    POST   /workbench/facts                  one fact, checked against the ontology and appended (201); 400 with
                                             `errors` [{field, code, message}], 409 when the fact it supersedes already is
    GET    /workbench/facts/analyze?op=neighbors|path|blast_radius|contradictions&entity&target&depth&max_hops
                                             graph_analyze.py over the runtime facts
    POST   /workbench/rag/ingest             {"source_ref", "text", "title"?, "target_tokens"?, "overlap_tokens"?}: the
                                             text chunked (rag_chunker.py) and stored once by its sha256 (201, or 200
                                             when it was there already); text that looks like a credential is 400
    POST   /workbench/rag/search             {"query", "top_k"?, "run_id"?}: hybrid search (rag_store.py), each search
                                             written to the retrieval log

Spec 0045, the workbench's write-only secret vault (secret_vault.py) and the ontology's projection:

    GET    /workbench/secrets/status         {"backend", "writable", "refs"}: the vault's backend (disabled, file,
                                             k8s-secret or openbao), whether it takes a write now, and the vault:
                                             references stored; never a value
    POST   /workbench/secrets                {"namespace": "providers" | "connectors", "slug", "value"}: the value
                                             written to the vault (201 {"secret_ref", "stored": true, "hint"}, hint the
                                             last 4 characters of a value of 12 or more, else null); 400 for a bad
                                             namespace, slug or value, 503 with the vault off or unreachable
    DELETE /workbench/secrets/<namespace>/<slug>   {"secret_ref", "deleted": true}

Spec 0084, the vault's `credentials` namespace and its human-only reveal (the web app's Vault workspace; hub-mcp has no
tool that calls it):

    POST   /workbench/secrets/<namespace>/<slug>/reveal   no body; X-Central-Hub-Reveal: human (else 403
                                             human_reveal_required) and a non-blank X-Central-Hub-Actor (else 400) are
                                             both required: {"secret_ref", "found": true, "value", "hint",
                                             "revealed_at"}; 404 vault_not_found when nothing is stored there, 503 with
                                             the vault off or unreachable. Each reveal appends a `secret` row to the
                                             change trail (op executed, "secret revealed") and one log line, each with
                                             the actor and the reference only, never the value or its hint
    GET    /workbench/ontology               also carries `projection` (and db_projected, db_sha256, synced_at): whether
                                             the store's loop.ontology_* tables hold this ontology.json, by its sha256

Spec 0046, an agent's live box (box_live.py) and a connector's actions (connector_exec.py), on the same store:

    GET    /workbench/boxes/status           {"live_enabled", "target", "target_namespace", "active_count", "max_active"}
    GET    /workbench/boxes?agent_id&status&limit   {"boxes", "count", "limit", "live_enabled", "active_count",
                                             "filters"}, the newest first (the active live ones read from the cluster)
    POST   /workbench/boxes                  {"agent_id", "run_id"?, "dry_run"?, "template_id"?}: a box launched, from
                                             a box template when one is named (spec 0050; 404 for no such template)
                                             (201 with the detail
                                             below), 503 boxes_disabled while live boxes are off and dry_run is not true,
                                             409 no_box_configured, target_not_attached or too_many_boxes
    GET    /workbench/boxes/<id>?after_seq&limit   {"box", "events", "last_seq", "more", "live_enabled",
                                             "refresh_error"}: the events after after_seq, in order, to follow it
    POST   /workbench/boxes/<id>/exec        {"command": "..."} (an allowlisted program, no shell) or {"note": "..."}:
                                             {"box", "events", "exit_code", "duration_ms"}; 409 box_not_running
    POST   /workbench/boxes/<id>/stop        {}: the Job and NetworkPolicy deleted, the box stopped; 409 box_ended
    POST   /workbench/connectors/<id>/execute   {"action", "params"?}: one GitHub or Obsidian action with the
                                             connector's key: {"connector_id", "kind", "action", "status",
                                             "http_status", "latency_ms", "reason", "data", "truncated"}, its run on
                                             the change trail; 400, 403 read_only_connector or ssrf_blocked, 409
                                             connector_disabled, approval_required or a secret_* code

Spec 0047, scheduled loop triggers (scheduler.py) on the same store; the scheduler that starts them is off unless serve
is started with --enable-scheduler (or LOOP_ENGINE_ENABLE_SCHEDULER=1):

    GET    /workbench/schedules              {"scheduler_enabled", "tick_seconds", "dispatch_enabled", "schedules",
                                             "count"}: every trigger, by name
    POST   /workbench/schedules              {"name", "graph_id", "interval_seconds", "agent_id"?, "payload"?,
                                             "enabled"?}: a new trigger (201 {"schedule"}); 400 for a graph_id that names
                                             no valid graph in --graphs-dir; 503 without --graphs-dir
    PATCH  /workbench/schedules/<id>         the fields named: enable, pause, rename, a new interval or payload
    POST   /workbench/schedules/<id>/trigger {}: Run Now, scheduler on or off (202 {"schedule", "run_id", "status"});
                                             the dispatcher's refusal as POST /runs answers it, kept in last_error
    DELETE /workbench/schedules/<id>         {"deleted": true, "schedule_id"}

Spec 0049, skill sources (skill_sources.py) on the same store: the git marketplaces, plugin repositories and custom
skills an admin adds beside the pinned catalog. Registering one fetches nothing; none holds a key:

    GET    /workbench/skill-sources          {"skill_sources", "count"}: every source, by name
    POST   /workbench/skill-sources          {"name", "kind", "repo_url"?, "ref"?, "description"?, "skill_markdown"?,
                                             "enabled"?}: a new source (201 {"skill_source"}); a git_marketplace or
                                             plugin_repo names an https repo_url to a public host, a custom_skill its
                                             skill_markdown and no URL or ref
    PATCH  /workbench/skill-sources/<id>     the fields named (never kind): 200 {"skill_source"}
    DELETE /workbench/skill-sources/<id>     {"deleted": true, "source_id"}

Spec 0050, box templates (box_templates.py) on the same store: the reusable agent boxes an admin builds on /agents, each
a digest-pinned image, an argv command (never a shell string), CPU, memory, disk and deadline bounds and an egress
policy. `command`, `allowed_hosts` and `connector_ids` are arrays; none holds a key:

    GET    /workbench/box-templates          {"box_templates", "count"}: every template, by name
    POST   /workbench/box-templates          {"name", "base_image", "description"?, "command"?, "cpu_millicores"?,
                                             "memory_mb"?, "ephemeral_mb"?, "timeout_seconds"?, "egress_policy"?,
                                             "allowed_hosts"?, "connector_ids"?}: a new template (201 {"box_template"});
                                             409 when the name is taken
    POST   /workbench/box-templates/preview  the same fields and "agent_id"?: {"agent_id", "image", "image_pinned",
                                             "command", "egress_policy", "loop_namespace", "manifest_yaml", "checklist",
                                             "checks_passed", "checks_total"} for an unsaved template; nothing is kept
    PATCH  /workbench/box-templates/<id>     the fields named: 200 {"box_template"}
    DELETE /workbench/box-templates/<id>     {"deleted": true, "template_id"}

Spec 0080, /studio's dashboards (studio_dashboards.py) on the same store: the web app's dashboard workspaces (pages of
widget cards), so one built at one desk opens at another. A payload is JSON of at most 256 KiB that holds no key:

    GET    /workbench/studio/dashboards        {"dashboards", "count"}: each one's id, name, updated_by, created_at,
                                               updated_at and payload_chars (never its payload), the last saved first
    GET    /workbench/studio/dashboards/<id>   {"dashboard"}: one with its payload
    PUT    /workbench/studio/dashboards/<id>   {"name", "payload"}: created (201) or replaced whole (200) {"dashboard"},
                                               updated_by the X-Central-Hub-Actor; 400 for a payload over 256 KiB or one
                                               holding anything shaped like a key
    DELETE /workbench/studio/dashboards/<id>   {"deleted": true, "id"}

Spec 0058, usable agent boxes: a box's own short-lived token (box_auth.py), its interactive terminal (box_tty.py) and the
read-only watch of its loopback sidecar (box_watch.py), on the same store:

    GET    /workbench/boxes/status           also "box_tokens_enabled", "watch_default_enabled", "watch_available" and
                                             "tty_transport" (off, k8s or local)
    POST   /workbench/boxes                  also "watch"?: true for the loopback watch sidecar (409 watch_unavailable
                                             without LOOP_ENGINE_BOX_WATCH_IMAGE)
    POST   /workbench/boxes/<id>/tty         {"cols"?, "rows"?}: 201 {"session"}, a terminal opened in the box; 503
                                             tty_disabled, 409 box_not_running or too_many_sessions
    GET    /workbench/boxes/<id>/tty/<sid>   with Upgrade: websocket, the RFC 6455 relay (box_tty.py); without it
                                             ?after&wait_ms: {"session", "output_b64", "offset", "next_offset", "closed",
                                             "truncated"}, the output after byte offset `after`
    POST   /workbench/boxes/<id>/tty/<sid>   {"input"?, "cols"?, "rows"?}: {"session"}; 409 session_closed
    DELETE /workbench/boxes/<id>/tty/<sid>   {"session"}, closed
    GET    /workbench/boxes/<id>/watch       with Upgrade: websocket, the read-only relay to the box's watch sidecar;
                                             without it ?snapshot=1: {"box_id", "enabled", "status", "bind", "port",
                                             "detail", "snapshot_b64"}

A box's token (`Authorization: Bearer chbx1...`, only with LOOP_ENGINE_BOX_TOKENS=1) reaches four routes and only for
its own box and run, each by its scope: POST /workbench/boxes/<its id>/heartbeat (box:heartbeat; {} answers {"box_id",
"status", "received_at", "token_expires_at"}), POST /workbench/boxes/<its id>/events (box:events; {"lines": [{"kind":
"stdout" | "stderr", "line"}]}, 1 to 50), GET /workbench/boxes/<its id> (box:read) and GET /runs/<its run id>
(work:read). Every other route, another box's or another run's, is 403 with a code; an expired, revoked, forged or
malformed token, or one whose box has ended, is 401 with a code. The admin token never posts a heartbeat or a box's
events (403): those lines are the box's own.

A vault write or removal appends a `secret` row to the change trail ("secret saved" or "secret removed", never the
value or its hint) in the same transaction; a write the vault refuses leaves no row. No answer, error or log line holds
a value: the log shows the route only, never a body.

Spec 0040: a workbench change is recorded with its actor: the `X-Central-Hub-Actor` header the web app sends for its
signed-in person (1 to 128 letters, digits, '.', '_', ':', '@' or '-'; anything else is 400), or `api` for a direct
bearer call without it.

Spec 0038: each provider answer also carries `secret_status` (ready, not_required, not_mounted, missing_ref or
disallowed; secret_resolver.py), whether its key can be found now, never the key. Without a `chat` (no usage ledger)
POST /workbench/chat is 503. A chat refusal is `{"error": <sentence>, "refusal": {"code", "detail", ...}}`, its status
the one workbench_chat.py names. Spec 0075: each provider answer also carries `c1_egress`
(reachability.provider_c1_egress), and an openai_compatible provider c1 cannot reach is refused 409 egress_not_allowed.

Without a `dispatcher` (`serve` without `--graphs-dir`) it runs no step and resumes nothing, and the last two are
`403`: a steer waits in the run's inbox and an answer in its events until a controller resumes the run
(`loop-engine run --resume`), and so is a reclaim. With one, `dispatch.py` validates, creates and runs (`202`), and
reclaims (`200` freed, `409` kept). Every request opens its
own store from `store_factory` and closes it, so SQLite's one-thread connections and PostgreSQL's sessions are never
shared between threads.

Loopback by default. With `token` set, every path but /healthz needs `Authorization: Bearer <token>`, compared in
constant time; `check_bind` refuses a host other than loopback without a token. No answer, log line or error holds
the token, the DSN, a password, the driver's text or a stack trace: an unexpected failure is a fixed sentence.

Spec 0059, actionable connectors on the same store: the lab systems' reads (connector_reads.py), Paperclip's catalog
behind LOOP_ENGINE_PAPERCLIP_ENABLED (paperclip.py), the approval queue for every connector write
(connector_approvals.py) and the fetch-and-install of a registered skill source's manifest (marketplace_import.py):

    GET    /workbench/connectors             each connector also carries `c1_egress` {"status", "reason"}: reachable,
                                             unreachable_from_c1 or needs_egress_switch under c1's NetworkPolicy
    POST   /workbench/connectors/<id>/execute   a write on an approval-gated connector is queued, never run: 202
                                             {"status": "queued", "reason": "approval_required", "data": {"approval_id",
                                             "approval_status", "payload_sha256"}}; 503 paperclip_disabled, 409 egress_not_allowed
    GET    /workbench/connector-reads/catalog      W23-S2, for hub-mcp's mcp token: the read actions of every kind, never a write
    GET    /workbench/connector-reads/connectors   each connector's id, kind, mode, status, masked key hint and read actions;
                                                   never an endpoint, secret reference or note
    POST   /workbench/connector-reads/<id>/read    {"action", "params"?}: one read action; a write action is 403
                                                   write_action_refused and is never queued
    GET    /workbench/approvals?status&limit {"approvals", "count", "pending"}, the newest first (status pending,
                                             approved, rejected, executed, failed or all; limit 1 to 200, default 50)
    GET    /workbench/approvals/<id>         {"approval"}
    POST   /workbench/approvals/<id>/approve {"note"?, "expected_payload_sha256"?}: the write run once with the
                                             connector's key: {"approval", "result"}; 409 approval_not_pending when it
                                             was decided already, 409 stale_approval when expected_payload_sha256 mismatches
    POST   /workbench/approvals/<id>/reject  {"note"?}: {"approval"}; 409 approval_not_pending
Spec 0078: the approver (X-Central-Hub-Actor, else `api`) is never the write's requester: an approve by the actor who
queued it is 403 `self_approval_forbidden`, compared without case or a surface prefix (`mcp:alice` is
`web:alice`), and the row stays pending. A chat turn's
X-Central-Hub-Actor (the web app's `web:<user>`, hub-mcp's `mcp:<user>`) is kept on its user message's metadata as
`actor`.
    POST   /workbench/marketplace/import     {"source_id", "path"?, "item"?, "install"?, "sha256"?}: the source's
                                             manifest fetched, checked and its items listed (200), or one installed as
                                             a plugin row (201 with "installed"); 403 host_not_allowed or ssrf_blocked,
                                             409 source_disabled, ref_not_pinned or sha256_mismatch, 413
                                             manifest_too_large, 422 manifest_invalid, 502 fetch_failed
    GET    /workbench/paperclip/status       {"enabled", "proxy": {"configured", "hosts"}, "c1_egress", "actions",
                                             "connectors"}: always 200, enabled false by default
    GET    /workbench/paperclip/tasks?connector_id&company&status&limit   one paperclip_list_tasks run (an execute
                                             answer); 503 paperclip_disabled while the switch is off
"""

from __future__ import annotations

import contextlib
import hmac
import ipaddress
import json
import logging
import os
import re
import shlex
import sys
import tempfile
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

from .checkpoint import (
    FINAL_STATUSES,
    LEASE_OWNER,
    LEASE_TTL_MAX,
    LEASE_TTL_MIN,
    LIST_MAX,
    MAX_STEER,
    RUN_ID,
    RUN_STATUSES,
    CheckpointError,
    CheckpointStore,
    LeaseHeld,
    RunLockedError,
    RunNotOpen,
)
from .dispatch import LEASE_TTL
from .dispatch import PRESSURE_OFF, Dispatcher, DispatchRefused
from .fault_localization import diagnose
from .skill_distill import distill_run, redact_tainted_lessons, verify_candidate_skill
from .graph_analyze import MAX_DEPTH, MAX_HOPS, blast_radius, contradictions, neighbors, shortest_path
from .ontology import GRADE_NAMES, ONTOLOGY, looks_like_a_credential, projection_status
from . import secret_vault
from .trust_ledger import _default_ledger_path as _default_trust_ledger_path, evaluate_ledger, load_ledger
from .hub_brain import HubBrain, resolve_brain_db_path, resolve_brain_roots
from .tool_sanitizer import sanitize_payload
from .x_radar import XRadarStore, distill_x_item
from .secret_vault import Vault, VaultError
from .rag_chunker import ChunkError, chunk_document
from .rag_store import RagError, RagStore
from .runtime_facts import LIST_DEFAULT as FACTS_DEFAULT
from .runtime_facts import LIST_MAX as FACTS_MAX
from .runtime_facts import FactInvalid, RuntimeFactsStore
from .workbench import (
    CHANGE_KINDS,
    CHANGES_DEFAULT,
    CHANGES_MAX,
    Probe,
    WorkbenchConflict,
    WorkbenchError,
    WorkbenchInvalid,
    WorkbenchNotFound,
    WorkbenchStore,
    canonical_operator_id,
    check_change_actor,
    check_model_id,
    check_slug,
    default_probe,
    check_plugin_id,
    probe_connector,
    probe_provider,
)
from .box_runner import box_spec
from .box_templates import BoxTemplates, check_template_id
from .box_live import EVENTS_DEFAULT, EVENTS_MAX, LIST_DEFAULT as BOXES_DEFAULT, LIST_MAX as BOXES_MAX
from .box_live import ACTIVE as BOX_ACTIVE
from .box_live import BoxController, BoxRefused, check_box_id
from .agent_governance import (
    AgentGovernanceInvalid,
    AgentGovernanceStore,
    check_launch_allowed,
    is_halting_state,
    validate_agent_id as validate_gov_agent_id,
    validate_stop_state_payload,
)
from .box_auth import BoxScopeEscalation, BoxTokenInvalid, BoxTokens, attenuate_scopes
from .box_egress_proxy import BoxEgressProxyServer, BrokeredEgressConfig
from .box_tty import TtySessions, check_session_id
from .box_watch import WatchRelay
from . import ws
from . import egress_proxy, paperclip
from .connector_approvals import LIST_DEFAULT as APPROVALS_DEFAULT
from .connector_approvals import LIST_MAX as APPROVALS_MAX
from .connector_approvals import STATUSES as APPROVAL_STATUSES
from .connector_approvals import check_approval_id
from .connector_exec import CATALOG as CONNECTOR_CATALOG
from .connector_exec import ConnectorExecutor, ConnectorRefused
from .connector_exec import catalog as connector_catalog
from .marketplace_import import MarketplaceImport
from .reachability import c1_egress, provider_c1_egress
from .chat_threads import check_thread_id, create_thread, list_threads, thread_detail, thread_filters, update_thread
from .marketplace import catalog as skills_catalog, marketplace
from .agy_adapter import _MODEL_RE as AGY_MODEL_RE, get_conversations as agy_get_conversations, get_status as agy_get_status
from .pack_actions import PackActionError, PackActionExecutor, list_pack_actions
from .pack_telemetry import PackTelemetryError, PackTelemetryStore
from .preferences import PreferencesStore
from .packs import PackNotFoundError, PackValidationError, get_pack, list_pack_widgets, list_packs
from .validator import summary as graph_summary, validate_graph
from .tech_tree import TechTreeError, evaluate_tech_tree
from .workbench import HARNESSES, SLUG as WORKBENCH_SLUG
from .harness_dispatch import (
    HarnessRefused,
    check_job_id,
    complete_job,
    dispatch_harness_turn,
    enqueue_job,
    get_job,
    heartbeat_job,
    list_workers,
    online_workers,
    poll as poll_job,
    probe_harness_provider,
    register_worker,
    unified_harnesses_status,
)
from .capability_gaps import CapabilityGapInvalid, CapabilityGapStore
from .box_exec import BoxExecForbidden, BoxExecInvalid, BoxExecStore, execute_box_command
from .harness_auth_broker import AuthBrokerError, AuthSessionBroker
from .harness_events import HarnessEventInvalid, HarnessEventsStore
from .screen_takeovers import PgScreenTakeoverStore, ScreenTakeoverInvalid, ScreenTakeoverStore
from .graph_replay import build_demo_wave_replay, build_run_replay
from .wave_spans import get_wave_spans_summary, record_wave_span
from .scheduler import Scheduler, SchedulerOff, check_schedule_id
from .signals import (
    DEFAULT_ITEMS_PER_FETCH as SIGNALS_FETCH_DEFAULT,
    LIST_SIGNALS_DEFAULT,
    LIST_SIGNALS_MAX,
    MAX_ITEMS_PER_FETCH as SIGNALS_FETCH_MAX,
    SignalFetchError,
    SignalParseError,
    SignalStore,
    SignalTransport,
    check_signal_depends_on,
    check_signal_done_gate,
    check_signal_id,
    check_signal_source_id,
    check_signal_status,
    index_signal_into_rag,
    index_signals_into_rag,
)
from .skill_sources import SkillSources, check_source_id
from . import glossary as synergy_glossary
from .handoffs import LIST_DEFAULT as HANDOFFS_DEFAULT
from .handoffs import LIST_MAX as HANDOFFS_MAX
from .handoffs import resume_payload
from .box_score import BoxScoreStore
from .pr_roti import PrRotiStore, attach_wave_timing
from .step_timing import StepTimingStore
from .intake import IntakeInvalid, IntakeStore
from .tool_mastery import ToolMasteryInvalid, ToolMasteryStore
from .effort_router import EffortRouterInvalid, route_effort
from .ops_brief import (
    OpsBriefConflictError,
    OpsBriefForbiddenError,
    OpsBriefInvalidError,
    OpsBriefNotFoundError,
    OpsBriefStore,
)
from .prompt_compiler import PromptCompilerInvalid, compile_prompt
from .pg_stores import PgStoreFactory
from .studio_api import StudioLayoutInvalid, StudioLayoutStore, StudioWidgetNotFound
from .trigger_bus import TriggerBus, TriggerBusInvalid
from .trigger_subscribers import TriggerSubscriberManager, register_canary_subscriber, register_production_subscribers
from .leases import LIST_MAX as LEASES_MAX
from .leases import SynergyRefused
from .synergy import SynergyStore
from .studio_dashboards import PAYLOAD_MAX as STUDIO_PAYLOAD_MAX
from .studio_dashboards import StudioDashboards
from .system1 import System1Client
from .work_store import LIST_DEFAULT as TASKS_DEFAULT
from .work_store import LIST_MAX as TASKS_MAX
from .work_store import WorkStore, check_task_id
from .workbench_chat import MAX_BODY as CHAT_MAX_BODY
from .workbench_chat import ChatRefused, WorkbenchChat

logger = logging.getLogger(__name__)

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8090
MAX_BODY = 16 * 1024
WORKBENCH_MAX_BODY = 64 * 1024  # an agent's soul_md is up to 16,000 characters
DETAIL_MAX = 200
MIN_TOKEN = 16
STORE_UNAVAILABLE = "the checkpoint store is unavailable"
_PHRASES = frozenset(s.value for s in HTTPStatus)
INTERNAL = "internal error"


class StartupError(Exception):
    """A setting the server refuses to start with; its text names no value."""


def is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def check_bind(host: str, token: str | None) -> None:
    """Fail closed: a host other than loopback needs a token, and a token is long enough to guess at no rate."""
    if token is not None and len(token) < MIN_TOKEN:
        raise StartupError(f"the bearer token must be at least {MIN_TOKEN} characters")
    if not is_loopback(host) and not token:
        raise StartupError("a host other than loopback needs --bearer-token-env; refusing to start")


class _Refused(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status, self.message = status, message


class _BoxTokenEnded(Exception):
    """Spec 0058: a box token whose box has ended (or is gone): 401 box_token_revoked."""


DISPATCH_OFF = "starting runs is off: serve was started without --graphs-dir"
WORKBENCH_OFF = "the workbench is off: serve was started without a workbench store"
WORKBENCH_UNAVAILABLE = "the workbench store is unavailable"
# The workbench's paths and, for each, its methods: (collection, has an id, action).
WORKBENCH_ROUTES = {
    ("agents", False, None): ("GET", "POST"),
    ("agents", True, None): ("GET", "PUT", "DELETE"),
    ("agents", True, "box-spec"): ("GET",),
    ("providers", False, None): ("GET", "POST"),
    ("providers", True, None): ("PUT", "DELETE"),
    ("providers", True, "test"): ("POST",),
    ("models", False, None): ("GET", "POST"),
    ("models", True, None): ("PATCH", "DELETE"),
    ("usage", False, None): ("GET",),
    ("chat", False, None): ("POST",),
    ("changes", False, None): ("GET",),
    ("connectors", False, None): ("GET", "POST"),
    ("connectors", True, None): ("PATCH", "DELETE"),
    ("connectors", True, "test"): ("POST",),
    ("connectors", True, "execute"): ("POST",),
    ("plugins", False, None): ("GET", "POST"),
    ("plugins", True, None): ("PATCH", "DELETE"),
    ("marketplace", False, None): ("GET",),
}
# The actions under an id, which the log names (every other segment there is '*').
# Spec 0046: a box's exec and stop; spec 0047: a schedule's trigger.
_WORKBENCH_ACTIONS = frozenset(a for _, _, a in WORKBENCH_ROUTES if a) | {"exec", "stop", "trigger", "tty", "watch",
                                                                           "heartbeat", "events", "approve", "reject"}
BOX_TOKEN_PREFIX = b"Bearer chbx1."
# Spec 0058: what a box's own token reaches, by its scope: (method, action under the box) for its own box.
BOX_TOKEN_ROUTES = {("POST", "heartbeat"): "box:heartbeat", ("POST", "events"): "box:events", ("GET", None): "box:read"}
ACTOR_HEADER = "X-Central-Hub-Actor"
CHANGE_FILTERS = ("kind", "id", "limit")
CHAT_OFF = "chat is off: serve was started without a usage ledger"
TASKS_OFF = "the task board is off: serve was started without a task store"
# The task board's paths (spec 0039): (has an id, action) and their methods.
TASK_ROUTES = {
    (False, None): ("GET", "POST"),
    (True, None): ("GET", "PATCH"),
    (True, "claim"): ("POST",),
    (True, "release"): ("POST",),
    (True, "handoff"): ("POST",),
    (True, "comment"): ("POST",),
}
TASK_FILTERS = ("status", "assignee", "priority", "repo", "label", "limit")
FACTS_OFF = "the runtime facts are off: serve was started without a runtime facts store"
RAG_OFF = "retrieval is off: serve was started without a retrieval store"
RAG_UNAVAILABLE = "the retrieval store is unavailable"
FACT_FILTERS = ("subject", "predicate", "trust_grade", "include_superseded", "limit")
ANALYZE_OPS = ("neighbors", "path", "blast_radius", "contradictions")
ANALYZE_KEYS = ("op", "entity", "target", "depth", "max_hops")
ENTITY_MAX = 256
RAG_MAX_BODY = 512 * 1024
RAG_TEXT_MAX = 200_000
RAG_QUERY_MAX = 1000
RAG_TOP_K = 20
RAG_CONTENT_SHOWN = 4000
SIGNALS_OFF = "signals radar is off: serve was started without a signal store"
SIGNALS_MAX_BODY = 256 * 1024
SIGNAL_FILTERS = ("category", "status", "q", "source_id", "limit")
SYNERGY_OFF = "leases, handoffs and the id mint are off: serve was started without a synergy store"
SYNERGY_MAX_BODY = 128 * 1024
SYNERGY_COLLECTIONS = ("leases", "handoffs", "ids", "glossary")
VAULT_STATUS = {"vault_invalid": 400, "vault_disabled": 503, "vault_unavailable": 503, "vault_not_found": 404}
REVEAL_HEADER = "X-Central-Hub-Reveal"
REVEAL_TOKEN_HEADER = "X-Central-Hub-Reveal-Token"
REVEAL_TOKEN_ENV = "LOOP_ENGINE_VAULT_REVEAL_TOKEN"
NON_HUMAN_ACTOR_PREFIXES = ("mcp:", "worker:", "agent:", "box:")


def _mcp_route_allowed(method: str, parts: list[str]) -> tuple[bool, bool]:
    """D-0073 rule 5: exact routes hub-mcp's tools call; returns (allowed, requires_verified_mcp_actor)."""
    if parts == ["graphs"] and method == "GET":
        return True, False
    if len(parts) == 4 and parts[:2] == ["studio", "rooms"] and parts[2] and parts[3] == "layout":
        if method == "GET":
            return True, False
        if method == "POST":
            return True, True
    if parts == ["runs"] and method == "POST":
        return True, True
    if len(parts) == 3 and parts[0] == "runs" and parts[1] and parts[2] in ("steer", "answer", "resume") and method == "POST":
        return True, True
    if method == "GET" and parts in (["workbench", "operator-rules"], ["workbench", "ideas"]):
        return True, True
    if method == "POST" and parts == ["workbench", "ideas", "batch"]:
        return True, True
    if parts == ["workbench", "tasks"] and method == "POST":
        return True, True
    if len(parts) == 3 and parts[:2] == ["workbench", "tasks"] and parts[2] and method == "PATCH":
        return True, True
    if (len(parts) == 4 and parts[:2] == ["workbench", "tasks"] and parts[2]
            and parts[3] in ("claim", "release", "handoff", "comment") and method == "POST"):
        return True, True
    if parts == ["workbench", "facts"] and method == "POST":
        return True, True
    if parts == ["workbench", "rag", "search"] and method == "POST":
        return True, False
    if parts == ["workbench", "chat", "threads"] and method == "GET":
        return True, False
    if len(parts) == 4 and parts[:3] == ["workbench", "chat", "threads"] and parts[3] and method == "GET":
        return True, False
    if parts == ["workbench", "chat"] and method == "POST":
        return True, True
    if parts == ["workbench", "approvals"] and method == "GET":
        return True, False
    if (len(parts) == 4 and parts[:2] == ["workbench", "approvals"] and parts[2]
            and parts[3] in ("approve", "reject") and method == "POST"):
        return True, True
    if parts in (["workbench", "connector-reads", "catalog"], ["workbench", "connector-reads", "connectors"]) and method == "GET":
        return True, False  # W23-S2: read-only connector discovery
    if len(parts) == 4 and parts[:2] == ["workbench", "connector-reads"] and parts[2] and parts[3] == "read" and method == "POST":
        return True, False  # W23-S2: a read action only; the handler refuses every write action fail-closed
    if parts in (["workbench", "paperclip", "status"], ["workbench", "paperclip", "tasks"]) and method == "GET":
        return True, False
    if parts in (["workbench", "signals"], ["workbench", "signals", "sources"]) and method == "GET":
        return True, False
    if (len(parts) == 3 and parts[:2] == ["workbench", "signals"] and parts[2]
            and parts[2] not in ("sources", "ingest") and method == "PATCH"):
        return True, True
    if parts == ["workbench", "signals", "ingest"] and method == "POST":
        return True, True
    if parts == ["workbench", "leases"] and method == "GET":
        return True, False
    if parts == ["workbench", "leases"] and method == "POST":
        return True, True
    if len(parts) == 3 and parts[:2] == ["workbench", "leases"] and parts[2] and method == "DELETE":
        return True, True
    if parts == ["workbench", "handoffs"] and method == "POST":
        return True, True
    if len(parts) == 3 and parts[:2] == ["workbench", "handoffs"] and parts[2] and method == "GET":
        return True, False
    if parts == ["workbench", "ids", "mint"] and method == "POST":
        return True, True
    if parts == ["workbench", "glossary", "lint"] and method == "POST":
        return True, False
    if parts == ["api", "v1", "packs"] and method == "GET":
        return True, False
    if len(parts) == 4 and parts[:3] == ["api", "v1", "packs"] and parts[3] and method == "GET":
        return True, False
    if parts == ["api", "v1", "tech-tree"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "trust", "ledger"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "brain", "search"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "brain", "stats"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "brain", "radar"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "brain", "index"] and method == "POST":
        return True, True
    if parts == ["api", "v1", "radar", "x"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "radar", "x", "ingest"] and method == "POST":
        return True, True
    if len(parts) == 6 and parts[:4] == ["api", "v1", "radar", "x"] and parts[4] and parts[5] == "action" and method == "POST":
        return True, True
    if parts == ["api", "v1", "screens", "takeovers"] and method == "GET":
        return True, False
    if len(parts) == 5 and parts[:3] == ["api", "v1", "screens"] and parts[3] and parts[4] == "takeover" and method in ("POST", "DELETE"):
        return True, True
    if parts == ["api", "v1", "harnesses", "agy", "status"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "harnesses", "agy", "conversations"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "intake"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "intake"] and method == "POST":
        return True, True
    if parts == ["api", "v1", "capabilities", "manifest"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "mastery", "cards"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "mastery", "plan"] and method == "POST":
        return True, True
    if parts == ["api", "v1", "speedrun"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "agents", "box-score"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "receipts", "run"] and method == "POST":
        return True, True
    if parts == ["api", "v1", "timings", "summary"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "timings", "span"] and method == "POST":
        return True, True
    # W49A: W44 hub-mcp control-plane routes (reads open to mcp token; writes require verified mcp:* actor)
    if parts == ["api", "v1", "events"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "events"] and method == "POST":
        return True, True
    if parts == ["api", "v1", "events", "emit"] and method == "POST":
        return True, True
    if parts == ["api", "v1", "events", "recent"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "preferences"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "preferences", "ontology"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "preferences"] and method in ("POST", "PUT", "DELETE"):
        return True, True
    if len(parts) == 5 and parts[:3] == ["api", "v1", "preferences"] and parts[3] and parts[4] in ("retire", "restore") and method == "POST":
        return True, True
    if len(parts) >= 4 and parts[:4] == ["api", "v1", "decisions", "cards"]:
        if method == "GET":
            return True, False
        if method in ("POST", "PUT", "PATCH", "DELETE"):
            return True, True
    if parts == ["api", "v1", "harnesses", "status"] and method == "GET":
        return True, False
    if parts == ["api", "v1", "harnesses", "dispatch"] and method == "POST":
        return True, True
    if len(parts) >= 3 and parts[:3] == ["api", "v1", "capability-gaps"]:
        if method == "GET":
            return True, False
        if method in ("POST", "PUT", "PATCH", "DELETE"):
            return True, True
    if len(parts) in (5, 6) and parts[:3] == ["api", "v1", "boxes"] and parts[3] and parts[4] == "exec":
        if method == "GET":
            return True, False
        if method == "POST":
            return True, True
    if parts == ["api", "v1", "telemetry", "spans"]:
        if method == "GET":
            return True, False
        if method == "POST":
            return True, True
    if len(parts) == 5 and parts[:3] == ["api", "v1", "runs"] and parts[3] and parts[4] == "replay" and method == "GET":
        return True, False
    return False, False


def _resolve_x_radar_db_path() -> Path:
    raw = os.environ.get("HUB_X_RADAR_DB_PATH", "").strip()
    if raw:
        return Path(raw).expanduser()
    return Path.home() / ".cache" / "central-hub" / "x-radar.sqlite"


def _x_radar_counts(store: XRadarStore) -> dict[str, int]:
    all_items = store.list_items(bucket="all", limit=200)
    counts = {"signal": 0, "overlap": 0, "noise": 0, "total": len(all_items)}
    for entry in all_items:
        b = entry.get("bucket")
        if b in ("signal", "overlap", "noise"):
            counts[b] += 1
    return counts


_SENSITIVE_KEY_RE = re.compile(
    r"(secrets?|tokens?|passwords?|passwd|api[_-]?keys?|access[_-]?keys?|signing[_-]?keys?"
    r"|private[_-]?keys?|client[_-]?secrets?|credentials?|auth[_-]?headers?|authorization"
    r"|bearer|cookie|jwt|dsn|\bkey\b)",
    re.I,
)
_SECRET_VALUE_RE = re.compile(
    r"(\bBearer\s+\S+"
    r"|\bgh[pousr]_[A-Za-z0-9_]+"
    r"|\bgithub_pat_[A-Za-z0-9_]+"
    r"|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"
    r"|\bsk-[A-Za-z0-9_-]{12,}"
    r"|\bAIza[A-Za-z0-9_-]+"
    r"|\bxox[baprs]-[A-Za-z0-9-]+"
    r"|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$))",
    re.I,
)


def _scrub_secrets(value: Any) -> Any:
    """Recursively redact sensitive dict keys and secret-like string values."""
    if isinstance(value, dict):
        return {
            str(k): "[REDACTED]" if _SENSITIVE_KEY_RE.search(str(k)) else _scrub_secrets(v)
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [_scrub_secrets(item) for item in value]
    if isinstance(value, tuple):
        return [_scrub_secrets(item) for item in value]
    if isinstance(value, str):
        return _SECRET_VALUE_RE.sub("[REDACTED]", value)
    return value


def _is_verified_mcp_actor(actor: str) -> bool:
    """True when actor is a non-empty `mcp:<principal>` identity with at least one alphanumeric character."""
    if not actor.lower().startswith("mcp:"):
        return False
    suffix = actor[4:]
    return bool(suffix) and any(ch.isalnum() for ch in suffix)


def _int(value: str, name: str, low: int, high: int) -> int:
    if not value.isdigit() or not low <= int(value) <= high:
        raise _Refused(400, f"{name} is an integer from {low} to {high}")
    return int(value)


def run_detail(store: CheckpointStore, run_id: str, graph: dict | None = None) -> dict | None:
    """What GET /runs/<id> answers: the run (without its inputs), its last DETAIL_MAX steps (without their output)
    and events, its frontier, its waiting question, its receipt and (spec 0040) its diagnostics, from its `graph`
    when the server has it."""
    summary = store.run_summary(run_id)
    if summary is None:
        return None
    run = store.get_run(run_id)
    frontier = store.load_frontier(run_id)
    steps = store.steps(run_id)
    events = store.events(run_id)
    ask = store.pending_ask(run_id)
    try:
        lease = store.lease_of(run_id)
    except CheckpointError:
        lease = None
    return {
        "run": {**summary, "graph_sha256": run.graph_sha256, "dry_run": run.dry_run,  # type: ignore[union-attr]
                "parent_run_id": run.parent_run_id,  # type: ignore[union-attr]
                "lease": lease or {"owner": None, "expires_at": None, "heartbeat_at": None, "state": "none"}},
        "frontier": {
            "settled_steps": len(frontier.completed),
            "next_step_index": frontier.next_step_index,
            "next_node": frontier.next_node,
        },
        "pending_ask": None
        if ask is None
        else {"node_id": ask["node_id"], "step_index": ask["step_index"], "question": ask["body"].get("question")},
        "steps_total": len(steps),
        "steps": [
            {
                "seq": s.seq,
                "step_index": s.step_index,
                "node_id": s.node_id,
                "round": s.round_num,
                "status": s.status,
                "verdict": s.verdict,
                "settled": s.settled,
                "reviewed_diff_sha256": s.reviewed_diff_sha256,
                "receipt_sha256": s.receipt_sha256,
                "tokens_in": s.tokens_in,
                "tokens_out": s.tokens_out,
                "cost_usd": s.cost_usd,
                "next_node": s.next_node,
                # Spec 0044: a judge the engine decided (graph_analyze), or a step a subscription harness ran.
                "engine": _named(s.output, "engine", ("blast_radius", "contradictions")),
                "harness": _named(s.output, "harness", HARNESSES),
            }
            for s in steps[-DETAIL_MAX:]
        ],
        "events_total": len(events),
        "events": [dict(e) for e in events[-DETAIL_MAX:]],
        "receipt": run.receipt,  # type: ignore[union-attr]
        "diagnostics": diagnose(summary["status"], steps, events, frontier.next_node, graph),
    }


def _named(output: Any, key: str, allowed: tuple[str, ...]) -> str | None:
    value = output.get(key) if isinstance(output, dict) else None
    return value if value in allowed else None


def make_handler(
    store_factory: Callable[[], CheckpointStore],
    token: str | None,
    quiet: bool = False,
    dispatcher: Dispatcher | None = None,
    workbench_factory: Callable[[], WorkbenchStore] | None = None,
    provider_probe: Probe = default_probe,
    chat: WorkbenchChat | None = None,
    work_factory: Callable[[], WorkStore] | None = None,
    facts_factory: Callable[[], RuntimeFactsStore] | None = None,
    rag_factory: Callable[[], RagStore] | None = None,
    connector_probe: Probe = default_probe,
    worker_token: str | None = None,
    vault: Vault | None = None,
    box_controller: BoxController | None = None,
    connector_executor: ConnectorExecutor | None = None,
    scheduler: Scheduler | None = None,
    tty_sessions: TtySessions | None = None,
    watch_relay: WatchRelay | None = None,
    marketplace_import: MarketplaceImport | None = None,
    signals_factory: Callable[[], SignalStore] | None = None,
    signal_transport: SignalTransport | None = None,
    signal_system1: System1Client | None = None,
    synergy_factory: Callable[[], SynergyStore] | None = None,
    mcp_token: str | None = None,
    intake_factory: Callable[[], IntakeStore] | None = None,
    mastery_factory: Callable[[], ToolMasteryStore] | None = None,
    trigger_bus: TriggerBus | None = None,
    trigger_subscribers: TriggerSubscriberManager | None = None,
    box_score_factory: Callable[[], BoxScoreStore] | None = None,
    step_timing_factory: Callable[[], StepTimingStore] | None = None,
    pr_roti_factory: Callable[[], PrRotiStore] | None = None,
    pack_telemetry: PackTelemetryStore | None = None,
    pack_actions: PackActionExecutor | None = None,
    box_exec_runner: Callable[..., Any] | None = None,
    agent_governance_factory: Callable[[], AgentGovernanceStore] | None = None,
    x_radar_factory: Callable[[], Any] | None = None,
    pg_dsn: str | None = None,
    pg_dsn_env: str | None = None,
    auth_broker: AuthSessionBroker | None = None,
) -> type:
    boxes = box_controller if box_controller is not None else BoxController()
    if dispatcher is not None and agent_governance_factory is not None and dispatcher.governance_factory is None:
        dispatcher.governance_factory = agent_governance_factory
    telemetry = pack_telemetry if pack_telemetry is not None else PackTelemetryStore()
    brokered_logins = auth_broker if auth_broker is not None else AuthSessionBroker()  # spec 0130: memory only
    action_executor = pack_actions if pack_actions is not None else PackActionExecutor()
    if trigger_subscribers is not None:
        subscribers: TriggerSubscriberManager | None = trigger_subscribers
    elif trigger_bus is not None:
        subscribers = register_production_subscribers(
            trigger_bus,
            dispatcher=dispatcher,
            timing_factory=step_timing_factory,
            governance_factory=agent_governance_factory,
        )
    else:
        subscribers = None
    if trigger_bus is not None and box_score_factory is not None:
        register_canary_subscriber(trigger_bus, box_score_factory=box_score_factory)
    _pg_env_name = pg_dsn_env or "LOOP_ENGINE_PG_DSN"
    pg_stores = (
        PgStoreFactory(pg_dsn=pg_dsn, env_name=_pg_env_name)
        if pg_dsn is not None
        else PgStoreFactory.from_env(env_name=_pg_env_name)
    )
    prefs_holder: list[Any] = []
    prefs_lock = threading.Lock()

    def _prefs() -> Any:
        if not prefs_holder:
            with prefs_lock:
                if not prefs_holder:
                    prefs_holder.append(pg_stores.open("preferences"))
        return prefs_holder[0]

    w44_data_dir = Path(os.environ.get("LOOP_ENGINE_DATA_DIR", "/tmp/loop-engine-w44"))
    w44_lock = threading.Lock()
    cap_gaps_holder: list[Any] = []
    box_exec_holder: list[Any] = []
    harness_events_holder: list[Any] = []
    screen_takeovers_holder: list[Any] = []
    default_step_timing_holder: list[Any] = []
    _emitted_trust_stale: set[str] = set()
    _emitted_pack_degraded: set[str] = set()
    _emitted_brain_contradictions: set[str] = set()
    _emit_dedup_lock = threading.Lock()

    def _emit_trigger_safe(
        event_type: str,
        payload: dict[str, Any],
        *,
        actor: str | None = None,
        dedup_set: set[str] | None = None,
        dedup_key: str | None = None,
    ) -> None:
        if trigger_bus is None:
            return
        if dedup_set is not None and dedup_key is not None:
            with _emit_dedup_lock:
                if dedup_key in dedup_set:
                    return
                if len(dedup_set) >= 1024:
                    dedup_set.clear()
                dedup_set.add(dedup_key)
        try:
            trigger_bus.emit(event_type, payload, actor=actor or "loop-engine")
        except Exception:  # noqa: BLE001 - best-effort producer must never break primary route
            return

    def _screen_takeovers_store() -> Any:
        if not screen_takeovers_holder:
            with w44_lock:
                if not screen_takeovers_holder:
                    if pg_stores.is_postgres and pg_stores.pg_dsn:
                        screen_takeovers_holder.append(
                            PgScreenTakeoverStore(pg_stores.pg_dsn, env_name=_pg_env_name)
                        )
                    else:
                        w44_data_dir.mkdir(parents=True, exist_ok=True)
                        screen_takeovers_holder.append(
                            ScreenTakeoverStore(w44_data_dir / "screen_takeovers.sqlite")
                        )
        return screen_takeovers_holder[0]

    def _cap_gaps() -> Any:
        if not cap_gaps_holder:
            with w44_lock:
                if not cap_gaps_holder:
                    if not pg_stores.is_postgres:
                        w44_data_dir.mkdir(parents=True, exist_ok=True)
                    cap_gaps_holder.append(
                        pg_stores.open("capability_gaps", sqlite_path=w44_data_dir / "capability_gaps.sqlite")
                    )
        return cap_gaps_holder[0]

    def _box_exec_store() -> Any:
        if not box_exec_holder:
            with w44_lock:
                if not box_exec_holder:
                    if not pg_stores.is_postgres:
                        w44_data_dir.mkdir(parents=True, exist_ok=True)
                    box_exec_holder.append(
                        pg_stores.open("box_exec", sqlite_path=w44_data_dir / "box_exec_audit.sqlite")
                    )
        return box_exec_holder[0]

    def _harness_events_store() -> Any:
        if not harness_events_holder:
            with w44_lock:
                if not harness_events_holder:
                    if not pg_stores.is_postgres:
                        w44_data_dir.mkdir(parents=True, exist_ok=True)
                    harness_events_holder.append(
                        pg_stores.open("harness_events", sqlite_path=w44_data_dir / "harness_events.sqlite")
                    )
        return harness_events_holder[0]

    def _step_timing_store() -> Any:
        if step_timing_factory is not None:
            return step_timing_factory()
        if not default_step_timing_holder:
            with w44_lock:
                if not default_step_timing_holder:
                    if not pg_stores.is_postgres:
                        w44_data_dir.mkdir(parents=True, exist_ok=True)
                    default_step_timing_holder.append(
                        pg_stores.open("step_timing", sqlite_path=w44_data_dir / "step_timings.sqlite")
                    )
        return default_step_timing_holder[0]
    ttys = tty_sessions if tty_sessions is not None else TtySessions(boxes, store_factory=workbench_factory)  # off
    watch = watch_relay if watch_relay is not None else WatchRelay(boxes, mode=ttys.mode)
    schedules = scheduler if scheduler is not None else Scheduler(workbench_factory, dispatcher)  # spec 0047: off
    sources = SkillSources()  # spec 0049
    dashboards = StudioDashboards()  # spec 0080
    templates = BoxTemplates()  # spec 0050
    executor = connector_executor if connector_executor is not None else ConnectorExecutor(vault=vault)
    importer = marketplace_import if marketplace_import is not None else MarketplaceImport()  # spec 0059
    expected = None if token is None else f"Bearer {token}".encode("utf-8")
    worker_expected = None if worker_token is None else f"Bearer {worker_token}".encode("utf-8")
    mcp_expected = None if mcp_token is None else f"Bearer {mcp_token}".encode("utf-8")
    live_enabled = dispatcher is not None and dispatcher.live_enabled
    if chat is not None:
        secret_status = chat.secret_status
    else:
        from .secret_resolver import describe_provider_secret_status

        def secret_status(p: dict) -> str:
            return describe_provider_secret_status(p["kind"], p["base_url"], p["secret_ref"], vault=vault)
    from .secret_resolver import describe_connector_secret_status as _connector_status

    def describe_connector_secret_status(ref: str | None) -> str:
        return _connector_status(ref, vault=vault)

    class Handler(BaseHTTPRequestHandler):
        server_version = "loop-engine"
        sys_version = ""
        protocol_version = "HTTP/1.1"

        # --- plumbing ----------------------------------------------------------------------------------------------

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - the base class's name
            # The request line and status only (never a header, so never the token), the line rebuilt from its method,
            # route and version (spec 0038): an id, a query or a path the server has no route under is the client's text
            # and could carry anything, so none of them is written.
            if not quiet:
                text = format % args
                raw = getattr(self, "requestline", "")
                if raw:
                    text = text.replace(raw, _logged_line(raw))
                sys.stderr.write("loop-engine serve: %s %s\n" % (self.address_string(), re.sub(r"\?\S*", "", text)))

        def _send(self, status: int, body: dict, extra: dict | None = None) -> None:
            data = (json.dumps(body, sort_keys=True, default=str) + "\n").encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for key, value in (extra or {}).items():
                self.send_header(key, value)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)

        def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
            # http.server's own refusals (a malformed request line, an unknown method) as JSON with fixed text.
            self.close_connection = True
            self._send(code, {"error": HTTPStatus(code).phrase.lower() if code in _PHRASES else INTERNAL})

        def _authorized(self) -> bool:
            self._worker_only = False
            self._mcp_only = False
            self._box_claims: dict | None = None
            self._box_refusal: str | None = None
            given = self.headers.get("Authorization", "").encode("utf-8", errors="replace")
            if boxes.tokens is not None and given.startswith(BOX_TOKEN_PREFIX):  # spec 0058: a box's own token
                try:
                    self._box_claims = boxes.tokens.verify(given[len(b"Bearer "):].decode("ascii", errors="replace"))
                except BoxTokenInvalid as exc:
                    self._box_refusal = f"box_token_{exc.code}"
                    return False
                return True
            if worker_expected is not None and hmac.compare_digest(given, worker_expected):
                self._worker_only = True  # spec 0044: the worker routes only
                return True
            if mcp_expected is not None and hmac.compare_digest(given, mcp_expected):
                self._mcp_only = True  # D-0073 rule 5: hub-mcp's routes only
                return True
            if expected is None:
                return worker_expected is None and mcp_expected is None  # fail closed if narrowed tokens set
            return hmac.compare_digest(given, expected)

        def _body(self, limit: int = MAX_BODY) -> dict:
            if self.headers.get_content_type() != "application/json":
                raise _Refused(415, "the body must be application/json")
            length = self.headers.get("Content-Length", "")
            if not length.isdigit():
                raise _Refused(411, "Content-Length is required")
            if int(length) > limit:
                raise _Refused(413, f"the body is at most {limit} bytes")
            raw = self.rfile.read(int(length))
            try:
                body = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                raise _Refused(400, "the body is not JSON") from None
            if not isinstance(body, dict):
                raise _Refused(400, "the body must be a JSON object")
            return body

        def _dispatch(self, method: str) -> None:
            url = urllib.parse.urlsplit(self.path)
            parts = url.path.split("/")[1:]
            if method == "GET" and url.path == "/healthz":
                return self._send(200, {"status": "ok", "live_enabled": live_enabled})
            if not self._authorized():
                # Any body stays unread, so the connection closes after the answer.
                self.close_connection = True
                if self._box_refusal is not None:
                    return self._send(401, {"error": "unauthorized", "code": self._box_refusal},
                                      {"WWW-Authenticate": 'Bearer realm="loop-engine", error="invalid_token"'})
                return self._send(401, {"error": "unauthorized"}, {"WWW-Authenticate": 'Bearer realm="loop-engine"'})
            if self._box_claims is not None:
                return self._box_route(method, parts, url.query)
            if self._mcp_only:
                allowed_route, requires_actor = _mcp_route_allowed(method, parts)
                if not allowed_route:
                    self.close_connection = True
                    return self._send(403, {"error": "the mcp token reaches hub-mcp's routes only",
                                            "code": "mcp_token_route_forbidden"})
                if requires_actor:
                    verified_mcp = self._verified_actor()
                    if verified_mcp is None or not _is_verified_mcp_actor(verified_mcp):
                        self.close_connection = True
                        return self._send(403, {
                            "error": f"a mutating mcp token call requires a verified mcp:* {ACTOR_HEADER}",
                            "code": "verified_actor_required",
                        })
            if parts in (["workbench", "harness", "packs", "telemetry"], ["workbench", "pack-telemetry"]):
                if worker_expected is None or not self._worker_only:
                    self.close_connection = True
                    return self._send(401, {"error": "worker token required for harness pack telemetry"},
                                      {"WWW-Authenticate": 'Bearer realm="loop-engine"'})
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "POST /workbench/harness/packs/telemetry takes no query")
                try:
                    receipt = telemetry.record_snapshot(self._body(WORKBENCH_MAX_BODY))
                except PackTelemetryError as exc:
                    raise _Refused(400, str(exc)) from None
                return self._send(200, receipt)
            if parts == ["workbench", "studio", "publish"]:
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                if expected is None or self._worker_only or self._mcp_only:
                    raise _Refused(403, "API authentication required")
                if workbench_factory is None:
                    raise _Refused(503, WORKBENCH_OFF)
                if url.query:
                    raise _Refused(400, "POST /workbench/studio/publish takes no query")
                try:
                    check_change_actor(self.headers.get(ACTOR_HEADER))
                except WorkbenchInvalid:
                    raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
                body = self._body(WORKBENCH_MAX_BODY)
                with contextlib.closing(workbench_factory()) as store:
                    from .harness_dispatch import enqueue_studio_publish
                    return self._send(202, {"job": enqueue_studio_publish(store, body)})
            if parts[:2] == ["workbench", "harness"]:
                return self._harness(method, parts[2:], url.query)
            if parts == ["api", "v1", "packs", "telemetry"]:
                if expected is None or self._worker_only:
                    self.close_connection = True
                    return self._send(401, {"error": "api token required for pack telemetry"},
                                      {"WWW-Authenticate": 'Bearer realm="loop-engine"'})
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "POST /api/v1/packs/telemetry takes no query")
                try:
                    receipt = telemetry.record_snapshot(self._body(WORKBENCH_MAX_BODY))
                except PackTelemetryError as exc:
                    raise _Refused(400, str(exc)) from None
                return self._send(200, receipt)
            if self._worker_only:
                self.close_connection = True
                return self._send(403, {"error": "the worker token reaches the harness worker routes only"})
            if url.path in ("/graphs", "/api/v1/graphs"):
                if url.query:
                    raise _Refused(400, f"{method} {url.path} takes no query")
                if method == "GET":
                    return self._graphs()
                if method == "POST" and url.path == "/api/v1/graphs":
                    return self._save_graph(self._body())
                raise _Refused(405, "method not allowed")
            if parts == ["graphs", "compose"] and method == "POST":
                return self._compose(self._body())
            if parts[:1] == ["graphs"] and len(parts) >= 2:
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /graphs/<file> takes no query")
                if dispatcher is None:
                    raise _Refused(404, "no such graph: serve was started without --graphs-dir")
                # The whole rest of the path is the name, so a '/' in it is refused (400) as '%2F' is.
                return self._send(200, dispatcher.topology(urllib.parse.unquote("/".join(parts[1:]))))
            if parts in (["triggers", "subscriptions"], ["api", "v1", "triggers", "subscriptions"]):
                return self._triggers_subscriptions(method, url.query)
            if parts in (["triggers", "test-fire"], ["api", "v1", "triggers", "test-fire"]):
                return self._triggers_test_fire(method)
            if parts[:1] == ["packs"] and len(parts) >= 2:
                if len(parts) == 2 and parts[1] == "actions":
                    return self._pack_actions_list(method, None, url.query)
                if len(parts) == 3 and parts[2] == "actions":
                    return self._pack_actions_list(method, urllib.parse.unquote(parts[1]), url.query)
                if len(parts) == 4 and parts[2] == "actions":
                    return self._pack_action_exec(
                        method, urllib.parse.unquote(parts[1]), urllib.parse.unquote(parts[3]), url.query
                    )
            if url.path == "/pressure":
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /pressure takes no query")
                return self._send(200, PRESSURE_OFF if dispatcher is None else dispatcher.pressure_status())
            if parts[:3] == ["api", "v1", "packs"]:
                if len(parts) == 4 and parts[3] == "actions":
                    return self._pack_actions_list(method, None, url.query)
                if len(parts) == 5 and parts[4] == "actions":
                    return self._pack_actions_list(method, urllib.parse.unquote(parts[3]), url.query)
                if len(parts) == 6 and parts[4] == "actions":
                    return self._pack_action_exec(
                        method, urllib.parse.unquote(parts[3]), urllib.parse.unquote(parts[5]), url.query
                    )
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /api/v1/packs takes no query")
                if len(parts) == 3:
                    try:
                        packs = list_packs()
                    except PackValidationError as exc:
                        raise _Refused(500, str(exc)) from None
                    return self._send(200, {"packs": packs, "count": len(packs)})
                if len(parts) == 4:
                    pack_id = urllib.parse.unquote(parts[3])
                    if pack_id == "probe-status":
                        fields = ("pack_id", "status", "latency_ms", "age_seconds", "expires_at")
                        rows = []
                        for key in sorted(telemetry.snapshot_all()):
                            current = telemetry.get_pack_telemetry(key)
                            if current:
                                rows.append({field: current[field] for field in fields})
                        return self._send(200, {"probes": rows})
                    if pack_id == "widgets":
                        try:
                            items = list_pack_widgets()
                        except PackValidationError as exc:
                            raise _Refused(500, str(exc)) from None
                        enriched = []
                        for item in items:
                            tel = telemetry.get_pack_telemetry(item["pack_id"])
                            ttl_seconds = (
                                int(tel["ttl_seconds"])
                                if tel and "ttl_seconds" in tel
                                else int(telemetry._ttl_seconds)
                            )
                            updated_at = tel.get("updated_at") if tel else None
                            expires_at = tel.get("expires_at") if tel else None
                            stale = bool(tel.get("stale", False)) if tel else True
                            metrics = tel.get("metrics", []) if tel else []
                            records = (tel.get("records") or tel.get("items") or []) if tel else []
                            events = tel.get("events", []) if tel else []
                            tel_status = str(tel.get("status", "")).lower() if isinstance(tel, dict) else ""
                            if tel_status in ("degraded", "error", "unhealthy", "down"):
                                _emit_trigger_safe(
                                    "pack.degraded",
                                    {
                                        "pack_id": item["pack_id"],
                                        "status": tel_status,
                                        "updated_at": updated_at or "",
                                    },
                                    actor="pack-telemetry",
                                    dedup_set=_emitted_pack_degraded,
                                    dedup_key=f"{item['pack_id']}:{tel_status}:{updated_at or ''}",
                                )
                            enriched.append({
                                **item,
                                "telemetry": tel,
                                "ttl_seconds": ttl_seconds,
                                "updated_at": updated_at,
                                "expires_at": expires_at,
                                "stale": stale,
                                "metrics": metrics,
                                "records": records,
                                "events": events,
                            })
                        return self._send(
                            200,
                            {
                                "packs": enriched,
                                "count": len(enriched),
                                "widget_count": sum(item["widget_count"] for item in enriched),
                            },
                        )
                    try:
                        pack = get_pack(pack_id)
                    except PackNotFoundError:
                        raise _Refused(404, "pack not found") from None
                    except PackValidationError as exc:
                        raise _Refused(500, str(exc)) from None
                    return self._send(200, {"pack": pack})
                raise _Refused(404, "not found")
            if parts == ["api", "v1", "tech-tree"]:
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /api/v1/tech-tree takes no query")
                installed_ids: set[str] = set()
                if workbench_factory is not None:
                    with contextlib.closing(workbench_factory()) as wb_store:
                        for plugin in wb_store.list_plugins():
                            if not isinstance(plugin, dict):
                                continue
                            if plugin.get("enabled") is False:
                                continue
                            for key in ("pack_id", "id", "name"):
                                val = plugin.get(key)
                                if isinstance(val, str) and val.strip():
                                    installed_ids.add(val.strip())
                try:
                    return self._send(200, evaluate_tech_tree(installed_pack_ids=installed_ids))
                except TechTreeError as exc:
                    raise _Refused(500, str(exc)) from None
            if parts == ["api", "v1", "trust", "ledger"]:
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /api/v1/trust/ledger takes no query")
                ledger_override = os.environ.get("HUB_TRUST_LEDGER_PATH", "").strip() or None
                try:
                    evaluation = evaluate_ledger(load_ledger(ledger_override))
                except OSError:
                    raise _Refused(503, "trust ledger unavailable") from None
                except ValueError:
                    raise _Refused(500, "trust ledger invalid") from None
                for stale_id in evaluation.stale_ids:
                    _emit_trigger_safe(
                        "trust.expired",
                        {"subsystem_id": stale_id, "evaluated_at_utc": evaluation.evaluated_at_utc},
                        actor="trust-ledger",
                        dedup_set=_emitted_trust_stale,
                        dedup_key=f"{stale_id}:{evaluation.evaluated_at_utc[:13]}",
                    )
                return self._send(200, evaluation.to_dict())
            if parts[:3] == ["api", "v1", "brain"] and len(parts) == 4:
                brain_action = parts[3]
                if brain_action == "index":
                    if method != "POST":
                        raise _Refused(405, "method not allowed")
                    content_len = int(self.headers.get("Content-Length") or "0")
                    body = self._body(WORKBENCH_MAX_BODY) if content_len > 0 else {}
                    if not isinstance(body, dict):
                        raise _Refused(400, "request body must be a JSON object")
                    raw_roots = body.get("roots")
                    allowed_roots = resolve_brain_roots()
                    allowed_resolved = [Path(os.path.realpath(str(p.expanduser()))) for _, p in allowed_roots]
                    roots: list[tuple[str, Path]] = []
                    if raw_roots is None:
                        roots = allowed_roots
                    elif isinstance(raw_roots, list):
                        for entry in raw_roots:
                            if not isinstance(entry, dict):
                                raise _Refused(400, "each root must be an object with name and path")
                            r_name = str(entry.get("name") or "").strip()
                            r_path = str(entry.get("path") or "").strip()
                            if not r_name or not r_path:
                                raise _Refused(400, "each root requires non-empty name and path")
                            candidate = Path(os.path.realpath(str(Path(r_path).expanduser())))
                            if not allowed_resolved or not any(
                                candidate == base or candidate.is_relative_to(base) for base in allowed_resolved
                            ):
                                raise _Refused(403, "requested root is outside configured HUB_BRAIN_ROOTS")
                            roots.append((r_name, candidate))
                    else:
                        raise _Refused(400, "roots must be a list")
                    embed_raw = body.get("embed", False)
                    delete_raw = body.get("delete_missing", False)
                    if not isinstance(embed_raw, bool) or not isinstance(delete_raw, bool):
                        raise _Refused(400, "embed and delete_missing must be booleans")
                    with HubBrain(resolve_brain_db_path()) as brain:
                        stats = brain.index_roots(roots, embed=embed_raw, delete_missing=delete_raw)
                    return self._send(200, stats.to_dict())
                if brain_action == "search":
                    if method != "GET":
                        raise _Refused(405, "method not allowed")
                    qs = urllib.parse.parse_qs(url.query, keep_blank_values=True)
                    q_vals = qs.get("q", [])
                    q = (q_vals[0] if q_vals else "").strip()
                    if not q:
                        raise _Refused(400, "query parameter q is required")
                    limit_raw = (qs.get("limit", ["10"])[0] or "10").strip()
                    try:
                        limit = int(limit_raw)
                    except ValueError:
                        raise _Refused(400, "limit must be an integer between 1 and 50") from None
                    if not 1 <= limit <= 50:
                        raise _Refused(400, "limit must be an integer between 1 and 50")
                    doc_type = (qs.get("doc_type", [""])[0] or "").strip() or None
                    source_repo = (qs.get("source_repo", [""])[0] or "").strip() or None
                    use_emb_raw = (qs.get("use_embeddings", ["true"])[0] or "true").strip().lower()
                    if use_emb_raw in ("1", "true", "yes"):
                        use_embeddings = True
                    elif use_emb_raw in ("0", "false", "no"):
                        use_embeddings = False
                    else:
                        raise _Refused(400, "use_embeddings must be a boolean")
                    with HubBrain(resolve_brain_db_path()) as brain:
                        resp = brain.search(
                            q,
                            limit=limit,
                            source=source_repo,
                            doc_type=doc_type,
                            hybrid=use_embeddings,
                        )
                    return self._send(200, resp.to_dict())
                if brain_action == "stats":
                    if method != "GET":
                        raise _Refused(405, "method not allowed")
                    if url.query:
                        raise _Refused(400, "GET /api/v1/brain/stats takes no query")
                    with HubBrain(resolve_brain_db_path()) as brain:
                        return self._send(200, brain.get_stats())
                if brain_action == "radar":
                    if method != "GET":
                        raise _Refused(405, "method not allowed")
                    if url.query:
                        raise _Refused(400, "GET /api/v1/brain/radar takes no query")
                    ledger_path = _default_trust_ledger_path()
                    live_heads: dict[str, str] | None = None
                    if ledger_path.is_file():
                        try:
                            raw_ledger = json.loads(ledger_path.read_text(encoding="utf-8"))
                            if isinstance(raw_ledger, dict) and isinstance(raw_ledger.get("live_heads"), dict):
                                live_heads = {
                                    str(k): str(v) for k, v in raw_ledger["live_heads"].items() if v
                                }
                        except (OSError, ValueError):
                            live_heads = None
                    with HubBrain(resolve_brain_db_path()) as brain:
                        radar_dict = brain.scan_radar(live_heads=live_heads).to_dict()
                    for item in (radar_dict.get("contradictions") or ()):
                        if isinstance(item, dict):
                            cid = str(item.get("id") or item.get("topic") or item.get("doc_a") or "")
                            _emit_trigger_safe(
                                "brain.contradiction",
                                {"contradiction_id": cid, "summary": str(item.get("summary") or "")[:300]},
                                actor="hub-brain",
                                dedup_set=_emitted_brain_contradictions,
                                dedup_key=cid or json.dumps(item, sort_keys=True, default=str)[:128],
                            )
                    return self._send(200, radar_dict)
            if len(parts) >= 4 and parts[:4] == ["api", "v1", "radar", "x"]:
                return self._x_radar(method, parts[4:], url.query)
            if parts == ["api", "v1", "screens", "takeovers"]:
                return self._screen_takeovers(method, url.query)
            if len(parts) == 5 and parts[:3] == ["api", "v1", "screens"] and parts[3] and parts[4] == "takeover":
                return self._screen_takeover_item(method, urllib.parse.unquote(parts[3]), url.query)
            if parts[:3] == ["api", "v1", "preferences"]:
                if len(parts) == 4 and parts[3] == "ontology":
                    if method != "GET":
                        raise _Refused(405, "method not allowed")
                    if url.query:
                        raise _Refused(400, "/api/v1/preferences/ontology takes no query")
                    return self._send(200, _prefs().get_ontology_projection())
                if url.query:
                    raise _Refused(400, "/api/v1/preferences takes no query")
                if len(parts) == 3:
                    if method == "GET":
                        return self._send(200, _prefs().get_payload())
                    if method == "POST":
                        body = self._body(WORKBENCH_MAX_BODY)
                        try:
                            return self._send(200, _prefs().upsert_item(body))
                        except ValueError as exc:
                            raise _Refused(400, str(exc)) from None
                    raise _Refused(405, "method not allowed")
                if len(parts) == 5 and parts[4] == "retire":
                    if method != "POST":
                        raise _Refused(405, "method not allowed")
                    body = self._body(WORKBENCH_MAX_BODY) if int(self.headers.get("Content-Length") or "0") > 0 else {}
                    reason = body.get("reason") if isinstance(body, dict) and isinstance(body.get("reason"), str) else None
                    res = _prefs().retire(urllib.parse.unquote(parts[3]), reason=reason)
                    if res is None:
                        raise _Refused(404, "preference not found")
                    return self._send(200, res)
                if len(parts) == 5 and parts[4] == "restore":
                    if method != "POST":
                        raise _Refused(405, "method not allowed")
                    res = _prefs().restore(urllib.parse.unquote(parts[3]))
                    if res is None:
                        raise _Refused(404, "preference not found")
                    return self._send(200, res)
                raise _Refused(404, "not found")
            if parts[:4] == ["api", "v1", "decisions", "cards"] and len(parts) == 4:
                if method == "GET":
                    demo_mode = False
                    if url.query:
                        qparams = urllib.parse.parse_qs(url.query, keep_blank_values=False)
                        if set(qparams.keys()) - {"demo"} or qparams.get("demo") not in (["1"], ["true"]):
                            raise _Refused(400, "/api/v1/decisions/cards only accepts optional demo=1")
                        demo_mode = True
                    return self._send(200, _prefs().list_decision_cards(demo=demo_mode))
                if url.query:
                    raise _Refused(400, "POST /api/v1/decisions/cards takes no query")
                if method == "POST":
                    actor = self._verified_actor()
                    body = self._body(WORKBENCH_MAX_BODY)
                    payload = {**body, "actor": actor} if isinstance(body, dict) and actor else body
                    try:
                        return self._send(200, _prefs().apply_decision_card(payload))
                    except KeyError as exc:
                        raise _Refused(404, str(exc)) from None
                    except ValueError as exc:
                        raise _Refused(400, str(exc)) from None
                raise _Refused(405, "method not allowed")
            if parts == ["api", "v1", "harnesses", "status"]:
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /api/v1/harnesses/status takes no query")
                agy_st = agy_get_status()
                if workbench_factory is not None:
                    with contextlib.closing(workbench_factory()) as wb_store:
                        return self._send(200, unified_harnesses_status(wb_store, agy_status=agy_st))
                return self._send(200, unified_harnesses_status(None, agy_status=agy_st))
            if parts == ["api", "v1", "harnesses", "dispatch"]:
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "POST /api/v1/harnesses/dispatch takes no query")
                if workbench_factory is None:
                    raise _Refused(503, WORKBENCH_OFF)
                body = self._body(WORKBENCH_MAX_BODY)
                try:
                    with contextlib.closing(workbench_factory()) as wb_store:
                        result = dispatch_harness_turn(wb_store, body)
                except HarnessRefused as exc:
                    return self._send(exc.status, {"error": exc.message, "code": exc.code})
                return self._send(202, result)
            if len(parts) == 5 and parts[:4] == ["api", "v1", "harnesses", "jobs"]:
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /api/v1/harnesses/jobs/* takes no query")
                if workbench_factory is None:
                    raise _Refused(503, WORKBENCH_OFF)
                job_id = check_job_id(urllib.parse.unquote(parts[4]))
                with contextlib.closing(workbench_factory()) as wb_store:
                    job = get_job(wb_store, job_id)
                return self._send(200, {
                    "job_id": job["job_id"],
                    "status": job["status"],
                    "harness": job["harness"],
                    "result_text": job["result_text"],
                    "error_text": job["error_text"],
                    "duration_ms": job["duration_ms"],
                    "claimed_by": job["claimed_by"],
                    "updated_at": job["updated_at"],
                    "completed_at": job["completed_at"],
                })
            if parts[:4] == ["api", "v1", "harnesses", "agy"]:
                if len(parts) == 5 and parts[4] == "status":
                    if method != "GET":
                        raise _Refused(405, "method not allowed")
                    if url.query:
                        raise _Refused(400, "GET /api/v1/harnesses/agy/* takes no query")
                    status = agy_get_status()
                    live_tel = telemetry.get_pack_telemetry("antigravity")
                    if status.get("conversations_api", {}).get("status") != "connected" and workbench_factory is not None:
                        with contextlib.closing(workbench_factory()) as wb_store:
                            listing = list_workers(wb_store)
                        agy_workers = [
                            w for w in listing.get("workers", [])
                            if "antigravity" in (w.get("harnesses") or [])
                            and w.get("state") in ("online", "busy")
                        ]
                        if agy_workers:
                            tel_worker = live_tel.get("worker_id") if isinstance(live_tel, dict) else None
                            matched_worker = next(
                                (w for w in agy_workers if tel_worker and w.get("worker_id") == tel_worker),
                                None,
                            )
                            primary = matched_worker if matched_worker is not None else agy_workers[0]
                            matched_tel = live_tel if matched_worker is not None else None
                            probed_models: list[str] = []
                            if isinstance(matched_tel, dict):
                                for item in matched_tel.get("items") or []:
                                    if isinstance(item, dict) and isinstance(item.get("model"), str) and item["model"].strip():
                                        probed_models.append(item["model"].strip())
                                    elif (
                                        isinstance(item, dict)
                                        and item.get("kind") == "model"
                                        and isinstance(item.get("name"), str)
                                        and item["name"].strip()
                                    ):
                                        probed_models.append(item["name"].strip())
                            is_measured = bool(
                                isinstance(matched_tel, dict)
                                and matched_tel.get("status") == "live"
                                and matched_tel.get("fresh", True)
                            )
                            return self._send(200, {
                                **status,
                                "status": "connected",
                                "connected": True,
                                "measured": is_measured,
                                "mode": "remote-worker",
                                "worker_id": primary["worker_id"],
                                "workers_online": len(agy_workers),
                                "models": probed_models,
                                "live_telemetry": matched_tel,
                            })
                    is_loopback = status.get("conversations_api", {}).get("status") == "connected"
                    return self._send(200, {
                        **status,
                        "connected": is_loopback,
                        "mode": "loopback" if is_loopback else "offline",
                        "live_telemetry": live_tel,
                    })
                if len(parts) == 5 and parts[4] == "conversations":
                    if url.query:
                        raise _Refused(400, "/api/v1/harnesses/agy/conversations takes no query")
                    if method == "GET":
                        return self._send(200, agy_get_conversations())
                    if method == "POST":
                        if workbench_factory is None:
                            raise _Refused(503, WORKBENCH_OFF)
                        body = self._body(WORKBENCH_MAX_BODY)
                        prompt = body.get("prompt")
                        if not isinstance(prompt, str) or not prompt.strip() or "\x00" in prompt or len(prompt) > 400_000:
                            raise _Refused(400, "prompt must be a non-empty string (<= 400000 chars) without NUL bytes")
                        model = body.get("model")
                        if model is not None:
                            if not isinstance(model, str) or not model.strip() or model.startswith("-") or not AGY_MODEL_RE.fullmatch(model.strip()):
                                raise _Refused(400, "invalid model identifier")
                            model = model.strip()
                        agent_id = body.get("agent_id", "agy-remote")
                        if not isinstance(agent_id, str) or not WORKBENCH_SLUG.match(agent_id):
                            raise _Refused(400, "invalid agent_id slug")
                        with contextlib.closing(workbench_factory()) as wb_store:
                            if online_workers(wb_store, "antigravity") < 1:
                                raise _Refused(503, "no online antigravity worker registered")
                            job = enqueue_job(
                                wb_store,
                                job_kind="chat",
                                harness="antigravity",
                                agent_id=agent_id,
                                prompt_text=prompt,
                                context={"model_hint": model} if model else {},
                            )
                        return self._send(202, {
                            "job_id": job["job_id"],
                            "status": job["status"],
                            "harness": "antigravity",
                            "mode": "remote-worker",
                        })
                    raise _Refused(405, "method not allowed")
                if len(parts) == 6 and parts[4] == "jobs":
                    if method != "GET":
                        raise _Refused(405, "method not allowed")
                    if url.query:
                        raise _Refused(400, "GET /api/v1/harnesses/agy/jobs/* takes no query")
                    if workbench_factory is None:
                        raise _Refused(503, WORKBENCH_OFF)
                    job_id = check_job_id(urllib.parse.unquote(parts[5]))
                    with contextlib.closing(workbench_factory()) as wb_store:
                        job = get_job(wb_store, job_id)
                    return self._send(200, {
                        "job_id": job["job_id"],
                        "status": job["status"],
                        "harness": job["harness"],
                        "result_text": job["result_text"],
                        "error_text": job["error_text"],
                        "duration_ms": job["duration_ms"],
                        "claimed_by": job["claimed_by"],
                        "updated_at": job["updated_at"],
                        "completed_at": job["completed_at"],
                    })
                raise _Refused(404, "not found")
            if parts[:2] == ["workbench", "tasks"]:
                return self._tasks(method, parts[2:], url.query)
            if parts[:3] == ["workbench", "chat", "threads"]:
                return self._chat_threads(method, parts[3:], url.query)
            if parts[:2] == ["workbench", "secrets"]:
                return self._secrets(method, parts[2:], url.query)
            if parts[:2] == ["workbench", "boxes"]:
                return self._boxes(method, parts[2:], url.query)
            if parts[:2] == ["workbench", "skill-sources"]:
                return self._skill_sources(method, parts[2:], url.query)
            if parts[:3] == ["workbench", "studio", "dashboards"]:  # spec 0080
                return self._studio_dashboards(method, parts[3:], url.query)
            if parts[:2] == ["workbench", "signals"]:
                return self._signals(method, parts[2:], url.query)
            if parts == ["api", "v1", "intake"]:
                return self._intake(method, url.query)
            if parts == ["api", "v1", "capabilities", "manifest"]:
                return self._capabilities_manifest(method, url.query)
            if parts[:3] == ["api", "v1", "mastery"]:
                return self._mastery(method, parts[3:], url.query)
            if parts == ["api", "v1", "speedrun"]:
                return self._speedrun(method)
            if parts == ["api", "v1", "routing", "effort"]:
                return self._effort_route(method)
            if parts == ["api", "v1", "prompt", "compile"]:
                return self._prompt_compile(method)
            if len(parts) == 6 and parts[:4] == ["api", "v1", "studio", "rooms"] and parts[5] == "layout":
                return self._studio_room_layout(method, urllib.parse.unquote(parts[4]), url.query)
            if parts == ["api", "v1", "events"]:
                return self._events_bus(method, url.query)
            if parts == ["api", "v1", "events", "emit"]:
                return self._event_emit(method)
            if parts == ["api", "v1", "events", "recent"]:
                return self._events_recent(method, url.query)
            if parts == ["api", "v1", "receipts", "run"]:
                return self._receipt_run(method)
            if parts == ["api", "v1", "agents", "box-score"]:
                return self._agent_box_score(method, url.query)
            if parts == ["api", "v1", "boxes", "delegate"]:
                return self._box_delegate(method)
            if (
                len(parts) == 5
                and parts[:3] == ["api", "v1", "agents"]
                and parts[3]
                and parts[4] in ("anti-resume", "peer-reviews", "channels", "emergency-stop", "preflight", "governance-events")
            ):
                return self._agent_governance(method, urllib.parse.unquote(parts[3]), parts[4], url.query)
            if parts == ["api", "v1", "timings", "span"]:
                return self._timing_span(method)
            if parts == ["api", "v1", "timings", "summary"]:
                return self._timing_summary(method, url.query)
            if parts == ["api", "v1", "capability-gaps"]:
                return self._capability_gaps(method, url.query)
            if len(parts) in (5, 6) and parts[:3] == ["api", "v1", "boxes"] and parts[4] == "exec":
                return self._box_exec(method, urllib.parse.unquote(parts[3]), parts[5:], url.query)
            if parts == ["api", "v1", "workbench", "harness", "events"]:
                return self._harness_events(method, url.query)
            if (
                len(parts) == 7
                and parts[:5] == ["api", "v1", "workbench", "harness", "threads"]
                and parts[5]
                and parts[6] == "ack"
            ):
                return self._harness_thread_ack(method, urllib.parse.unquote(parts[5]))
            if (
                len(parts) == 5
                and parts[:3] == ["api", "v1", "runs"]
                and parts[3]
                and parts[4] == "replay"
            ):
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                return self._run_replay(urllib.parse.unquote(parts[3]))
            if parts == ["api", "v1", "telemetry", "spans"]:
                return self._telemetry_spans(method, url.query)
            if parts == ["api", "v1", "telemetry", "roti"]:
                return self._telemetry_roti(method, url.query)
            if parts == ["api", "v1", "tools", "fetch-page"]:
                return self._tools_fetch_page(method, url.query)
            if parts[:3] == ["api", "v1", "ops"]:
                return self._ops_brief(method, parts[3:], url.query)
            if parts[:1] == ["workbench"] and len(parts) >= 2 and parts[1] in SYNERGY_COLLECTIONS:  # spec 0082
                return self._synergy(method, parts[1], parts[2:], url.query)
            if parts[:2] == ["workbench", "box-templates"]:
                return self._box_templates(method, parts[2:], url.query)
            if parts[:2] == ["workbench", "schedules"]:
                return self._schedules(method, parts[2:], url.query)
            if parts[:2] == ["workbench", "approvals"]:  # spec 0059
                return self._approvals(method, parts[2:], url.query)
            if parts[:3] == ["workbench", "marketplace", "import"]:
                return self._marketplace_import(method, parts[3:], url.query)
            if parts[:2] == ["workbench", "connector-reads"]:  # W23-S2
                return self._connector_reads(method, parts[2:], url.query)
            if parts[:2] == ["workbench", "paperclip"]:
                return self._paperclip(method, parts[2:], url.query)
            if parts[:2] in (["workbench", "ontology"], ["workbench", "facts"], ["workbench", "rag"]):
                return self._knowledge(method, parts[1:], url.query)
            if parts[:1] == ["workbench"]:
                return self._workbench(method, parts[1:], url.query)
            if (parts[:1] == ["runs"] and len(parts) == 5 and parts[2] == "messages" and parts[4] == "ack"
                    and RUN_ID.match(urllib.parse.unquote(parts[1]))):
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                return self._ack(urllib.parse.unquote(parts[1]), urllib.parse.unquote(parts[3]))
            if parts[:1] != ["runs"] or len(parts) > 3 or (len(parts) >= 2 and not parts[1]):
                raise _Refused(404, "not found")
            if len(parts) >= 2 and not RUN_ID.match(urllib.parse.unquote(parts[1])):
                raise _Refused(400, "a run id is 1 to 128 letters, digits, '.', '_' or '-'")
            run_id = urllib.parse.unquote(parts[1]) if len(parts) >= 2 else None
            action = parts[2] if len(parts) == 3 else None
            if method == "GET" and run_id is None:
                return self._list(urllib.parse.parse_qs(url.query, keep_blank_values=True))
            if method == "POST" and run_id is None:
                return self._start(self._body())
            if method == "POST" and action == "resume":
                return self._resume(run_id, self._body())  # type: ignore[arg-type]
            if method == "POST" and action == "reclaim":
                return self._reclaim(run_id, self._body())  # type: ignore[arg-type]
            if method == "POST" and action == "heartbeat":
                return self._heartbeat(run_id, self._body())  # type: ignore[arg-type]
            if method == "POST" and action == "fork":
                return self._fork(run_id, self._body())  # type: ignore[arg-type]
            if method == "GET" and action == "effects":
                return self._effects(run_id, urllib.parse.parse_qs(url.query, keep_blank_values=True))  # type: ignore[arg-type]
            if method == "GET" and action == "lessons":
                if url.query:
                    raise _Refused(400, "GET /runs/<id>/lessons takes no query")
                return self._lessons(run_id)  # type: ignore[arg-type]
            if method == "GET" and action == "replay":
                return self._run_replay(run_id)  # type: ignore[arg-type]
            if method == "GET" and action == "messages":
                return self._messages(run_id, urllib.parse.parse_qs(url.query, keep_blank_values=True))  # type: ignore[arg-type]
            if method == "POST" and action == "messages":
                return self._send_message(run_id, self._body())  # type: ignore[arg-type]
            if method == "GET" and action is None:
                return self._detail(run_id)  # type: ignore[arg-type]
            if method == "POST" and action == "steer":
                return self._steer(run_id, self._body())  # type: ignore[arg-type]
            if method == "POST" and action == "answer":
                return self._answer(run_id, self._body())  # type: ignore[arg-type]
            if action not in (None, "steer", "answer", "resume", "reclaim", "heartbeat", "fork", "effects", "lessons", "messages", "replay"):
                raise _Refused(404, "not found")
            raise _Refused(405, "method not allowed")

        def _handle(self, method: str) -> None:
            try:
                self._dispatch(method)
            except _Refused as exc:
                self._send(exc.status, {"error": exc.message})
            except DispatchRefused as exc:
                self._send(exc.status, {**exc.extra, "error": exc.message})
            except ChatRefused as exc:
                self._send(exc.status, exc.body())
            except HarnessRefused as exc:
                self._send(exc.status, exc.body())
            except SynergyRefused as exc:  # spec 0082: a stable code and the conflicting lease, never a secret
                self._send(exc.status, exc.body())
            except _BoxTokenEnded:  # spec 0058: the token's box has ended, so its tokens are revoked
                self._send(401, {"error": "unauthorized", "code": "box_token_revoked"},
                           {"WWW-Authenticate": 'Bearer realm="loop-engine", error="invalid_token"'})
            except (BoxRefused, ConnectorRefused) as exc:  # spec 0046: a fixed sentence and code, never a value
                self._send(exc.status, exc.body())
            except SchedulerOff as exc:  # spec 0047: no --graphs-dir, so no graph to name or start
                self._send(503, {"error": str(exc)})
            except VaultError as exc:
                # A fixed sentence that names no value (secret_vault.py); never the request's body.
                self._send(VAULT_STATUS.get(exc.code, 503), {"error": exc.detail, "code": exc.code})
            except FactInvalid as exc:
                self._send(400, {"error": str(exc), "errors": exc.errors})  # names fields, never their values
            except RunLockedError:
                self._send(409, {"error": "a controller holds the run now; answer again once it stops"})
            except CheckpointError:
                # The store's own text is DSN-free, but a fixed sentence keeps the server's state out of answers.
                self._send(503, {"error": STORE_UNAVAILABLE})
            except WorkbenchInvalid as exc:
                self._send(400, {"error": str(exc)})  # names the field, never its value
            except WorkbenchNotFound as exc:
                self._send(404, {"error": str(exc)})
            except WorkbenchConflict as exc:
                self._send(409, {"error": str(exc)})
            except WorkbenchError:
                self._send(503, {"error": WORKBENCH_UNAVAILABLE})
            except Exception:  # noqa: BLE001 - never a stack trace to the client
                logging.exception("unhandled API error handling %s", method)
                self.close_connection = True
                self._send(500, {"error": INTERNAL})

        def do_GET(self) -> None:  # noqa: N802 - http.server's names
            self._handle("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._handle("POST")

        def do_PUT(self) -> None:  # noqa: N802
            self._handle("PUT")

        def do_DELETE(self) -> None:  # noqa: N802
            self._handle("DELETE")

        def do_PATCH(self) -> None:  # noqa: N802
            self._handle("PATCH")

        # --- the routes ----------------------------------------------------------------------------------------------

        def _list(self, query: dict) -> None:
            unknown = set(query) - {"limit", "status"}
            if unknown or any(len(v) != 1 for v in query.values()):
                raise _Refused(400, "the query takes limit and status, once each")
            limit = _int(query["limit"][0], "limit", 1, LIST_MAX) if "limit" in query else 20
            status = query.get("status", [None])[0]
            if status is not None and status not in RUN_STATUSES:
                raise _Refused(400, f"status is one of {', '.join(RUN_STATUSES)}")
            with contextlib.closing(store_factory()) as store:
                runs = store.list_runs(limit, status)
            self._send(200, {"limit": limit, "status": status, "count": len(runs), "runs": runs})

        def _graphs(self) -> None:
            if dispatcher is None:
                return self._send(200, {"graphs": [], "graphs_dir_configured": False, "live_enabled": False})
            self._send(200, {"graphs": dispatcher.catalog(), "graphs_dir_configured": True, "live_enabled": live_enabled})

        def _save_graph(self, body: Any) -> None:
            if dispatcher is None:
                raise _Refused(503, "graphs directory is not configured: serve was started without --graphs-dir")
            if not isinstance(body, dict):
                raise _Refused(400, "body must be a JSON object")
            raw_filename = body.get("filename")
            graph_data = body.get("graph") if isinstance(body.get("graph"), dict) and "nodes" in body["graph"] else body
            if not isinstance(graph_data, dict):
                raise _Refused(400, "graph definition must be a JSON object")
            errors = validate_graph(graph_data)
            if errors:
                return self._send(
                    400,
                    {
                        "error": "graph validation failed",
                        "valid": False,
                        "errors": [e.to_dict() for e in errors[:50]],
                    },
                )
            base_name = raw_filename if isinstance(raw_filename, str) and raw_filename.strip() else None
            if base_name is None:
                for key in ("id", "name", "graph"):
                    val = graph_data.get(key)
                    if isinstance(val, str) and val.strip():
                        base_name = val.strip()
                        break
            if not base_name:
                raise _Refused(400, "graph must include a non-empty 'filename', 'id', or 'name'")
            slug = re.sub(r"[^a-z0-9._-]+", "-", base_name.lower()).strip("-._")
            if not slug:
                raise _Refused(400, "invalid graph filename")
            if not slug.endswith(".json"):
                slug = f"{slug}.json"
            if "/" in slug or "\\" in slug or ".." in slug or len(slug) > 128:
                raise _Refused(400, "invalid graph filename")
            target_root = dispatcher.writable_root
            target_root.mkdir(parents=True, exist_ok=True)
            raw_target = target_root / slug
            if raw_target.is_symlink():
                raise _Refused(400, "graph filename cannot be a symlink")
            target = raw_target.resolve()
            if target.parent != target_root.resolve():
                raise _Refused(400, "graph filename escapes graphs_dir")
            tmp_name: str | None = None
            try:
                with tempfile.NamedTemporaryFile(
                    mode="w",
                    encoding="utf-8",
                    dir=str(target_root),
                    prefix=".graph-",
                    suffix=".tmp",
                    delete=False,
                ) as tmp_fh:
                    tmp_name = tmp_fh.name
                    tmp_fh.write(json.dumps(graph_data, indent=2, sort_keys=True) + "\n")
                os.replace(tmp_name, target)
            except Exception:
                if tmp_name:
                    try:
                        os.unlink(tmp_name)
                    except OSError:
                        pass
                raise
            return self._send(
                201,
                {
                    "saved": True,
                    "valid": True,
                    "file": slug,
                    "filename": slug,
                    "id": graph_data.get("id") or slug[:-5],
                    "summary": graph_summary(graph_data),
                },
            )

        def _pack_actions_list(self, method: str, pack_id: str | None, query: str) -> None:
            if method != "GET":
                raise _Refused(405, "method not allowed")
            if query:
                raise _Refused(400, "GET packs actions takes no query")
            try:
                result = list_pack_actions(pack_id)
            except PackActionError as exc:
                return self._send(exc.status_code, exc.to_dict())
            return self._send(200, result)

        def _pack_action_exec(self, method: str, pack_id: str, action: str, query: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            if query:
                raise _Refused(400, "POST pack action takes no query")
            body = self._body(limit=MAX_BODY) if self.headers.get("Content-Length", "0") not in ("", "0") else {}
            if not isinstance(body, dict):
                raise _Refused(400, "body must be a JSON object")
            if "params" in body and set(body) <= {"params"}:
                params = body["params"]
            else:
                params = body
            if params is None:
                params = {}
            if not isinstance(params, dict):
                raise _Refused(400, "params must be a JSON object")
            actor = self.headers.get(ACTOR_HEADER) or None
            try:
                receipt = action_executor.execute(pack_id, action, params, actor=actor)
            except PackActionError as exc:
                return self._send(exc.status_code, exc.to_dict())
            return self._send(200, receipt)

        def _triggers_subscriptions(self, method: str, query: str) -> None:
            if self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if method != "GET":
                raise _Refused(405, "method not allowed")
            if subscribers is None:
                raise _Refused(503, "trigger subscribers are off: serve was started without a trigger bus")
            params = urllib.parse.parse_qs(query, keep_blank_values=True)
            unknown = set(params) - {"event_type", "recent_limit"}
            if unknown or any(len(v) != 1 for v in params.values()):
                raise _Refused(400, "the query takes event_type and recent_limit, once each")
            event_type = params.get("event_type", [None])[0]
            recent_limit = _int(params["recent_limit"][0], "recent_limit", 1, 200) if "recent_limit" in params else 25
            try:
                result = subscribers.list_subscriptions(event_type=event_type, recent_limit=recent_limit)
            except TriggerBusInvalid as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(200, result)

        def _triggers_test_fire(self, method: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            if subscribers is None:
                raise _Refused(503, "trigger subscribers are off: serve was started without a trigger bus")
            actor = self._verified_actor()
            body = self._body(limit=MAX_BODY)
            if not isinstance(body, dict):
                raise _Refused(400, "body must be a JSON object")
            extra = set(body) - {"event_type", "payload", "idempotency_key"}
            if extra:
                raise _Refused(400, "unknown fields are not allowed")
            try:
                result = subscribers.test_fire(
                    body.get("event_type"),  # type: ignore[arg-type]
                    body.get("payload"),
                    actor=actor,
                    idempotency_key=body.get("idempotency_key"),
                )
            except TriggerBusInvalid as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(200, result)

        def _detail(self, run_id: str) -> None:
            with contextlib.closing(store_factory()) as store:
                run = store.get_run(run_id)
                graph = None if run is None or dispatcher is None else dispatcher.graph_for(run.graph_sha256)
                detail = run_detail(store, run_id, graph)
            if detail is None:
                raise _Refused(404, "no such run")
            self._send(200, detail)

        def _lessons(self, run_id: str) -> None:
            with contextlib.closing(store_factory()) as store:
                run = store.get_run(run_id)
                if run is None:
                    raise _Refused(404, "no such run")
                steps = store.steps(run_id)
                events = store.events(run_id)
                frontier = store.load_frontier(run_id)
                graph = None if dispatcher is None else dispatcher.graph_for(run.graph_sha256)
            catalog_skills: list[dict] | None = None
            if workbench_factory is not None:
                with contextlib.closing(workbench_factory()) as wb_store:
                    installed = wb_store.list_plugins()
                catalog_skills = [*skills_catalog().get("skills", []), *installed]
            run_info = {
                "run_id": run.run_id,
                "graph_id": run.graph_id,
                "graph_sha256": run.graph_sha256,
                "status": run.status,
                "final_node": run.final_node,
                "next_node": frontier.next_node,
            }
            distilled = distill_run(run_info, steps, events, graph, catalog_skills=catalog_skills)
            if not distilled["terminal"]:
                return self._send(
                    200,
                    {
                        "run_id": run_id,
                        "status": run.status,
                        "lessons": [],
                        "candidate_skill": None,
                        "verification": {
                            "ok": False,
                            "reasons": ["run_not_terminal"],
                            "parsed": None,
                            "duplicate_of": None,
                            "sha256": "",
                        },
                        "note": distilled["note"],
                    },
                )
            candidate = distilled["candidate_skill"]
            verification = verify_candidate_skill(
                candidate["markdown"],
                lessons=distilled["lessons"],
                catalog_skills=catalog_skills,
            )
            lessons = distilled["lessons"]
            if "secret_egress_blocked" in verification["reasons"]:
                candidate = {
                    "id": candidate["id"],
                    "name": candidate["name"],
                    "slug": candidate["slug"],
                    "license": candidate["license"],
                    "version": candidate["version"],
                    "category": candidate["category"],
                    "sha256": verification["sha256"],
                    "markdown": None,
                    "redacted": True,
                }
                lessons = redact_tainted_lessons(lessons)
            self._send(
                200,
                {
                    "run_id": run_id,
                    "status": run.status,
                    "lessons": lessons,
                    "candidate_skill": candidate,
                    "verification": verification,
                },
            )

        def _steer(self, run_id: str, body: dict) -> None:
            verified = self._verified_actor()
            message = body.get("message")
            if set(body) != {"message"} or not isinstance(message, str):
                raise _Refused(400, 'the body is {"message": "..."} and nothing else')
            if not 1 <= len(message) <= MAX_STEER or "\x00" in message:
                raise _Refused(400, f"a steer message is 1 to {MAX_STEER} characters with no NUL")
            with contextlib.closing(store_factory()) as store:
                summary = store.run_summary(run_id)
                if summary is None:
                    raise _Refused(404, "no such run")
                if summary["status"] in FINAL_STATUSES:
                    raise _Refused(409, f"the run is {summary['status']}, which is final; nothing to steer")
                steer_id = store.enqueue_steer(run_id, message, actor=verified)
            self._send(202, {"run_id": run_id, "steer_id": steer_id, "queued": True})

        def _answer(self, run_id: str, body: dict) -> None:
            verified = self._verified_actor()
            answer = body.get("answer")
            if set(body) != {"answer"} or answer not in ("YES", "NO"):
                raise _Refused(400, 'the body is {"answer": "YES"} or {"answer": "NO"} and nothing else')
            with contextlib.closing(store_factory()) as store:
                summary = store.run_summary(run_id)
                if summary is None:
                    raise _Refused(404, "no such run")
                if summary["status"] != "PAUSED_ASK" or store.pending_ask(run_id) is None:
                    raise _Refused(409, f"the run is {summary['status']} with no question waiting for an answer")
                # A paused run has no controller; holding its lock while answering keeps a resume from racing us.
                store.lock_run(run_id)
                try:
                    if store.pending_ask(run_id) is None:
                        raise _Refused(409, "the question was answered meanwhile")
                    store.answer_ask(run_id, answer, actor=verified)
                finally:
                    store.unlock_run(run_id)
            self._send(202, {"run_id": run_id, "answer": answer, "recorded": True})

        def _check_governance_gate(self, agent_id: Any, *, domain: str | None = None) -> bool:
            if agent_governance_factory is None or not isinstance(agent_id, str) or not agent_id.strip():
                return True
            try:
                with contextlib.closing(agent_governance_factory()) as gov_store:
                    blocked = check_launch_allowed(gov_store, agent_id.strip(), domain=domain)
            except AgentGovernanceInvalid:
                return True
            if blocked is None:
                return True
            payload: dict[str, Any] = {
                "error": blocked["error"],
                "agent_id": blocked["agent_id"],
                "detail": blocked["detail"],
            }
            if "state" in blocked:
                payload["state"] = blocked["state"]
            if "rule" in blocked:
                payload["rule"] = blocked["rule"]
            self._send(blocked["status"], payload)
            return False

        def _start(self, body: dict) -> None:
            verified = self._verified_actor()
            if dispatcher is None:
                raise _Refused(403, DISPATCH_OFF)
            gov_agent = body.get("agent_id")
            if not isinstance(gov_agent, str) and isinstance(body.get("inputs"), dict):
                gov_agent = body["inputs"].get("agent_id")
            gov_domain = body.get("domain")
            if not isinstance(gov_domain, str) and isinstance(body.get("inputs"), dict):
                gov_domain = body["inputs"].get("domain")
            if not self._check_governance_gate(gov_agent, domain=gov_domain if isinstance(gov_domain, str) else None):
                return
            started = dispatcher.start(body, actor=verified)
            self._send(202, started, {"Location": f"/runs/{started['run_id']}"})

        def _resume(self, run_id: str, body: dict) -> None:
            verified = self._verified_actor()
            if dispatcher is None:
                raise _Refused(403, DISPATCH_OFF)
            gov_agent = body.get("agent_id")
            gov_domain = body.get("domain")
            if not isinstance(gov_agent, str):
                with contextlib.closing(store_factory()) as store:
                    existing_run = store.get_run(run_id)
                if existing_run is not None and isinstance(existing_run.inputs, dict):
                    gov_agent = existing_run.inputs.get("agent_id")
                    if not isinstance(gov_domain, str):
                        gov_domain = existing_run.inputs.get("domain")
            if not self._check_governance_gate(gov_agent, domain=gov_domain if isinstance(gov_domain, str) else None):
                return
            started = dispatcher.resume(run_id, body, actor=verified)
            self._send(202, started, {"Location": f"/runs/{run_id}"})

        def _fork(self, run_id: str, body: dict) -> None:
            if dispatcher is None:
                raise _Refused(403, DISPATCH_OFF)
            gov_agent = body.get("agent_id")
            gov_domain = body.get("domain")
            if not isinstance(gov_agent, str):
                with contextlib.closing(store_factory()) as store:
                    existing_run = store.get_run(run_id)
                if existing_run is not None and isinstance(existing_run.inputs, dict):
                    gov_agent = existing_run.inputs.get("agent_id")
                    if not isinstance(gov_domain, str):
                        gov_domain = existing_run.inputs.get("domain")
            if not self._check_governance_gate(gov_agent, domain=gov_domain if isinstance(gov_domain, str) else None):
                return
            forked = dispatcher.fork(run_id, body)
            self._send(202 if forked["started"] else 201, forked, {"Location": f"/runs/{forked['run_id']}"})

        def _effects(self, run_id: str, query: dict) -> None:
            if set(query) - {"limit"} or any(len(v) != 1 for v in query.values()):
                raise _Refused(400, "the query takes limit, once")
            limit = _int(query["limit"][0], "limit", 1, 500) if "limit" in query else 200
            with contextlib.closing(store_factory()) as store:
                run = store.get_run(run_id)
                if run is None:
                    raise _Refused(404, "no such run")
                try:
                    effects = store.effects(run_id, limit)
                except AttributeError:
                    effects = []
                children = getattr(store, "child_runs", lambda _r: [])(run_id)
            self._send(200, {"run_id": run_id, "parent_run_id": run.parent_run_id, "count": len(effects),
                             "limit": limit, "effects": effects, "child_runs": children[:200]})

        def _messages(self, run_id: str, query: dict) -> None:
            """Spec 0057: a run's messages, oldest first (direction in, out or both; a channel; unacked only)."""
            if set(query) - {"direction", "channel", "unacked", "limit"} or any(len(v) != 1 for v in query.values()):
                raise _Refused(400, "the query takes direction, channel, unacked and limit, each once")
            direction = query.get("direction", ["both"])[0]
            if direction not in ("in", "out", "both"):
                raise _Refused(400, "direction is in, out or both")
            unacked = query.get("unacked", ["false"])[0]
            if unacked not in ("true", "false"):
                raise _Refused(400, "unacked is true or false")
            limit = _int(query["limit"][0], "limit", 1, 200) if "limit" in query else 100
            channel = query["channel"][0] if "channel" in query else None
            with contextlib.closing(store_factory()) as store:
                if store.get_run(run_id) is None:
                    raise _Refused(404, "no such run")
                try:
                    rows = store.agent_messages(run_id, direction=direction, channel=channel,
                                                unacked=unacked == "true", limit=limit)
                except CheckpointError as exc:
                    if "schema loop" in str(exc) or "apply sql" in str(exc):
                        raise
                    raise _Refused(400, str(exc)) from None
            self._send(200, {"run_id": run_id, "direction": direction, "count": len(rows), "limit": limit,
                             "messages": rows})

        def _send_message(self, run_id: str, body: dict) -> None:
            """Spec 0057: this run sends another a typed message, once (201 new, 200 sent before)."""
            allowed = {"to_run_id", "payload", "channel", "message_type", "from_agent", "to_agent", "in_reply_to", "key"}
            if set(body) - allowed or "to_run_id" not in body or "payload" not in body:
                raise _Refused(400, 'the body is {"to_run_id", "payload": {...}, "channel"?, "message_type"?, '
                                    '"from_agent"?, "to_agent"?, "in_reply_to"?, "key"?}')
            key = body.get("key")
            if key is not None and (not isinstance(key, str) or not 1 <= len(key) <= 128):
                raise _Refused(400, "key is 1 to 128 characters")
            with contextlib.closing(store_factory()) as store:
                for rid in (run_id, body["to_run_id"]):
                    if not isinstance(rid, str) or not RUN_ID.match(rid) or store.get_run(rid) is None:
                        raise _Refused(404, "no such run")
                try:
                    row, created = store.send_agent_message(
                        run_id, body["to_run_id"], body["payload"], channel=body.get("channel", "default"),
                        message_type=body.get("message_type", "note"), from_agent=body.get("from_agent"),
                        to_agent=body.get("to_agent"), in_reply_to=body.get("in_reply_to"), key=key)
                except CheckpointError as exc:
                    if "apply sql" in str(exc):
                        raise
                    raise _Refused(400, str(exc)) from None
            self._send(201 if created else 200, {**row, "created": created})

        def _ack(self, run_id: str, message_id: str) -> None:
            with contextlib.closing(store_factory()) as store:
                if store.get_run(run_id) is None:
                    raise _Refused(404, "no such run")
                try:
                    done = store.ack_agent_message(message_id, run_id)
                except CheckpointError as exc:
                    if "apply sql" in str(exc):
                        raise
                    raise _Refused(404, "no such message to this run") from None
                row = store.get_agent_message(message_id)
            self._send(200, {**row, "acked": done})

        def _compose(self, body: dict) -> None:
            """Spec 0057: POST /graphs/compose, a loop specification to a validated graph and its PR draft. Writes
            nothing: `loop-engine compose` writes the file."""
            from .composer import ComposeError, compose, pr_draft

            try:
                graph = compose(body)
            except ComposeError as exc:
                return self._send(422, {"error": "the specification makes no valid graph", "valid": False,
                                        "problems": exc.problems[:50]})
            self._send(200, {"valid": True, "graph": graph, "pr_draft": pr_draft(graph, body), "written": False})

        def _reclaim(self, run_id: str, body: dict) -> None:
            if dispatcher is None:
                raise _Refused(403, DISPATCH_OFF)
            self._send(200, dispatcher.reclaim(run_id, body))

        def _heartbeat(self, run_id: str, body: dict) -> None:
            owner, ttl = body.get("lease_owner"), body.get("ttl_seconds", LEASE_TTL)
            if set(body) - {"lease_owner", "ttl_seconds"} or not isinstance(owner, str) or not LEASE_OWNER.match(owner):
                raise _Refused(400, 'the body is {"lease_owner": "<1 to 128 letters, digits, . _ : ->", "ttl_seconds"?}')
            if type(ttl) is not int or not LEASE_TTL_MIN <= ttl <= LEASE_TTL_MAX:
                raise _Refused(400, f"ttl_seconds is a whole number from {LEASE_TTL_MIN} to {LEASE_TTL_MAX}")
            with contextlib.closing(store_factory()) as store:
                if store.get_run(run_id) is None:
                    raise _Refused(404, "no such run")
                try:
                    lease = store.take_lease(run_id, owner, ttl)
                except LeaseHeld:
                    return self._send(409, {"error": "another controller holds the run's lease", "reason": "lease_held"})
                except RunNotOpen:
                    return self._send(409, {"error": "the run is not open; it takes no lease", "reason": "run_not_open"})
            self._send(200, {"run_id": run_id, "lease": lease})

        # --- the workbench (spec 0035) -------------------------------------------------------------------------------

        def _operator_data(self, method: str, rest: list[str], query: str) -> None:
            rules = rest == ["operator-rules"]
            if method not in ("GET", "POST") or (not rules and (method == "GET") != (rest == ["ideas"])):
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            actor = canonical_operator_id(self._workbench_actor())  # SPEC-0129: web:<u> and mcp:<u> share one profile
            params = urllib.parse.parse_qs(query, keep_blank_values=True)
            profile = rules and query == "view=profile" and not self._mcp_only
            allowed = {"view"} if profile else {"scope"} if rules else {"disposition", "offset"}
            if (method == "POST" and query) or params.keys() - allowed or any(len(v) != 1 for v in params.values()):
                raise _Refused(400, "unexpected or repeated query parameter")
            if method == "POST":
                body = self._body(WORKBENCH_MAX_BODY)
                with contextlib.closing(workbench_factory()) as store:
                    if rules and body.get("action") == "test":  # SPEC-0128: reads the active gates, writes nothing
                        return self._send(200, store.check_reply(actor, body))
                    result = store.change_rule(actor, body) if rules else store.commit_idea_batch(actor, body)
                return self._send(201 if not rules or body["action"] == "propose" else 200, result)
            with contextlib.closing(workbench_factory()) as store:
                if rules:
                    result = store.active_rules(actor, params.get("scope", ["*"])[0], profile=profile)
                else:
                    offset = params.get("offset", ["0"])[0]
                    if not re.fullmatch(r"[0-9]{1,9}", offset):
                        raise _Refused(400, "invalid offset")
                    result = store.list_ideas(actor, params.get("disposition", [None])[0], int(offset))
            return self._send(200, result)

        def _workbench(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PUT", "PATCH") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True  # a body a GET or DELETE never reads must not reach the next request
            if len(rest) > 3 or not rest or not all(rest):
                raise _Refused(404, "not found")
            if rest == ["operator-rules", "compare"]:
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                if query:
                    raise _Refused(400, "unexpected query parameter")
                if workbench_factory is None or chat is None:
                    raise _Refused(503, CHAT_OFF)
                actor = canonical_operator_id(self._workbench_actor())
                body = self._body(WORKBENCH_MAX_BODY)
                with contextlib.closing(workbench_factory()) as store:
                    try:
                        result = chat.compare(store, body, actor)
                    except ChatRefused as exc:
                        return self._send(exc.status, {"ok": False, "error": exc.detail, "code": exc.code})
                return self._send(200, result)
            if rest in (["operator-rules"], ["ideas"], ["ideas", "batch"]):
                return self._operator_data(method, rest, query)
            route = (rest[0], len(rest) >= 2, rest[2] if len(rest) == 3 else None)
            methods = WORKBENCH_ROUTES.get(route)
            if methods is None:
                raise _Refused(404, "not found")
            if method not in methods:
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if query and rest[0] != "changes":
                raise _Refused(400, "the workbench paths take no query")
            try:
                self._actor = check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            self._query = query
            collection = rest[0]
            key = None
            if len(rest) >= 2:
                key = urllib.parse.unquote(rest[1])
                if collection == "models":
                    check_model_id(key)
                elif collection == "plugins":
                    check_plugin_id(key)
                else:
                    check_slug(key, {"agents": "agent_id", "providers": "provider_id"}.get(collection, "id"))
            if collection == "chat" and chat is None:
                raise _Refused(503, CHAT_OFF)
            limit = CHAT_MAX_BODY if collection == "chat" else WORKBENCH_MAX_BODY
            body = self._body(limit) if method in ("POST", "PUT", "PATCH") else None
            with contextlib.closing(workbench_factory()) as store:
                status, answer, extra = getattr(self, f"_wb_{collection}")(store, method, key, body, route[2])
            self._send(status, answer, extra)

        # --- the secret vault (spec 0045) -----------------------------------------------------------------------------

        def _secrets(self, method: str, rest: list[str], query: str) -> None:
            if method != "POST" and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if rest == ["status"]:
                allowed = ("GET",)
            elif rest == []:
                allowed = ("POST",)
            elif len(rest) == 2 and all(rest):
                allowed = ("DELETE",)
            elif len(rest) == 3 and rest[0] and rest[1] and rest[2] == "reveal":
                allowed = ("POST",)
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if query:
                raise _Refused(400, "the secret vault's paths take no query")
            if len(rest) == 3:
                return self._reveal_secret(rest[0], rest[1])
            try:
                actor = check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            current = vault if vault is not None else secret_vault.default_vault()
            if method == "GET":
                return self._send(200, current.status())
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)  # a write is audited, so it needs the change trail
            if method == "POST":
                body = self._body()
                if set(body) != {"namespace", "slug", "value"}:
                    raise _Refused(400, 'the body is {"namespace", "slug", "value"} and nothing else')
                namespace, slug = body["namespace"], body["slug"]
            else:
                namespace, slug = (urllib.parse.unquote(p) for p in rest)
            secret_vault.check_namespace(namespace)
            secret_vault.check_slug(slug)
            with contextlib.closing(workbench_factory()) as store, store._tx():
                # The trail's row and the write together: a write the vault refuses rolls the row back.
                if method == "POST":
                    store.record_secret_change(namespace, slug, "updated", actor=actor)
                    answer = current.put(namespace, slug, body["value"])
                else:
                    store.record_secret_change(namespace, slug, "deleted", actor=actor)
                    answer = current.delete(namespace, slug)
            if method == "POST":
                return self._send(201, answer)
            self._send(200, answer)

        def _reveal_secret(self, namespace: str, slug: str) -> None:
            """Spec 0084: one stored value, to a person only. The web app sends X-Central-Hub-Reveal: human and its
            signed-in admin's actor after its own checks (same origin, OIDC session, admin group); a caller without
            both is refused before the vault is touched. The trail row and the log line name the actor and the
            reference, never the value or its hint."""
            if self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True  # a reveal takes no body; any sent stays unread
            if (self.headers.get(REVEAL_HEADER) or "").strip() != "human":
                self.close_connection = True
                return self._send(403, {"error": "a secret is revealed only to a person, through the web app",
                                        "code": "human_reveal_required"})
            reveal_secret_token = os.environ.get(REVEAL_TOKEN_ENV, "").strip()
            if reveal_secret_token:
                given_reveal = (self.headers.get(REVEAL_TOKEN_HEADER) or "").strip()
                if not given_reveal or not hmac.compare_digest(given_reveal.encode("utf-8"), reveal_secret_token.encode("utf-8")):
                    self.close_connection = True
                    return self._send(403, {"error": "a secret is revealed only to the web app's reveal token",
                                            "code": "human_reveal_token_required"})
            raw_actor = self.headers.get(ACTOR_HEADER)
            if raw_actor is None or not raw_actor.strip():
                raise _Refused(400, f"a reveal needs {ACTOR_HEADER}")
            try:
                actor = check_change_actor(raw_actor)
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            if actor.lower().startswith(NON_HUMAN_ACTOR_PREFIXES):
                self.close_connection = True
                return self._send(403, {"error": "a secret is revealed only to a person, never an MCP or agent actor",
                                        "code": "human_reveal_required"})
            namespace, slug = urllib.parse.unquote(namespace), urllib.parse.unquote(slug)
            ref = secret_vault.secret_ref(namespace, slug)
            current = vault if vault is not None else secret_vault.default_vault()
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)  # a reveal is audited, so it needs the change trail
            with contextlib.closing(workbench_factory()) as store, store._tx():
                # The trail's row and the read together: a reveal the vault refuses leaves no row.
                store.record_secret_change(namespace, slug, "executed", actor=actor)
                answer = current.reveal(namespace, slug)
            logger.info("secret revealed: %s by %s", ref, actor)
            self._send(200, answer)

        # --- spec 0058: a box's own token ------------------------------------------------------------------------------

        def _box_forbidden(self, code: str, detail: str) -> None:
            self.close_connection = True
            self._send(403, {"error": detail, "code": code})

        def _box_route(self, method: str, parts: list[str], query: str) -> None:
            claims = self._box_claims or {}
            if method != "POST" and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if parts[:1] == ["runs"] and len(parts) == 2 and method == "GET":  # work:read, its own run only
                if "work:read" not in claims["scopes"]:
                    return self._box_forbidden("box_token_scope", "the box token has no work:read scope")
                if claims["run_id"] is None or urllib.parse.unquote(parts[1]) != claims["run_id"]:
                    return self._box_forbidden("box_token_wrong_run", "a box token reads its own run only")
                self._box_alive(claims)
                return self._detail(claims["run_id"])
            if parts[:2] != ["workbench", "boxes"] or len(parts) not in (3, 4) or not parts[2]:
                return self._box_forbidden("box_token_route", "a box token reaches its own box's heartbeat, events and"
                                           " read, and its own run's read, only")
            scope = BOX_TOKEN_ROUTES.get((method, parts[3] if len(parts) == 4 else None))
            if scope is None:
                return self._box_forbidden("box_token_route", "a box token reaches its own box's heartbeat, events and"
                                           " read, and its own run's read, only")
            if scope not in claims["scopes"]:
                return self._box_forbidden("box_token_scope", f"the box token has no {scope} scope")
            if urllib.parse.unquote(parts[2]) != claims["box_id"]:
                return self._box_forbidden("box_token_wrong_box", "a box token reaches its own box only")
            if query and scope != "box:read":
                raise _Refused(400, "the box's heartbeat and events take no query")
            body = self._body() if method == "POST" else None
            self._box_alive(claims)
            with contextlib.closing(workbench_factory()) as store:  # type: ignore[misc]
                if scope == "box:heartbeat":
                    if body:
                        raise _Refused(400, "the body is {} and nothing else")
                    return self._send(200, boxes.heartbeat(store, claims["box_id"], claims))
                if scope == "box:events":
                    return self._send(200, boxes.post_events(store, claims["box_id"], body))
                return self._send(200, boxes.detail(store, claims["box_id"], **_box_reads(query)))

        def _box_alive(self, claims: dict) -> None:
            """The token's box still exists, is the token's agent's and has not ended: else 401 (revoked at stop)."""
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            from .box_live import get_box

            with contextlib.closing(workbench_factory()) as store:
                box = get_box(store, claims["box_id"])
            if box is None or box["agent_id"] != claims["agent_id"] or box["status"] not in BOX_ACTIVE:
                self.close_connection = True
                raise _BoxTokenEnded()

        # --- spec 0058: WebSockets ---------------------------------------------------------------------------------------

        def _wants_upgrade(self) -> bool:
            return self.headers.get("Upgrade", "").lower() == "websocket"

        def _upgrade(self) -> ws.Reader:
            """Answer a client's RFC 6455 handshake (101) and hand back a reader on the connection; 400 if it is wrong."""
            if "upgrade" not in self.headers.get("Connection", "").lower() \
                    or self.headers.get("Sec-WebSocket-Version") != "13":
                raise _Refused(400, "a WebSocket handshake needs Connection: Upgrade and Sec-WebSocket-Version: 13")
            try:
                key = ws.check_key(self.headers.get("Sec-WebSocket-Key"))
            except ws.WsError:
                raise _Refused(400, "Sec-WebSocket-Key is 16 bytes of base64") from None
            self.close_connection = True
            self.connection.sendall(ws.server_answer(key))
            self.log_request(101)
            # Frames a client sent at once may sit in rfile's buffer; take them, then read the socket itself (a timed-out
            # socket file refuses every later read, and the relays wait with timeouts).
            self.connection.setblocking(False)
            try:
                early = self.rfile.read1(65_536) or b""
            except OSError:
                early = b""
            finally:
                self.connection.settimeout(None)
            reader = ws.Reader(self.connection.recv, self.connection.settimeout)
            reader.buf += early
            return reader

        def _tty(self, method: str, box_id: str, rest: list[str], query: str, actor: str) -> None:
            """POST <id>/tty opens; <id>/tty/<sid> reads (or relays, with Upgrade), writes and closes."""
            if len(rest) == 2:
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                if query:
                    raise _Refused(400, "opening a terminal takes no query")
                body = self._body()
                with contextlib.closing(workbench_factory()) as store:  # type: ignore[misc]
                    made = ttys.open(store, box_id, body, actor=actor)
                return self._send(201, made, {"Location": made["session"]["ws_path"]})
            session_id = check_session_id(urllib.parse.unquote(rest[2]))
            if method == "GET" and self._wants_upgrade():
                session = ttys.get(box_id, session_id)
                if session.status != "open":
                    raise BoxRefused(409, "session_closed", "the terminal session is closed")
                reader = self._upgrade()
                return ttys.relay(session, self.connection, reader)
            if method == "GET":
                return self._send(200, ttys.read(box_id, session_id, **_tty_reads(query)))
            if query:
                raise _Refused(400, "only a terminal's read takes a query")
            if method == "POST":
                return self._send(200, ttys.send(box_id, session_id, self._body()))
            return self._send(200, ttys.close(box_id, session_id, actor=actor))

        def _watch(self, box_id: str, query: str) -> None:
            parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
            if set(parsed) - {"snapshot"} or any(v != ["1"] for v in parsed.values()):
                raise _Refused(400, "the watch takes snapshot=1 and nothing else")
            with contextlib.closing(workbench_factory()) as store:  # type: ignore[misc]
                if self._wants_upgrade():
                    box = watch.ready_box(store, box_id)
                else:
                    return self._send(200, watch.status(store, box_id, snapshot="snapshot" in parsed))
            reader = self._upgrade()
            watch.relay(box, self.connection, reader)

        # --- the boxes (spec 0046) -----------------------------------------------------------------------------------

        def _boxes(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "DELETE") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if rest in ([], ["status"]) or (len(rest) == 1 and rest[0]):
                allowed = ("GET", "POST") if rest == [] else ("GET",)
            elif len(rest) == 2 and rest[0] and rest[1] in ("exec", "stop", "tty", "heartbeat", "events"):
                allowed = ("POST",)
            elif len(rest) == 2 and rest[0] and rest[1] == "watch":
                allowed = ("GET",)
            elif len(rest) == 3 and rest[0] and rest[1] == "tty" and rest[2]:
                allowed = ("GET", "POST", "DELETE")
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if len(rest) == 2 and rest[1] in ("heartbeat", "events"):  # spec 0058: the box's own lines only
                return self._box_forbidden("box_token_required", "a box's heartbeat and events come with its own token")
            if query and not (method == "GET" and rest != ["status"]):
                raise _Refused(400, "only the box list and a box's read take a query")
            try:
                actor = check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            if len(rest) >= 2 and rest[1] in ("tty", "watch"):  # spec 0058
                box_id = check_box_id(urllib.parse.unquote(rest[0]))
                if rest[1] == "watch":
                    return self._watch(box_id, query)
                return self._tty(method, box_id, rest, query, actor)
            box_id = check_box_id(urllib.parse.unquote(rest[0])) if rest and rest != ["status"] else None
            body = self._body() if method == "POST" else None
            with contextlib.closing(workbench_factory()) as store:
                if rest == ["status"]:
                    return self._send(200, {**boxes.status(store), "tty_transport": ttys.mode})
                if box_id is None and method == "GET":
                    return self._send(200, boxes.list_boxes(store, **_box_filters(query)))
                if box_id is None:
                    if isinstance(body, dict) and not self._check_governance_gate(body.get("agent_id")):
                        return
                    made = boxes.launch(store, body, actor=actor)
                    return self._send(201, made, {"Location": f"/workbench/boxes/{made['box']['box_id']}"})
                if len(rest) == 1:
                    return self._send(200, boxes.detail(store, box_id, **_box_reads(query)))
                if rest[1] == "exec":
                    return self._send(200, boxes.exec(store, box_id, body, actor=actor))
                if body:
                    raise _Refused(400, "the body is {} and nothing else")
                stopped = boxes.stop(store, box_id, actor=actor)
            ttys.close_box(box_id)  # spec 0058: a stopped box's terminals close with it
            return self._send(200, stopped)

        # --- scheduled triggers (spec 0047) --------------------------------------------------------------------------

        def _schedules(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PATCH") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if rest == []:
                allowed = ("GET", "POST")
            elif len(rest) == 1 and rest[0]:
                allowed = ("PATCH", "DELETE")
            elif len(rest) == 2 and rest[0] and rest[1] == "trigger":
                allowed = ("POST",)
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if query:
                raise _Refused(400, "the schedule paths take no query")
            try:
                actor = check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            schedule_id = check_schedule_id(urllib.parse.unquote(rest[0])) if rest else None
            body = self._body() if method in ("POST", "PATCH") else None
            with contextlib.closing(workbench_factory()) as store:
                if schedule_id is None and method == "GET":
                    return self._send(200, schedules.listing(store))
                if schedule_id is None:
                    made = schedules.create(store, body, actor=actor)
                    return self._send(201, {"schedule": made}, {"Location": f"/workbench/schedules/{made['schedule_id']}"})
                if method == "PATCH":
                    return self._send(200, {"schedule": schedules.update(store, schedule_id, body, actor=actor)})
                if method == "DELETE":
                    return self._send(200, schedules.delete(store, schedule_id, actor=actor))
                if body:
                    raise _Refused(400, "the body is {} and nothing else")
                return self._send(202, schedules.trigger(store, schedule_id, actor=actor))

        # --- skill sources (spec 0049) --------------------------------------------------------------------------------

        def _skill_sources(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PATCH") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if rest == []:
                allowed = ("GET", "POST")
            elif len(rest) == 1 and rest[0]:
                allowed = ("PATCH", "DELETE")
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if query:
                raise _Refused(400, "the skill source paths take no query")
            try:
                actor = check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            source_id = check_source_id(urllib.parse.unquote(rest[0])) if rest else None
            body = self._body() if method in ("POST", "PATCH") else None
            with contextlib.closing(workbench_factory()) as store:
                if source_id is None and method == "GET":
                    return self._send(200, sources.listing(store))
                if source_id is None:
                    made = sources.create(store, body, actor=actor)
                    return self._send(201, {"skill_source": made},
                                      {"Location": f"/workbench/skill-sources/{made['source_id']}"})
                if method == "PATCH":
                    return self._send(200, {"skill_source": sources.update(store, source_id, body, actor=actor)})
                return self._send(200, sources.delete(store, source_id, actor=actor))

        # --- studio dashboards (spec 0080) -----------------------------------------------------------------------------

        def _studio_dashboards(self, method: str, rest: list[str], query: str) -> None:
            if method != "PUT" and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if rest == []:
                allowed: tuple[str, ...] = ("GET",)
            elif len(rest) == 1 and rest[0]:
                allowed = ("GET", "PUT", "DELETE")
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if query:
                raise _Refused(400, "the studio dashboard paths take no query")
            actor = self._workbench_actor()
            dashboard_id = urllib.parse.unquote(rest[0]) if rest else None
            body = self._body(STUDIO_PAYLOAD_MAX + 4096) if method == "PUT" else None
            with contextlib.closing(workbench_factory()) as store:
                if dashboard_id is None:
                    return self._send(200, dashboards.listing(store))
                if method == "GET":
                    return self._send(200, {"dashboard": dashboards.get(store, dashboard_id)})
                if method == "PUT":
                    saved, created = dashboards.put(store, dashboard_id, body, actor=actor)
                    return self._send(201 if created else 200, {"dashboard": saved})
                return self._send(200, dashboards.delete(store, dashboard_id))

        # --- event-driven feature intake (W26-S1) ----------------------------------------------------------------------

        def _open_x_radar_store(self) -> Any:
            if x_radar_factory is not None:
                return x_radar_factory()
            if pg_dsn:
                from .pg_stores import PgXRadarStore

                return PgXRadarStore(pg_dsn, env_name=pg_dsn_env)
            db_path = _resolve_x_radar_db_path()
            db_path.parent.mkdir(parents=True, exist_ok=True)
            return XRadarStore(db_path)

        def _tools_fetch_page(self, method: str, query: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            if query:
                raise _Refused(400, "POST /api/v1/tools/fetch-page takes no query")
            self._verified_actor()
            body = self._body(limit=WORKBENCH_MAX_BODY)
            if not isinstance(body, dict):
                raise _Refused(400, "body must be a JSON object")
            url_str = str(body.get("url") or "").strip()
            if not url_str:
                raise _Refused(400, "url is required")
            from .safe_fetch import FetchError, safe_fetch

            try:
                page = safe_fetch(url_str)
            except FetchError as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(
                200,
                {
                    "url": page.url,
                    "status": page.status,
                    "content_type": page.content_type,
                    "sanitized_text": page.sanitized_text,
                    "sanitization": page.sanitization,
                    "truncated": page.truncated,
                    "content_sha256": page.content_sha256,
                },
            )

        def _x_radar(self, method: str, rest: list[str], query: str) -> None:
            if rest == []:
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                qs = urllib.parse.parse_qs(query, keep_blank_values=True)
                unknown = set(qs) - {"bucket", "limit"}
                if unknown or any(len(v) != 1 for v in qs.values()):
                    raise _Refused(400, "GET /api/v1/radar/x accepts optional bucket and limit")
                bucket = (qs.get("bucket", ["all"])[0] or "all").strip().lower()
                if bucket not in ("signal", "overlap", "noise", "all"):
                    raise _Refused(400, "bucket must be signal, overlap, noise, or all")
                limit = _int(qs["limit"][0], "limit", 1, 200) if "limit" in qs else 50
                with contextlib.closing(self._open_x_radar_store()) as store:
                    items = store.list_items(bucket=bucket, limit=limit)
                    counts = _x_radar_counts(store)
                return self._send(200, {"items": items, "counts": counts})

            if rest == ["ingest"]:
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                if query:
                    raise _Refused(400, "POST /api/v1/radar/x/ingest takes no query")
                self._verified_actor()
                body = self._body(limit=SIGNALS_MAX_BODY)
                if not isinstance(body, dict):
                    raise _Refused(400, "body must be a JSON object")
                entries: list[str | dict[str, Any]] = []
                if isinstance(body.get("url"), str) and body["url"].strip():
                    entries.append(body["url"].strip())
                if "urls" in body:
                    if not isinstance(body["urls"], list) or not all(isinstance(u, str) for u in body["urls"]):
                        raise _Refused(400, "urls must be a list of strings")
                    entries.extend(u.strip() for u in body["urls"] if u.strip())
                for key in ("bookmarks", "items"):
                    if key in body:
                        raw_list = body[key]
                        if not isinstance(raw_list, list) or not all(
                            isinstance(x, (dict, str)) for x in raw_list
                        ):
                            raise _Refused(400, f"{key} must be a list of objects or strings")
                        entries.extend(raw_list)
                raw_text = body.get("text") if isinstance(body.get("text"), str) else body.get("raw")
                if isinstance(raw_text, str) and raw_text.strip() and not entries:
                    entry_obj: dict[str, Any] = {"text": raw_text.strip()}
                    if isinstance(body.get("author"), str) and body["author"].strip():
                        entry_obj["author"] = body["author"].strip()
                    if isinstance(body.get("handle"), str) and body["handle"].strip():
                        entry_obj["handle"] = body["handle"].strip()
                    entries.append(entry_obj)
                if not entries:
                    raise _Refused(400, "provide url, urls, text, raw, bookmarks, or items")
                if len(entries) > 100:
                    raise _Refused(400, "at most 100 entries per ingest request")

                offline_flag = body.get("offline")
                fetch_live_flag = body.get("fetch_live")
                fetch_remote_flag = body.get("fetch_remote")
                if offline_flag is not None and not isinstance(offline_flag, bool):
                    raise _Refused(400, "offline must be a boolean")
                if fetch_live_flag is not None and not isinstance(fetch_live_flag, bool):
                    raise _Refused(400, "fetch_live must be a boolean")
                if fetch_remote_flag is not None and not isinstance(fetch_remote_flag, bool):
                    raise _Refused(400, "fetch_remote must be a boolean")
                if offline_flag is True or fetch_live_flag is False or fetch_remote_flag is False:
                    fetch_remote = False
                else:
                    fetch_remote = True

                existing_titles: list[str] = []
                raw_titles = body.get("existing_titles")
                if isinstance(raw_titles, list):
                    existing_titles = [str(t) for t in raw_titles if t]
                else:
                    brain_db = resolve_brain_db_path()
                    if brain_db.exists():
                        try:
                            seed_q = " ".join(
                                str(e if isinstance(e, str) else e.get("text") or e.get("full_text") or "")
                                for e in entries[:5]
                            )[:240]
                            if seed_q.strip():
                                with HubBrain(brain_db) as brain:
                                    bresp = brain.search(seed_q, limit=15, hybrid=False)
                                    existing_titles = [
                                        str(r.get("title") or "") for r in bresp.to_dict().get("results", []) if r.get("title")
                                    ]
                        except (OSError, ValueError, sqlite3.Error):
                            existing_titles = []

                prefs_arg: dict[str, Any] = {}
                if isinstance(body.get("preferences"), dict):
                    prefs_arg = body["preferences"]
                else:
                    try:
                        payload = _prefs().get_payload()
                        suppress = []
                        for it in (payload.get("dislikes") or []):
                            if isinstance(it, dict) and it.get("text"):
                                raw_term = str(it.get("text") or "").strip()
                                if raw_term.lower().startswith("x-radar dismissed:"):
                                    raw_term = raw_term[len("x-radar dismissed:"):].strip()
                                if raw_term:
                                    suppress.append(raw_term)
                        boost = [
                            str(it.get("text") or "").strip()
                            for it in (payload.get("likes") or [])
                            if isinstance(it, dict) and it.get("text")
                        ]
                        prefs_arg = {"boost_terms": boost, "suppress_terms": suppress}
                    except Exception:
                        prefs_arg = {}

                cards: list[dict[str, Any]] = []
                with contextlib.closing(self._open_x_radar_store()) as store:
                    for entry in entries:
                        cards.append(
                            distill_x_item(
                                entry,
                                store=store,
                                existing_titles=existing_titles,
                                preferences=prefs_arg,
                                fetch_remote=fetch_remote,
                            )
                        )
                    counts = _x_radar_counts(store)
                return self._send(
                    200,
                    {
                        "items": cards,
                        "ingested": len(cards),
                        "counts": counts,
                        "offline": not fetch_remote,
                    },
                )

            if len(rest) == 2 and rest[0] and rest[1] == "action":
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                if query:
                    raise _Refused(400, "POST /api/v1/radar/x/{item_id}/action takes no query")
                actor = self._verified_actor()
                item_id = urllib.parse.unquote(rest[0]).strip()
                body = self._body(limit=WORKBENCH_MAX_BODY)
                if not isinstance(body, dict):
                    raise _Refused(400, "body must be a JSON object")
                action = str(body.get("action") or "").strip()
                if action not in ("promote_signal", "dismiss_noise", "export_markdown"):
                    raise _Refused(400, "action must be promote_signal, dismiss_noise, or export_markdown")
                with contextlib.closing(self._open_x_radar_store()) as store:
                    try:
                        updated = store.record_action(item_id, action)
                    except ValueError as exc:
                        raise _Refused(400, str(exc)) from None
                    if updated is None:
                        raise _Refused(404, "x radar item not found")
                    counts = _x_radar_counts(store)

                resp: dict[str, Any] = {"item": updated, "action": action, "counts": counts}
                if action == "export_markdown":
                    resp["markdown"] = updated.get("markdown", "")
                elif action == "promote_signal":
                    intake_result = None
                    if intake_factory is not None:
                        try:
                            with contextlib.closing(intake_factory()) as istore:
                                intake_result = istore.submit(
                                    {
                                        "title": str(updated.get("title") or "X Signal")[:200],
                                        "prompt": f"{updated.get('summary') or ''}\n\nSource: {updated.get('url') or ''}".strip()[:8000],
                                        "source_harness": "x-radar",
                                        "priority": "p2",
                                        "tags": ["x-radar", "signal"],
                                    },
                                    actor=actor,
                                )
                        except IntakeInvalid:
                            intake_result = None
                    resp["intake"] = intake_result
                    _emit_trigger_safe(
                        "signal.created",
                        {
                            "source": "x-radar",
                            "item_id": item_id,
                            "title": str(updated.get("title") or "X Signal")[:200],
                        },
                        actor=actor or "x-radar",
                    )
                elif action == "dismiss_noise":
                    pref_result = None
                    try:
                        pref_result = _prefs().upsert_item(
                            {
                                "bucket": "dislikes",
                                "text": f"x-radar dismissed: {str(updated.get('title') or item_id)[:180]}",
                                "scope": "x-radar",
                                "route": "/radar",
                            }
                        )
                    except Exception:
                        pref_result = None
                    resp["preference_feedback"] = pref_result
                return self._send(200, resp)

            raise _Refused(404, "not found")

        def _intake(self, method: str, query: str) -> None:
            if method != "POST" and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if method not in ("GET", "POST"):
                raise _Refused(405, "method not allowed")
            if intake_factory is None:
                raise _Refused(503, "feature intake is off: serve was started without an intake store")
            if method == "POST":
                actor = self._verified_actor()
                body = self._body(limit=MAX_BODY)
                try:
                    with contextlib.closing(intake_factory()) as store:
                        result = store.submit(body, actor=actor)
                except IntakeInvalid as exc:
                    raise _Refused(400, str(exc)) from None
                _emit_trigger_safe(
                    "signal.created",
                    {
                        "source": str(body.get("source_harness") or "intake")[:64],
                        "title": str(body.get("title") or "")[:200],
                        "intake_id": str(result.get("id") or result.get("intake_id") or ""),
                    },
                    actor=actor or "intake",
                )
                return self._send(201, result)
            params = urllib.parse.parse_qs(query, keep_blank_values=True)
            unknown = set(params) - {"status", "source_harness", "limit"}
            if unknown or any(len(v) != 1 for v in params.values()):
                raise _Refused(400, "the query takes status, source_harness and limit, once each")
            status = params.get("status", [None])[0]
            source_harness = params.get("source_harness", [None])[0]
            limit = _int(params["limit"][0], "limit", 1, 200) if "limit" in params else 50
            try:
                with contextlib.closing(intake_factory()) as store:
                    result = store.list_items(status=status, source_harness=source_harness, limit=limit)
            except IntakeInvalid as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(200, result)

        # --- live capability manifest & tool mastery (W27-S3) ----------------------------------------------------------

        def _capabilities_manifest(self, method: str, query: str) -> None:
            if method != "GET":
                raise _Refused(405, "method not allowed")
            if query:
                raise _Refused(400, "GET /api/v1/capabilities/manifest takes no query")
            errors: list[str] = []
            try:
                packs_list = list_packs()
            except PackValidationError as exc:
                packs_list = []
                errors.append(f"packs: {exc}")
            connectors_list: list[dict[str, Any]] = []
            if workbench_factory is not None:
                try:
                    with contextlib.closing(workbench_factory()) as wb:
                        connectors_list = [
                            {
                                "id": c.get("id"),
                                "name": c.get("name"),
                                "kind": c.get("kind"),
                                "enabled": bool(c.get("enabled", True)),
                                "status": c.get("status"),
                            }
                            for c in wb.list_connectors()
                        ]
                except Exception as exc:
                    connectors_list = []
                    errors.append(f"connectors: {type(exc).__name__}")
            mastery_cards: list[dict[str, Any]] = []
            if mastery_factory is not None:
                try:
                    with contextlib.closing(mastery_factory()) as ms:
                        mastery_cards = ms.list_cards(limit=200)
                except Exception as exc:
                    mastery_cards = []
                    errors.append(f"mastery_cards: {type(exc).__name__}")
            manifest = {
                "schema_version": "1",
                "degraded": bool(errors),
                "errors": errors,
                "memory_providers": ["http_facade", "sqlite"],
                "packs": [
                    {
                        "id": p.get("id"),
                        "name": p.get("name"),
                        "version": p.get("version"),
                        "license": p.get("license"),
                    }
                    for p in packs_list
                ],
                "connectors": connectors_list,
                "flags": {
                    "equipped": {
                        "memory_providers": True,
                        "packs": bool(packs_list),
                        "connectors": bool(connectors_list),
                    },
                    "available": {
                        "memory_providers": True,
                        "packs": True,
                        "connectors": workbench_factory is not None,
                        "mastery_runner": mastery_factory is not None,
                    },
                    "evaluated": {
                        "mastery_cards": len(mastery_cards),
                        "tools": sorted({str(c["tool_name"]) for c in mastery_cards if c.get("tool_name")}),
                    },
                },
            }
            return self._send(200, _scrub_secrets(manifest))

        def _mastery(self, method: str, rest: list[str], query: str) -> None:
            if mastery_factory is None:
                raise _Refused(503, "tool mastery runner is off: serve was started without a mastery store")
            if rest == ["plan"]:
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                body = self._body(limit=MAX_BODY)
                try:
                    with contextlib.closing(mastery_factory()) as ms:
                        card = ms.plan(
                            body.get("tool_name", ""),
                            source_url=body.get("source_url"),
                            description=body.get("description"),
                            capabilities=body.get("capabilities"),
                            verdict=body.get("verdict", "PENDING"),
                        )
                except ToolMasteryInvalid as exc:
                    raise _Refused(422, str(exc)) from None
                return self._send(201, {"card": card})
            if rest == ["cards"]:
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                params = urllib.parse.parse_qs(query, keep_blank_values=True)
                unknown = set(params) - {"tool_name", "verdict", "limit"}
                if unknown or any(len(v) != 1 for v in params.values()):
                    raise _Refused(400, "the query takes tool_name, verdict and limit, once each")
                tool_name = params.get("tool_name", [None])[0]
                verdict = params.get("verdict", [None])[0]
                limit = _int(params["limit"][0], "limit", 1, 200) if "limit" in params else 50
                try:
                    with contextlib.closing(mastery_factory()) as ms:
                        cards = ms.list_cards(tool_name=tool_name, verdict=verdict, limit=limit)
                except ToolMasteryInvalid as exc:
                    raise _Refused(422, str(exc)) from None
                return self._send(200, {"cards": cards, "count": len(cards)})
            raise _Refused(404, "not found")

        def _speedrun(self, method: str) -> None:
            if self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if method != "GET":
                raise _Refused(405, "method not allowed")
            if intake_factory is None:
                raise _Refused(503, "feature intake is off: serve was started without an intake store")
            with contextlib.closing(intake_factory()) as store:
                result = store.speedrun_summary()
            if step_timing_factory is not None:
                with contextlib.closing(step_timing_factory()) as ts:
                    result["timing_summary"] = ts.get_summary()
                    result["wave_spans"] = get_wave_spans_summary(ts)
            else:
                ts_store = _step_timing_store()
                result["timing_summary"] = ts_store.get_summary()
                result["wave_spans"] = get_wave_spans_summary(ts_store)
            return self._send(200, result)

        # --- high-APM speed engine (W27-S2) ---------------------------------------------------------------------------

        def _effort_route(self, method: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            body = self._body(limit=MAX_BODY)
            try:
                result = route_effort(body)
            except EffortRouterInvalid as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(200, result)

        def _prompt_compile(self, method: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            body = self._body(limit=MAX_BODY)
            try:
                packs_list = list_packs()
            except Exception:
                packs_list = []
            try:
                result = compile_prompt(body, packs=packs_list)
            except (PromptCompilerInvalid, EffortRouterInvalid) as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(200, result)

        def _studio_room_layout(self, method: str, room_id: str, query: str) -> None:
            if query:
                raise _Refused(400, "studio room layout path takes no query")
            store = pg_stores.open("studio_layout")
            try:
                if method == "GET":
                    return self._send(200, store.list_widgets(room_id))
                if method == "POST":
                    body = self._body(limit=MAX_BODY)
                    return self._send(200, store.dispatch_op(room_id, body))
            except StudioLayoutInvalid as exc:
                raise _Refused(400, str(exc)) from None
            except StudioWidgetNotFound as exc:
                raise _Refused(404, f"widget not found: {exc}") from None
            raise _Refused(405, "method not allowed")

        def _events_bus(self, method: str, query: str) -> None:
            store = _harness_events_store()
            if method == "GET":
                params = urllib.parse.parse_qs(query, keep_blank_values=True)
                unknown = set(params) - {"harness", "session_id", "after_id", "limit"}
                if unknown or any(len(v) != 1 for v in params.values()):
                    raise _Refused(400, "the query takes harness, session_id, after_id and limit, once each")
                limit = _int(params["limit"][0], "limit", 1, 200) if "limit" in params else 50
                after_id: int | None = None
                if "after_id" in params:
                    try:
                        after_id = int(params["after_id"][0])
                    except ValueError:
                        raise _Refused(400, "after_id must be a non-negative integer") from None
                    if after_id < 0 or after_id > (1 << 63) - 1:
                        raise _Refused(400, "after_id must be a non-negative 64-bit integer")
                try:
                    result = store.list_events(
                        harness=params.get("harness", [None])[0],
                        session_id=params.get("session_id", [None])[0],
                        after_id=after_id,
                        limit=limit,
                    )
                except HarnessEventInvalid as exc:
                    raise _Refused(400, str(exc)) from None
                return self._send(200, result)
            if method == "POST":
                actor = self._verified_actor()
                body = self._body(limit=MAX_BODY)
                try:
                    result = store.record_event(body, actor=actor)
                except HarnessEventInvalid as exc:
                    raise _Refused(400, str(exc)) from None
                return self._send(201, result)
            raise _Refused(405, "method not allowed")

        def _screen_takeovers(self, method: str, query: str) -> None:
            if method != "GET":
                raise _Refused(405, "method not allowed")
            if query:
                raise _Refused(400, "GET /api/v1/screens/takeovers takes no query")
            items = _screen_takeovers_store().list_active()
            return self._send(200, {"takeovers": items, "count": len(items)})

        def _screen_takeover_item(self, method: str, tile_id: str, query: str) -> None:
            if query:
                raise _Refused(400, "/api/v1/screens/{tile_id}/takeover takes no query")
            if method == "POST":
                actor = self._verified_actor() or "operator"
                content_len = int(self.headers.get("Content-Length") or "0")
                body = self._body(limit=MAX_BODY) if content_len > 0 else {}
                if not isinstance(body, dict):
                    raise _Refused(400, "body must be a JSON object")
                reason = body.get("reason", "")
                ttl_seconds = body.get("ttl_seconds")
                try:
                    record = _screen_takeovers_store().acquire(
                        tile_id,
                        actor=actor,
                        reason=reason,
                        ttl_seconds=ttl_seconds,
                    )
                except ScreenTakeoverInvalid as exc:
                    raise _Refused(400, str(exc)) from None
                try:
                    _harness_events_store().record_event(
                        {
                            "event_type": "screen_takeover",
                            "harness": "loop-engine",
                            "summary": f"screen takeover acquired on {tile_id}",
                            "metadata": {**record, "action": "acquired"},
                        },
                        actor=actor,
                    )
                except Exception:  # noqa: BLE001 - best-effort audit event
                    pass
                _emit_trigger_safe("screen.takeover.acquired", record, actor=actor)
                return self._send(200, record)
            if method == "DELETE":
                actor = self._verified_actor() or "operator"
                try:
                    released = _screen_takeovers_store().release(tile_id)
                except ScreenTakeoverInvalid as exc:
                    raise _Refused(400, str(exc)) from None
                payload = {"tile_id": tile_id, "released": released is not None, "actor": actor}
                try:
                    _harness_events_store().record_event(
                        {
                            "event_type": "screen_takeover",
                            "harness": "loop-engine",
                            "summary": f"screen takeover released on {tile_id}",
                            "metadata": {**payload, "action": "released"},
                        },
                        actor=actor,
                    )
                except Exception:  # noqa: BLE001 - best-effort audit event
                    pass
                _emit_trigger_safe("screen.takeover.released", payload, actor=actor)
                return self._send(200, payload)
            raise _Refused(405, "method not allowed")

        def _event_emit(self, method: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            if trigger_bus is None:
                raise _Refused(503, "trigger bus is off: serve was started without a trigger bus")
            actor = self._verified_actor()
            body = self._body(limit=MAX_BODY)
            if not isinstance(body, dict):
                raise _Refused(400, "body must be a JSON object")
            extra = set(body) - {"event_type", "payload", "topic", "summary", "source"}
            if extra:
                raise _Refused(400, "unknown fields are not allowed")
            raw_event_type = body.get("event_type") if body.get("event_type") is not None else body.get("topic")
            if isinstance(raw_event_type, str) and "/" in raw_event_type:
                raw_event_type = raw_event_type.replace("/", ".")
            raw_payload = body.get("payload", {})
            if raw_payload is None:
                raw_payload = {}
            if not isinstance(raw_payload, dict):
                raise _Refused(400, "payload must be a JSON object")
            payload = dict(raw_payload)
            if "summary" in body and body["summary"] is not None:
                payload.setdefault("summary", body["summary"])
            if "source" in body and body["source"] is not None:
                payload.setdefault("source", body["source"])
            try:
                result = trigger_bus.emit(
                    raw_event_type,  # type: ignore[arg-type]
                    payload,
                    actor=actor,
                )
            except TriggerBusInvalid as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(201, result)

        def _events_recent(self, method: str, query: str) -> None:
            if self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if method != "GET":
                raise _Refused(405, "method not allowed")
            if trigger_bus is None:
                raise _Refused(503, "trigger bus is off: serve was started without a trigger bus")
            params = urllib.parse.parse_qs(query, keep_blank_values=True)
            unknown = set(params) - {"event_type", "topic", "limit"}
            if unknown or any(len(v) != 1 for v in params.values()):
                raise _Refused(400, "the query takes event_type and limit, once each")
            event_type = params.get("event_type", [None])[0]
            if event_type is None:
                event_type = params.get("topic", [None])[0]
            if isinstance(event_type, str) and "/" in event_type:
                event_type = event_type.replace("/", ".")
            limit = _int(params["limit"][0], "limit", 1, 200) if "limit" in params else 50
            try:
                result = trigger_bus.list_recent(event_type=event_type, limit=limit)
            except TriggerBusInvalid as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(200, result)

        # --- passive agent box score ledger (W27-S4) -------------------------------------------------------------------

        def _receipt_run(self, method: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            if box_score_factory is None:
                raise _Refused(503, "box score ledger is off: serve was started without a box score store")
            actor = self._verified_actor()
            body = self._body(limit=MAX_BODY)
            try:
                with contextlib.closing(box_score_factory()) as store:
                    result = store.record_receipt(body, actor=actor)
            except ValueError as exc:
                raise _Refused(422, str(exc)) from None
            if trigger_bus is not None and isinstance(result.get("canary_run"), dict):
                canary = result["canary_run"]
                trigger_bus.emit("canary.triggered", canary, actor=actor or "box-score")
                with contextlib.closing(box_score_factory()) as store:
                    refreshed = store.list_canary_runs(agent_id=canary.get("agent_id"), limit=25)
                updated = next((c for c in refreshed if c.get("canary_id") == canary.get("canary_id")), None)
                if updated is not None:
                    result["canary_run"] = updated
            return self._send(201, result)

        def _agent_box_score(self, method: str, query: str) -> None:
            if method != "GET":
                raise _Refused(405, "method not allowed")
            if self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if box_score_factory is None:
                raise _Refused(503, "box score ledger is off: serve was started without a box score store")
            params = urllib.parse.parse_qs(query, keep_blank_values=True)
            unknown = set(params) - {"agent_id", "task_class", "include_stale"}
            if unknown or any(len(v) != 1 for v in params.values()):
                raise _Refused(400, "the query takes agent_id, task_class and include_stale, once each")
            agent_id = params.get("agent_id", [None])[0]
            task_class = params.get("task_class", [None])[0]
            raw_stale = params.get("include_stale", ["true"])[0].lower()
            if raw_stale in ("true", "1", "yes"):
                include_stale = True
            elif raw_stale in ("false", "0", "no"):
                include_stale = False
            else:
                raise _Refused(400, "include_stale must be true or false")
            with contextlib.closing(box_score_factory()) as store:
                result = store.get_box_scores(
                    agent_id=agent_id,
                    task_class=task_class,
                    include_stale=include_stale,
                )
            return self._send(200, result)

        # --- W58-S1a: parent->child chbx1 scope attenuation & A11 governance -----------------------------------------

        def _box_delegate(self, method: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            actor = self._verified_actor() or "operator"
            body = self._body(limit=MAX_BODY)
            parent_token = body.get("parent_token")
            parent_scopes = body.get("parent_scopes")
            requested_scopes = body.get("requested_scopes")
            box_id = body.get("box_id")
            agent_id = body.get("agent_id")
            run_id = body.get("run_id")
            ttl = body.get("ttl")
            allowed_hosts = body.get("allowed_hosts")

            tokens = boxes.tokens
            effective_agent_id = agent_id
            if (not isinstance(effective_agent_id, str) or not effective_agent_id.strip()) and tokens is not None and isinstance(parent_token, str) and parent_token:
                try:
                    parent_claims = tokens.verify(parent_token)
                    effective_agent_id = parent_claims.get("agent_id")
                except BoxTokenInvalid:
                    pass
            if not self._check_governance_gate(effective_agent_id):
                return
            if isinstance(agent_id, str) and agent_id.strip() and agent_id != effective_agent_id:
                if not self._check_governance_gate(agent_id):
                    return
            if tokens is None and isinstance(parent_scopes, list):
                # Allow scope attenuation checks even when box token minting is off if parent_scopes given.
                try:
                    child_scopes = attenuate_scopes(parent_scopes, requested_scopes)
                except BoxScopeEscalation as exc:
                    audit_id = None
                    if agent_governance_factory is not None and isinstance(agent_id, str) and agent_id.strip():
                        with contextlib.closing(agent_governance_factory()) as store:
                            ev = store.record_event(
                                agent_id.strip(),
                                "scope_escalation_denied",
                                {
                                    "box_id": box_id,
                                    "escalated_scopes": exc.escalated,
                                    "parent_scopes": exc.parent_scopes,
                                    "requested_scopes": exc.requested_scopes,
                                },
                                actor=actor,
                            )
                            audit_id = ev["event_id"]
                    return self._send(
                        403,
                        {
                            "error": "scope_escalation",
                            "detail": str(exc),
                            "escalated_scopes": exc.escalated,
                            "parent_scopes": exc.parent_scopes,
                            "audit_id": audit_id,
                        },
                    )
                except ValueError as exc:
                    raise _Refused(400, str(exc)) from None
                return self._send(
                    200,
                    {
                        "box_id": box_id,
                        "agent_id": agent_id,
                        "scopes": child_scopes,
                        "token": None,
                        "attenuated": True,
                    },
                )

            if tokens is None:
                raise _Refused(503, "box tokens are disabled: start serve with LOOP_ENGINE_BOX_TOKENS=1")
            if not isinstance(box_id, str) or not box_id:
                raise _Refused(400, "box_id is required")
            try:
                if isinstance(parent_token, str) and parent_token:
                    token, claims = tokens.mint_child(
                        parent_token,
                        box_id,
                        agent_id=agent_id if isinstance(agent_id, str) else None,
                        run_id=run_id if isinstance(run_id, str) else None,
                        requested_scopes=requested_scopes,
                        allowed_hosts=allowed_hosts,
                        ttl=ttl if isinstance(ttl, int) else None,
                    )
                else:
                    if not isinstance(parent_scopes, list):
                        raise _Refused(400, "parent_token or parent_scopes is required")
                    child_scopes = attenuate_scopes(parent_scopes, requested_scopes)
                    if not isinstance(agent_id, str) or not agent_id:
                        raise _Refused(400, "agent_id is required when using parent_scopes")
                    token, claims = tokens.mint(
                        box_id,
                        agent_id,
                        run_id=run_id if isinstance(run_id, str) else None,
                        scopes=child_scopes,
                        ttl=ttl if isinstance(ttl, int) else None,
                        allowed_hosts=allowed_hosts,
                    )
            except BoxScopeEscalation as exc:
                audit_id = None
                if agent_governance_factory is not None and isinstance(agent_id, str) and agent_id.strip():
                    with contextlib.closing(agent_governance_factory()) as store:
                        ev = store.record_event(
                            agent_id.strip(),
                            "scope_escalation_denied",
                            {
                                "box_id": box_id,
                                "escalated_scopes": exc.escalated,
                                "parent_scopes": exc.parent_scopes,
                                "requested_scopes": exc.requested_scopes,
                            },
                            actor=actor,
                        )
                        audit_id = ev["event_id"]
                return self._send(
                    403,
                    {
                        "error": "scope_escalation",
                        "detail": str(exc),
                        "escalated_scopes": exc.escalated,
                        "parent_scopes": exc.parent_scopes,
                        "audit_id": audit_id,
                    },
                )
            except BoxTokenInvalid as exc:
                return self._send(401, {"error": f"box_token_{exc.code}"})
            except ValueError as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(
                201,
                {
                    "token": token,
                    "claims": claims,
                    "scopes": claims["scopes"],
                    "attenuated": True,
                },
            )

        def _agent_governance(self, method: str, raw_agent_id: str, sub: str, query: str) -> None:
            if agent_governance_factory is None:
                raise _Refused(503, "agent governance store is off: serve was started without agent_governance_factory")
            try:
                agent_id = validate_gov_agent_id(raw_agent_id)
            except AgentGovernanceInvalid as exc:
                raise _Refused(400, str(exc)) from None
            actor = self._verified_actor() or "operator"

            if sub == "anti-resume":
                if method == "GET":
                    with contextlib.closing(agent_governance_factory()) as store:
                        items = store.list_anti_resume(agent_id)
                    return self._send(200, {"agent_id": agent_id, "items": items, "count": len(items)})
                if method == "POST":
                    body = self._body(limit=MAX_BODY)
                    try:
                        with contextlib.closing(agent_governance_factory()) as store:
                            item = store.add_anti_resume(agent_id, body, actor=actor)
                    except AgentGovernanceInvalid as exc:
                        raise _Refused(422, str(exc)) from None
                    return self._send(201, {"item": item})
                raise _Refused(405, "method not allowed")

            if sub == "peer-reviews":
                if method == "GET":
                    with contextlib.closing(agent_governance_factory()) as store:
                        items = store.list_peer_reviews(agent_id)
                    return self._send(200, {"agent_id": agent_id, "reviews": items, "count": len(items)})
                if method == "POST":
                    body = self._body(limit=MAX_BODY)
                    try:
                        with contextlib.closing(agent_governance_factory()) as store:
                            review = store.add_peer_review(agent_id, body, actor=actor)
                    except AgentGovernanceInvalid as exc:
                        raise _Refused(422, str(exc)) from None
                    return self._send(201, {"review": review})
                raise _Refused(405, "method not allowed")

            if sub == "channels":
                if method == "GET":
                    with contextlib.closing(agent_governance_factory()) as store:
                        channels = store.list_channels(agent_id)
                    return self._send(200, {"agent_id": agent_id, "channels": channels, "count": len(channels)})
                if method == "PUT":
                    body = self._body(limit=MAX_BODY)
                    try:
                        with contextlib.closing(agent_governance_factory()) as store:
                            channels = store.replace_channels(agent_id, body, actor=actor)
                    except AgentGovernanceInvalid as exc:
                        raise _Refused(422, str(exc)) from None
                    return self._send(200, {"agent_id": agent_id, "channels": channels, "count": len(channels)})
                raise _Refused(405, "method not allowed")

            if sub == "emergency-stop":
                if method == "GET":
                    with contextlib.closing(agent_governance_factory()) as store:
                        state = store.get_stop_state(agent_id)
                    return self._send(200, state)
                if method == "POST":
                    body = self._body(limit=MAX_BODY)
                    try:
                        next_state = validate_stop_state_payload(body)
                    except AgentGovernanceInvalid as exc:
                        raise _Refused(422, str(exc)) from None
                    halted_boxes = 0
                    failed_boxes: list[str] = []
                    if is_halting_state(next_state) and next_state != "draining" and workbench_factory is not None:
                        try:
                            with contextlib.closing(workbench_factory()) as wb:
                                active = boxes.list_boxes(wb, agent_id=agent_id, limit=200).get("boxes", [])
                                for bx in active:
                                    if bx.get("status") in BOX_ACTIVE:
                                        try:
                                            boxes.stop(wb, bx["box_id"], actor=actor)
                                            ttys.close_box(bx["box_id"])
                                            halted_boxes += 1
                                        except Exception:
                                            failed_boxes.append(str(bx.get("box_id", "unknown")))
                        except Exception:
                            failed_boxes.append("list_boxes_error")
                    with contextlib.closing(agent_governance_factory()) as store:
                        result = store.set_stop_state(agent_id, next_state, halted_boxes=halted_boxes, actor=actor)
                    result["failed_boxes"] = failed_boxes
                    return self._send(200, result)
                raise _Refused(405, "method not allowed")

            if sub == "preflight":
                if method != "POST":
                    raise _Refused(405, "method not allowed")
                # Drain any optional JSON body so HTTP/1.1 keep-alive sockets stay synchronized.
                if int(self.headers.get("Content-Length") or 0) > 0:
                    self._body()
                checks: list[dict[str, Any]] = []

                t0 = time.monotonic()
                gov_ok = True
                stop_info: dict[str, Any] = {"state": "running"}
                channels: list[dict[str, Any]] = []
                anti_resume: list[dict[str, Any]] = []
                with contextlib.closing(agent_governance_factory()) as store:
                    stop_info = store.get_stop_state(agent_id)
                    channels = store.list_channels(agent_id)
                    anti_resume = store.list_anti_resume(agent_id)
                checks.append(
                    {
                        "id": "governance_store",
                        "label": "Governance store reachable",
                        "status": "pass" if gov_ok else "warn",
                        "detail": f"stop_state={stop_info['state']}, exclusions={len(anti_resume)}",
                        "latencyMs": round((time.monotonic() - t0) * 1000, 2),
                    }
                )

                t1 = time.monotonic()
                stop_ok = not is_halting_state(stop_info["state"])
                checks.append(
                    {
                        "id": "emergency_stop",
                        "label": "Emergency stop clear",
                        "status": "pass" if stop_ok else "warn",
                        "detail": f"Current state: {stop_info['state']}",
                        "latencyMs": round((time.monotonic() - t1) * 1000, 2),
                    }
                )

                t2 = time.monotonic()
                box_status = "pass" if boxes.tokens is not None else "warn"
                box_detail = "chbx1 tokens enabled" if boxes.tokens is not None else "chbx1 tokens disabled"
                checks.append(
                    {
                        "id": "scope_tokens",
                        "label": "Box token attenuation",
                        "status": box_status,
                        "detail": box_detail,
                        "latencyMs": round((time.monotonic() - t2) * 1000, 2),
                    }
                )

                t3 = time.monotonic()
                enabled_channels = sum(1 for c in channels if c.get("enabled"))
                checks.append(
                    {
                        "id": "channel_bindings",
                        "label": "Channel bindings",
                        "status": "pass" if enabled_channels > 0 else "untested",
                        "detail": f"{enabled_channels} enabled / {len(channels)} total",
                        "latencyMs": round((time.monotonic() - t3) * 1000, 2),
                    }
                )

                all_ok = all(c["status"] == "pass" for c in checks if c["id"] in ("governance_store", "emergency_stop"))
                with contextlib.closing(agent_governance_factory()) as store:
                    ev = store.record_event(
                        agent_id,
                        "preflight_run",
                        {"ok": all_ok, "check_count": len(checks)},
                        actor=actor,
                    )
                return self._send(
                    200,
                    {
                        "agent_id": agent_id,
                        "checked_at": ev["recorded_at"],
                        "audit_id": ev["event_id"],
                        "ok": all_ok,
                        "checks": checks,
                    },
                )

            if sub == "governance-events":
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                with contextlib.closing(agent_governance_factory()) as store:
                    events = store.list_events(agent_id=agent_id, limit=50)
                return self._send(200, {"agent_id": agent_id, "events": events, "count": len(events)})

            raise _Refused(404, "not found")

        # --- end-to-end step timing & bottleneck detection (W28-S2) ---------------------------------------------------

        def _timing_span(self, method: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            if step_timing_factory is None:
                raise _Refused(503, "step timing store is off: serve was started without a step timing store")
            actor = self._verified_actor()
            body = self._body(limit=MAX_BODY)
            try:
                with contextlib.closing(step_timing_factory()) as store:
                    result = store.upsert_span(body, actor=actor)
            except ValueError as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(201, result)

        def _timing_summary(self, method: str, query: str) -> None:
            if method != "GET":
                raise _Refused(405, "method not allowed")
            if self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if step_timing_factory is None:
                raise _Refused(503, "step timing store is off: serve was started without a step timing store")
            params = urllib.parse.parse_qs(query, keep_blank_values=True)
            unknown = set(params) - {"run_id", "wave_id", "slice_id"}
            if unknown or any(len(v) != 1 for v in params.values()):
                raise _Refused(400, "the query takes run_id, wave_id and slice_id, once each")
            with contextlib.closing(step_timing_factory()) as store:
                result = store.get_summary(
                    run_id=params.get("run_id", [None])[0],
                    wave_id=params.get("wave_id", [None])[0],
                    slice_id=params.get("slice_id", [None])[0],
                )
            return self._send(200, result)

        # --- passive real-PR ROTI telemetry (W36-S1 / SPEC-0101) ------------------------------------------------------

        def _telemetry_roti(self, method: str, query: str) -> None:
            if pr_roti_factory is None:
                raise _Refused(503, "pr roti store is off: serve was started without a pr roti store")
            if method == "POST":
                actor = self._verified_actor()
                body = self._body(limit=MAX_BODY)
                try:
                    with contextlib.closing(pr_roti_factory()) as store:
                        result = store.record(body, actor=actor)
                except ValueError as exc:
                    raise _Refused(400, str(exc)) from None
                return self._send(201, result)
            if method == "GET":
                if self.headers.get("Content-Length", "0") not in ("", "0"):
                    self.close_connection = True
                params = urllib.parse.parse_qs(query, keep_blank_values=True)
                unknown = set(params) - {"harness", "model", "effort"}
                if unknown or any(len(v) != 1 for v in params.values()):
                    raise _Refused(400, "the query takes harness, model and effort, once each")
                with contextlib.closing(pr_roti_factory()) as store:
                    result = store.query(
                        harness=params.get("harness", [None])[0],
                        model=params.get("model", [None])[0],
                        effort=params.get("effort", [None])[0],
                    )
                if step_timing_factory is not None:
                    with contextlib.closing(step_timing_factory()) as ts:
                        ws_summary = get_wave_spans_summary(ts)
                else:
                    ws_summary = get_wave_spans_summary(_step_timing_store())
                result["wave_spans"] = ws_summary
                result = attach_wave_timing(result, ws_summary)
                return self._send(200, result)
            raise _Refused(405, "method not allowed")

        # --- W44 (SPEC-0108 / D-0031): capability gaps, scoped box_exec, harness events, wave spans -----------------

        def _capability_gaps(self, method: str, query: str) -> None:
            store = _cap_gaps()
            if method == "GET":
                params = urllib.parse.parse_qs(query, keep_blank_values=True)
                limit = _int(params["limit"][0], "limit", 1, 200) if "limit" in params else 50
                promoted_only = params.get("promoted_only", ["false"])[0].lower() in ("true", "1", "yes")
                return self._send(200, store.list_gaps(limit=limit, promoted_only=promoted_only))
            if method == "POST":
                actor = self._verified_actor()
                body = self._body(limit=MAX_BODY)
                try:
                    if intake_factory is not None:
                        with contextlib.closing(intake_factory()) as istore:
                            result = store.report_gap(body, actor=actor, intake_store=istore)
                    else:
                        result = store.report_gap(body, actor=actor, intake_store=None)
                except CapabilityGapInvalid as exc:
                    raise _Refused(400, str(exc)) from None
                return self._send(201, result)
            raise _Refused(405, "method not allowed")

        def _box_exec(self, method: str, box_id: str, tail: list[str], query: str) -> None:
            store = _box_exec_store()
            if tail == ["audit"]:
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                params = urllib.parse.parse_qs(query, keep_blank_values=True)
                limit = _int(params["limit"][0], "limit", 1, 200) if "limit" in params else 50
                return self._send(200, store.list_audit(box_id=box_id, limit=limit))
            if tail:
                raise _Refused(404, "not found")
            if method != "POST":
                raise _Refused(405, "method not allowed")
            actor = self._verified_actor()
            body = self._body(limit=MAX_BODY)
            if not isinstance(body, dict):
                raise _Refused(400, "body must be a JSON object")

            def _lookup_box(bid: str) -> dict[str, Any] | None:
                if workbench_factory is None:
                    return None
                try:
                    from .box_live import get_box as _box_live_get_box

                    with contextlib.closing(workbench_factory()) as wb_store:
                        try:
                            box = _box_live_get_box(wb_store, bid)
                            if box is not None:
                                return box
                        except BoxRefused:
                            pass
                        return wb_store.get_box(bid) if hasattr(wb_store, "get_box") else None
                except Exception:
                    return None

            def _active_box_runner(
                bid: str,
                argv: list[str],
                timeout_seconds: float,
                max_output_bytes: int,
                cwd_val: str | None,
            ) -> dict[str, Any]:
                if box_exec_runner is not None:
                    return dict(box_exec_runner(bid, argv, timeout_seconds, max_output_bytes, cwd_val))
                if box_controller is None or workbench_factory is None:
                    raise BoxExecForbidden(
                        f"no sandbox runner attached for box {bid!r}; host execution is forbidden"
                    )
                with contextlib.closing(workbench_factory()) as wb_store:
                    exec_res = boxes.exec(
                        wb_store,
                        bid,
                        {"command": shlex.join(argv)},
                        actor=actor,
                    )
                stdout_lines: list[str] = []
                stderr_lines: list[str] = []
                for ev in exec_res.get("events", []):
                    if isinstance(ev, dict):
                        kind = ev.get("kind")
                        text = str(ev.get("text") or ev.get("line") or "")
                        if kind == "stderr":
                            stderr_lines.append(text)
                        elif kind in ("stdout", "output"):
                            stdout_lines.append(text)
                return {
                    "exit_code": exec_res.get("exit_code", 0),
                    "stdout": "\n".join(stdout_lines),
                    "stderr": "\n".join(stderr_lines),
                    "timed_out": bool(exec_res.get("timed_out", False)),
                }

            try:
                result = execute_box_command(
                    box_id=box_id,
                    argv=body.get("argv"),
                    actor=actor,
                    timeout_seconds=body.get("timeout_seconds", 30),
                    max_output_bytes=body.get("max_output_bytes", 16384),
                    cwd=body.get("cwd"),
                    snapshot_ref=body.get("snapshot_ref"),
                    box_lookup=_lookup_box,
                    runner=_active_box_runner if (box_exec_runner is not None or box_controller is not None) else None,
                    store=store,
                )
            except BoxExecInvalid as exc:
                raise _Refused(400, str(exc)) from None
            except BoxExecForbidden as exc:
                raise _Refused(403, str(exc)) from None
            return self._send(200, result)

        def _harness_events(self, method: str, query: str) -> None:
            store = _harness_events_store()
            if method == "GET":
                params = urllib.parse.parse_qs(query, keep_blank_values=True)
                limit = _int(params["limit"][0], "limit", 1, 200) if "limit" in params else 50
                after_id: int | None = None
                if "after_id" in params:
                    try:
                        after_id = int(params["after_id"][0])
                    except ValueError:
                        raise _Refused(400, "after_id must be a non-negative integer") from None
                    if after_id < 0 or after_id > (1 << 63) - 1:
                        raise _Refused(400, "after_id must be a non-negative 64-bit integer")
                needs_ack_only = params.get("needs_ack_only", ["false"])[0].lower() in ("true", "1", "yes")
                events_res = store.list_events(
                    harness=params.get("harness", [None])[0],
                    session_id=params.get("session_id", [None])[0],
                    after_id=after_id,
                    limit=limit,
                )
                threads_res = store.list_threads(limit=limit, needs_ack_only=needs_ack_only)
                return self._send(200, {
                    **events_res,
                    "threads": threads_res["threads"],
                    "thread_count": threads_res["count"],
                    "needs_ack_count": threads_res["needs_ack_count"],
                })
            if method == "POST":
                actor = self._verified_actor()
                body = self._body(limit=MAX_BODY)
                try:
                    result = store.record_event(body, actor=actor)
                except HarnessEventInvalid as exc:
                    raise _Refused(400, str(exc)) from None
                return self._send(201, result)
            raise _Refused(405, "method not allowed")

        def _harness_thread_ack(self, method: str, thread_id: str) -> None:
            if method != "POST":
                raise _Refused(405, "method not allowed")
            store = _harness_events_store()
            actor = self._verified_actor()
            body = self._body(limit=MAX_BODY)
            if not isinstance(body, dict):
                raise _Refused(400, "body must be a JSON object")
            try:
                result = store.ack_thread(
                    thread_id,
                    action=str(body.get("action") or "ack"),
                    note=body.get("note") if isinstance(body.get("note"), str) else None,
                    actor=actor,
                )
            except HarnessEventInvalid as exc:
                raise _Refused(400, str(exc)) from None
            return self._send(200, result)

        def _run_replay(self, run_id: str) -> None:
            if not RUN_ID.match(run_id):
                raise _Refused(400, "a run id is 1 to 128 letters, digits, '.', '_' or '-'")
            with contextlib.closing(store_factory()) as store:
                detail = run_detail(store, run_id)
            ts_store = None
            if step_timing_factory is not None:
                with contextlib.closing(step_timing_factory()) as ts:
                    if detail is not None:
                        payload = build_run_replay(
                            detail["run"],
                            detail.get("steps", []),
                            detail.get("events", []),
                            timing_store=ts,
                        )
                        return self._send(200, payload)
                    if run_id.startswith("wave-"):
                        return self._send(200, build_demo_wave_replay(run_id, timing_store=ts))
            else:
                ts_store = _step_timing_store()
                if detail is not None:
                    payload = build_run_replay(
                        detail["run"],
                        detail.get("steps", []),
                        detail.get("events", []),
                        timing_store=ts_store,
                    )
                    return self._send(200, payload)
                if run_id.startswith("wave-"):
                    return self._send(200, build_demo_wave_replay(run_id, timing_store=ts_store))
            raise _Refused(404, f"run {run_id!r} not found")

        def _telemetry_spans(self, method: str, query: str) -> None:
            if method == "GET":
                params = urllib.parse.parse_qs(query, keep_blank_values=True)
                if step_timing_factory is not None:
                    with contextlib.closing(step_timing_factory()) as ts:
                        result = get_wave_spans_summary(
                            ts,
                            wave_id=params.get("wave_id", [None])[0],
                            run_id=params.get("run_id", [None])[0],
                            slice_id=params.get("slice_id", [None])[0],
                        )
                else:
                    result = get_wave_spans_summary(
                        _step_timing_store(),
                        wave_id=params.get("wave_id", [None])[0],
                        run_id=params.get("run_id", [None])[0],
                        slice_id=params.get("slice_id", [None])[0],
                    )
                return self._send(200, result)
            if method == "POST":
                actor = self._verified_actor()
                body = self._body(limit=MAX_BODY)
                try:
                    if step_timing_factory is not None:
                        with contextlib.closing(step_timing_factory()) as ts:
                            result = record_wave_span(ts, body, actor=actor)
                    else:
                        result = record_wave_span(_step_timing_store(), body, actor=actor)
                except ValueError as exc:
                    raise _Refused(400, str(exc)) from None
                return self._send(201, result)
            raise _Refused(405, "method not allowed")

        # --- blunt ops-brief MVP (SPEC-0100) ------------------------------------------------------------------------

        def _ops_brief(self, method: str, rest: list[str], query: str) -> None:
            try:
                if rest == ["brief"]:
                    if method != "GET":
                        raise _Refused(405, "method not allowed")
                    with contextlib.closing(pg_stores.open("ops_brief")) as store:
                        return self._send(200, store.build_brief())

                if rest == ["candidates"]:
                    if method == "GET":
                        params = urllib.parse.parse_qs(query, keep_blank_values=True)
                        limit_raw = params.get("limit", ["4"])[0]
                        if not re.fullmatch(r"[0-9]{1,9}", limit_raw) or int(limit_raw) < 1:
                            raise _Refused(400, "limit must be an integer >= 1")
                        with contextlib.closing(pg_stores.open("ops_brief")) as store:
                            return self._send(200, store.list_candidates(limit=int(limit_raw)))
                    if method == "POST":
                        actor = self._workbench_actor()
                        body = self._body(limit=MAX_BODY)
                        with contextlib.closing(pg_stores.open("ops_brief")) as store:
                            result = store.ingest_candidate(body, actor=actor)
                        return self._send(201, result)
                    raise _Refused(405, "method not allowed")

                if len(rest) == 3 and rest[0] == "candidates" and rest[2] == "decide":
                    if method != "POST":
                        raise _Refused(405, "method not allowed")
                    actor = self._workbench_actor()
                    body = self._body(limit=MAX_BODY)
                    candidate_id = urllib.parse.unquote(rest[1])
                    with contextlib.closing(pg_stores.open("ops_brief")) as store:
                        result = store.decide_candidate(
                            candidate_id,
                            str(body.get("decision", "")),
                            actor=actor,
                            note=body.get("note"),
                        )
                    return self._send(200, result)

                if rest == ["dispatch"]:
                    if method != "POST":
                        raise _Refused(405, "method not allowed")
                    actor = self._workbench_actor()
                    body = self._body(limit=MAX_BODY)
                    with contextlib.closing(pg_stores.open("ops_brief")) as store:
                        result = store.dispatch_action(
                            str(body.get("action", "")),
                            params=body.get("params") if isinstance(body.get("params"), dict) else None,
                            actor=actor,
                        )
                    return self._send(200, result)

                raise _Refused(404, "not found")
            except OpsBriefInvalidError as exc:
                raise _Refused(400, str(exc)) from None
            except OpsBriefForbiddenError as exc:
                raise _Refused(403, str(exc)) from None
            except OpsBriefNotFoundError as exc:
                raise _Refused(404, str(exc)) from None
            except OpsBriefConflictError as exc:
                raise _Refused(409, str(exc)) from None

        # --- research & signal radar -----------------------------------------------------------------------------------

        def _signals(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PATCH") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if rest == []:
                allowed: tuple[str, ...] = ("GET",)
            elif rest == ["sources"]:
                allowed = ("GET", "POST")
            elif len(rest) == 2 and rest[0] == "sources" and rest[1]:
                allowed = ("PATCH", "DELETE")
            elif rest == ["ingest"]:
                allowed = ("POST",)
            elif len(rest) == 1 and rest[0]:
                allowed = ("GET", "PATCH")
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if signals_factory is None:
                raise _Refused(503, SIGNALS_OFF)
            if query and not (method == "GET" and rest == []):
                raise _Refused(400, "only GET /workbench/signals takes query parameters")
            if method in ("POST", "PATCH", "DELETE"):
                self._workbench_actor()

            if rest == []:
                filters = _signal_filters(query)
                with contextlib.closing(signals_factory()) as store:
                    return self._send(200, store.list_signals(**filters))

            if rest == ["sources"]:
                if method == "GET":
                    with contextlib.closing(signals_factory()) as store:
                        src_list = [s.to_dict() for s in store.list_sources()]
                    return self._send(
                        200,
                        {
                            "sources": src_list,
                            "count": len(src_list),
                            "enabled_count": sum(1 for s in src_list if s["enabled"]),
                        },
                    )
                body = self._body()
                with contextlib.closing(signals_factory()) as store:
                    made = store.create_source(body)
                return self._send(
                    201,
                    {"source": made.to_dict()},
                    {"Location": f"/workbench/signals/sources/{made.source_id}"},
                )

            if len(rest) == 2 and rest[0] == "sources":
                src_id = check_signal_source_id(urllib.parse.unquote(rest[1]))
                if method == "PATCH":
                    body = self._body()
                    with contextlib.closing(signals_factory()) as store:
                        updated_src = store.update_source(src_id, body)
                    return self._send(200, {"source": updated_src.to_dict()})
                with contextlib.closing(signals_factory()) as store:
                    store.delete_source(src_id)
                return self._send(200, {"deleted": True, "source_id": src_id})

            if rest == ["ingest"]:
                body = self._body(SIGNALS_MAX_BODY)
                allowed_keys = {"source_id", "items", "max_items", "index_rag", "category"}
                if set(body) - allowed_keys:
                    raise _Refused(
                        400,
                        'the body takes "source_id" or "items", with optional "max_items", "index_rag", "category"',
                    )
                has_items = "items" in body
                has_source = "source_id" in body
                if not has_items and not has_source:
                    raise _Refused(400, 'the body requires "source_id" or "items"')
                if not has_items and "category" in body:
                    raise _Refused(400, '"category" applies only when ingesting explicit "items"')
                index_rag_flag = body.get("index_rag", False)
                if not isinstance(index_rag_flag, bool):
                    raise _Refused(400, "index_rag is true or false")
                max_items = body.get("max_items", SIGNALS_FETCH_DEFAULT)
                if type(max_items) is not int or not 1 <= max_items <= SIGNALS_FETCH_MAX:
                    raise _Refused(400, f"max_items is an integer from 1 to {SIGNALS_FETCH_MAX}")

                with contextlib.closing(signals_factory()) as store:
                    if has_items:
                        raw_items = body["items"]
                        if not isinstance(raw_items, list) or not 1 <= len(raw_items) <= SIGNALS_FETCH_MAX:
                            raise _Refused(400, f"items is a list of 1 to {SIGNALS_FETCH_MAX} signal objects")
                        default_src = (
                            check_signal_source_id(body["source_id"])
                            if body.get("source_id") is not None
                            else None
                        )
                        default_cat = body.get("category")
                        sanitized_items, sanitizer_audit = sanitize_payload(raw_items, source="signals_ingest")
                        built = [
                            store.build_explicit_item(
                                item,
                                default_source_id=default_src,
                                default_category=default_cat,
                            )
                            for item in sanitized_items
                        ]
                        result = store.store_items(built, system1=signal_system1)
                        summary_fields: dict[str, Any] = {
                            "mode": "items",
                            "ingested": result["ingested"],
                            "duplicates": result["duplicates"],
                            "total_processed": result["total_processed"],
                            "sanitizer_audit": sanitizer_audit,
                        }
                    else:
                        src_id = check_signal_source_id(body["source_id"])
                        try:
                            result = store.ingest_source(
                                src_id,
                                transport=signal_transport,
                                system1=signal_system1,
                                max_items=max_items,
                            )
                        except SignalFetchError as exc:
                            code_status = {
                                "ssrf_blocked": 403,
                                "url_refused": 400,
                                "response_too_large": 413,
                            }.get(exc.code, 502)
                            return self._send(code_status, {"error": str(exc), "code": exc.code})
                        except SignalParseError as exc:
                            parse_status = 413 if exc.code == "payload_too_large" else 422
                            return self._send(parse_status, {"error": str(exc), "code": exc.code})
                        summary_fields = {
                            "mode": "source",
                            "source_id": result["source_id"],
                            "not_modified": result["not_modified"],
                            "fetched": result["fetched"],
                            "ingested": result["ingested"],
                            "duplicates": result["duplicates"],
                            "total_processed": result["total_processed"],
                        }

                rag_indexed = 0
                if index_rag_flag and rag_factory is not None and result["signals"]:
                    with contextlib.suppress(RagError, ChunkError):
                        with contextlib.closing(rag_factory()) as rag_store:
                            rag_indexed = len(index_signals_into_rag(result["signals"], rag_store))

                http_code = 201 if result["ingested"] > 0 else 200
                return self._send(
                    http_code,
                    {
                        **summary_fields,
                        "rag_indexed": rag_indexed,
                        "triage_enabled": signal_system1 is not None,
                        "signals": [s.to_dict() for s in result["signals"]],
                    },
                )

            sig_id = check_signal_id(urllib.parse.unquote(rest[0]))
            if method == "GET":
                with contextlib.closing(signals_factory()) as store:
                    found = store.get_signal(sig_id)
                if found is None:
                    raise WorkbenchNotFound("no such signal")
                return self._send(200, {"signal": found.to_dict()})

            body = self._body()
            mutable_fields = {"status", "depends_on", "done_gate"}
            if set(body) - (mutable_fields | {"index_rag"}) or not (set(body) & mutable_fields):
                raise _Refused(
                    400,
                    'the body takes at least one of "status", "depends_on", or "done_gate" (with optional "index_rag")',
                )
            new_status = check_signal_status(body["status"]) if "status" in body else None
            new_depends_on = (
                check_signal_depends_on(body["depends_on"], self_id=sig_id)
                if "depends_on" in body
                else None
            )
            new_done_gate = check_signal_done_gate(body["done_gate"]) if "done_gate" in body else None
            index_rag_opt = body.get("index_rag")
            if index_rag_opt is not None and not isinstance(index_rag_opt, bool):
                raise _Refused(400, "index_rag is true or false")
            with contextlib.closing(signals_factory()) as store:
                updated_sig = store.update_signal(
                    sig_id,
                    status=new_status,
                    depends_on=new_depends_on,
                    done_gate=new_done_gate,
                )

            rag_indexed_one = False
            should_index = (
                rag_factory is not None
                and (index_rag_opt is True or (index_rag_opt is None and new_status in ("saved", "promoted")))
            )
            if should_index:
                with contextlib.suppress(RagError, ChunkError):
                    with contextlib.closing(rag_factory()) as rag_store:  # type: ignore[misc]
                        rag_indexed_one = index_signal_into_rag(updated_sig, rag_store) is not None

            return self._send(200, {"signal": updated_sig.to_dict(), "rag_indexed": rag_indexed_one})

        # --- spec 0059: the approval queue, marketplace import and Paperclip ------------------------------------------------

        # --- spec 0082: zero-collision synergy (leases, handoff packets, id mint, glossary guard) ------------------

        def _synergy(self, method: str, kind: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PATCH", "DELETE") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            routes: dict[tuple[str, int], tuple[str, ...]] = {
                ("leases", 0): ("GET", "POST"), ("leases", 1): ("PATCH", "DELETE"),
                ("handoffs", 0): ("GET", "POST"), ("handoffs", 1): ("GET",),
                ("glossary", 0): ("GET",),
            }
            if kind == "ids" and rest == ["mint"]:
                allowed: tuple[str, ...] = ("POST",)
            elif kind == "glossary" and rest == ["lint"]:
                allowed = ("POST",)
            elif (kind, len(rest)) in routes and all(rest):
                allowed = routes[(kind, len(rest))]
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if query and not (method == "GET" and rest == [] and kind in ("leases", "handoffs")):
                raise _Refused(400, "only GET /workbench/leases and GET /workbench/handoffs take query parameters")
            actor = self._workbench_actor()
            if kind == "glossary":
                if method == "GET":
                    return self._send(200, synergy_glossary.catalog())
                body = self._body(SYNERGY_MAX_BODY)
                if set(body) - {"text", "mode"} or "text" not in body:
                    raise _Refused(400, 'the body is {"text", "mode"?}')
                try:
                    return self._send(200, synergy_glossary.lint(body["text"], body.get("mode", "advisory")))
                except ValueError as exc:
                    raise _Refused(400, str(exc)) from None
            if synergy_factory is None:
                raise _Refused(503, SYNERGY_OFF)
            if kind == "ids":
                body = self._body()
                with contextlib.closing(synergy_factory()) as store:
                    return self._send(201, store.mint_id(body, actor=actor))
            if kind == "leases":
                if rest == [] and method == "GET":
                    filters = _synergy_filters(query, ("repo", "task_id", "limit"), LEASES_MAX, 100)
                    with contextlib.closing(synergy_factory()) as store:
                        return self._send(200, store.list_leases(**filters))
                if rest == []:
                    body = self._body()
                    with contextlib.closing(synergy_factory()) as store:
                        made = store.acquire_lease(body, actor=actor)
                    return self._send(201, made, {"Location": f"/workbench/leases/{made['lease']['lease_id']}"})
                lease_id = urllib.parse.unquote(rest[0])
                if method == "PATCH":
                    body = self._body()
                    with contextlib.closing(synergy_factory()) as store:
                        return self._send(200, store.update_lease(lease_id, body, actor=actor))
                body = self._body() if self.headers.get("Content-Length", "0") not in ("", "0") else {}
                with contextlib.closing(synergy_factory()) as store:
                    return self._send(200, store.release_lease(lease_id, body, actor=actor))
            # handoffs
            if rest == [] and method == "GET":
                filters = _synergy_filters(query, ("task_id", "to_agent", "limit"), HANDOFFS_MAX, HANDOFFS_DEFAULT)
                with contextlib.closing(synergy_factory()) as store:
                    return self._send(200, store.list_handoffs(**filters))
            if rest == []:
                body = self._body(SYNERGY_MAX_BODY)
                with contextlib.closing(synergy_factory()) as store:
                    made = store.create_handoff(body, actor=actor)
                return self._send(201, made, {"Location": f"/workbench/handoffs/{made['handoff']['handoff_id']}"})
            with contextlib.closing(synergy_factory()) as store:
                packet = store.get_handoff(urllib.parse.unquote(rest[0]))
            return self._send(200, resume_payload(packet))

        def _verified_actor(self) -> str | None:
            """The validated X-Central-Hub-Actor header when sent (400 if malformed), else None."""
            raw = self.headers.get(ACTOR_HEADER)
            if raw is None:
                return None
            try:
                return check_change_actor(raw)
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None

        def _workbench_actor(self) -> str:
            try:
                return check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None

        def _approvals(self, method: str, rest: list[str], query: str) -> None:
            if method != "POST" and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if rest == [] or (len(rest) == 1 and rest[0]):
                allowed: tuple[str, ...] = ("GET",)
            elif len(rest) == 2 and rest[0] and rest[1] in ("approve", "reject"):
                allowed = ("POST",)
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if query and rest != []:
                raise _Refused(400, "an approval's paths take no query")
            actor = self._workbench_actor()
            if rest == []:
                parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
                if set(parsed) - {"status", "limit"} or any(len(v) != 1 for v in parsed.values()):
                    raise _Refused(400, "the query takes status and limit, once each")
                status = parsed.get("status", ["all"])[0]
                if status != "all" and status not in APPROVAL_STATUSES:
                    raise _Refused(400, f"status is one of {', '.join(APPROVAL_STATUSES)} or all")
                limit = _int(parsed["limit"][0], "limit", 1, APPROVALS_MAX) if "limit" in parsed else APPROVALS_DEFAULT
                with contextlib.closing(workbench_factory()) as store:
                    return self._send(200, executor.approvals.listing(store, status=None if status == "all" else status,
                                                                       limit=limit))
            approval_id = check_approval_id(urllib.parse.unquote(rest[0]))
            if len(rest) == 1:
                with contextlib.closing(workbench_factory()) as store:
                    return self._send(200, {"approval": executor.approvals.get(store, approval_id)})
            body = self._body()
            if rest[1] == "reject":
                if set(body) - {"note"}:
                    raise _Refused(400, 'the body is {"note"?} and nothing else')
                with contextlib.closing(workbench_factory()) as store:
                    return self._send(200, {"approval": executor.approvals.reject(store, approval_id, actor=actor,
                                                                                  note=body.get("note"))})
            if set(body) - {"note", "expected_payload_sha256"}:
                raise _Refused(400, 'the body is {"note"?, "expected_payload_sha256"?} and nothing else')
            if "expected_payload_sha256" in body and body["expected_payload_sha256"] is None:
                raise _Refused(400, "expected_payload_sha256 is 64 lower-case hex digits")
            with contextlib.closing(workbench_factory()) as store:
                approval, result = executor.approvals.approve(
                    store, approval_id, lambda a: executor.run_approved(store, a, actor), actor=actor,
                    note=body.get("note"), expected_payload_sha256=body.get("expected_payload_sha256"),
                    record_effect=self._approval_effect)
            self._send(200, {"approval": approval, "result": result})

        def _approval_effect(self, approval: dict, receipt: dict) -> str | None:
            """The approved write as one effect of the run that asked for it (irreversible: a comment or a pull request
            is not undone by a rollback); None when the run or its ledger is not there."""
            try:
                with contextlib.closing(store_factory()) as store:
                    row = store.record_effect(
                        approval["run_id"], "connector_call", f"approval:{approval['approval_id']}",
                        {"connector_id": approval["connector_id"], "action": approval["action"],
                         "status": receipt["status"], "http_status": receipt["http_status"]},
                        status="irreversible", key=approval["approval_id"])
            except Exception as err:  # noqa: BLE001 - the write happened; its receipt stays on the approval
                # Never dropped silently: the effect ledger missed an irreversible write. Ids and the error's type only,
                # never its text, which may echo a DSN or a connector's answer.
                logger.warning("effect_ledger: could not record approval %s of run %s: %s",
                               approval.get("approval_id"), approval.get("run_id"), type(err).__name__)
                return None
            return row["effect_id"] if row else None

        def _marketplace_import(self, method: str, rest: list[str], query: str) -> None:
            if rest:
                raise _Refused(404, "not found")
            if method != "POST":
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if query:
                raise _Refused(400, "the import path takes no query")
            actor = self._workbench_actor()
            body = self._body()
            with contextlib.closing(workbench_factory()) as store:
                status, answer = importer.run(store, body, actor=actor)
            self._send(status, answer)

        def _connector_reads(self, method: str, rest: list[str], query: str) -> None:
            """W23-S2: read-only connector discovery and reads for hub-mcp. Never a write: a write action is refused
            403 write_action_refused before the executor (and its approval queue) is reached; no endpoint, secret
            reference or note leaves here, only a masked key hint and a status."""
            if rest in (["catalog"], ["connectors"]):
                allowed = ("GET",)
            elif len(rest) == 2 and rest[0] and rest[1] == "read":
                allowed = ("POST",)
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if query:
                raise _Refused(400, "the connector read paths take no query")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if rest == ["catalog"]:
                reads = {kind: [a for a in actions if not a["writes"]] for kind, actions in connector_catalog().items()}
                return self._send(200, {"catalog": {k: v for k, v in reads.items() if v}, "read_only": True})
            if rest == ["connectors"]:
                with contextlib.closing(workbench_factory()) as store:
                    rows = store.list_connectors()
                shown = []
                for c in rows:
                    reads = [n for n, a in CONNECTOR_CATALOG.get(c["kind"], {}).items() if not a.writes]
                    shown.append({"id": c["id"], "name": c["name"], "kind": c["kind"], "access_mode": c["access_mode"],
                                  "enabled": c["enabled"], "status": c["status"], "key_hint": c["key_hint"],
                                  "last_latency_ms": c["last_latency_ms"], "last_checked_at": c["last_checked_at"],
                                  "secret_status": describe_connector_secret_status(c["secret_ref"]),
                                  "c1_egress": c1_egress(c["kind"], c["endpoint_url"]), "read_actions": reads})
                return self._send(200, {"connectors": shown, "count": len(shown)})
            actor = self._workbench_actor()
            cid = check_slug(urllib.parse.unquote(rest[0]), "id")
            body = self._body()
            action = body.get("action")
            if not isinstance(action, str) or not action:  # before any dict lookup: [] and {} are unhashable
                raise ConnectorRefused(400, "invalid_params", "action is a non-empty string")
            with contextlib.closing(workbench_factory()) as store:
                connector = store.get_connector(cid)
                if connector is None:
                    raise _Refused(404, "no such connector")
                found = CONNECTOR_CATALOG.get(connector["kind"], {}).get(action)
                if found is not None and found.writes:
                    raise ConnectorRefused(403, "write_action_refused", "connector_read runs read actions only")
                ran = executor.execute(store, cid, body, actor)
            if ran.get("status") == "queued":  # defence in depth: nothing here may ever queue a write
                raise ConnectorRefused(403, "write_action_refused", "connector_read runs read actions only")
            self._send(200, ran)

        def _paperclip(self, method: str, rest: list[str], query: str) -> None:
            if rest not in (["status"], ["tasks"], ["agents"], ["routines"], ["overview"]):
                raise _Refused(404, "not found")
            if method != "GET":
                raise _Refused(405, "method not allowed")
            env = executor._env
            if rest == ["status"]:
                if query:
                    raise _Refused(400, "the status path takes no query")
                try:
                    proxy = egress_proxy.ProxyConfig.from_env(env)
                except egress_proxy.ProxyRefused:
                    proxy = None
                connectors: list[dict] = []
                if workbench_factory is not None:
                    with contextlib.closing(workbench_factory()) as store:
                        connectors = [c for c in store.list_connectors() if c["kind"] == "paperclip"]
                return self._send(200, {
                    "enabled": paperclip.enabled(env),
                    "proxy": proxy.summary() if proxy is not None else {"configured": False, "hosts": 0},
                    "c1_egress": c1_egress("paperclip", connectors[0]["endpoint_url"] if connectors else None, env),
                    "actions": paperclip.catalog(), "connectors": [c["id"] for c in connectors]})
            if not paperclip.enabled(env):
                raise ConnectorRefused(503, "paperclip_disabled", paperclip.DISABLED)
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
            allowed_keys = {"connector_id", "company", "status", "limit"} if rest == ["tasks"] else {"connector_id", "company", "limit"}
            if set(parsed) - allowed_keys or any(len(v) != 1 for v in parsed.values()):
                raise _Refused(400, f"the query takes {', '.join(sorted(allowed_keys))}, once each")
            if rest == ["overview"]:
                limit_val = _int(parsed["limit"][0], "limit", 1, 20) if "limit" in parsed else 10
                with contextlib.closing(workbench_factory()) as store:
                    connectors = [c for c in store.list_connectors() if c["kind"] == "paperclip"]
                    if "connector_id" in parsed:
                        cid = check_slug(parsed["connector_id"][0], "connector_id")
                        connector = store.get_connector(cid)
                        if connector is None or connector["kind"] != "paperclip":
                            raise _Refused(404, "no such Paperclip connector")
                    else:
                        connector = connectors[0] if connectors else None
                    company = parsed.get("company", [env.get(paperclip.COMPANY_ENV, "")])[0]
                    if connector is None or not company:
                        return self._send(200, {
                            "enabled": True,
                            "connector_id": connector["id"] if connector else None,
                            "company": company or None,
                            "agents": [],
                            "tasks": [],
                            "routines": [],
                            "note": "Paperclip connector or company id not configured" if connector is None or not company else None,
                        })
                    actor = self._workbench_actor()
                    base_params: dict[str, Any] = {"company": company, "limit": limit_val}
                    agents_res = executor.execute(store, connector["id"], {"action": "paperclip_list_agents", "params": base_params}, actor)
                    tasks_res = executor.execute(store, connector["id"], {"action": "paperclip_list_tasks", "params": base_params}, actor)
                    routines_res = executor.execute(store, connector["id"], {"action": "paperclip_list_routines", "params": base_params}, actor)
                return self._send(200, {
                    "enabled": True,
                    "connector_id": connector["id"],
                    "company": company,
                    "agents": (agents_res.get("data") or {}).get("items", []) if agents_res.get("status") == "ok" else [],
                    "tasks": (tasks_res.get("data") or {}).get("items", []) if tasks_res.get("status") == "ok" else [],
                    "routines": (routines_res.get("data") or {}).get("items", []) if routines_res.get("status") == "ok" else [],
                    "note": None,
                })
            if "connector_id" not in parsed:
                raise _Refused(400, "the query names connector_id")
            params: dict[str, Any] = {"company": parsed.get("company", [env.get(paperclip.COMPANY_ENV, "")])[0]}
            if not params["company"]:
                raise ConnectorRefused(400, "invalid_params", f"company is required: the query's, or {paperclip.COMPANY_ENV}")
            if rest == ["tasks"] and "status" in parsed:
                params["status"] = parsed["status"][0]
            if "limit" in parsed:
                params["limit"] = _int(parsed["limit"][0], "limit", 1, 20)
            action_name = {
                "tasks": "paperclip_list_tasks",
                "agents": "paperclip_list_agents",
                "routines": "paperclip_list_routines",
            }[rest[0]]
            with contextlib.closing(workbench_factory()) as store:
                connector = store.get_connector(check_slug(parsed["connector_id"][0], "connector_id"))
                if connector is None or connector["kind"] != "paperclip":
                    raise _Refused(404, "no such Paperclip connector")
                ran = executor.execute(store, connector["id"], {"action": action_name, "params": params},
                                       self._workbench_actor())
            self._send(200, ran)

        # --- box templates (spec 0050) ----------------------------------------------------------------------------------

        def _box_templates(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PATCH") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if rest == []:
                allowed = ("GET", "POST")
            elif rest == ["preview"]:
                allowed = ("POST",)
            elif len(rest) == 1 and rest[0]:
                allowed = ("PATCH", "DELETE")
            else:
                raise _Refused(404, "not found")
            if method not in allowed:
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if query:
                raise _Refused(400, "the box template paths take no query")
            try:
                actor = check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            preview = rest == ["preview"]
            template_id = check_template_id(urllib.parse.unquote(rest[0])) if rest and not preview else None
            body = self._body() if method in ("POST", "PATCH") else None
            with contextlib.closing(workbench_factory()) as store:
                if preview:
                    return self._send(200, templates.preview(store, body))
                if template_id is None and method == "GET":
                    return self._send(200, templates.listing(store))
                if template_id is None:
                    made = templates.create(store, body, actor=actor)
                    return self._send(201, {"box_template": made},
                                      {"Location": f"/workbench/box-templates/{made['template_id']}"})
                if method == "PATCH":
                    return self._send(200, {"box_template": templates.update(store, template_id, body, actor=actor)})
                return self._send(200, templates.delete(store, template_id, actor=actor))

        # --- the task board (spec 0039) ------------------------------------------------------------------------------

        def _tasks(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PATCH") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if len(rest) > 2 or not all(rest):
                raise _Refused(404, "not found")
            route = (len(rest) >= 1, rest[1] if len(rest) == 2 else None)
            methods = TASK_ROUTES.get(route)
            if methods is None:
                raise _Refused(404, "not found")
            if method not in methods:
                raise _Refused(405, "method not allowed")
            if work_factory is None:
                raise _Refused(503, TASKS_OFF)
            verified_actor = self._verified_actor()
            key = check_task_id(urllib.parse.unquote(rest[0])) if rest else None
            if query and not (key is None and method == "GET"):
                raise _Refused(400, "only the task list takes a query")
            body = self._body(WORKBENCH_MAX_BODY) if method in ("POST", "PATCH") else None
            filters = _task_filters(query) if key is None and method == "GET" else None
            with contextlib.closing(work_factory()) as store:
                if filters is not None:
                    return self._send(200, store.list_tasks(**filters))
                if key is None:
                    made = store.create_task(body, trusted_actor=verified_actor)
                    return self._send(201, made, {"Location": f"/workbench/tasks/{made['task']['id']}"})
                if method == "GET":
                    detail = store.task_detail(key)
                    if detail is None:
                        raise WorkbenchNotFound("no such task")
                    return self._send(200, detail)
                if method == "PATCH":
                    return self._send(200, store.update_task(key, body, trusted_actor=verified_actor))
                action = route[1]
                answer = getattr(store, action)(key, body, trusted_actor=verified_actor)
                self._send(201 if action == "comment" else 200, answer)

        # --- the harness queue (spec 0044) ---------------------------------------------------------------------------

        def _harness(self, method: str, rest: list[str], query: str) -> None:
            if rest[:1] == ["auth-sessions"]:
                return self._auth_sessions(method, rest[1:], query)
            if method != "POST" and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            routes = {("jobs",): "POST", ("workers", "register"): "POST", ("workers",): "GET", ("poll",): "POST",
                      ("jobs", "*", "heartbeat"): "POST", ("jobs", "*", "complete"): "POST", ("jobs", "*"): "GET"}
            shape = tuple("*" if i == 1 and rest[:1] == ["jobs"] else p for i, p in enumerate(rest))
            if shape not in routes or not all(rest):
                raise _Refused(404, "not found")
            if method != routes[shape]:
                raise _Refused(405, "method not allowed")
            if shape == ("jobs",) and (expected is None or self._worker_only or self._mcp_only):
                raise _Refused(403, "API authentication required")
            if self._worker_only and method != "POST":
                raise _Refused(403, "the worker token reaches the harness worker routes only")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if query:
                raise _Refused(400, "the harness paths take no query")
            try:
                check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            job_id = check_job_id(urllib.parse.unquote(rest[1])) if rest[0] == "jobs" and len(rest) > 1 else None
            body = self._body(WORKBENCH_MAX_BODY) if method == "POST" else None
            with contextlib.closing(workbench_factory()) as store:
                if shape == ("jobs",):
                    from .harness_dispatch import enqueue_studio
                    return self._send(202, {"job": enqueue_studio(store, body)})
                if shape == ("workers",):
                    return self._send(200, list_workers(store))
                if shape == ("workers", "register"):
                    return self._send(200, {"worker": register_worker(store, body)})
                if shape == ("poll",):
                    job = poll_job(store, body)
                    return self._send(200, {"job": job}) if job is not None else self._empty(204)
                if shape == ("jobs", "*"):
                    return self._send(200, {"job": get_job(store, job_id)})  # type: ignore[arg-type]
                if rest[2] == "heartbeat":
                    return self._send(200, {"job": heartbeat_job(store, job_id, body)})  # type: ignore[arg-type]
                return self._send(200, complete_job(store, job_id, body))  # type: ignore[arg-type]

        def _auth_sessions(self, method: str, rest: list[str], query: str) -> None:
            """Spec 0130: the in-memory CLI sign-in broker. The admin token starts, reads and feeds a code to a session;
            the worker token alone claims it, reports its URL, takes the code once and completes it. Nothing is stored
            or logged; the log line shows only the route shape (_logged_route), never an id, a URL or a code."""
            if method != "POST" and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if not all(rest) or len(rest) > 2:
                raise _Refused(404, "not found")
            worker_route = rest == ["claim"] or (len(rest) == 2 and rest[1] in ("url", "poll", "complete"))
            admin_route = not worker_route and (len(rest) <= 1 or rest[1] == "code")
            if not worker_route and not admin_route:
                raise _Refused(404, "not found")
            wanted = "GET" if admin_route and len(rest) == 1 else "POST"
            if method != wanted:
                raise _Refused(405, "method not allowed")
            if worker_route and not self._worker_only:
                raise _Refused(403, "the worker token alone reaches the auth-session worker routes")
            if admin_route and (expected is None or self._worker_only or self._mcp_only):
                raise _Refused(403, "API authentication required")
            if query:
                raise _Refused(400, "the auth-session paths take no query")
            body = self._body(WORKBENCH_MAX_BODY) if method == "POST" else None
            sid = urllib.parse.unquote(rest[0]) if rest and rest != ["claim"] else None
            try:
                if not rest:
                    return self._send(201, {"session": brokered_logins.start(body)})
                if rest == ["claim"]:
                    claimed = brokered_logins.claim(body)
                    return self._send(200, {"session": claimed}) if claimed is not None else self._empty(204)
                if len(rest) == 1:
                    return self._send(200, {"session": brokered_logins.status(sid)})
                if rest[1] == "code":
                    return self._send(202, {"session": brokered_logins.submit_code(sid, body)})
                if rest[1] == "url":
                    return self._send(200, {"session": brokered_logins.report_url(sid, body)})
                if rest[1] == "poll":
                    code = brokered_logins.take_code(sid, body)
                    return self._send(200, {"code": code}) if code is not None else self._empty(204)
                return self._send(200, {"session": brokered_logins.complete(sid, body)})
            except AuthBrokerError as exc:
                raise _Refused(exc.status, exc.message) from None

        def _empty(self, status: int) -> None:
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

        # --- /chat's threads (spec 0043) -----------------------------------------------------------------------------

        def _chat_threads(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PATCH") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if len(rest) > 1 or not all(rest):
                raise _Refused(404, "not found")
            if method not in (("GET", "PATCH") if rest else ("GET", "POST")):
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            key = check_thread_id(urllib.parse.unquote(rest[0])) if rest else None
            if query and not (key is None and method == "GET"):
                raise _Refused(400, "only the thread list takes a query")
            try:
                check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            body = self._body() if method in ("POST", "PATCH") else None
            filters = thread_filters(urllib.parse.parse_qs(query, keep_blank_values=True)) if key is None and method == "GET" else None
            with contextlib.closing(workbench_factory()) as store:
                if filters is not None:
                    return self._send(200, list_threads(store, **filters))
                if key is None:
                    made = create_thread(store, body)
                    return self._send(201, {"thread": made}, {"Location": f"/workbench/chat/threads/{made['thread_id']}"})
                if method == "GET":
                    return self._send(200, thread_detail(store, key))
                return self._send(200, {"thread": update_thread(store, key, body)})

        # --- the knowledge graph (spec 0041) --------------------------------------------------------------------------

        def _knowledge(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST",) and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            routes = {("ontology",): ("GET",), ("facts",): ("GET", "POST"), ("facts", "analyze"): ("GET",),
                      ("rag", "ingest"): ("POST",), ("rag", "search"): ("POST",)}
            methods = routes.get(tuple(rest))
            if methods is None:
                raise _Refused(404, "not found")
            if method not in methods:
                raise _Refused(405, "method not allowed")
            if rest[0] == "ontology":
                if query:
                    raise _Refused(400, "GET /workbench/ontology takes no query")
                # Spec 0045: and whether the store's loop.ontology_* tables hold it (never an error: a status).
                projection = projection_status(workbench_factory)
                return self._send(200, {**ONTOLOGY, "projection": projection,
                                        **{k: projection[k] for k in ("db_projected", "db_sha256", "synced_at")}})
            if rest[0] == "rag":
                return self._rag(rest[1], query)
            if facts_factory is None:
                raise _Refused(503, FACTS_OFF)
            if method == "POST":
                if query:
                    raise _Refused(400, "POST /workbench/facts takes no query")
                body = self._body(MAX_BODY + 16 * 1024)  # evidence_text is up to 16,000 characters
                verified_actor = self._verified_actor()
                with contextlib.closing(facts_factory()) as store:
                    if verified_actor is not None:
                        fact = store.assert_fact(body, trusted_actor=verified_actor)
                    else:
                        fact = store.assert_fact(body, actor=check_change_actor(None))
                return self._send(201, {"fact": fact}, {"Location": f"/workbench/facts?subject={urllib.parse.quote(fact['subject'], safe='')}"})
            if len(rest) == 2:
                return self._analyze(query)
            with contextlib.closing(facts_factory()) as store:
                return self._send(200, store.list_facts(**_fact_filters(query)))

        def _analyze(self, query: str) -> None:
            parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
            if set(parsed) - set(ANALYZE_KEYS) or any(len(v) != 1 for v in parsed.values()):
                raise _Refused(400, f"the query takes {', '.join(ANALYZE_KEYS)}, once each")
            op = parsed.get("op", [None])[0]
            if op not in ANALYZE_OPS:
                raise _Refused(400, f"op is one of {', '.join(ANALYZE_OPS)}")
            given = {k: v[0] for k, v in parsed.items()}
            for key in ("entity", "target"):
                if key in given and not 1 <= len(given[key]) <= ENTITY_MAX:
                    raise _Refused(400, f"{key} is 1 to {ENTITY_MAX} characters")
            need = {"neighbors": ("entity",), "path": ("entity", "target"), "blast_radius": ("entity",),
                    "contradictions": ()}[op]
            if any(k not in given for k in need):
                raise _Refused(400, f"op {op} needs {', '.join(need)}")
            depth = _int(given["depth"], "depth", 1, MAX_DEPTH) if "depth" in given else 1
            hops = _int(given["max_hops"], "max_hops", 1, MAX_HOPS) if "max_hops" in given else None
            with contextlib.closing(facts_factory()) as store:  # type: ignore[misc]
                facts = store.all_facts()
            if op == "neighbors":
                answer = neighbors(facts, given["entity"], depth)
            elif op == "path":
                answer = shortest_path(facts, given["entity"], given["target"], hops or 6)
            elif op == "blast_radius":
                answer = blast_radius(facts, given["entity"], hops or 4)
            else:
                found = contradictions(facts)
                answer = {"contradictions": found, "count": len(found)}
            self._send(200, {"op": op, "facts_read": len(facts), **answer})

        def _rag(self, action: str, query: str) -> None:
            if query:
                raise _Refused(400, "the retrieval paths take no query")
            if rag_factory is None:
                raise _Refused(503, RAG_OFF)
            body = self._body(RAG_MAX_BODY)
            try:
                if action == "ingest":
                    status, answer = _rag_ingest(rag_factory, body)
                else:
                    status, answer = 200, _rag_search(rag_factory, body)
            except (RagError, ChunkError):
                raise _Refused(503, RAG_UNAVAILABLE) from None
            self._send(status, answer)

        def _wb_agents(self, store: WorkbenchStore, method: str, key: str | None, body: dict | None, action: Any):
            if action == "box-spec":
                agent = store.get_agent(key)  # type: ignore[arg-type]
                if agent is None:
                    raise WorkbenchNotFound("no such agent")
                return 200, box_spec(agent), None
            if key is None and method == "GET":
                agents = store.list_agents()
                return 200, {"agents": agents, "count": len(agents)}, None
            if key is None:
                agent = store.upsert_agent(body, mode="create", actor=self._actor)
                return 201, {"agent": agent}, {"Location": f"/workbench/agents/{agent['agent_id']}"}
            if method == "GET":
                agent = store.get_agent(key)
                if agent is None:
                    raise WorkbenchNotFound("no such agent")
                return 200, {"agent": agent}, None
            if method == "PUT":
                return 200, {"agent": store.upsert_agent(_same_id(body, "agent_id", key), mode="update",
                                                         actor=self._actor)}, None
            store.delete_agent(key, actor=self._actor)
            return 200, {"deleted": True, "agent_id": key}, None

        def _wb_providers(self, store: WorkbenchStore, method: str, key: str | None, body: dict | None, action: Any):
            def shown(p: dict) -> dict:
                return {**p, "secret_status": secret_status(p),
                        "c1_egress": provider_c1_egress(p["kind"], p["base_url"])}  # spec 0075

            if key is None and method == "GET":
                providers = [shown(p) for p in store.list_providers()]
                return 200, {"providers": providers, "count": len(providers)}, None
            if key is None:
                provider = shown(store.upsert_provider(body, mode="create", actor=self._actor))
                return 201, {"provider": provider}, {"Location": f"/workbench/providers/{provider['provider_id']}"}
            if action == "test":
                if body:
                    raise _Refused(400, "the body is {} and nothing else")
                provider = store.get_provider(key)  # type: ignore[arg-type]
                if provider is not None and provider["kind"] == "acpx_harness":
                    return 200, probe_harness_provider(store, provider), None  # spec 0044: the queue, not a URL
                return 200, probe_provider(store, key, provider_probe), None
            if method == "PUT":
                changed = store.upsert_provider(_same_id(body, "provider_id", key), mode="update", actor=self._actor)
                return 200, {"provider": shown(changed)}, None
            store.delete_provider(key, actor=self._actor)
            return 200, {"deleted": True, "provider_id": key}, None

        def _wb_models(self, store: WorkbenchStore, method: str, key: str | None, body: dict | None, _: Any):
            if key is None and method == "GET":
                models = store.list_models()
                return 200, {"models": models, "count": len(models)}, None
            if key is None:
                model = store.upsert_model(body, mode="create", actor=self._actor)
                return 201, {"model": model}, {"Location": f"/workbench/models/{urllib.parse.quote(model['model_id'], safe='')}"}
            if method == "PATCH":
                if set(body or {}) != {"enabled"}:
                    raise _Refused(400, 'the body is {"enabled": true | false} and nothing else')
                return 200, {"model": store.set_model_enabled(key, body["enabled"], actor=self._actor)}, None  # type: ignore[index]
            store.delete_model(key, actor=self._actor)
            return 200, {"deleted": True, "model_id": key}, None

        def _wb_connectors(self, store: WorkbenchStore, method: str, key: str | None, body: dict | None, action: Any):
            def shown(c: dict) -> dict:
                return {**c, "secret_status": describe_connector_secret_status(c["secret_ref"]),
                        "c1_egress": c1_egress(c["kind"], c["endpoint_url"])}  # spec 0059

            if key is None and method == "GET":
                connectors = [shown(c) for c in store.list_connectors()]
                return 200, {"connectors": connectors, "count": len(connectors)}, None
            if key is None:
                made = shown(store.create_connector(body, actor=self._actor))
                return 201, {"connector": made}, {"Location": f"/workbench/connectors/{made['id']}"}
            if action == "test":
                if body:
                    raise _Refused(400, "the body is {} and nothing else")
                return 200, probe_connector(store, key, connector_probe), None
            if action == "execute":  # spec 0046; spec 0059: a write is queued for approval (202)
                ran = executor.execute(store, key, body, self._actor)
                return (202 if ran["status"] == "queued" else 200), ran, None
            if method == "PATCH":
                return 200, {"connector": shown(store.update_connector(_same_id(body, "id", key), actor=self._actor))}, None
            store.delete_connector(key, actor=self._actor)
            return 200, {"deleted": True, "id": key}, None

        def _wb_plugins(self, store: WorkbenchStore, method: str, key: str | None, body: dict | None, _: Any):
            if key is None and method == "GET":
                plugins = store.list_plugins()
                return 200, {"plugins": plugins, "count": len(plugins)}, None
            if key is None:
                made = store.create_plugin(body, actor=self._actor)
                return 201, {"plugin": made}, {"Location": f"/workbench/plugins/{urllib.parse.quote(made['id'], safe='')}"}
            if method == "PATCH":
                return 200, {"plugin": store.update_plugin(_same_id(body, "id", key), actor=self._actor)}, None
            store.delete_plugin(key, actor=self._actor)
            return 200, {"deleted": True, "id": key}, None

        def _wb_marketplace(self, store: WorkbenchStore, *_: Any):
            return 200, marketplace(store.list_plugins()), None

        def _wb_usage(self, store: WorkbenchStore, *_: Any):
            return 200, store.usage_summary(), None

        def _wb_changes(self, store: WorkbenchStore, *_: Any):
            parsed = urllib.parse.parse_qs(self._query, keep_blank_values=True)
            if set(parsed) - set(CHANGE_FILTERS) or any(len(v) != 1 for v in parsed.values()):
                raise _Refused(400, f"the query takes {', '.join(CHANGE_FILTERS)}, once each")
            kind = parsed.get("kind", [None])[0]
            if kind is not None and kind not in CHANGE_KINDS:
                raise _Refused(400, f"kind is one of {', '.join(CHANGE_KINDS)}")
            limit = _int(parsed["limit"][0], "limit", 1, CHANGES_MAX) if "limit" in parsed else CHANGES_DEFAULT
            return 200, store.list_changes(entity_kind=kind, entity_id=parsed.get("id", [None])[0], limit=limit), None

        def _wb_chat(self, store: WorkbenchStore, method: str, key: Any, body: dict | None, _: Any):
            answer = chat.run(store, body, actor=self._actor)  # type: ignore[union-attr] - spec 0078: who sent it
            if answer.get("status") in ("queued", "claimed", "running"):
                return 202, answer, None  # spec 0044: a harness turn still running; its reply is kept when it ends
            if not answer["usage_recorded"] and not quiet:
                gaps = chat.gate.usage_write_gaps  # type: ignore[union-attr]
                sys.stderr.write(f"loop-engine serve: a chat's usage row was not written (usage_write_gaps {gaps})\n")
            return 200, answer, None

    return Handler


_LOG_ROOTS = frozenset({"healthz", "graphs", "runs", "pressure", "workbench"})
_LOG_COLLECTIONS = frozenset({*(c for c, _, _ in WORKBENCH_ROUTES), "tasks", "ontology", "facts", "rag", "harness",
                              "secrets", "boxes", "schedules", "skill-sources", "box-templates", "approvals",
                              "paperclip", "studio", "signals", "leases", "handoffs", "ids", "glossary"})
_LOG_TASK_ACTIONS = frozenset(a for _, a in TASK_ROUTES if a)
_LOG_KNOWLEDGE_ACTIONS = {"facts": frozenset({"analyze"}), "rag": frozenset({"ingest", "search"}),
                          "chat": frozenset({"threads"}), "harness": frozenset({"workers", "poll", "jobs"}),
                          "secrets": frozenset({"status"}), "boxes": frozenset({"status"}),
                          "box-templates": frozenset({"preview"}), "marketplace": frozenset({"import"}),
                          "paperclip": frozenset({"status", "tasks", "agents", "routines", "overview"}), "studio": frozenset({"dashboards"}),
                          "signals": frozenset({"sources", "ingest"}), "ids": frozenset({"mint"}),
                          "glossary": frozenset({"lint"})}
_LOG_HARNESS_ACTIONS = frozenset({"register", "heartbeat", "complete", "code", "url", "poll"})
_LOG_RUN_ACTIONS = frozenset({"steer", "answer", "resume", "reclaim", "heartbeat", "messages", "lessons"})
_LOG_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})


def _logged_route(target: str) -> str:
    """The route a request went to, as the log shows it: each of the server's own path names only in its own place (a
    workbench collection second, a probe's `test`, an agent's `box-spec` or a task's action fourth, a run's action third), every other segment (an id, or
    anything a client typed, even when it reads like a name) as '*', and no query. A path with no route is '/*'."""
    parts = target.split("?", 1)[0].split("#", 1)[0].split("/")
    if len(parts) < 2 or parts[0] or parts[1] not in _LOG_ROOTS:
        return "/*"
    root, shown = parts[1], [parts[1]]
    for i, p in enumerate(parts[2:]):
        tasks = root == "workbench" and parts[2:3] == ["tasks"]
        known = _LOG_KNOWLEDGE_ACTIONS.get(parts[2]) if root == "workbench" and len(parts) > 2 else None
        harness = root == "workbench" and parts[2:3] == ["harness"]
        keep = (root == "workbench" and ((i == 0 and p in _LOG_COLLECTIONS)
                                         or (harness and i in (2, 3) and p in _LOG_HARNESS_ACTIONS)
                                         or (i == 2 and p in _WORKBENCH_ACTIONS and not tasks and not harness)
                                         or (i == 2 and tasks and p in _LOG_TASK_ACTIONS)
                                         or (i == 1 and known is not None and p in known))) or (
            root == "runs" and i == 1 and p in _LOG_RUN_ACTIONS)
        shown.append(p if keep else "*")
    return "/" + "/".join(shown)


def _logged_line(requestline: str) -> str:
    """A request line as the log shows it: a known method, the route (`_logged_route`) and an HTTP version only."""
    words = requestline.split(" ")
    method = words[0] if words and words[0] in _LOG_METHODS else "-"
    version = words[-1] if len(words) >= 3 and re.fullmatch(r"HTTP/\d(\.\d)?", words[-1]) else ""
    return " ".join(w for w in (method, _logged_route(words[1]) if len(words) >= 2 else "/*", version) if w)


def _task_filters(query: str) -> dict:
    """GET /workbench/tasks's query: each filter at most once, limit 1 to TASKS_MAX (default TASKS_DEFAULT)."""
    parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
    if set(parsed) - set(TASK_FILTERS) or any(len(v) != 1 for v in parsed.values()):
        raise _Refused(400, f"the query takes {', '.join(TASK_FILTERS)}, once each")
    out: dict[str, Any] = {k: v[0] for k, v in parsed.items() if k != "limit"}
    out["limit"] = _int(parsed["limit"][0], "limit", 1, TASKS_MAX) if "limit" in parsed else TASKS_DEFAULT
    return out


def _box_filters(query: str) -> dict:
    """GET /workbench/boxes's query (spec 0046): agent_id, status and limit, each at most once."""
    parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
    if set(parsed) - {"agent_id", "status", "limit"} or any(len(v) != 1 for v in parsed.values()):
        raise _Refused(400, "the query takes agent_id, status and limit, once each")
    out: dict[str, Any] = {k: parsed[k][0] for k in ("agent_id", "status") if k in parsed}
    out["limit"] = _int(parsed["limit"][0], "limit", 1, BOXES_MAX) if "limit" in parsed else BOXES_DEFAULT
    return out


def _box_reads(query: str) -> dict:
    """GET /workbench/boxes/<id>'s query: after_seq (the last event seen, default 0) and limit."""
    parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
    if set(parsed) - {"after_seq", "limit"} or any(len(v) != 1 for v in parsed.values()):
        raise _Refused(400, "the query takes after_seq and limit, once each")
    after = _int(parsed["after_seq"][0], "after_seq", 0, 2**62) if "after_seq" in parsed else 0
    limit = _int(parsed["limit"][0], "limit", 1, EVENTS_MAX) if "limit" in parsed else EVENTS_DEFAULT
    return {"after_seq": after, "limit": limit}


def _tty_reads(query: str) -> dict:
    """GET /workbench/boxes/<id>/tty/<sid>'s query (spec 0058): after (a byte offset, default 0) and wait_ms."""
    parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
    if set(parsed) - {"after", "wait_ms"} or any(len(v) != 1 for v in parsed.values()):
        raise _Refused(400, "the query takes after and wait_ms, once each")
    after = _int(parsed["after"][0], "after", 0, 2**62) if "after" in parsed else 0
    wait = _int(parsed["wait_ms"][0], "wait_ms", 0, 5000) if "wait_ms" in parsed else 0
    return {"after": after, "wait_ms": wait}


def _fact_filters(query: str) -> dict:
    """GET /workbench/facts's query: each filter at most once; include_superseded is true or false."""
    parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
    if set(parsed) - set(FACT_FILTERS) or any(len(v) != 1 for v in parsed.values()):
        raise _Refused(400, f"the query takes {', '.join(FACT_FILTERS)}, once each")
    out: dict[str, Any] = {}
    for key in ("subject", "predicate"):
        if key in parsed:
            if not 1 <= len(parsed[key][0]) <= ENTITY_MAX:
                raise _Refused(400, f"{key} is 1 to {ENTITY_MAX} characters")
            out[key] = parsed[key][0]
    if "trust_grade" in parsed:
        if parsed["trust_grade"][0] not in GRADE_NAMES:
            raise _Refused(400, f"trust_grade is one of {', '.join(GRADE_NAMES)}")
        out["trust_grade"] = parsed["trust_grade"][0]
    if "include_superseded" in parsed:
        if parsed["include_superseded"][0] not in ("true", "false"):
            raise _Refused(400, "include_superseded is true or false")
        out["include_superseded"] = parsed["include_superseded"][0] == "true"
    out["limit"] = _int(parsed["limit"][0], "limit", 1, FACTS_MAX) if "limit" in parsed else FACTS_DEFAULT
    return out


def _signal_filters(query: str) -> dict[str, Any]:
    """GET /workbench/signals's query: category, status, q, source_id and limit, each at most once."""
    parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
    if set(parsed) - set(SIGNAL_FILTERS) or any(len(v) != 1 for v in parsed.values()):
        raise _Refused(400, f"the query takes {', '.join(SIGNAL_FILTERS)}, once each")
    out: dict[str, Any] = {}
    for key in ("category", "status", "source_id"):
        if key in parsed:
            val = parsed[key][0]
            if val not in ("", "all"):
                out[key] = val
    if "q" in parsed:
        out["q"] = parsed["q"][0]
    out["limit"] = _int(parsed["limit"][0], "limit", 1, LIST_SIGNALS_MAX) if "limit" in parsed else LIST_SIGNALS_DEFAULT
    return out


def _synergy_filters(query: str, keys: tuple[str, ...], limit_max: int, limit_default: int) -> dict[str, Any]:
    """Spec 0082's list queries: the named filters and limit, each at most once."""
    parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
    if set(parsed) - set(keys) or any(len(v) != 1 for v in parsed.values()):
        raise _Refused(400, f"the query takes {', '.join(keys)}, once each")
    out: dict[str, Any] = {k: parsed[k][0] for k in keys if k != "limit" and k in parsed}
    out["limit"] = _int(parsed["limit"][0], "limit", 1, limit_max) if "limit" in parsed else limit_default
    return out


def _rag_ingest(factory: Callable[[], RagStore], body: dict) -> tuple[int, dict]:
    """POST /workbench/rag/ingest: the text chunked and stored once; 201 when new, 200 when it was there."""
    if set(body) - {"source_ref", "text", "title", "target_tokens", "overlap_tokens"} or "text" not in body:
        raise _Refused(400, 'the body is {"source_ref", "text", "title"?, "target_tokens"?, "overlap_tokens"?}')
    text = body["text"]
    if not isinstance(text, str) or not 1 <= len(text) <= RAG_TEXT_MAX or not text.strip():
        raise _Refused(400, f"text is 1 to {RAG_TEXT_MAX} characters, not only spaces")
    if looks_like_a_credential(text):
        raise _Refused(400, "text looks like it holds a credential; it is not stored")
    sizes = {k: body[k] for k in ("target_tokens", "overlap_tokens") if k in body}
    if any(type(v) is not int or not 0 <= v <= 2000 for v in sizes.values()):
        raise _Refused(400, "target_tokens and overlap_tokens are whole numbers up to 2000")
    try:
        doc = chunk_document(text, body.get("source_ref"), **sizes)
    except ChunkError as exc:
        raise _Refused(400, str(exc)) from None
    if not doc.chunks:
        raise _Refused(400, "text has no words to store")
    with contextlib.closing(factory()) as store:
        try:
            done = store.ingest(doc, title=body.get("title"))
        except RagError as exc:
            if "title" in str(exc) or "source_ref" in str(exc):
                raise _Refused(400, str(exc)) from None
            raise
    return (201 if done.created else 200), {"doc_id": done.doc_id, "content_sha256": done.content_sha256,
                                            "created": done.created, "chunk_ids": list(done.chunk_ids),
                                            "chunks": len(done.chunk_ids), "embedded": done.embedded,
                                            "embedding_model": done.embedding_model,
                                            "embedding_error": done.embedding_error}


def _rag_search(factory: Callable[[], RagStore], body: dict) -> dict:
    """POST /workbench/rag/search: the best chunks for the query, its search written to the retrieval log."""
    if set(body) - {"query", "top_k", "run_id"} or "query" not in body:
        raise _Refused(400, 'the body is {"query", "top_k"?, "run_id"?}')
    query = body["query"]
    if not isinstance(query, str) or not 1 <= len(query) <= RAG_QUERY_MAX or not query.strip() or "\x00" in query:
        raise _Refused(400, f"query is 1 to {RAG_QUERY_MAX} characters, not only spaces")
    top_k = body.get("top_k", 5)
    if type(top_k) is not int or not 1 <= top_k <= RAG_TOP_K:
        raise _Refused(400, f"top_k is a whole number from 1 to {RAG_TOP_K}")
    run_id = body.get("run_id")
    if run_id is not None and (not isinstance(run_id, str) or not RUN_ID.match(run_id)):
        raise _Refused(400, "run_id is null or a run id")
    with contextlib.closing(factory()) as store:
        found = store.search(query, limit=top_k, run_id=run_id)
    return {
        "query": found.query, "top_k": top_k, "count": len(found.hits), "retrieval_id": found.retrieval_id,
        "retrieval_recorded": found.retrieval_id is not None, "vector_search_ok": found.vector_search_ok,
        "fallback_reason": found.fallback_reason, "query_embedded": found.query_embedded,
        "embedding_error": found.embedding_error,
        "hits": [{"chunk_id": h.chunk_id, "doc_id": h.doc_id, "chunk_index": h.chunk_index, "source_ref": h.source_ref,
                  "content_sha256": h.content_sha256, "content": h.content[:RAG_CONTENT_SHOWN],
                  "score": round(h.score, 6), "fts_score": round(h.fts_score, 6),
                  "vector_score": None if h.vector_score is None else round(h.vector_score, 6)} for h in found.hits],
    }


def _same_id(body: dict | None, field: str, key: str) -> dict:
    """A PUT's body with the path's id; an id in the body must be the same one."""
    body = dict(body or {})
    if field in body and body[field] != key:
        raise _Refused(400, f"{field} is the path's; it cannot be changed")
    return {**body, field: key}


def _parse_proxy_bind(raw: str) -> tuple[str, int]:
    text = raw.strip()
    if text.startswith("["):
        end = text.find("]")
        if end == -1 or end + 1 >= len(text) or text[end + 1] != ":":
            raise StartupError(f"HUB_BOX_EGRESS_PROXY_BIND must be host:port, got {text!r}")
        host = text[1:end]
        port_str = text[end + 2:]
    elif ":" in text:
        host, port_str = text.rsplit(":", 1)
    else:
        raise StartupError(f"HUB_BOX_EGRESS_PROXY_BIND must be host:port, got {text!r}")
    if not port_str.isdigit() or not (0 <= int(port_str) <= 65535):
        raise StartupError(f"HUB_BOX_EGRESS_PROXY_BIND has invalid port: {port_str!r}")
    return host.strip() or "127.0.0.1", int(port_str)


class _Server(ThreadingHTTPServer):
    # Spec 0045: a page such as /connect asks for seven or eight reads at once; the default backlog of 5 let the
    # kernel refuse some of them before a thread could take them.
    request_queue_size = 64


def make_server(
    store_factory: Callable[[], CheckpointStore],
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT,
    token: str | None = None,
    quiet: bool = False,
    dispatcher: Dispatcher | None = None,
    workbench_factory: Callable[[], WorkbenchStore] | None = None,
    provider_probe: Probe = default_probe,
    chat: WorkbenchChat | None = None,
    work_factory: Callable[[], WorkStore] | None = None,
    facts_factory: Callable[[], RuntimeFactsStore] | None = None,
    rag_factory: Callable[[], RagStore] | None = None,
    connector_probe: Probe = default_probe,
    worker_token: str | None = None,
    vault: Vault | None = None,
    box_controller: BoxController | None = None,
    connector_executor: ConnectorExecutor | None = None,
    scheduler: Scheduler | None = None,
    tty_sessions: TtySessions | None = None,
    watch_relay: WatchRelay | None = None,
    marketplace_import: MarketplaceImport | None = None,
    signals_factory: Callable[[], SignalStore] | None = None,
    signal_transport: SignalTransport | None = None,
    signal_system1: System1Client | None = None,
    synergy_factory: Callable[[], SynergyStore] | None = None,
    mcp_token: str | None = None,
    intake_factory: Callable[[], IntakeStore] | None = None,
    mastery_factory: Callable[[], ToolMasteryStore] | None = None,
    trigger_bus: TriggerBus | None = None,
    trigger_subscribers: TriggerSubscriberManager | None = None,
    box_score_factory: Callable[[], BoxScoreStore] | None = None,
    step_timing_factory: Callable[[], StepTimingStore] | None = None,
    pr_roti_factory: Callable[[], PrRotiStore] | None = None,
    pack_telemetry: PackTelemetryStore | None = None,
    pack_actions: PackActionExecutor | None = None,
    box_exec_runner: Callable[..., Any] | None = None,
    agent_governance_factory: Callable[[], AgentGovernanceStore] | None = None,
    x_radar_factory: Callable[[], Any] | None = None,
    pg_dsn: str | None = None,
    pg_dsn_env: str | None = None,
    auth_broker: AuthSessionBroker | None = None,
) -> ThreadingHTTPServer:
    """A bound, not yet serving, server; `serve_forever()` runs it. StartupError for a refused host or token."""
    check_bind(host, token)
    if worker_token is not None:
        # Without an admin token, _authorized() would let anyone through; a worker token only narrows a guarded server.
        if token is None:
            raise StartupError("a worker token needs --bearer-token-env too; refusing to start")
        if len(worker_token) < MIN_TOKEN or hmac.compare_digest(worker_token.encode("utf-8"), token.encode("utf-8")):
            raise StartupError(f"the worker token must be at least {MIN_TOKEN} characters and not the bearer token")
    if mcp_token is not None:
        if token is None:
            raise StartupError("an mcp token needs --bearer-token-env too; refusing to start")
        if len(mcp_token) < MIN_TOKEN or hmac.compare_digest(mcp_token.encode("utf-8"), token.encode("utf-8")):
            raise StartupError(f"the mcp token must be at least {MIN_TOKEN} characters and not the bearer token")
        if worker_token is not None and hmac.compare_digest(mcp_token.encode("utf-8"), worker_token.encode("utf-8")):
            raise StartupError("the mcp token must not equal the worker token")
    server_class: type[ThreadingHTTPServer] = _Server
    if ":" in host:
        import socket

        class _V6(_Server):
            address_family = socket.AF_INET6

        server_class = _V6
    server = server_class(
        (host, port),
        make_handler(store_factory, token, quiet, dispatcher, workbench_factory, provider_probe, chat, work_factory,
                     facts_factory, rag_factory, connector_probe, worker_token, vault, box_controller,
                     connector_executor, scheduler, tty_sessions, watch_relay, marketplace_import,
                     signals_factory, signal_transport, signal_system1, synergy_factory, mcp_token, intake_factory,
                     mastery_factory, trigger_bus,
                     trigger_subscribers=trigger_subscribers,
                     box_score_factory=box_score_factory, step_timing_factory=step_timing_factory,
                     pr_roti_factory=pr_roti_factory,
                     pack_telemetry=pack_telemetry,
                     pack_actions=pack_actions,
                     box_exec_runner=box_exec_runner,
                     agent_governance_factory=agent_governance_factory,
                     x_radar_factory=x_radar_factory,
                     pg_dsn=pg_dsn,
                     pg_dsn_env=pg_dsn_env, auth_broker=auth_broker),
    )
    server.daemon_threads = True
    proxy_bind = str(os.environ.get("HUB_BOX_EGRESS_PROXY_BIND", "") or "").strip()
    if proxy_bind:
        proxy_tokens = box_controller.tokens if box_controller is not None else None
        if proxy_tokens is None:
            server.server_close()
            raise StartupError("HUB_BOX_EGRESS_PROXY_BIND requires LOOP_ENGINE_BOX_TOKENS=1")
        proxy_host, proxy_port = _parse_proxy_bind(proxy_bind)
        proxy_config = BrokeredEgressConfig.from_env(proxy_tokens)
        proxy_server = BoxEgressProxyServer((proxy_host, proxy_port), proxy_config)
        proxy_thread = threading.Thread(target=proxy_server.serve_forever, daemon=True)
        proxy_thread.start()
        server.egress_proxy_server = proxy_server  # type: ignore[attr-defined]
        _orig_close = server.server_close

        def _close_with_proxy() -> None:
            try:
                proxy_server.shutdown()
                proxy_server.server_close()
            finally:
                _orig_close()

        server.server_close = _close_with_proxy  # type: ignore[method-assign]
    return server
