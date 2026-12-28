"""hub-mcp server. Read-only tools, plus opt-in loop control (spec 0024: admin-only actions; spec 0026: loop_graphs,
read-only; spec 0039: the shared task board's admin-only changes; spec 0041: the knowledge graph's reads and its
admin-only facts_assert; spec 0078: /chat's threads and the approval queue, admin only, and the MCP gateway's policy;
spec 0080: the gateway's forwarding to external MCP servers, its listing read-only and its call admin only);
stdio by default, optional OIDC-guarded streamable-http."""

from __future__ import annotations

import argparse
import logging
import os
import sys

try:  # mcp 2.x renamed FastMCP to MCPServer; same decorator/run API.
    from mcp.server.mcpserver import MCPServer
except ImportError:  # mcp 1.x
    from mcp.server.fastmcp import FastMCP as MCPServer

from starlette.requests import Request
from starlette.responses import JSONResponse

from hub_mcp import (auth, box_score, brain, c1, capability_manifest, capability_registry, chat, code_graph,
                     connector_bridge, gateway_policy, gateway_proxy, graph, intake, knowledge, loop_control, loops,
                     memory_bridge, notebook, operator_data, orient, paperclip, profile, remote, signals, studio, synergy, toolbelt,
                     trust_ledger, work, x_radar)

mcp = MCPServer("hub-mcp")
profile.install_session_tracking(mcp)

_orig_list_tools = mcp.list_tools


async def _profiled_list_tools():
    profile.register_active_session_from_mcp(mcp)
    tools = await _orig_list_tools()
    return profile.filter_tools(tools)


mcp.list_tools = _profiled_list_tools  # type: ignore[method-assign]

notify_tools_list_changed = profile.notify_tools_list_changed
notify_tools_list_changed_async = profile.notify_tools_list_changed_async
register_mcp_session = profile.register_mcp_session
unregister_mcp_session = profile.unregister_mcp_session
register_tools_changed_listener = profile.register_tools_changed_listener

TRANSPORTS = ("stdio", "streamable-http")
HEALTH_PATH = "/healthz"


@mcp.tool()
def hub_orient() -> dict:
    """Call this first in a new session: a compact read-only summary of the hub, at most 6,000 bytes as JSON.

    The notebook's HEAD and which folders are authoritative or frozen; the fact graph's counts and its 8 newest
    active facts (spread over subjects); c1's Argo CD application counts, the ones needing attention and the hub's
    own; the working contract; and when to use each tool. A backend that is
    off or failing shows available false with a reason; the call itself does not fail.
    """
    return orient.orient()


@mcp.tool()
def notebook_search(query: str, folder: str | None = None, limit: int = 10) -> list[dict]:
    """Search the clean notebook subtrees (research, handbook, projects, areas, atomic, repo link-notes).

    Frozen runtime/archive folders are never searched. Best match first: the query in a note's title, file name,
    project, tags or description outranks body text, which counts each word at most 3 times. Each hit carries
    path, title, id, updated, status, source_kind ("authoritative-note" or "link-note-only") and a snippet.
    limit is capped at 25.
    """
    return notebook.search(query, folder, limit)


@mcp.tool()
def notebook_read(rel_path: str, start_line: int = 1, end_line: int = 120) -> dict:
    """Read a note (path relative to the notebook root) from an allowed subtree.

    Returns frontmatter metadata plus numbered lines; at most 250 lines per call.
    """
    return notebook.read(rel_path, start_line, end_line)


@mcp.tool()
def c1_read(verb: str, resource: str, namespace: str | None = None, name: str | None = None) -> dict:
    """Read-only kubectl on the c1 cluster (jumpbox wrapper, in-cluster ServiceAccount, or disabled).

    verb: get | describe | top (in-cluster mode: get only). Secrets are never readable.
    namespace "all" (or omitted) means all namespaces for namespaced resources.
    """
    return c1.c1_read(verb, resource, namespace, name)


@mcp.tool()
def github_read(repo: str, kind: str = "prs", state: str = "open", limit: int = 10) -> dict:
    """Read PRs, issues or commits from an allowlisted repo (HUB_MCP_GITHUB_REPOS;
    default jonhill90/central-hub, jonhill90/central-hub-app). limit capped at 20.
    """
    return remote.github_read(repo, kind, state, limit)


@mcp.tool()
def graph_query(
    subject: str | None = None,
    predicate: str | None = None,
    valid_at: str | None = None,
    recorded_at: str | None = None,
    min_trust: str | None = None,
    limit: int = 50,
) -> dict:
    """Facts from the bi-temporal fact graph, each with its evidence row. Read-only.

    The graph is HUB_MCP_GRAPH_DB (SQLite) or HUB_MCP_GRAPH_DSN (PostgreSQL), never both.

    subject, predicate: exact match. valid_at (world time) and recorded_at (system time): ISO 8601,
    whole seconds, Z or +HH:MM; with neither, recorded_at is now. min_trust: measured_live > sourced >
    inferred > not_tested. limit 1..200. Returns available false when no graph is configured.
    """
    return graph.query(subject, predicate, valid_at, recorded_at, min_trust, limit)


@mcp.tool()
def graph_stats() -> dict:
    """Counts in the fact graph: entities, evidence, facts, active and superseded facts, facts per trust grade.

    Returns available false when no graph is configured.
    """
    return graph.stats()


@mcp.tool()
def loop_runs(status: str | None = None, limit: int = 20) -> dict:
    """loop-engine's newest runs, last changed first: run_id, graph_id, status, final_node, receipt_sha256 and times.

    Read-only, from schema loop in HUB_MCP_GRAPH_DSN (PostgreSQL) or the checkpoint file in HUB_MCP_LOOP_DB
    (SQLite). status: RUNNING | PAUSED_ASK | DELIVERED | ABORTED | FAILED | UNKNOWN. limit 1..50. Returns available false with
    a reason (for example loop_schema_unavailable) when there is no loop store to read; the call itself does not fail.
    """
    return loops.runs(status, limit)


@mcp.tool()
def loop_run_detail(run_id: str) -> dict:
    """One loop-engine run: its status, receipt summary (and whether it matches its sha256), and its last 100 steps
    and events. Read-only; steer messages and step outputs are not shown. Returns available false with a reason
    (run_not_found, loop_schema_unavailable, ...) instead of failing.
    """
    return loops.run_detail(run_id)


@mcp.tool()
def loop_graphs() -> dict:
    """The graph files loop_start can run (GET /graphs on loop-engine): each one's file name, graph id, description,
    node count, largest max_rounds and whether it is valid; graphs_dir_configured false when loop-engine has no
    --graphs-dir. Read-only: any signed-in caller (lab-viewers or lab-admins). Off unless HUB_MCP_LOOP_API_URL is set:
    available false with reason loop_control_not_configured, and no call.
    """
    return loop_control.graphs()


