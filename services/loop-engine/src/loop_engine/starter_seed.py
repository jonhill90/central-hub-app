"""The starter seed (spec 0053): a few sourced, non-secret starter rows for an empty workbench, written only when an
admin asks for them. Standard library only, but for psycopg on PostgreSQL.

    python -m loop_engine seed-starter (--db FILE | --pg-dsn-env [VAR]) [--json] [--dry-run]

It writes, each row checked by the store's own rules first and refused when any value looks like a key:

- `box_templates`: `python-research`, `node-web-builder`, `ops-readonly` and `playwright-box`, each on a public image
  pinned by digest;
- `skill_sources`: the jonhill90/skills marketplace, at the commit skills_catalog.json pins;
- `workbench_providers`: `anthropic-acpx` and `openai-acpx` (subscription harnesses through the pull queue, keyless by
  the schema's own rule) and `ollama-local` (loopback), all disabled, none with a secret_ref or a key_hint;
- `workbench_models` (spec 0062): `claude-subscription` on `anthropic-acpx`, the starter agents' default primary model:
  keyless, and its provider stays off, so nothing is called until an admin turns the provider on;
- `workbench_agents`: every agent a bundled graph's workers and judges name (`planner`, `reviewer`, `builder`,
  `researcher`, `synthesizer`, `operator`), as drafts whose primary model is `claude-subscription`, so a graph that uses
  them passes check_live_graph (spec 0062); an admin moves them out of draft, or picks another model, on /agents;
- `scheduled_triggers`: one scheduled-eval-loop.json trigger, off (enabled false, next_run_at NULL), its payload a dry
  run;
- `work_tasks`: the starter plan's tasks on the /work board, each citing the document it comes from.

Every row goes in with `INSERT ... ON CONFLICT DO NOTHING` in one transaction, so a second run writes nothing and the
counts stay the same; a row an admin has since changed is left as it is. A row it did write gets its `created` row on
the change trail (or, for a task, the board's `created` event), actor `starter-seed`, so the trail grows only once.

Nothing calls it on its own: not `migrate`, not `serve`'s start, not a page. An empty workbench stays empty until an
admin runs it.
"""

from __future__ import annotations

import contextlib
import datetime
import hashlib
import json
import re
import sqlite3
import sys
from pathlib import Path
from typing import Any

from .box_templates import check_fields as check_box_template
from .checkpoint import canonical_json
from .scheduler import check_payload, check_schedule_id
from .skill_sources import check_description as check_source_description
from .skill_sources import check_name as check_source_name
from .skill_sources import check_ref, check_repo_url, check_source_id
from .work_store import check_new_task, looks_like_a_credential
from .workbench import WorkbenchError, check_agent, check_change_actor, check_model, check_provider, looks_like_a_key

ACTOR = "starter-seed"
SPEC = "0053"
CATALOG = Path(__file__).resolve().parent / "skills_catalog.json"
# Providers before models (a model names its provider), models before the agents that name them as primary model.
TABLES = ("box_templates", "skill_sources", "workbench_providers", "workbench_models", "workbench_agents",
          "scheduled_triggers", "work_tasks")


class SeedError(Exception):
    """The seed could not be written; its text never names a DSN or a value."""


def _hex(kind: str, name: str, n: int) -> str:
    """A fixed id for a starter row: the same on every database and every run."""
    return hashlib.sha256(f"central-hub-starter:{kind}:{name}".encode()).hexdigest()[:n]


# Images: the public multi-arch index digests Docker Hub served on 2026-12-06 for python:3.12-slim, node:22-slim and
# debian:12-slim, the same pins as the web app's Box Builder presets (services/web/src/lib/box-template-preview.ts).
PYTHON_IMAGE = "docker.io/library/python@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016"
NODE_IMAGE = "docker.io/library/node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb"
DEBIAN_IMAGE = "docker.io/library/debian@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e"
# Base digest matches services/agent-box/Dockerfile.playwright (spec 0109).
PLAYWRIGHT_IMAGE = "docker.io/library/python@sha256:593bd06efe90efa80dc4eee3948be7c0fde4134606dd40d8dd8dbcade98e669c"

