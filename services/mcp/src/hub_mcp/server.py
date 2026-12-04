"""hub-mcp server. Read-only tools, plus opt-in loop control (spec 0024: admin-only actions; spec 0026: loop_graphs,
read-only); stdio by default, optional OIDC-guarded streamable-http."""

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

from hub_mcp import auth, c1, graph, loop_control, loops, notebook, orient, remote

mcp = MCPServer("hub-mcp")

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
    auth.mark_http_app_built()
    if oidc is None:
        return auth.LocalCallerMiddleware(app)
    resource = auth.ProtectedResource(oidc.issuer, path, public_url)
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