# The four loop control tools (spec 0024). Each is off unless HUB_MCP_LOOP_API_URL is set, and over HTTP with sign-in
# needs a caller in HUB_MCP_ADMIN_GROUPS; loop_control.py makes the one call to loop-engine serve.

@mcp.tool()
def loop_start(
    graph: str,
    run_id: str | None = None,
    inputs: dict[str, str] | None = None,
    dry_run: bool = True,
    changed_files: list[str] | None = None,
    force_reason: str | None = None,
) -> dict:
    """Start a loop-engine run (POST /runs) of graph, a file name ending .json in loop-engine's --graphs-dir.

    run_id: optional, 1 to 128 letters, digits, '.', '_' or '-'. inputs: up to 32 snake_case names to strings.
    dry_run: true by default (stub executors, no model). changed_files: optional, a dry run's changed paths (up to
    200 relative paths of 1 to 256 printable ASCII characters; no leading '/', backslash or '..' segment), which its
    risk diamond reads, so ["hosts/x.yaml"] makes the high-risk audit ask for sign-off. A changed file that an open
    run also changes is ok false, status 409, reason conflict; force_reason (1 to 500 characters, no control
    character) starts it anyway, and loop-engine records the reason as a collision_override event. Admin only, and
    off unless HUB_MCP_LOOP_API_URL is set: available false with reason loop_control_not_configured or
    forbidden_admin_required, and no call. Otherwise ok true with loop-engine's result, or ok false with its HTTP
    status and a reason (conflict, invalid_graph, ...).
    """
    return loop_control.start(graph, run_id, inputs, dry_run, changed_files, force_reason)


@mcp.tool()
def loop_steer(run_id: str, message: str) -> dict:
    """Queue a note (1 to 2,000 characters) for a loop-engine run's next worker (POST /runs/<run_id>/steer).

    Admin only and off by default, as loop_start.
    """
    return loop_control.steer(run_id, message)


@mcp.tool()
def loop_approve(run_id: str, answer: str) -> dict:
    """Answer a PAUSED_ASK loop-engine run's question with YES or NO (POST /runs/<run_id>/answer).

    Admin only and off by default, as loop_start.
    """
    return loop_control.approve(run_id, answer)


@mcp.tool()
def loop_resume(run_id: str) -> dict:
    """Resume an answered PAUSED_ASK or a FAILED loop-engine run, as a dry run (POST /runs/<run_id>/resume).

    Admin only and off by default, as loop_start.
    """
    return loop_control.resume(run_id)


# The shared task board (spec 0039): two reads from schema loop, as loop_runs reads it, and six admin changes, each one
# call to loop-engine serve's /workbench/tasks/* through loop_control.py (off unless HUB_MCP_LOOP_API_URL is set).

@mcp.tool()
def work_list(status: str | None = None, assignee: str | None = None, priority: str | None = None,
              repo: str | None = None, label: str | None = None, limit: int = 50) -> dict:
    """The shared task board: tasks agents claim, hand off and finish, p0 first, then the last changed first, with
    every status's count. Read-only, from schema loop (HUB_MCP_GRAPH_DSN) or HUB_MCP_LOOP_DB, as loop_runs.

    status: backlog | ready | in_progress | review | blocked | done | cancelled. priority: p0..p3. assignee: an agent
    id. repo, label: exact. limit 1..200. Each task: id, title, status, priority, assignee_agent_id, claimed_by,
    run_id, repo, spec_ref, labels, acceptance, version (pass it as expected_version to work_update), depends_on
    (the task ids it waits on), blocked_by (those not done yet) and dag_ready (backlog or ready, waiting on nothing:
    safe to claim now). Returns available false with a reason (loop_schema_unavailable, ...) instead of failing.
    """
    return work.work_list(status, assignee, priority, repo, label, limit)


@mcp.tool()
def work_get(task_id: str) -> dict:
    """One task of the board with its description and its newest 100 events in order (created, claimed, released,
    handoff with from_agent and to_agent and the note, status_changed, run_linked, updated, comment). Read-only.
    Returns available false with reason task_not_found when there is none.
    """
    return work.work_get(task_id)


@mcp.tool()
def work_create(
    title: str,
    description: str | None = None,
    priority: str | None = None,
    status: str | None = None,
    assignee_agent_id: str | None = None,
    repo: str | None = None,
    spec_ref: str | None = None,
    labels: list[str] | None = None,
    acceptance: list[dict] | None = None,
    task_id: str | None = None,
    parent_task_id: str | None = None,
    run_id: str | None = None,
    actor: str | None = None,
    depends_on: list[str] | None = None,
) -> dict:
    """Add a task to the board (POST /workbench/tasks). title 1..200; description markdown up to 16,000 characters;
    priority p0..p3 (p1); status backlog | ready (default) | in_progress | review | blocked; acceptance a list of
    {"text", "done"}; labels up to 20; task_id optional (else made from the title); actor who creates it (owner);
    depends_on up to 20 ids of tasks it waits on (a cycle is refused, status 400, dependency_cycle). Text that looks
    like a credential is refused. Admin only and off by default, as loop_start.
    """
    return work.create(title, description, priority, status, assignee_agent_id, repo, spec_ref, labels, acceptance,
                       task_id, parent_task_id, run_id, actor, depends_on)


@mcp.tool()
def work_claim(task_id: str, actor: str, expected_version: int | None = None, force: bool = False,
               force_reason: str | None = None) -> dict:
    """Claim a task as actor (POST /workbench/tasks/<id>/claim): actor becomes its holder and assignee, and a ready or
    backlog task moves to in_progress. A task another agent holds is ok false, status 409, reason conflict; force
    true with a force_reason takes it anyway, and the claimed event keeps the reason and the displaced holder.
    Admin only and off by default, as loop_start.
    """
    return work.claim(task_id, actor, expected_version, force, force_reason)


@mcp.tool()
def work_update(
    task_id: str,
    expected_version: int,
    status: str | None = None,
    priority: str | None = None,
    assignee_agent_id: str | None = None,
    run_id: str | None = None,
    acceptance: list[dict] | None = None,
    description: str | None = None,
    title: str | None = None,
    labels: list[str] | None = None,
    repo: str | None = None,
    spec_ref: str | None = None,
    actor: str | None = None,
    depends_on: list[str] | None = None,
) -> dict:
    """Change a task's fields (PATCH /workbench/tasks/<id>) if it is still at expected_version (the version
    work_get or work_list showed); else ok false, status 409, reason conflict: read it again. done or cancelled clears
    its holder; run_id links a loop run; depends_on replaces the ids it waits on ([] clears them; a cycle is status
    400, dependency_cycle). Admin only and off by default, as loop_start.
    """
    return work.update(task_id, expected_version, status, priority, assignee_agent_id, run_id, acceptance,
                       description, title, labels, repo, spec_ref, actor, depends_on)