BOX_TEMPLATES = (
    {"name": "python-research", "base_image": PYTHON_IMAGE, "egress_policy": "https_allowlist",
     "allowed_hosts": ["pypi.org", "files.pythonhosted.org"], "cpu_millicores": 1000, "memory_mb": 1024,
     "description": "Python 3.12 slim for research and notebooks; reaches only PyPI over https. Starter template "
                    "(spec 0053)."},
    {"name": "node-web-builder", "base_image": NODE_IMAGE, "egress_policy": "https_allowlist",
     "allowed_hosts": ["registry.npmjs.org"], "cpu_millicores": 1000, "memory_mb": 2048, "ephemeral_mb": 4096,
     "description": "Node 22 slim for building web apps; reaches only the npm registry over https. Starter template "
                    "(spec 0053)."},
    {"name": "ops-readonly", "base_image": DEBIAN_IMAGE, "egress_policy": "loop_engine_only",
     "description": "Debian 12 slim for read-only operations work; reaches loop-engine and nothing else. Starter "
                    "template (spec 0053)."},
    {"name": "playwright-box", "base_image": PLAYWRIGHT_IMAGE, "egress_policy": "loop_engine_only",
     "cpu_millicores": 1000, "memory_mb": 2048, "ephemeral_mb": 4096,
     "description": "Headless Playwright Chromium UI done-gate box (services/agent-box/Dockerfile.playwright, "
                    "spec 0109); reaches loop-engine and nothing else. Starter template (spec 0053)."},
)

AGENTS = (
    {"agent_id": "planner", "display_name": "Planner",
     "role": "Breaks a goal into a plan of small, dependent tasks (plan-decompose-loop, task-dag-execute).",
     "skills": ["plan-decompose", "task-dag"], "tools": ["hub-mcp:read"],
     "rules": ["Write the plan as tasks on /work; never change code."]},
    {"agent_id": "reviewer", "display_name": "Reviewer",
     "role": "Judges a change against its acceptance criteria and answers PASS, FAIL, BLOCKED or ESCALATE "
             "(pr-review-loop's panel).",
     "skills": ["code-review"], "tools": ["hub-mcp:read"],
     "rules": ["Never review a change it made."]},
    {"agent_id": "builder", "display_name": "Builder",
     "role": "Makes the change a task asks for, in its own worktree, and says what it changed (pr-review-loop, "
             "bugfix-reproduce-loop).",
     "skills": ["build", "test"], "tools": ["hub-mcp:read", "git"],
     "rules": ["Work on a branch; never push to main."]},
    {"agent_id": "researcher", "display_name": "Researcher",
     "role": "Gathers sources and claims for a question, each cited (deep-research-verify-loop, research-synthesize-loop, "
             "provenance-loop).",
     "skills": ["research", "cite"], "tools": ["hub-mcp:read"],
     "rules": ["Cite every claim; never assert what no source says."]},
    {"agent_id": "synthesizer", "display_name": "Synthesizer",
     "role": "Writes one answer from the gathered sources, keeping each citation (deep-research-verify-loop, "
             "research-synthesize-loop).",
     "skills": ["synthesize", "cite"], "tools": ["hub-mcp:read"],
     "rules": ["Keep every citation the sources gave."]},
    {"agent_id": "operator", "display_name": "Operator",
     "role": "Plans and applies an infrastructure change behind its gates (infra-change-loop).",
     "skills": ["infra-change"], "tools": ["hub-mcp:read"],
     "rules": ["Change nothing a gate has not passed."]},
)
# Spec 0062: the starter agents' default primary model, on the starter Claude subscription harness (off until an admin
# turns it on), so a bundled graph naming them passes check_live_graph rather than answering 422.
STARTER_MODEL = {"model_id": "claude-subscription", "provider_id": "anthropic-acpx",
                 "display_name": "Claude (subscription harness, starter default)",
                 "capabilities": ["chat", "code", "review", "research"]}

PROVIDERS = (
    {"provider_id": "anthropic-acpx", "display_name": "Claude (subscription, acpx)", "kind": "acpx_harness",
     "base_url": "acpx://claude-acpx", "enabled": False, "lane": "subscription"},
    {"provider_id": "openai-acpx", "display_name": "Codex (subscription, acpx)", "kind": "acpx_harness",
     "base_url": "acpx://codex-acpx", "enabled": False, "lane": "subscription"},
    {"provider_id": "ollama-local", "display_name": "Ollama (local)", "kind": "ollama",
     "base_url": "http://127.0.0.1:11434", "enabled": False, "lane": "open_weight_fast"},
)

SCHEDULE = {"name": "Nightly eval (dry run)", "graph_id": "scheduled-eval-loop.json", "interval_seconds": 86400,
            "payload": {"inputs": {}, "dry_run": True}}