@mcp.tool()
def work_handoff(task_id: str, actor: str, to_agent: str, note: str, status: str | None = None,
                 expected_version: int | None = None) -> dict:
    """Hand a task to another agent with a note (POST /workbench/tasks/<id>/handoff): to_agent becomes its assignee,
    the hold is cleared for them to claim, and the status is the one named (review, ready, ...), else ready for a task
    in progress. Only its holder (or anyone when none) hands it off. Admin only and off by default, as loop_start.
    """
    return work.handoff(task_id, actor, to_agent, note, status, expected_version)


@mcp.tool()
def work_release(task_id: str, actor: str, note: str | None = None, expected_version: int | None = None,
                 force: bool = False, force_reason: str | None = None) -> dict:
    """Let go of a task actor holds (POST /workbench/tasks/<id>/release); in_progress goes back to ready. Another
    agent's hold needs force and a force_reason. Admin only and off by default, as loop_start.
    """
    return work.release(task_id, actor, note, expected_version, force, force_reason)


@mcp.tool()
def work_comment(task_id: str, actor: str, body: str) -> dict:
    """Add a comment (1 to 8,000 characters) to a task's append-only timeline (POST /workbench/tasks/<id>/comment).
    Admin only and off by default, as loop_start.
    """
    return work.comment(task_id, actor, body)


# The knowledge graph (spec 0041): the ontology, four reads over the notebook's facts and loop-engine's runtime facts
# together (knowledge.py), a retrieval search, and one admin change through loop-engine serve's POST /workbench/facts.

@mcp.tool()
def ontology_read() -> dict:
    """The fact graph's ontology, version 2.0: the entity kinds (an entity is <kind>:<slug>, such as svc:loop-engine or
    loop-run:pr-42), the predicates with their domain, range and whether each is single-valued (status, version,
    verdict, model, delivered_receipt), the trust grades with the evidence kinds that may carry each, the evidence
    kinds, and the rules. Read it before facts_assert. Read-only.
    """
    return knowledge.ontology_read()


@mcp.tool()
def facts_neighbors(entity: str, depth: int = 1) -> dict:
    """An entity's neighbourhood in the fact graph: the entities within depth (1 or 2) edges either way, the edges
    (each fact with its predicate, trust grade and source: notebook or runtime) and the entity's own values (status,
    version, ...). Reads the notebook's facts in force and loop-engine's runtime facts together; sources says what each
    answered. Read-only.
    """
    return knowledge.facts_neighbors(entity, depth)


@mcp.tool()
def facts_path(source: str, target: str, max_hops: int = 6) -> dict:
    """The shortest chain of active facts linking two entities (edges taken either way; max_hops 1..8), each hop with
    its predicate, direction, trust grade and source; found false when none is within max_hops. Read-only.
    """
    return knowledge.facts_path(source, target, max_hops)


@mcp.tool()
def facts_blast_radius(entity: str, max_hops: int = 4) -> dict:
    """What fails if entity fails: every entity that runs_on, reads, writes, depends_on, uses, is blocked_by or
    includes it, hop by hop (max_hops 1..8), each with the fact it is hit through. Read-only.
    """
    return knowledge.facts_blast_radius(entity, max_hops)


@mcp.tool()
def facts_contradictions(limit: int = 50) -> dict:
    """Active facts that disagree: each subject with two or more different objects for one single-valued predicate
    (status, version, verdict, model, delivered_receipt), with every fact involved and its source. limit 1..200.
    Read-only.
    """
    return knowledge.facts_contradictions(limit)


@mcp.tool()
def rag_search(query: str, top_k: int = 5) -> dict:
    """Search loop-engine's retrieval chunks (top_k 1..20), best first, each with its source_ref and content_sha256.
    With loop control on, loop-engine runs the hybrid search and writes it to its retrieval log (mode audited);
    otherwise a read-only full-text search of loop.rag_chunks that records nothing (mode read_only,
    retrieval_recorded false). Any signed-in caller.
    """
    return knowledge.rag_search(query, top_k)


@mcp.tool()
def facts_assert(
    subject: str,
    predicate: str,
    object: str,  # noqa: A002 - the fact's own word
    trust_grade: str,
    evidence_kind: str,
    evidence_ref: str,
    evidence_sha256: str | None = None,
    evidence_text: str | None = None,
    supersedes_fact_id: str | None = None,
    source_run_id: str | None = None,
    actor: str | None = None,
) -> dict:
    """Append one runtime fact (POST /workbench/facts), checked by loop-engine against the ontology (ontology_read):
    subject <kind>:<slug>; a predicate of the ontology; object an entity key or a value as the predicate allows;
    trust_grade measured_live | sourced | inferred | not_tested with an evidence_kind it allows; evidence_ref where the
    evidence is; evidence_sha256 (64 hex) or evidence_text (hashed, never kept), one of them. supersedes_fact_id replaces
    a runtime fact of the same subject and predicate, once (a second is status 409, reason conflict). A refusal is ok
    false, status 400, with errors naming each field. Text that looks like a credential is refused. Admin only and off
    by default, as loop_start.
    """
    return knowledge.facts_assert(subject, predicate, object, trust_grade, evidence_kind, evidence_ref,
                                  evidence_sha256, evidence_text, supersedes_fact_id, source_run_id, actor)


# Spec 0078: /chat's threads and the connector approval queue (chat.py), each one call to loop-engine serve through
# loop_control.py with X-Central-Hub-Actor mcp:<user>, all five admin only as on the web; and the gateway's policy.

@mcp.tool()
def chat_list_threads(agent_id: str | None = None, include_archived: bool = False, limit: int = 50) -> dict:
    """/chat's threads from every surface (the web app on a phone or a desk, and harnesses like this one), the last
    changed first (GET /workbench/chat/threads): thread_id, agent_id, title, message_count, archived, the linked task
    and run, and times. agent_id filters to one agent; limit 1..200. Read-only, and only for a caller in
    HUB_MCP_ADMIN_GROUPS (a transcript is an admin's, as on the web; any other caller is refused); off unless
    HUB_MCP_LOOP_API_URL is set (loop_control_not_configured, no call).
    """
    return chat.list_threads(agent_id, include_archived, limit)


@mcp.tool()
def chat_read_thread(thread_id: str) -> dict:
    """One /chat thread (GET /workbench/chat/threads/<thread_id>, thread_id ct-...): the thread and its newest 1,000
    messages in order, each with role, content, status, model and tokens, and who sent a user message
    (metadata.actor: web:<user> or mcp:<user>) when known. Read-only; the same callers as chat_list_threads.
    """
    return chat.read_thread(thread_id)


@mcp.tool()
def chat_send(message: str, agent_id: str | None = None, thread_id: str | None = None,
              model_id: str | None = None) -> dict:
    """Send one turn to a workbench agent (POST /workbench/chat), kept in its thread so the web app's /chat shows it.
    thread_id continues a thread (its conversation is read and sent first; its agent answers unless agent_id names
    it); agent_id alone starts a new thread. message 1..32,000 characters. loop-engine's policy gate still decides
    and spends budget; a subscription harness's turn may answer status 202 with the reply kept later. You are
    recorded as the sender. Admin only and off by default, as loop_start.
    """
    return chat.send(message, agent_id, thread_id, model_id)


@mcp.tool()
def approval_list(status: str = "pending", limit: int = 50) -> dict:
    """Connector writes queued for a person's approval (GET /workbench/approvals), the newest first, with the pending
    count: approval_id, connector_id, kind, action, params, run_id, requested_by, status, decided_by and receipt.
    status: pending (default) | approved | rejected | executed | failed | all; limit 1..200. Read-only; the same
    callers as chat_list_threads.
    """
    return chat.list_approvals(status, limit)


@mcp.tool()
def approval_decide(approval_id: str, decision: str, note: str | None = None) -> dict:
    """Approve or reject one queued connector write (POST /workbench/approvals/<approval_id>/approve|reject).
    decision: approve (the write runs once, with the connector's key) | reject. note up to 500 characters. You are
    recorded as the decider, and you may not approve a write you requested yourself: ok false, status 403, code
    self_approval_forbidden. Already decided: status 409, code approval_not_pending. Admin only and off by default,
    as loop_start.
    """
    return chat.decide(approval_id, decision, note)


@mcp.tool()
def gateway_policy_status() -> dict:
    """The MCP gateway's default-deny policy for external MCP servers (HUB_MCP_GATEWAY_POLICY_FILE): whether one is
    configured and valid, its sha256, and per allowed server how many tools are allowed, approval-gated, denied and
    schema-pinned. Every external tool not allowed by a valid policy, or whose input schema no longer matches its
    pinned sha256, is refused (server_not_allowed, tool_denied, schema_drift_refused, approval_required). Read-only.
    """
    return gateway_policy.status()


# Spec 0080: the gateway's forwarding (gateway_proxy.py). Neither calls loop-engine; the policy file is the opt-in.

@mcp.tool()
def gateway_list_tools(server: str) -> dict:
    """An allowed external MCP server's tools (its tools/list over MCP Streamable HTTP, at the URL the gateway policy
    pins), each with its live schema_sha256 (sha256 of the canonical JSON of {name, description, inputSchema}) and the
    policy's decision: allow | approval_gated | tool_denied | schema_drift_refused. Only an allow tool is callable
    through gateway_invoke; only allow and approval_gated tools show their description and inputSchema. A refusal is
    ok false with a fixed reason (policy_invalid, server_not_allowed, upstream_not_configured, upstream_url_refused,
    upstream_unreachable, upstream_timeout, ...). Read-only: any signed-in caller; never calls a tool.
    """
    return gateway_proxy.list_tools(server)


@mcp.tool()
def gateway_invoke(server: str, tool: str, arguments: dict | None = None) -> dict:
    """Call one tool of an allowed external MCP server through the gateway (tools/call). Refused with no upstream call
    on policy_invalid, server_not_allowed or tool_denied; then the upstream's live tool definition is hashed and
    compared with the policy's pin, and the call is refused on schema_drift_refused (a "rug pull") or
    approval_required. Only an allow tool whose live schema_sha256 equals its pin is called. arguments: an object of
    at most 65,536 bytes as JSON. Your sign-in token and hub-mcp's own secrets are never sent upstream; the answer is
    the tool's content, structuredContent and isError, capped, and an upstream failure is a fixed reason. Admin only.
    """
    return gateway_proxy.invoke(server, tool, arguments)


# ASK-25: read-only grounded capability registry tools (capability_registry.py). Pure stdlib, zero fabrication.

@mcp.tool()
def hub_capability_list(family: str | None = None, status: str | None = None, limit: int = 100) -> dict:
    """List grounded capabilities across all 11 primitive families (knowledge, memory, mcps, skills, tools, hooks,
    guardrails, models, harnesses, graphs, loops), with family and status counts and the registry SHA-256 digest.
    Optional filters: family (one of the 11 primitive families), status (e.g. VERIFIED_CHAMPION, VERIFIED_LIVE,
    CANDIDATE_FOSS_VERIFIED, REJECT_STD0006, CANDIDATE_QUARANTINE_BLOCK), limit 1..200. Read-only: any signed-in caller.
    """
    return capability_registry.list_capabilities(family, status, limit)


@mcp.tool()
def hub_capability_query(query: str, family: str | None = None) -> dict:
    """Deterministic grounded lookup over the ASK-25 capability registry with zero fabrication. Returns status
    FOUND (verified/live/candidate FOSS with measured metrics, sharp edges, license, and exit path), REJECT_STD0006
    (non-OSI or source-available license rejected under STD-0006), QUARANTINE_BLOCK (fail-closed supply-chain
    quarantine finding), or NOT_TESTED (honest abstention with abstained=true and provenance='[not tested]' when a
    primitive has not been verified). Optional family filters to one of the 11 primitive families. Read-only: any
    signed-in caller.
    """
    return capability_registry.query_capability(query, family)


# Spec 0059: Paperclip's two read tools, registered only with HUB_MCP_PAPERCLIP_ENABLED=1 (paperclip.py), so a default
# hub-mcp keeps exactly its 39 tools (37 before ASK-25, 35 before spec 0080, 29 before spec 0078).
def paperclip_status() -> dict:
    """Paperclip through loop-engine (GET /workbench/paperclip/status): whether loop-engine's Paperclip adapter is on
    (enabled), its vps-egress proxy (configured, hosts), its reachability from c1 (c1_egress: reachable,
    unreachable_from_c1 or needs_egress_switch, with a reason), its action catalog (writes go through loop-engine's
    approval queue) and the Paperclip connectors saved. Read-only: any signed-in caller. Off unless
    HUB_MCP_LOOP_API_URL is set: available false with reason loop_control_not_configured, and no call.
    """
    return paperclip.status()


def paperclip_tasks(connector_id: str, status: str | None = None, limit: int = 10, company: str | None = None) -> dict:
    """One saved Paperclip connector's tasks (GET /workbench/paperclip/tasks): loop-engine's answer of its
    paperclip_list_tasks action (status, http_status, latency_ms, reason, data, truncated). status filters by a task
    status (lower-case); limit 1..20; company names the Paperclip company id (else loop-engine's
    LOOP_ENGINE_PAPERCLIP_COMPANY_ID; without either, ok false, status 400). With loop-engine's own Paperclip switch off: ok false, status 503, code
    paperclip_disabled. Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set, as paperclip_status.
    """
    return paperclip.tasks(connector_id, status, limit, company)


if paperclip.enabled():
    mcp.tool()(paperclip_status)
    mcp.tool()(paperclip_tasks)