TASKS = (
    {"id": "starter-connect-a-provider", "title": "Connect a model provider", "priority": "p1", "status": "ready",
     "description": "Turn on one of the starter providers on /connect, or add one with its key in the vault, so a "
                    "workbench agent has a model. Source: docs/runbooks/run-and-test-loop-engine.md (live runs need a "
                    "provider and a primary model).",
     "acceptance": [{"text": "A provider shows connected on /connect", "done": False}]},
    {"id": "starter-pick-agent-models", "title": "Pick a model for planner, reviewer and builder", "priority": "p1",
     "status": "backlog", "depends_on": ["starter-connect-a-provider"],
     "description": "Give the starter agents a primary model on /agents and move them out of draft. Source: the "
                    "starter graphs in services/loop-engine/graphs, whose runners name these three agents.",
     "acceptance": [{"text": "planner, reviewer and builder each name a primary model", "done": False}]},
    {"id": "starter-first-dry-run", "title": "Start a dry run of pr-review-loop", "priority": "p2", "status": "ready",
     "description": "Start pr-review-loop.json as a dry run from /runs: stub executors, no tokens. Source: "
                    "services/loop-engine/README.md, Run it.",
     "acceptance": [{"text": "A pr-review-loop run reaches DELIVERED or ABORTED on /runs", "done": False}]},
    {"id": "starter-review-nightly-eval", "title": "Review the nightly eval trigger", "priority": "p3",
     "status": "backlog", "depends_on": ["starter-first-dry-run"],
     "description": "The starter seed adds the scheduled-eval-loop trigger off, as a dry run. Decide whether to turn "
                    "it on under Scheduled Loops on /runs. Source: spec 0047 (scheduler) and spec 0053.",
     "acceptance": [{"text": "The trigger is on, or left off on purpose", "done": False}]},
)


def _catalog_pin() -> tuple[str, str]:
    """(the skills repository's URL, the commit skills_catalog.json pins)."""
    data = json.loads(CATALOG.read_text(encoding="utf-8"))
    return f"https://github.com/{data['source_repo']}", data["pinned_commit"]


def _no_key(table: str, row: dict) -> None:
    """Spec 0053: a starter row holds nothing shaped like a key, in any text field (ids and a pinned digest aside,
    which are long hex by design and checked by their own rules)."""
    skip = {"base_image", "ref", "template_id", "source_id", "schedule_id"}
    for column, value in row.items():
        if column in skip or not isinstance(value, str):
            continue
        for word in value.replace('"', " ").split():
            if looks_like_a_key(word) or looks_like_a_credential(word):
                raise SeedError(f"{table}.{column} of a starter row looks like a key")
    if row.get("secret_ref") is not None or row.get("key_hint") is not None:
        raise SeedError(f"a starter {table} row names a key")