# W23-S2: opt-in read-only connector assimilation tools, registered only with HUB_MCP_CONNECTORS_ENABLED=1
# (connector_bridge.py), so a default hub-mcp keeps exactly its 39 tools.
def connector_list() -> dict:
    """The connectors saved in loop-engine (GET /workbench/connector-reads/connectors): id, name, kind, access_mode,
    enabled, status, masked key_hint, secret_status, c1_egress and each connector's read_actions. Never an endpoint,
    secret reference or key. Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return connector_bridge.list_connectors()


def connector_catalog() -> dict:
    """The read actions every connector kind can run (GET /workbench/connector-reads/catalog): action, summary,
    params. Write actions are never listed. Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return connector_bridge.catalog()


def connector_read(connector_id: str, action: str, params: dict | None = None, writes: bool = False) -> dict:
    """Run one READ action of one saved connector through loop-engine (POST /workbench/connector-reads/<id>/read) and
    return its shaped, scrubbed answer. Strictly read-only and fail-closed: writes=True, an unknown action and every
    write action are refused (code write_action_refused) and nothing is queued for approval. Read-only: any signed-in
    caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return connector_bridge.read(connector_id, action, params, writes)


def pack_list() -> dict:
    """List validated Dual-Unlock Integration Packs registered in loop-engine (GET /api/v1/packs).

    Read-only: any signed-in caller. Registered only when HUB_MCP_CONNECTORS_ENABLED=1.
    """
    return connector_bridge.list_packs()


def pack_inspect(pack_id: str) -> dict:
    """Inspect one validated Dual-Unlock Integration Pack manifest (GET /api/v1/packs/<pack_id>).

    Read-only: any signed-in caller. Registered only when HUB_MCP_CONNECTORS_ENABLED=1.
    """
    return connector_bridge.inspect_pack(pack_id)


def pack_action(pack_id: str, action: str, params: dict | None = None) -> dict:
    """Execute one allowlisted callable action for a core integration pack
    (POST /api/v1/packs/<pack_id>/actions/<action>) and return its scrubbed audit receipt.

    Registered only when HUB_MCP_CONNECTORS_ENABLED=1.
    """
    return connector_bridge.run_pack_action(pack_id, action, params)


if connector_bridge.enabled():
    mcp.tool()(connector_list)
    mcp.tool()(connector_catalog)
    mcp.tool()(connector_read)
    mcp.tool()(pack_list)
    mcp.tool()(pack_inspect)
    mcp.tool()(pack_action)


# Opt-in Research & Signal Radar tools, registered only with HUB_MCP_SIGNALS_ENABLED=1 (signals.py), preserving the
# default 39-tool contract.
def signals_list(
    category: str | None = None,
    status: str | None = None,
    q: str | None = None,
    source_id: str | None = None,
    limit: int = 25,
) -> dict:
    """List ingested research and engineering signals (GET /workbench/signals), newest first, with status counts and
    source summary. Filter by category, status (new | saved | triaged | promoted | dismissed), keyword q, or source_id;
    limit 1..200. Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return signals.list_signals(category, status, q, source_id, limit)


def signals_sources() -> dict:
    """List configured public signal feed sources (GET /workbench/signals/sources): source_id, name, kind, url,
    category, enabled, etag and last_fetched_at, with total and enabled counts. Read-only: any signed-in caller. Off
    unless HUB_MCP_LOOP_API_URL is set.
    """
    return signals.list_sources()


def signals_triage(signal_id: str, status: str) -> dict:
    """Update one signal's triage status (PATCH /workbench/signals/<signal_id>): new | saved | triaged | promoted |
    dismissed (`triaged` maps to `saved`; `saved` and `promoted` index into RagStore when configured). Admin only and
    off unless HUB_MCP_LOOP_API_URL is set, as loop_start.
    """
    return signals.triage(signal_id, status)


def signals_ingest(source_id: str, max_items: int = 25, index_rag: bool = False) -> dict:
    """Fetch, parse, deduplicate, System-1 triage, and store items from one enabled signal feed source
    (POST /workbench/signals/ingest). max_items 1..50; index_rag true chunks and indexes ingested items into RagStore.
    Admin only and off unless HUB_MCP_LOOP_API_URL is set, as loop_start.
    """
    return signals.ingest(source_id, max_items, index_rag)


if signals.enabled():
    mcp.tool()(signals_list)
    mcp.tool()(signals_sources)
    mcp.tool()(signals_triage)
    mcp.tool()(signals_ingest)


# Opt-in Event-Driven Feature Intake tools (W26-S1), registered only with HUB_MCP_INTAKE_ENABLED=1 (intake.py),
# preserving the default 39-tool contract.
def intake_submit(
    title: str,
    prompt: str,
    source_harness: str,
    target_repo: str | None = None,
    priority: str = "p2",
    tags: list[str] | None = None,
) -> dict:
    """Submit and classify a feature/task intake item (POST /api/v1/intake), persisting it with an immediate event.
    Admin only and off unless HUB_MCP_LOOP_API_URL is set, as loop_start.
    """
    return intake.submit(title, prompt, source_harness, target_repo, priority, tags)


def intake_list(
    status: str | None = None,
    source_harness: str | None = None,
    limit: int = 50,
) -> dict:
    """List submitted feature intake items (GET /api/v1/intake), newest first, with optional status, source_harness,
    and limit (1..200) filters. Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return intake.list_items(status, source_harness, limit)


if intake.enabled():
    mcp.tool()(intake_submit)
    mcp.tool()(intake_list)


# Opt-in Live Capability Manifest tool (W27-S3), registered only with HUB_MCP_CAPABILITY_MANIFEST_ENABLED=1
# (capability_manifest.py), preserving the default 39-tool contract.
def capability_manifest_read() -> dict:
    """Return a compact, strictly secret-scrubbed live capability manifest (memory providers, Dual-Unlock packs,
    registered connectors, and orthogonal equipped/available/evaluated flags).

    Read-only: any signed-in caller. Registered only when HUB_MCP_CAPABILITY_MANIFEST_ENABLED=1.
    """
    return capability_manifest.get_manifest()


if capability_manifest.enabled():
    mcp.tool(name="capability_manifest")(capability_manifest_read)
# Opt-in Agent Box Score tool (W27-S4), registered only with HUB_MCP_BOX_SCORE_ENABLED=1 (box_score.py),
# preserving the default 39-tool contract.
def agent_box_score(
    agent_id: str | None = None,
    task_class: str | None = None,
    include_stale: bool = True,
) -> dict:
    """Query passive real-PR agent box-score buckets (GET /api/v1/agents/box-score) with code-enforced honesty
    invariants (null percentages below n=50, null cost_usd when unreported, stale flags on config_hash change).
    Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return box_score.agent_box_score(agent_id, task_class, include_stale)


if box_score.enabled():
    mcp.tool()(agent_box_score)