def starter_rows(now: datetime.datetime) -> dict[str, list[dict]]:
    """Every starter row, by table, as its columns; each checked by its store's rules. `now` is created_at."""
    rows: dict[str, list[dict]] = {t: [] for t in TABLES}
    for t in BOX_TEMPLATES:
        body = {k: v for k, v in t.items()}
        checked = check_box_template(body)
        rows["box_templates"].append({
            "template_id": f"bt-{_hex('box_template', t['name'], 16)}", "name": checked["name"],
            "description": checked["description"], "base_image": checked["base_image"],
            "command_json": canonical_json(checked["command"]), "cpu_millicores": checked["cpu_millicores"],
            "memory_mb": checked["memory_mb"], "ephemeral_mb": checked["ephemeral_mb"],
            "timeout_seconds": checked["timeout_seconds"], "egress_policy": checked["egress_policy"],
            "allowed_hosts_json": canonical_json(checked["allowed_hosts"]),
            "connector_ids_json": canonical_json(checked["connector_ids"]),
            "created_by": ACTOR, "created_at": now, "updated_at": now})
    url, commit = _catalog_pin()
    rows["skill_sources"].append({
        "source_id": check_source_id(f"src-{_hex('skill_source', url, 16)}"),
        "name": check_source_name("jonhill90/skills"), "kind": "git_marketplace", "repo_url": check_repo_url(url),
        "ref": check_ref(commit),
        "description": check_source_description("The skills marketplace the bundled catalog is built from, at the "
                                                "commit it pins. Starter source (spec 0053)."),
        "skill_markdown": None, "enabled": True, "created_by": ACTOR, "created_at": now, "updated_at": now})
    for a in AGENTS:
        checked = check_agent({**a, "status": "draft", "owner": "owner"}, partial=False)
        rows["workbench_agents"].append({
            "agent_id": checked["agent_id"], "display_name": checked["display_name"], "handle": checked["handle"],
            "role": checked["role"], "status": checked["status"], "owner": checked["owner"],
            "soul_md": checked["soul_md"], "rules_json": canonical_json(checked["rules"]),
            "skills_json": canonical_json(checked["skills"]), "tools_json": canonical_json(checked["tools"]),
            "primary_model": STARTER_MODEL["model_id"], "fallback_model": None, "rpm_limit": checked["rpm_limit"],
            "daily_tokens_limit": checked["daily_tokens_limit"], "daily_cost_usd_limit": None,
            "max_delegation_depth": checked["max_delegation_depth"], "box_runtime": checked["box_runtime"],
            "box_target": checked["box_target"], "box_gui_vnc": False, "version": 1,
            "connector_ids_json": "[]", "created_at": now, "updated_at": now})
    for p in PROVIDERS:
        checked = check_provider(dict(p), partial=False)
        rows["workbench_providers"].append({
            "provider_id": checked["provider_id"], "display_name": checked["display_name"], "kind": checked["kind"],
            "base_url": checked["base_url"], "secret_ref": None, "key_hint": None, "enabled": checked["enabled"],
            "status": "not_connected", "lane": checked["lane"], "created_at": now, "updated_at": now})
    model = check_model(dict(STARTER_MODEL))
    rows["workbench_models"].append({
        "model_id": model["model_id"], "provider_id": model["provider_id"], "display_name": model["display_name"],
        "context_window": model["context_window"], "capabilities_json": canonical_json(model["capabilities"]),
        "enabled": model["enabled"], "updated_at": now})
    payload = check_payload(SCHEDULE["payload"])
    rows["scheduled_triggers"].append({
        "schedule_id": check_schedule_id(f"sch-{_hex('schedule', SCHEDULE['graph_id'], 16)}"),
        "name": SCHEDULE["name"], "graph_id": SCHEDULE["graph_id"], "agent_id": None,
        "interval_seconds": SCHEDULE["interval_seconds"], "payload_json": canonical_json(payload), "enabled": False,
        "next_run_at": None, "created_by": ACTOR, "created_at": now, "updated_at": now})
    for t in TASKS:
        fields, actor = check_new_task({**t, "labels": ["starter"], "spec_ref": SPEC, "actor": ACTOR})
        rows["work_tasks"].append({
            "id": fields["id"], "title": fields["title"], "description": fields["description"],
            "status": fields["status"], "priority": fields["priority"], "assignee_agent_id": None,
            "created_by": actor, "repo": "", "spec_ref": fields["spec_ref"],
            "labels": canonical_json(fields["labels"]), "acceptance": canonical_json(fields["acceptance"]),
            "depends_on": canonical_json(fields["depends_on"]), "version": 1, "created_at": now, "updated_at": now})
    for table, items in rows.items():
        for row in items:
            _no_key(table, row)
    return rows


# Each table's key (what "present" counts) and its change-trail kind; a task's trail is the board's own events.
KEYS = {"box_templates": ("name", "box_template"), "skill_sources": ("source_id", "skill_source"),
        "workbench_agents": ("agent_id", "agent"), "workbench_providers": ("provider_id", "provider"),
        "workbench_models": ("model_id", "model"),
        "scheduled_triggers": ("schedule_id", "schedule"), "work_tasks": ("id", None)}
ID_COLUMN = {"box_templates": "template_id"}
_PG_TABLE = re.compile(r"(?<![.\w])(" + "|".join((*TABLES, "workbench_changes", "work_events")) + r")\b")


class _Db:
    """One connection, '?' placeholders, and the table prefix of its backend."""

    def __init__(self, con: Any, *, pg: bool) -> None:
        self.con, self.pg = con, pg

    def sql(self, text: str) -> str:
        return _PG_TABLE.sub(r"loop.\1", text).replace("?", "%s") if self.pg else text

    def param(self, value: Any) -> Any:
        if self.pg:
            return value
        if isinstance(value, datetime.datetime):
            return value.astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")
        if isinstance(value, bool):
            return int(value)
        return value

    def execute(self, text: str, params: tuple = ()) -> Any:
        return self.con.execute(self.sql(text), tuple(self.param(p) for p in params))


def _write(db: _Db, rows: dict[str, list[dict]], now: datetime.datetime, *, dry_run: bool) -> dict:
    summary: dict[str, dict[str, int]] = {}
    actor = check_change_actor(ACTOR)
    for table in TABLES:
        key, kind = KEYS[table]
        inserted = 0
        for row in rows[table]:
            columns = list(row)
            if dry_run:
                found = db.execute(f"SELECT 1 FROM {table} WHERE {key} = ?", (row[key],)).fetchone()
                inserted += 0 if found else 1
                continue
            cur = db.execute(
                f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' for _ in columns)})"
                " ON CONFLICT DO NOTHING", tuple(row[c] for c in columns))
            if cur.rowcount != 1:
                continue
            inserted += 1
            if kind is not None:
                db.execute("INSERT INTO workbench_changes (entity_kind, entity_id, op, actor, changed_fields, summary,"
                           " created_at) VALUES (?, ?, 'created', ?, '[]', ?, ?)",
                           (kind, row[ID_COLUMN.get(table, key)], actor, "starter seed (spec 0053)", now))
            else:
                meta = canonical_json({"status": row["status"], "priority": row["priority"]})
                db.execute("INSERT INTO work_events (task_id, kind, actor, body, meta, created_at)"
                           " VALUES (?, 'created', ?, ?, ?, ?)", (row["id"], ACTOR, "starter seed (spec 0053)", meta, now))
        keys = [r[key] for r in rows[table]]
        marks = ", ".join("?" for _ in keys)
        present = db.execute(f"SELECT count(*) FROM {table} WHERE {key} IN ({marks})", tuple(keys)).fetchone()[0]
        summary[table] = {"inserted": inserted, "present": int(present) + (inserted if dry_run else 0)}
    return summary


def seed_sqlite(path: str, *, dry_run: bool = False, now: datetime.datetime | None = None) -> dict:
    """The starter rows in a SQLite workbench file (serve's --db), its tables made first as its stores make them."""
    from .work_store import SqliteWorkStore
    from .workbench import SqliteWorkbenchStore

    now = now or datetime.datetime.now(datetime.timezone.utc)
    rows = starter_rows(now)
    try:
        SqliteWorkbenchStore(path).close()
        SqliteWorkStore(path).close()
    except WorkbenchError as exc:
        raise SeedError(str(exc)) from None
    con = sqlite3.connect(str(path), isolation_level=None, timeout=10)
    try:
        con.execute("PRAGMA foreign_keys = ON")
        con.execute("BEGIN IMMEDIATE")
        try:
            summary = _write(_Db(con, pg=False), rows, now, dry_run=dry_run)
        except BaseException:
            con.execute("ROLLBACK")
            raise
        con.execute("ROLLBACK" if dry_run else "COMMIT")
    except sqlite3.Error as exc:
        raise SeedError(f"the workbench file refused the starter seed ({exc.__class__.__name__}); nothing was changed") \
            from None
    finally:
        con.close()
    return summary


def seed_pg(dsn: str, env_name: str, *, dry_run: bool = False, now: datetime.datetime | None = None) -> dict:
    """The starter rows in PostgreSQL's schema loop, in one transaction; errors name only the SQLSTATE."""
    import psycopg

    from .pg_checkpoint import CONNECT_TIMEOUT, check_dsn

    check_dsn(dsn, env_name)
    now = now or datetime.datetime.now(datetime.timezone.utc)
    rows = starter_rows(now)
    try:
        con = psycopg.connect(dsn, autocommit=True, connect_timeout=CONNECT_TIMEOUT, application_name="loop-engine")
    except psycopg.Error:
        raise SeedError("the database cannot be reached") from None
    try:
        missing = [t for t in (*TABLES, "workbench_changes", "work_events")
                   if con.execute("SELECT to_regclass(%s) IS NULL", (f"loop.{t}",)).fetchone()[0]]
        if missing:
            raise SeedError("the database has no schema loop tables for the seed: run `loop-engine migrate` first")
        with con.transaction(force_rollback=dry_run):
            summary = _write(_Db(con, pg=True), rows, now, dry_run=dry_run)
    except psycopg.Error as exc:
        raise SeedError(f"the database refused the starter seed (SQLSTATE {exc.sqlstate or 'unknown'}); nothing was "
                        "changed") from None
    finally:
        with contextlib.suppress(psycopg.Error):
            con.close()
    return summary


def main(argv: list[str] | None = None) -> int:
    from .cli import main as cli_main

    return cli_main(["seed-starter", *(sys.argv[1:] if argv is None else argv)])


if __name__ == "__main__":
    raise SystemExit(main())