# Opt-in Trust Breadcrumbs Ledger tool (W51-S1a), registered only with HUB_MCP_TRUST_LEDGER_ENABLED=1
# (trust_ledger.py), preserving the default 39-tool contract.
def trust_ledger_read() -> dict:
    """Return the evaluated Central Hub Trust Breadcrumbs Ledger (GET /api/v1/trust/ledger).

    Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return trust_ledger.get_trust_ledger()


if trust_ledger.enabled():
    mcp.tool(name="trust_ledger")(trust_ledger_read)


# Opt-in Hub-Brain hybrid recall & radar tools (W52), registered only with HUB_MCP_BRAIN_ENABLED=1
# (brain.py), preserving the default 39-tool contract.
def brain_search(
    q: str,
    limit: int = 10,
    doc_type: str | None = None,
    source_repo: str | None = None,
) -> dict:
    """Search indexed Central Hub docs via BM25 FTS5 and optional dense RRF fusion (GET /api/v1/brain/search).

    Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return brain.brain_search(q=q, limit=limit, doc_type=doc_type, source_repo=source_repo)


def brain_radar() -> dict:
    """Run Hub-Brain Contradiction & Staleness Radar scan (GET /api/v1/brain/radar).

    Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return brain.brain_radar()


if brain.enabled():
    mcp.tool()(brain_search)
    mcp.tool()(brain_radar)


# Opt-in X Knowledge Distiller & Noise Filter tool (W56-S1a), registered only with
# HUB_MCP_X_RADAR_ENABLED=1 (x_radar.py), preserving the default 39-tool contract.
def x_distill(
    url: str | None = None,
    urls: list[str] | None = None,
    bookmarks: list[dict] | None = None,
    offline: bool = True,
) -> dict:
    """Distill X posts or bookmarks into sanitized signal/overlap/noise cards (POST /api/v1/radar/x/ingest).

    Read-only list when called with no inputs (GET /api/v1/radar/x); admin-gated when ingesting.
    Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return x_radar.x_distill(url=url, urls=urls, bookmarks=bookmarks, offline=offline)


if os.environ.get("HUB_MCP_OPERATOR_DATA_ENABLED") == "1":
    mcp.tool()(operator_data.get_active_rules)
    mcp.tool()(operator_data.commit_idea_batch)
    mcp.tool()(operator_data.list_idea_ledger)


if x_radar.enabled():
    mcp.tool()(x_distill)


# Opt-in Step Timing Summary tool (W28-S2), registered only with HUB_MCP_STEP_TIMING_ENABLED=1 (step_timing.py),
# preserving the default 39-tool contract.
def timing_summary(
    run_id: str | None = None,
    wave_id: str | None = None,
    slice_id: str | None = None,
) -> dict:
    """Query per-category step timing shares and automatic bottlenecks (GET /api/v1/timings/summary).
    Flags bottleneck=true when any category consumes >= 40% of measured wall-clock time; open/unmeasured
    spans remain null and are counted separately. Read-only: any signed-in caller.
    """
    from hub_mcp import step_timing as _step_timing

    return _step_timing.timing_summary(run_id, wave_id, slice_id)


from hub_mcp import step_timing as _step_timing_mod  # noqa: E402

if _step_timing_mod.enabled():
    mcp.tool()(timing_summary)


# Spec 0082: opt-in zero-collision synergy tools, registered only with HUB_MCP_SYNERGY_ENABLED=1 (synergy.py),
# preserving the default 39-tool contract.
def lease_list(repo: str | None = None) -> dict:
    """Active workspace leases (GET /workbench/leases), expired ones reclaimed first: lease_id, fencing_token,
    holder_actor, host_label, repo, branch, paths (normalized POSIX globs), mode (exclusive_write | read_verify),
    task_id and expires_at. Check it before editing a shared repo. Read-only: any signed-in caller. Off unless
    HUB_MCP_LOOP_API_URL is set.
    """
    return synergy.list_leases(repo)


def lease_acquire(
    repo: str,
    branch: str,
    paths: list[str],
    task_id: str | None = None,
    ttl_seconds: int = 1800,
    mode: str = "exclusive_write",
    host_label: str = "mcp",
    force_reason: str | None = None,
) -> dict:
    """Take a TTL-fenced workspace lease before writing (POST /workbench/leases): repo, branch, paths (1..200
    repo-relative paths or globs; a plain path covers everything below it), ttl_seconds 300..7200. Refusals carry
    a code: protected_branch_write_refused (exclusive_write on main/master), branch_lease_conflict (the branch is
    held) or path_overlap_conflict (another branch in the repo holds an overlapping path; force_reason overrides
    and is recorded), with the lease in the way. Admin only and off unless HUB_MCP_LOOP_API_URL is set.
    """
    return synergy.acquire(repo, branch, paths, task_id, ttl_seconds, mode, host_label, force_reason)


def lease_release(lease_id: str) -> dict:
    """Release your own workspace lease (DELETE /workbench/leases/<lease_id>, an 'ls-' id). Another holder's lease
    is refused (lease_holder_mismatch); an expired one is not_found. Admin only and off unless HUB_MCP_LOOP_API_URL
    is set.
    """
    return synergy.release(lease_id)


def handoff_create(
    task_id: str,
    to_agent: str,
    repo: str,
    branch: str,
    base_sha: str,
    head_sha: str,
    changed_files: list[str],
    diff_sha256: str,
    check_command: str,
    next_action: str = "verify",
    summary_md: str = "",
    task_version: int | None = None,
    thread_id: str | None = None,
    check_receipt_sha256: str | None = None,
    lease_id: str | None = None,
) -> dict:
    """Hand a task to another client with exact git state (POST /workbench/handoffs): base_sha and head_sha (40 hex),
    changed_files, diff_sha256 and the check command's receipt (64 hex), next_action build | verify | approve | merge
    and summary_md (at most 4,000 characters; a credential is refused). With lease_id, your exclusive_write lease
    becomes read_verify in the same transaction. Returns the 'hp-' handoff_id. Admin only and off unless
    HUB_MCP_LOOP_API_URL is set.
    """
    return synergy.create_handoff(task_id, to_agent, repo, branch, base_sha, head_sha, changed_files, diff_sha256,
                                  check_command, next_action, summary_md, task_version, thread_id,
                                  check_receipt_sha256, lease_id)


def session_resume(handoff_id: str) -> dict:
    """Resume a handoff packet (GET /workbench/handoffs/<handoff_id>): a deterministic payload of at most 4,000 bytes
    with repo, branch, base_sha, head_sha, changed files, check command and next action. If your git rev-parse HEAD
    is not head_sha, fetch or stop before editing. Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL
    is set.
    """
    return synergy.resume(handoff_id)


def id_mint(namespace: str = "note_id", repo_slug: str | None = None, task_id: str | None = None,
            after: int | None = None) -> dict:
    """Mint a collision-free id centrally (POST /workbench/ids/mint): note_id (YYYYMMDDhhmmss##, Eastern time, unique
    across every host in the same second) or the next 4-digit spec_id / decision_id for repo_slug, at least after+1
    (after: the highest number you already see). Admin only and off unless HUB_MCP_LOOP_API_URL is set.
    """
    return synergy.mint(namespace, repo_slug, task_id, after)


def glossary_check(text: str, mode: str = "advisory") -> dict:
    """Lint text against the canonical glossary (POST /workbench/glossary/lint): each deprecated term (docs/glossary.md)
    or banned role-playing-game word, with its exact use_instead, line and column; mode strict marks findings
    blocking. Read-only: any signed-in caller. Off unless HUB_MCP_LOOP_API_URL is set.
    """
    return synergy.glossary_check(text, mode)


if synergy.enabled():
    mcp.tool()(lease_list)
    mcp.tool()(lease_acquire)
    mcp.tool()(lease_release)
    mcp.tool()(handoff_create)
    mcp.tool()(session_resume)
    mcp.tool()(id_mint)
    mcp.tool()(glossary_check)


# Opt-in pure-stdlib read-only AST code graph tools, registered only when HUB_MCP_CODE_GRAPH_DIR is configured
# (code_graph.py), preserving the default 39-tool contract.
def code_graph_query(repo: str, query: str, limit: int = 15) -> dict:
    """Search nodes in a repo's AST code graph snapshot (graphifyy graph.json) by label, id, source_file, or type.

    Returns compact ranked nodes with community and degree metadata, bounded to limit (1..50, default 15).
    Read-only: any signed-in caller. Registered only when HUB_MCP_CODE_GRAPH_DIR is configured.
    """
    return code_graph.query(repo, query, limit)


def code_graph_neighbors(repo: str, node_id: str, depth: int = 1, limit: int = 25) -> dict:
    """Return 1-hop or 2-hop typed incoming and outgoing AST edges (calls, imports, contains, inherits, etc.) and
    neighboring nodes for a given node_id or exact label in a repo's code graph snapshot.

    depth is 1..2 (default 1); limit is 1..50 (default 25). Read-only: any signed-in caller. Registered only when
    HUB_MCP_CODE_GRAPH_DIR is configured.
    """
    return code_graph.neighbors(repo, node_id, depth, limit)


if code_graph.enabled():
    mcp.tool()(code_graph_query)
    mcp.tool()(code_graph_neighbors)


# Opt-in pure-stdlib read-only cross-harness memory bridge tools, registered only when HUB_MCP_MEMORY_ENABLED=1 and
# HUB_MCP_MEMORY_UPSTREAM_URL is configured (memory_bridge.py), preserving the default 39-tool contract.
def memory_search(query: str, collection: str = "shared_cross_harness", limit: int = 10) -> dict:
    """Read-only semantic search proxied to the configured upstream memory facade (POST /v1/memory/search).

    Enforces collection allowlist (default: shared_cross_harness, hermes_default, hermes_researcher, hermes_curator;
    configurable via HUB_MCP_MEMORY_COLLECTIONS), bounds query (1..500 chars) and limit (1..25), scrubs credential-
    shaped strings from returned snippets, and forwards zero caller auth headers or cookies. Read-only: any signed-in
    caller. Registered only when HUB_MCP_MEMORY_ENABLED=1 and HUB_MCP_MEMORY_UPSTREAM_URL is configured.
    """
    return memory_bridge.search(query, collection, limit)


def memory_stats(collection: str | None = None) -> dict:
    """Read-only collection count, health, and embedding metadata from the configured upstream memory facade
    (GET /v1/memory/stats).

    Optional collection filters to one allowlisted collection; responses include only allowlisted collections and
    bounded credential-scrubbed summary metadata. Read-only: any signed-in caller. Registered only when
    HUB_MCP_MEMORY_ENABLED=1 and HUB_MCP_MEMORY_UPSTREAM_URL is configured.
    """
    return memory_bridge.stats(collection)


def memory_remember(text: str, collection: str = "shared_cross_harness", metadata: dict | None = None) -> dict:
    """Admin only. Store one credential-scrubbed note (<= 2000 chars) in the local SQLite memory provider.

    Registered only when HUB_MCP_MEMORY_ENABLED=1, HUB_MCP_MEMORY_PROVIDER=sqlite and HUB_MCP_MEMORY_SQLITE_WRITE=1
    (off by default); collection must be on the HUB_MCP_MEMORY_COLLECTIONS allowlist.
    """
    return memory_bridge.remember(text, collection, metadata)


if memory_bridge.enabled():
    mcp.tool()(memory_search)
    mcp.tool()(memory_stats)
    if memory_bridge.write_enabled():
        mcp.tool()(memory_remember)


# SPEC-0091: opt-in constrained 5-tool Studio Layout API (+ undo), registered only when HUB_MCP_STUDIO_ENABLED=1
# (studio.py), preserving the default 39-tool inventory contract.
def studio_list_widgets(room_id: str) -> dict:
    """List widgets in a 12-column Studio room layout (GET /api/v1/studio/rooms/<room_id>/layout). Read-only."""
    return studio.list_widgets(room_id)


def studio_add_widget(room_id: str, widget: dict) -> dict:
    """Admin only. Add a schema-validated widget to a Studio room layout."""
    return studio.add_widget(room_id, widget)


def studio_move_resize_widget(room_id: str, widget_id: str, x: int, y: int, w: int, h: int) -> dict:
    """Admin only. Move or resize a widget within the 12-column Studio grid bounds."""
    return studio.move_resize_widget(room_id, widget_id, x, y, w, h)


def studio_remove_widget(room_id: str, widget_id: str) -> dict:
    """Admin only. Remove a widget from a Studio room layout."""
    return studio.remove_widget(room_id, widget_id)


def studio_set_widget_props(room_id: str, widget_id: str, props: dict) -> dict:
    """Admin only. Replace a widget's validated JSON props (no HTML or scripts)."""
    return studio.set_widget_props(room_id, widget_id, props)


def studio_undo_layout(room_id: str) -> dict:
    """Admin only. Restore the previous Studio room layout snapshot from bounded undo history."""
    return studio.undo_layout(room_id)


if studio.enabled():
    mcp.tool()(studio_list_widgets)
    mcp.tool()(studio_add_widget)
    mcp.tool()(studio_move_resize_widget)
    mcp.tool()(studio_remove_widget)
    mcp.tool()(studio_set_widget_props)
    mcp.tool()(studio_undo_layout)


# SPEC-0099 / D-0023: opt-in 2-tool FOSS agent toolbelt (fetch_page, watch_video), registered only when
# HUB_MCP_ENABLE_TOOLBELT is truthy (toolbelt.py), preserving the default 39-tool inventory contract.
def fetch_page(url: str, timeout_s: float | None = None, max_bytes: int | None = None) -> dict:
    """Fetch a public HTTP/HTTPS web page with SSRF guards and return clean markdown wrapped in untrusted framing.

    Registered only when HUB_MCP_ENABLE_TOOLBELT=1. Read-only: blocks loopback, RFC1918, link-local, CGNAT,
    multicast/reserved IPs, non-http/https schemes, and redirects to private IPs.
    """
    return toolbelt.fetch_page(url, timeout_s=timeout_s, max_bytes=max_bytes)


def watch_video(url: str, max_duration_s: int | None = None, timeout_s: float | None = None) -> dict:
    """Deterministic video ingest adapter (yt-dlp + ffmpeg + whisper, shell=False) with SSRF guard.

    Registered only when HUB_MCP_ENABLE_TOOLBELT=1. Gracefully returns status="unavailable_binary" and
    missing_binaries when optional host binaries are not installed.
    """
    return toolbelt.watch_video(url, max_duration_s=max_duration_s, timeout_s=timeout_s)


if toolbelt.enabled():
    mcp.tool()(fetch_page)
    mcp.tool()(watch_video)


# W44 (SPEC-0108 / D-0031): opt-in lean control-plane wrappers & scoped 1-tool box_exec,
# preserving the default 39-tool contract when flags are unset.
from hub_mcp import box_exec as _w44_box_exec  # noqa: E402
from hub_mcp import control_plane as _w44_control_plane  # noqa: E402

if _w44_control_plane.enabled():
    _w44_control_plane.register_control_plane_tools(mcp)

if _w44_box_exec.enabled():
    _w44_box_exec.register_box_exec_tool(mcp)


def box_delegate(
    box_id: str,
    requested_scopes: list[str],
    agent_id: str | None = None,
    parent_token: str | None = None,
    parent_scopes: list[str] | None = None,
    run_id: str | None = None,
    allowed_hosts: list[str] | None = None,
    ttl: int | None = None,
) -> dict:
    """Admin only. Mint an attenuated child box token via POST /api/v1/boxes/delegate.

    Enforces strict scope attenuation (and optional allowed_hosts attenuation) on loop-engine;
    refuses scope escalation with HTTP 403 and records a governance audit event.
    Registered when HUB_MCP_BOX_EXEC_ENABLED=1 or HUB_MCP_BOX_DELEGATE_ENABLED=1, preserving
    the default 39-tool inventory contract when flags are unset.
    """
    def check() -> None:
        if not isinstance(box_id, str) or not box_id.strip():
            raise ValueError("box_id must be a non-empty string")
        if not isinstance(requested_scopes, list) or not requested_scopes or not all(
            isinstance(s, str) and s.strip() for s in requested_scopes
        ):
            raise ValueError("requested_scopes must be a non-empty list of scope strings")
        if not parent_token and not parent_scopes:
            raise ValueError("parent_token or parent_scopes is required")
        if ttl is not None and (isinstance(ttl, bool) or not isinstance(ttl, int) or ttl < 60 or ttl > 14400):
            raise ValueError("ttl must be an integer between 60 and 14400 seconds")

    def build_body() -> tuple[str, dict]:
        payload: dict = {
            "box_id": box_id.strip(),
            "requested_scopes": list(requested_scopes),
        }
        if agent_id is not None:
            payload["agent_id"] = agent_id
        if parent_token is not None:
            payload["parent_token"] = parent_token
        if parent_scopes is not None:
            payload["parent_scopes"] = list(parent_scopes)
        if run_id is not None:
            payload["run_id"] = run_id
        if allowed_hosts is not None:
            payload["allowed_hosts"] = list(allowed_hosts)
        if ttl is not None:
            payload["ttl"] = ttl
        return "/api/v1/boxes/delegate", payload

    return loop_control._control(check, build_body, admin=True)  # noqa: SLF001 - contract reuse


if _w44_box_exec.enabled() or os.environ.get("HUB_MCP_BOX_DELEGATE_ENABLED", "").strip() == "1":
    mcp.tool()(box_delegate)


@mcp.custom_route(HEALTH_PATH, methods=["GET"])
async def healthz(request: Request) -> JSONResponse:
    return JSONResponse({"status": "ok", "mode": orient.mode()})


def build_http_app(
    path: str = "/mcp",
    host: str = "127.0.0.1",
    oidc: auth.OIDCConfig | None = None,
    key_resolver: auth.KeyResolver | None = None,
    public_url: str | None = None,
):
    """ASGI app for streamable-http. With oidc=None the app is unauthenticated (loopback-only, enforced by caller)
    and serves no OAuth metadata; with oidc it serves RFC 9728 metadata naming oidc.issuer (spec 0018)."""
    if path == HEALTH_PATH or not path.startswith("/") or path.startswith("/.well-known/"):
        raise auth.StartupError(f"--path must start with '/' and not be {HEALTH_PATH} or under /.well-known/")
    app = mcp.streamable_http_app(streamable_http_path=path, stateless_http=True, json_response=True, host=host)
    app = profile.ProfileMiddleware(app)
    auth.mark_http_app_built()
    if oidc is None:
        return auth.LocalCallerMiddleware(app)
    resource = auth.ProtectedResource(oidc.issuer, path, public_url, oidc.required_scopes)
    return auth.BearerAuthMiddleware(app, auth.JWTVerifier(oidc, key_resolver), frozenset({HEALTH_PATH}), resource)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    env = os.environ
    p = argparse.ArgumentParser(prog="hub-mcp", description="MCP server for the central hub: read-only, with opt-in loop control.")
    p.add_argument("--transport", choices=TRANSPORTS, default=env.get("HUB_MCP_TRANSPORT", "stdio"))
    p.add_argument("--host", default=env.get("HUB_MCP_HOST", "127.0.0.1"))
    p.add_argument("--port", type=int, default=int(env.get("HUB_MCP_PORT", "8080")))
    p.add_argument("--path", default=env.get("HUB_MCP_PATH", "/mcp"))
    p.add_argument(
        "--allow-insecure-local", action="store_true",
        help="run streamable-http without OIDC; refused unless --host is loopback",
    )
    args = p.parse_args(argv)
    if args.transport not in TRANSPORTS:
        p.error(f"transport must be one of {TRANSPORTS}")
    return args


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    if args.transport == "stdio":
        mcp.run(transport="stdio")
        return

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    try:
        oidc = auth.resolve_auth(args.transport, args.host, args.allow_insecure_local)
        app = build_http_app(args.path, args.host, oidc, public_url=auth.load_public_url())
    except auth.StartupError as exc:
        print(f"hub-mcp: refusing to start: {exc}", file=sys.stderr)
        sys.exit(2)
    if oidc is None:
        logging.warning("hub-mcp: streamable-http WITHOUT auth on loopback %s (--allow-insecure-local)", args.host)
    else:
        logging.info("hub-mcp: OIDC auth on (issuer=%s, groups=%s)", oidc.issuer, sorted(oidc.allowed_groups))
    logging.info("hub-mcp: c1_read mode=%s, mode=%s", c1.c1_mode(), orient.mode())

    import uvicorn

    uvicorn.run(app, host=args.host, port=args.port, log_level="info", proxy_headers=True, server_header=False)


if __name__ == "__main__":
    main()
