"""loop-engine's command line.

    python -m loop_engine validate [--validate-only] [--json] FILE...
    python -m loop_engine schema      # prints the graph JSON Schema, the source of schemas/graph.schema.json
    python -m loop_engine run GRAPH [--dry-run] [--db FILE | --pg-dsn-env [VAR]]
                                    [--run-id ID | --resume ID [--answer YES|NO] [--steer TEXT]]
                                    [--input KEY=VALUE]... [--changed-file PATH]... [--checks FILE] [--repo DIR]
                                    [--base REV] [--json]
                                    [--branch NAME --builder-cmd ARG... [--base-ref REV] [--builder-env-allow VAR]...
                                     [--worktree-root DIR]]
    python -m loop_engine migrate [--pg-dsn-env [VAR]]
    python -m loop_engine emit-facts RUN_ID (--db FILE | --pg-dsn-env [VAR])
    python -m loop_engine serve (--db FILE | --pg-dsn-env [VAR]) [--host HOST] [--port PORT] [--bearer-token-env VAR]
                                [--worker-token-env VAR] [--chat-harness-wait SECONDS]
                                [--vault-backend disabled|file|k8s-secret|openbao] [--allow-live-boxes]
                                [--graphs-dir DIR [--max-concurrent-runs N] [--pressure-gate] [--allow-live-workbench]
                                 [--repo-gate-config FILE]
                                 [--enable-scheduler [--scheduler-tick-seconds S]]]
    python -m loop_engine ontology-sync (--db FILE | --pg-dsn-env [VAR]) [--json]
    python -m loop_engine seed-starter (--db FILE | --pg-dsn-env [VAR]) [--json] [--dry-run]
    python -m loop_engine compose SPEC.json [--out FILE [--force]] [--pr-draft FILE]
                                  [--commit-to REPO [--push --yes]]
    python -m loop_engine ontology-versions list|propose|apply|rollback|export (--db FILE | --pg-dsn-env [VAR])
                                  [--version-id ID] [--patch FILE] [--actor NAME]
    python -m loop_engine worker --hub-url URL --token-file FILE --worker-id ID --harnesses H[,H...]
                                 [--command-template T] [--workdir DIR] [--job-timeout S] [--max-jobs N]
    python -m loop_engine rag-sync [--url URL (--token-file FILE | --token-env VAR)] --root PREFIX=DIR...
                                   [--timeout S] [--max-chars N] [--dry-run] [--json]

`validate` exits 0 when every file is a valid graph, 1 when any is not (each problem printed with its code and
location), and 2 for a usage error. `run` validates first and runs nothing when the graph is invalid (exit 1); then it
exits 0 when the run delivered, 1 when it aborted or failed, 3 when it paused for a person's answer, 4 when another
controller holds the run (spec 0020), and 2 for a usage or configuration error (spec 0019).

Checkpoints go to a SQLite file (`--db`) or, with `--pg-dsn-env`, to PostgreSQL's schema `loop` through the libpq
connection string in the environment variable named (default LOOP_ENGINE_PG_DSN), which needs the `pg` extra.

Spec 0021: `migrate` applies sql/loop_schema.sql, safe to run again (exit 0, or 1 when the database refuses);
`emit-facts` prints a DELIVERED or ABORTED run's receipt as append-only SQL for the fact graph (exit 0, 1 when the
run is missing, not finished or its receipt does not match its sha256); `serve` runs the read and control API on
loopback (exit 2 when it refuses to start, for example on another host without a bearer token). Each exits 2 for a
usage error.

Spec 0023: `run --branch NAME --builder-cmd ...` binds the CLI builder (spec 0020) as the worker and the run's diff
source in a worktree of `--repo` on a new branch from `--base-ref` (default HEAD); with `--worktree-root` a paused or
failed run keeps its worktree and branch, and `--resume` in another process re-attaches to them, then commits the
reviewed change once the run is DELIVERED. `serve --graphs-dir DIR` also takes `POST /runs` and
`POST /runs/<id>/resume`, dry runs of the graphs in DIR on at most `--max-concurrent-runs` threads; with
`--pressure-gate` (or LOOP_ENGINE_PRESSURE_GATE=1) a run starts only while Linux's /proc says the host has room
(spec 0028), and never when it cannot be read; GET /pressure shows the gate's verdict (spec 0031).
`POST /runs/<id>/reclaim` assesses an UNKNOWN run on the controller's evidence or on /proc (spec 0031).

Spec 0035: `serve` also answers `/workbench/*` (agents, providers, models, today's usage) from the same database as its
checkpoints: the --db file, or schema loop's workbench tables, which `migrate` adds.

Spec 0038: and `POST /workbench/chat`, one live chat turn with a workbench agent behind the policy gate, its usage
written to the same database's ledger (the --db file's usage_ledger, or loop.usage_ledger). A provider's key is read
at the call from the environment variable or the file under LOOP_ENGINE_PROVIDER_SECRETS_DIR its secret_ref names
(secret_resolver.py); none is ever stored.

Spec 0039: and `/workbench/tasks/*`, the shared task board (tasks, claims, handoffs and their append-only events), on
the same database: the --db file's work_tasks and work_events, or schema loop's, which `migrate` adds.

Spec 0040: `serve --graphs-dir DIR --allow-live-workbench` (or LOOP_ENGINE_ALLOW_LIVE_WORKBENCH=1) also starts live
runs: each worker and judge runs as the workbench agent it names, through /chat's policy gate, the provider's pinned
key and the usage ledger (workbench_live.py). Off by default, so a server starts dry runs only until it is turned on.

Spec 0041: and the knowledge graph on the same database: `/workbench/ontology`, `/workbench/facts` (the append-only
runtime facts, the --db file's runtime_facts or loop.runtime_facts, which `migrate` adds) and `/workbench/rag/*` (the
retrieval store, its rag_* tables). With --graphs-dir, a run it takes to DELIVERED has its receipt's facts appended.

Spec 0044: `serve` also keeps the subscription meta-harness's pull queue (`/workbench/harness/*`, harness_dispatch.py)
on the same database; `--worker-token-env VAR` names a second bearer token that reaches only the worker routes
(it needs `--bearer-token-env` too, with a different token), and
`--chat-harness-wait` how long /chat waits for a harness turn before it answers 202 (default 25 seconds). A chat turn's
and a live step's prompt carry the context context_builder.py assembles, its facts read from the same runtime facts.
Each run it starts holds a lease it renews, and an expired one is reclaimed before the next start. `worker` is the
pull worker an agent box runs (harness_worker.py): it polls the queue and runs each job through acpx, the prompt on
stdin, never through a shell.

Spec 0045: `serve --vault-backend NAME` (or LOOP_ENGINE_VAULT_BACKEND) chooses the workbench's write-only secret vault
(secret_vault.py; disabled by default), behind GET /workbench/secrets/status, POST /workbench/secrets and
DELETE /workbench/secrets/<namespace>/<slug>; serve refuses to start with a backend it cannot build. At its start it
also writes ontology.json's projection into the workbench store's loop.ontology_* tables (or the --db file's
ontology_* tables), a no-op when they already hold this sha256; a store not yet migrated is reported on stderr and
the start goes on. `ontology-sync` does the same once and exits 0 (1 when the database refuses, 2 for a usage error).

Spec 0046: `serve --allow-live-boxes` (or LOOP_ENGINE_ALLOW_LIVE_BOXES=1) lets POST /workbench/boxes apply an agent's
Job and NetworkPolicy to the Kubernetes API (box_live.py: LOOP_ENGINE_BOX_K8S_API, the ServiceAccount token and CA under
LOOP_ENGINE_BOX_SA_DIR, LOOP_ENGINE_BOX_NAMESPACE, LOOP_ENGINE_BOX_TARGET, LOOP_ENGINE_BOX_MAX_ACTIVE); off by default, a
launch is then a dry run or 503. serve refuses to start (exit 2) with live boxes on and a setting it cannot use. A
connector's actions (POST /workbench/connectors/<id>/execute, connector_exec.py) trust LOOP_ENGINE_CONNECTOR_CA_FILE's CA
besides the system's.

Spec 0058: LOOP_ENGINE_BOX_TOKENS=1 gives each live box its own short-lived token (box_auth.py; the key is
LOOP_ENGINE_BOX_TOKEN_SECRET, or one derived from the bearer token; serve refuses to start with neither),
LOOP_ENGINE_BOX_TTY (off, k8s or local; local only on loopback) turns on the box terminal and the watch relay
(box_tty.py, box_watch.py), and LOOP_ENGINE_BOX_WATCH_IMAGE (pinned by digest) makes the loopback watch sidecar a launch
option, every launch's with LOOP_ENGINE_BOX_WATCH=1. Each is off by default.

Spec 0047: `serve --enable-scheduler` (or LOOP_ENGINE_ENABLE_SCHEDULER=1, with --graphs-dir) starts the scheduler thread
(scheduler.py), which starts each enabled scheduled trigger's run every interval_seconds, claimed by compare and set so
a firing starts once; off by default, GET /workbench/schedules says so and Run Now still starts a trigger's run.

Spec 0053: `seed-starter` writes the starter rows (starter_seed.py) into the --db file or schema loop: three box
templates, the jonhill90/skills source, the draft planner, reviewer and builder agents, three keyless providers turned
off, one scheduled eval trigger turned off and set to dry run, and the starter plan's tasks. INSERT ... ON CONFLICT DO
NOTHING in one transaction, so running it again writes nothing; `--dry-run` says what it would write and writes
nothing. Only this command writes them: `migrate`, `serve` and the pages never do. Exit 0, 1 when the database refuses
(nothing is written), 2 for a usage error.

Spec 0056: `serve --graphs-dir` runs at most `--max-concurrent-runs` runs at once, else LOOP_ENGINE_MAX_CONCURRENT_RUNS,
else 8 (it was 2), from 1 to 64; a run parked WAITING_CHILDREN holds none, and serve resumes the parked runs whose
children stopped when it starts. With `--allow-live-workbench`, `--repo-gate-config FILE` (or
LOOP_ENGINE_REPO_GATE_CONFIG) binds repo_gate's allowlisted check commands (repo_gate.py), and a live worker calls the
connector actions its agent is granted as structured tools (worker_tools.py).

Spec 0057: `compose` turns a structured loop specification into a graph file checked by V01-V08 (composer.py): it
prints the graph or writes `--out` (a new file unless `--force`), writes the pull request draft with `--pr-draft`, and
with `--commit-to REPO` commits the graph and its web fixture on a new local branch; it pushes only with `--push --yes`.
Exit 0, 1 for a specification that makes no valid graph (each problem printed), 2 for one that cannot be read.
`ontology-versions` lists the ontology's versions, proposes one from a G-Onto patch, applies one (the one in force
before is its rollback snapshot), rolls back the one in force, or exports a version's ontology.json text
(ontology_evolve.py). serve's retrieval store computes embeddings when the environment names a producer
(LOOP_ENGINE_EMBEDDINGS_URL and LOOP_ENGINE_EMBEDDINGS_KEY, or LOOP_ENGINE_EMBEDDINGS=hashing; embeddings.py).
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import re
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any, Callable

from .checkpoint import FINAL_STATUSES, CheckpointError, CheckpointStore, RunLockedError
from .cli_builder import ENV_NAME as BUILDER_ENV_NAME
from .cli_builder import BuilderError, CliBuilder, DeliveredCommit
from .workbench_live import LIVE_ENV
from .providers import (
    GitDiffArtifact,
    OmniRouteAdapter,
    ProviderError,
    ScriptExecutor,
    StaticArtifact,
    StubExecutor,
)
from .runner import Executors, GraphInvalid, ResumeError, preflight, run_graph
from .schema import JSON_SCHEMA
from .validator import load_file, summary, validate_graph

EXIT_FOR_STATUS = {"DELIVERED": 0, "ABORTED": 1, "FAILED": 1, "PAUSED_ASK": 3}
INPUT = re.compile(r"^([a-z][a-z0-9_]{0,63})=(.*)$", re.DOTALL)
ENV_NAME = re.compile(r"^[A-Z_][A-Z0-9_]{0,127}$")
PRESSURE_GATE_ENV = "LOOP_ENGINE_PRESSURE_GATE"
PG_DSN_ENV = "LOOP_ENGINE_PG_DSN"
EXIT_LOCKED = 4
# A builder command's program is one path or name: whitespace or a shell character there means a shell line.
SHELL_LINE = re.compile(r"[\s;|&$`<>()*?!~'\"\\]")


def _validate(path: str) -> dict:
    data, errors = load_file(path)
    errors = errors or validate_graph(data)
    result = {"file": path, "valid": not errors, "errors": [e.to_dict() for e in errors]}
    if not errors:
        result["graph"] = data["graph"]
        result["summary"] = summary(data)
    return result


def _count(n: int, word: str) -> str:
    return f"{n} {word}" + ("" if n == 1 else "s")


def _print_text(result: dict) -> None:
    if result["valid"]:
        s = result["summary"]
        words = (("nodes", "node"), ("panels", "panel"), ("edges", "edge"), ("bounded_edges", "bounded loop-back edge"))
        counts = ", ".join(_count(s[key], word) for key, word in words)
        print(f"{result['file']}: valid {result['graph']} ({counts})")
        return
    print(f"{result['file']}: invalid, {len(result['errors'])} problem(s)")
    for e in result["errors"]:
        where = e["path"]
        if e["node"] is not None:
            where += f" [node {e['node']}]"
        if e["edge"] is not None:
            where += f" [edge {e['edge']}]"
        print(f"  {e['code']} {where}: {e['message']}")


class _Usage(Exception):
    pass


def _inputs(pairs: list[str]) -> dict:
    inputs = {}
    for pair in pairs:
        match = INPUT.match(pair)
        if not match:
            raise _Usage("--input takes KEY=VALUE, KEY in lower-case snake_case")
        inputs[match.group(1)] = match.group(2)
    return inputs


def _checks(path: str | None) -> dict:
    if path is None:
        return {}
    try:
        with open(path, encoding="utf-8") as f:
            checks = json.load(f)
    except (OSError, ValueError) as exc:
        raise _Usage(f"cannot read --checks: {exc.__class__.__name__}") from None
    if not isinstance(checks, dict):
        raise _Usage('--checks is a JSON object: {"<check id>": ["command", "arg", ...]}')
    return checks


def _bindings(args: argparse.Namespace) -> tuple[Executors, object]:
    if args.dry_run:
        stub = StubExecutor()
        return Executors(stub, stub, stub), StaticArtifact(args.changed_file)
    if args.changed_file:
        raise _Usage("--changed-file is for --dry-run; a run reads its changes from git (--base)")
    if not args.base:
        raise _Usage("a run needs --base, the git revision the change is reviewed against")
    adapter = OmniRouteAdapter.from_env()
    script = ScriptExecutor(_checks(args.checks), cwd=args.repo, secrets=adapter.redaction_values())
    executors = Executors(adapter, adapter, script, adapters=("openai-compatible",))
    return executors, GitDiffArtifact(args.repo, args.base)


def _wants_builder(args: argparse.Namespace) -> bool:
    return bool(args.branch or args.builder_cmd or args.builder_env_allow or args.worktree_root or args.base_ref)


def _builder_argv(values: list[str]) -> list[str]:
    """--builder-cmd as an argument list: one JSON array, or the flag repeated, one argument each; never a shell line."""
    if len(values) == 1 and values[0].lstrip().startswith("["):
        try:
            argv = json.loads(values[0])
        except ValueError:
            raise _Usage("--builder-cmd is not a JSON array of strings") from None
    else:
        argv = list(values)
    if not isinstance(argv, list) or not argv or not all(isinstance(a, str) and a for a in argv):
        raise _Usage("--builder-cmd is a JSON array of strings, or the flag repeated with one argument each")
    if SHELL_LINE.search(argv[0]):
        raise _Usage("--builder-cmd takes an argument list, never a shell line: its program is one path or name")
    return argv


def _builder(args: argparse.Namespace, secrets: tuple[str, ...]) -> CliBuilder:
    """The CLI builder the run flags bind (spec 0023); every refusal is a _Usage error naming no value."""
    if args.dry_run or args.base or args.changed_file:
        raise _Usage("a builder run reads its change from its own worktree: no --dry-run, --base or --changed-file")
    if not args.branch or not args.builder_cmd:
        raise _Usage("a builder run needs --branch and --builder-cmd")
    if args.resume and not args.worktree_root:
        raise _Usage("--resume of a builder run needs the --worktree-root its worktree was kept in")
    for name in args.builder_env_allow:
        if not BUILDER_ENV_NAME.match(name):
            raise _Usage("--builder-env-allow takes the name of an environment variable")
        if name.upper().startswith("LOOP_ENGINE_") or name in (args.pg_dsn_env, "PGPASSFILE", "PGPASSWORD"):
            raise _Usage(f"--builder-env-allow {name}: the engine's own settings never reach a builder")
    try:
        return CliBuilder(
            args.repo,
            args.base_ref or "HEAD",
            args.branch,
            _builder_argv(args.builder_cmd),
            env_allow=tuple(args.builder_env_allow),
            secrets=secrets,
            worktree_root=args.worktree_root,
            resume=bool(args.resume),
        )
    except BuilderError as exc:
        raise _Usage(str(exc)) from None


def _pg_dsn(env_name: str) -> str:
    """The checked DSN in the variable `env_name`, for --pg-dsn-env; a _Usage error never names its value."""
    if not ENV_NAME.match(env_name):
        raise _Usage("--pg-dsn-env takes the name of an environment variable, not a connection string")
    try:
        from .pg_checkpoint import check_dsn
    except ImportError:
        raise _Usage("--pg-dsn-env needs the pg extra (psycopg): install loop-engine[pg]") from None
    dsn = os.environ.get(env_name, "")
    if not dsn:
        raise _Usage(f"{env_name} is not set")
    try:
        check_dsn(dsn, env_name)
    except CheckpointError as exc:
        raise _Usage(str(exc)) from None
    return dsn


def _store_factory(args: argparse.Namespace) -> Callable[[], CheckpointStore]:
    """Opens the store of --db or --pg-dsn-env (spec 0020), once per call; checks the settings first."""
    if not args.pg_dsn_env:
        path = args.db or ":memory:"
        return lambda: CheckpointStore(path)
    dsn = _pg_dsn(args.pg_dsn_env)
    from .pg_checkpoint import PgCheckpointStore

    return lambda: PgCheckpointStore(dsn, env_name=args.pg_dsn_env)


def _workbench_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's workbench store (spec 0035), on the same database as its checkpoints: the --db file's own tables, or
    schema loop's workbench tables through --pg-dsn-env. Opened per request, so a database migrated after the start
    serves it at once; until then its paths answer 503."""
    if not args.pg_dsn_env:
        from .workbench import SqliteWorkbenchStore

        path = args.db
        return lambda: SqliteWorkbenchStore(path)
    dsn = _pg_dsn(args.pg_dsn_env)
    from .pg_checkpoint import PgWorkbenchStore

    return lambda: PgWorkbenchStore(dsn, env_name=args.pg_dsn_env)


def _work_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's task board (spec 0039), on the same database as its checkpoints, opened per request."""
    if not args.pg_dsn_env:
        from .work_store import SqliteWorkStore

        path = args.db
        return lambda: SqliteWorkStore(path)
    dsn = _pg_dsn(args.pg_dsn_env)
    from .pg_checkpoint import PgWorkStore

    return lambda: PgWorkStore(dsn, env_name=args.pg_dsn_env)


def _facts_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's runtime facts (spec 0041), on the same database as its checkpoints, opened per request."""
    if not args.pg_dsn_env:
        from .runtime_facts import SqliteRuntimeFactsStore

        path = args.db
        return lambda: SqliteRuntimeFactsStore(path)
    dsn = _pg_dsn(args.pg_dsn_env)
    from .pg_checkpoint import PgRuntimeFactsStore

    return lambda: PgRuntimeFactsStore(dsn, env_name=args.pg_dsn_env)


def _rag_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's retrieval store (specs 0033, 0041), on the same database as its checkpoints, opened per request; with
    the embedding producer the environment names (spec 0057, embeddings.py), or none: retrieval by text alone."""
    from .embeddings import producer_from_env

    try:
        embedder = producer_from_env()
    except ValueError as exc:
        raise SystemExit(f"loop-engine serve: {exc}") from None
    if not args.pg_dsn_env:
        from .rag_store import SqliteRagStore

        path = args.db
        return lambda: SqliteRagStore(path, embedder=embedder)
    dsn = _pg_dsn(args.pg_dsn_env)
    from .pg_checkpoint import PgRagStore

    return lambda: PgRagStore(dsn, env_name=args.pg_dsn_env, embedder=embedder)


def _intake_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's event-driven feature intake store, on PostgreSQL when --pg-dsn-env is set, else SQLite."""
    pg_dsn_env = getattr(args, "pg_dsn_env", None)
    if pg_dsn_env:
        dsn = _pg_dsn(pg_dsn_env)
        from .pg_stores import PgIntakeStore

        return lambda: PgIntakeStore(dsn, env_name=pg_dsn_env)
    from .intake import IntakeStore

    db_path = os.environ.get("LOOP_ENGINE_INTAKE_DB", "").strip()
    if not db_path:
        db_path = getattr(args, "db", None) or "intake.sqlite"
    return lambda: IntakeStore(db_path)


def _mastery_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's automated tool mastery store, on PostgreSQL when --pg-dsn-env is set, else SQLite."""
    pg_dsn_env = getattr(args, "pg_dsn_env", None)
    if pg_dsn_env:
        dsn = _pg_dsn(pg_dsn_env)
        from .pg_stores import PgToolMasteryStore

        return lambda: PgToolMasteryStore(dsn, env_name=pg_dsn_env)
    from .tool_mastery import ToolMasteryStore

    db_path = os.environ.get("LOOP_ENGINE_MASTERY_DB", "").strip()
    if not db_path:
        db_path = getattr(args, "db", None) or "mastery.sqlite"
    return lambda: ToolMasteryStore(db_path)


def _trigger_bus(args: argparse.Namespace) -> Any:
    """serve's in-process event trigger bus (W27-S2), on PostgreSQL when --pg-dsn-env is set, else SQLite."""
    pg_dsn_env = getattr(args, "pg_dsn_env", None)
    if pg_dsn_env:
        dsn = _pg_dsn(pg_dsn_env)
        from .pg_stores import PgTriggerBus

        return PgTriggerBus(dsn, env_name=pg_dsn_env)
    import tempfile
    from .trigger_bus import TriggerBus

    db_path = os.environ.get("LOOP_ENGINE_TRIGGER_BUS_DB", "").strip()
    if not db_path:
        db_path = getattr(args, "db", None) or os.path.join(tempfile.gettempdir(), "trigger_events.sqlite")
    return TriggerBus(db_path)


def _box_score_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's passive agent box score store, on PostgreSQL when --pg-dsn-env is set, else SQLite."""
    pg_dsn_env = getattr(args, "pg_dsn_env", None)
    if pg_dsn_env:
        dsn = _pg_dsn(pg_dsn_env)
        from .pg_stores import PgBoxScoreStore

        return lambda: PgBoxScoreStore(dsn, env_name=pg_dsn_env)
    import tempfile

    from .box_score import BoxScoreStore

    db_path = os.environ.get("LOOP_ENGINE_BOX_SCORE_DB", "").strip()
    if not db_path:
        db_path = getattr(args, "db", None) or os.path.join(tempfile.gettempdir(), "box_score.sqlite")
    return lambda: BoxScoreStore(db_path)


def _agent_governance_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's A11 agent governance store, on PostgreSQL when --pg-dsn-env is set, else SQLite."""
    pg_dsn_env = getattr(args, "pg_dsn_env", None)
    if pg_dsn_env:
        dsn = _pg_dsn(pg_dsn_env)
        from .pg_stores import PgAgentGovernanceStore

        return lambda: PgAgentGovernanceStore(dsn, env_name=pg_dsn_env)
    import tempfile

    from .agent_governance import AgentGovernanceStore

    db_path = os.environ.get("LOOP_ENGINE_AGENT_GOVERNANCE_DB", "").strip()
    if not db_path:
        db_path = getattr(args, "db", None) or os.path.join(tempfile.gettempdir(), "agent_governance.sqlite")
    return lambda: AgentGovernanceStore(db_path)


def _x_radar_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's X Signal Radar store, on PostgreSQL when --pg-dsn-env is set, else SQLite."""
    pg_dsn_env = getattr(args, "pg_dsn_env", None)
    if pg_dsn_env:
        dsn = _pg_dsn(pg_dsn_env)
        from .pg_stores import PgXRadarStore

        return lambda: PgXRadarStore(dsn, env_name=pg_dsn_env)
    from .api import _resolve_x_radar_db_path
    from .x_radar import XRadarStore

    def _open_sqlite() -> XRadarStore:
        db_path = _resolve_x_radar_db_path()
        db_path.parent.mkdir(parents=True, exist_ok=True)
        return XRadarStore(db_path)

    return _open_sqlite


def _step_timing_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's step timing store, on PostgreSQL when --pg-dsn-env is set, else SQLite."""
    pg_dsn_env = getattr(args, "pg_dsn_env", None)
    if pg_dsn_env:
        dsn = _pg_dsn(pg_dsn_env)
        from .pg_stores import PgStepTimingStore

        return lambda: PgStepTimingStore(dsn, env_name=pg_dsn_env)
    import tempfile

    from .step_timing import StepTimingStore

    db_path = os.environ.get("LOOP_ENGINE_STEP_TIMING_DB", "").strip()
    if not db_path:
        db_path = getattr(args, "db", None) or os.path.join(tempfile.gettempdir(), "step_timing.sqlite")
    return lambda: StepTimingStore(db_path)


def _pr_roti_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's passive real-PR ROTI store, on PostgreSQL when --pg-dsn-env is set, else SQLite."""
    pg_dsn_env = getattr(args, "pg_dsn_env", None)
    if pg_dsn_env:
        dsn = _pg_dsn(pg_dsn_env)
        from .pg_stores import PgPrRotiStore

        return lambda: PgPrRotiStore(dsn, env_name=pg_dsn_env)
    import tempfile

    from .pr_roti import PrRotiStore

    db_path = os.environ.get("LOOP_ENGINE_PR_ROTI_DB", "").strip()
    if not db_path:
        db_path = getattr(args, "db", None) or os.path.join(tempfile.gettempdir(), "pr_roti.sqlite")
    return lambda: PrRotiStore(db_path)


def _signals_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's research & signal radar store, on the same database as its checkpoints, opened per request."""
    if not args.pg_dsn_env:
        from .signals import SqliteSignalStore

        path = args.db
        return lambda: SqliteSignalStore(path)
    dsn = _pg_dsn(args.pg_dsn_env)
    from .pg_checkpoint import PgSignalStore

    return lambda: PgSignalStore(dsn, env_name=args.pg_dsn_env)


def _synergy_factory(args: argparse.Namespace) -> Callable[[], Any]:
    """serve's spec 0082 synergy store (leases, handoff packets, minted ids), on the checkpoints' database."""
    if not args.pg_dsn_env:
        from .synergy import SqliteSynergyStore

        path = args.db
        return lambda: SqliteSynergyStore(path)
    dsn = _pg_dsn(args.pg_dsn_env)
    from .pg_checkpoint import PgSynergyStore

    return lambda: PgSynergyStore(dsn, env_name=args.pg_dsn_env)


def _signal_system1() -> Any:
    """Optional System-1 client from HUB_SYSTEM1_* environment variables for signal radar triage, or None."""
    from .system1 import system1_from_env

    try:
        return system1_from_env()
    except ValueError as exc:
        raise _Usage(str(exc)) from None


def _chat(args: argparse.Namespace, facts: Callable[[], Any] | None = None) -> Any:
    """serve's chat (spec 0038): one policy gate over the usage ledger on the same database as the workbench, opened
    per read or write; a turn's usage row is written in its messages' transaction (spec 0043); its context's facts read
    from `facts` and a harness turn waited for --chat-harness-wait seconds (spec 0044)."""
    from .workbench_chat import WorkbenchChat

    wait = {"facts_factory": facts, "harness_wait": getattr(args, "chat_harness_wait", 25.0)}
    if not args.pg_dsn_env:
        from .policy_gate import SqliteUsageLedger

        path = args.db
        return WorkbenchChat(lambda: SqliteUsageLedger(path), usage_in_store=True, **wait)
    dsn = _pg_dsn(args.pg_dsn_env)
    from .pg_checkpoint import PgUsageLedger

    return WorkbenchChat(lambda: PgUsageLedger(dsn, env_name=args.pg_dsn_env), usage_in_store=True, **wait)


def _store(args: argparse.Namespace) -> CheckpointStore:
    """The SQLite file of --db, or PostgreSQL through the DSN in the variable --pg-dsn-env names (spec 0020)."""
    return _store_factory(args)()


def _existing_store(args: argparse.Namespace, command: str) -> Callable[[], CheckpointStore]:
    """For emit-facts and serve: exactly one of --db (a file that exists, never created here) and --pg-dsn-env."""
    if bool(args.db) == bool(args.pg_dsn_env):
        raise _Usage(f"{command} needs --db FILE or --pg-dsn-env [VAR], one of them")
    if args.db and not os.path.isfile(args.db):
        raise _Usage("--db names no checkpoint file")
    return _store_factory(args)


def _migrate(args: argparse.Namespace) -> int:
    try:
        dsn = _pg_dsn(args.pg_dsn_env)
        from .pg_checkpoint import migrate

        tables = migrate(dsn, args.pg_dsn_env)
    except _Usage as exc:
        print(f"loop-engine migrate: {exc}", file=sys.stderr)
        return 2
    except CheckpointError as exc:
        print(f"loop-engine migrate: {exc}", file=sys.stderr)
        return 1
    print(f"loop-engine migrate: schema loop ready ({', '.join(tables)})")
    return 0


def _seed_starter(args: argparse.Namespace) -> int:
    from .starter_seed import SeedError, seed_pg, seed_sqlite

    try:
        if args.pg_dsn_env:
            summary = seed_pg(_pg_dsn(args.pg_dsn_env), args.pg_dsn_env, dry_run=args.dry_run)
        elif args.db:
            summary = seed_sqlite(args.db, dry_run=args.dry_run)
        else:
            raise _Usage("name the workbench: --db FILE or --pg-dsn-env [VAR]")
    except _Usage as exc:
        print(f"loop-engine seed-starter: {exc}", file=sys.stderr)
        return 2
    except (SeedError, CheckpointError) as exc:
        print(f"loop-engine seed-starter: {exc}", file=sys.stderr)
        return 1
    if args.json:
        json.dump({"dry_run": args.dry_run, "tables": summary}, sys.stdout, indent=2)
        sys.stdout.write("\n")
    else:
        verb = "would write" if args.dry_run else "wrote"
        for table, n in summary.items():
            print(f"loop-engine seed-starter: {table}: {verb} {n['inserted']}, {n['present']} present")
    return 0


def _emit_facts(args: argparse.Namespace) -> int:
    from .facts_emit import facts_sql

    try:
        factory = _existing_store(args, "emit-facts")
        with factory() as store:
            text = facts_sql(store, args.run_id)
    except _Usage as exc:
        print(f"loop-engine emit-facts: {exc}", file=sys.stderr)
        return 2
    except CheckpointError as exc:
        print(f"loop-engine emit-facts: {exc}", file=sys.stderr)
        return 1
    sys.stdout.write(text)
    return 0


def _compose(args: argparse.Namespace) -> int:
    """Spec 0057: a structured loop specification to a validated graph file (composer.py), and its PR draft."""
    from .composer import ComposeError, compose, format_graph, pr_draft, submit_pr, write_graph

    try:
        spec = json.loads(Path(args.spec).read_text(encoding="utf-8"))
        graph = compose(spec)
        if args.out:
            write_graph(graph, args.out, overwrite=args.force)
        else:
            sys.stdout.write(format_graph(graph))
        draft = pr_draft(graph, spec)
        if args.pr_draft:
            Path(args.pr_draft).write_text(json.dumps(draft, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        if args.commit_to:
            done = submit_pr(draft, args.commit_to, push=args.push, confirm=args.yes)
            print(f"loop-engine compose: committed on {done['branch']}" + (", pushed" if done["pushed"] else
                                                                            "; not pushed"), file=sys.stderr)
    except (OSError, ValueError) as exc:
        print(f"loop-engine compose: the specification cannot be read ({exc.__class__.__name__})", file=sys.stderr)
        return 2
    except ComposeError as exc:
        print("loop-engine compose: the specification makes no valid graph:", file=sys.stderr)
        for problem in exc.problems[:20]:
            print(f"  {problem}", file=sys.stderr)
        return 1
    except subprocess.CalledProcessError as exc:
        print(f"loop-engine compose: git refused the commit (exit {exc.returncode})", file=sys.stderr)
        return 1
    if args.out:
        print(f"loop-engine compose: wrote {args.out}: valid {graph['graph']} ({len(graph['nodes'])} nodes, "
              f"{len(graph['edges'])} edges)", file=sys.stderr)
    return 0


def _ontology_versions(args: argparse.Namespace) -> int:
    """Spec 0057: list, propose, apply, roll back or export the ontology's versions (ontology_evolve.py)."""
    from .ontology_evolve import OntologyInvalid, apply_version, propose, publish_text, rollback_version

    try:
        factory = _existing_store(args, "ontology-versions")
        with contextlib.closing(factory()) as store:
            if args.action == "list":
                rows = store.ontology_versions()
                result: Any = [{k: r[k] for k in ("version_id", "version", "status", "base_version",
                                                  "document_sha256", "created_at", "applied_at", "rolled_back_at")}
                               for r in rows]
            elif args.action == "propose":
                if not args.patch:
                    raise _Usage("propose needs --patch FILE (a G-Onto patch)")
                patch = json.loads(Path(args.patch).read_text(encoding="utf-8"))
                row = propose(store, patch, actor=args.actor)
                result = {k: row[k] for k in ("version_id", "version", "status", "created")}
            elif args.action == "apply":
                if not args.version_id:
                    raise _Usage("apply needs --version-id")
                result = apply_version(store, args.version_id, actor=args.actor)
            elif args.action == "rollback":
                result = rollback_version(store, args.version_id, actor=args.actor)
            else:
                row = store.get_ontology_version(args.version_id) if args.version_id else store.active_ontology_version()
                if row is None:
                    raise _Usage("no such version (and none is in force)")
                sys.stdout.write(publish_text(row["document"]))
                return 0
    except _Usage as exc:
        print(f"loop-engine ontology-versions: {exc}", file=sys.stderr)
        return 2
    except OntologyInvalid as exc:
        print(f"loop-engine ontology-versions: not a valid successor: {'; '.join(exc.problems[:10])}", file=sys.stderr)
        return 1
    except (OSError, ValueError) as exc:
        print(f"loop-engine ontology-versions: the patch cannot be read ({exc.__class__.__name__})", file=sys.stderr)
        return 2
    except CheckpointError as exc:
        print(f"loop-engine ontology-versions: {exc}", file=sys.stderr)
        return 1
    sys.stdout.write(json.dumps(result, sort_keys=True) + "\n")
    return 0


def _ontology_sync(args: argparse.Namespace) -> int:
    from .ontology import sync_ontology_projection
    from .workbench import WorkbenchError

    try:
        if bool(args.db) == bool(args.pg_dsn_env):
            raise _Usage("ontology-sync needs --db FILE or --pg-dsn-env [VAR], one of them")
        with contextlib.closing(_workbench_factory(args)()) as store:
            result = sync_ontology_projection(store)
    except _Usage as exc:
        print(f"loop-engine ontology-sync: {exc}", file=sys.stderr)
        return 2
    except (WorkbenchError, CheckpointError) as exc:
        print(f"loop-engine ontology-sync: {exc}", file=sys.stderr)
        return 1
    if args.json:
        sys.stdout.write(json.dumps(result, sort_keys=True) + "\n")
    else:
        what = "written" if result["changed"] else "already in sync, nothing written"
        print(f"loop-engine ontology-sync: ontology {result['version']} sha256 {result['sha256'][:12]}: {what}"
              f" ({result['kind_count']} kinds, {result['predicate_count']} predicates)")
    return 0


def _sync_at_start(workbench: Callable[[], Any]) -> str:
    """Spec 0045: serve's start writes the ontology's projection; a store that refuses (not migrated yet, say) is
    reported and the start goes on, since the projection is a read model and GET /workbench/ontology says so. Answers
    the line to log, which serve writes to stderr after its `listening` line, so that line stays its first."""
    from .ontology import sync_ontology_projection

    try:
        with contextlib.closing(workbench()) as store:
            result = sync_ontology_projection(store)
    except Exception as exc:  # noqa: BLE001 - never stops the start; the message names no DSN or value
        return f"loop-engine serve: the ontology projection was not written ({exc.__class__.__name__})"
    what = "written" if result["changed"] else "in sync"
    return f"loop-engine serve: ontology {result['version']} projection {what} (sha256 {result['sha256'][:12]})"


def _serve(args: argparse.Namespace) -> int:
    from .api import StartupError, check_bind, is_loopback, make_server
    from .dispatch import Dispatcher, serve_concurrency
    from .pressure import linux_probes
    from .reclaim import linux_reclaim_probes

    try:
        if args.max_concurrent_runs is not None and not args.graphs_dir:
            raise _Usage("--max-concurrent-runs goes with --graphs-dir")
        gate = args.pressure_gate or os.environ.get(PRESSURE_GATE_ENV, "") == "1"
        if gate and not args.graphs_dir:
            raise _Usage(f"--pressure-gate ({PRESSURE_GATE_ENV}=1) goes with --graphs-dir")
        from .workbench_live import WorkbenchLive

        live_on = args.allow_live_workbench or os.environ.get(LIVE_ENV, "") == "1"
        if live_on and not args.graphs_dir:
            raise _Usage(f"--allow-live-workbench ({LIVE_ENV}=1) goes with --graphs-dir")
        try:  # spec 0056: the flag, else LOOP_ENGINE_MAX_CONCURRENT_RUNS, else 8 (was 2), always 1 to 64
            limit = serve_concurrency(args.max_concurrent_runs)
        except ValueError as exc:
            raise _Usage(str(exc)) from None
        from .repo_gate import RepoGate, RepoGateError

        if args.repo_gate_config and not live_on:
            raise _Usage("--repo-gate-config goes with --allow-live-workbench: only a live run runs its checks")
        try:  # spec 0056: a live repo_gate only when an operator's file names its checks; refused whole if not sound
            repo_gate = RepoGate.from_env(args.repo_gate_config) if live_on else None
        except RepoGateError as exc:
            raise _Usage(f"the repo gate: {exc}") from None
        token = None
        if args.bearer_token_env is not None:
            if not ENV_NAME.match(args.bearer_token_env):
                raise _Usage("--bearer-token-env takes the name of an environment variable, not a token")
            token = os.environ.get(args.bearer_token_env, "")
            if not token:
                raise _Usage(f"{args.bearer_token_env} is not set; refusing to start")
        worker_token = None
        if args.worker_token_env is not None:
            if not ENV_NAME.match(args.worker_token_env):
                raise _Usage("--worker-token-env takes the name of an environment variable, not a token")
            worker_token = os.environ.get(args.worker_token_env, "")
            if not worker_token:
                raise _Usage(f"{args.worker_token_env} is not set; refusing to start")
        mcp_token = None
        if args.mcp_token_env is not None:
            if not ENV_NAME.match(args.mcp_token_env):
                raise _Usage("--mcp-token-env takes the name of an environment variable, not a token")
            mcp_token = os.environ.get(args.mcp_token_env, "")
            if not mcp_token:
                raise _Usage(f"{args.mcp_token_env} is not set; refusing to start")
        if not 0 <= args.chat_harness_wait <= 120:
            raise _Usage("--chat-harness-wait is from 0 to 120 seconds")
        check_bind(args.host, token)  # before the store is opened: a refused host reaches nothing
        from . import secret_vault

        try:  # spec 0045: a vault named but not buildable stops the start, with a sentence that names no value
            vault = secret_vault.from_env(backend=args.vault_backend)
        except secret_vault.VaultError as exc:
            raise _Usage(f"the secret vault: {exc.detail}") from None
        secret_vault.configure(vault)
        from .box_live import BoxController, BoxError
        from .connector_exec import ConnectorExecutor

        from .box_auth import BoxTokenConfig, BoxTokens
        from .box_tty import TtySessions
        from .box_watch import WatchRelay

        try:  # spec 0058: a box's own token, only when asked, and never without a key (fail closed)
            box_tokens = BoxTokens.from_env(bearer_token=token)
        except BoxTokenConfig as exc:
            raise _Usage(f"the box tokens: {exc}") from None
        try:  # spec 0046: live boxes only when asked, and never with a cluster setting that cannot be used
            boxes = BoxController.from_env(live=True if args.allow_live_boxes else None,
                                           secrets=tuple(t for t in (token, worker_token, mcp_token) if t), tokens=box_tokens)
        except BoxError as exc:
            raise _Usage(f"the agent boxes: {exc.detail}") from None
        factory = _existing_store(args, "serve")
        factory().close()  # reach the store once now, so a bad setting stops the start, not the first request
        workbench = _workbench_factory(args)
        try:  # spec 0058: the box terminal and watch relay, off unless LOOP_ENGINE_BOX_TTY names a transport
            ttys = TtySessions.from_env(boxes, workbench)
            watch = WatchRelay.from_env(boxes, ttys.mode)
        except BoxError as exc:
            raise _Usage(f"the box terminal: {exc.detail}") from None
        if ttys.mode == "local" and not is_loopback(args.host):
            raise _Usage("LOOP_ENGINE_BOX_TTY=local runs a shell on this machine: loopback only; refusing to start")
        synced = _sync_at_start(workbench)
        facts = _facts_factory(args)
        work = _work_factory(args)
        chat = _chat(args, facts)
        from .scheduler import ENV as SCHEDULER_ENV, TICK_MAX, TICK_MIN, Scheduler, enabled_from_env

        scheduler_on = enabled_from_env(args.enable_scheduler)
        if not TICK_MIN <= args.scheduler_tick_seconds <= TICK_MAX:
            raise _Usage(f"--scheduler-tick-seconds is a whole number from {TICK_MIN} to {TICK_MAX}")
        agent_governance = _agent_governance_factory(args)
        dispatcher = None
        if args.graphs_dir:
            try:
                dispatcher = Dispatcher(
                    factory,
                    args.graphs_dir,
                    limit,
                    # Spec 0040: live runs only when asked for, through the workbench and /chat's own policy gate.
                    live=WorkbenchLive(workbench, factory, chat.gate, facts_factory=facts, repo_gate=repo_gate,
                                       connectors=ConnectorExecutor(vault=vault),
                                       governance_factory=agent_governance) if live_on else None,
                    pressure=linux_probes() if gate else None,
                    reclaim_probes=linux_reclaim_probes(),
                    runtime_facts=facts,
                    work_factory=work,
                    workbench_factory=workbench,  # spec 0048: topology-route's agents, providers and models
                    governance_factory=agent_governance,
                )
            except ValueError as exc:
                raise _Usage(str(exc)) from None
        if dispatcher is not None:
            dispatcher.wake_parked()  # spec 0056: runs a previous process parked, whose children have stopped
        if scheduler_on and dispatcher is None:
            raise _Usage(f"--enable-scheduler ({SCHEDULER_ENV}=1) goes with --graphs-dir")
        scheduler = Scheduler(workbench, dispatcher, enabled=scheduler_on, tick_seconds=args.scheduler_tick_seconds)
        trigger_bus = _trigger_bus(args)
        server = make_server(
            factory, args.host, args.port, token, dispatcher=dispatcher, workbench_factory=workbench,
            chat=chat, work_factory=work, facts_factory=facts, rag_factory=_rag_factory(args),
            worker_token=worker_token, vault=vault, box_controller=boxes, scheduler=scheduler,
            tty_sessions=ttys, watch_relay=watch,
            signals_factory=_signals_factory(args), signal_system1=_signal_system1(),
            intake_factory=_intake_factory(args),
            mastery_factory=_mastery_factory(args),
            trigger_bus=trigger_bus,
            box_score_factory=_box_score_factory(args),
            agent_governance_factory=agent_governance,
            x_radar_factory=_x_radar_factory(args),
            step_timing_factory=_step_timing_factory(args),
            pr_roti_factory=_pr_roti_factory(args),
            synergy_factory=_synergy_factory(args), mcp_token=mcp_token,
            pg_dsn=_pg_dsn(args.pg_dsn_env) if getattr(args, "pg_dsn_env", None) else None,
            pg_dsn_env=getattr(args, "pg_dsn_env", None),
        )
    except (_Usage, StartupError, CheckpointError) as exc:
        print(f"loop-engine serve: {exc}", file=sys.stderr)
        return 2
    except OSError as exc:
        print(f"loop-engine serve: cannot listen on {args.host}:{args.port} ({exc.strerror})", file=sys.stderr)
        return 2
    host, port = server.server_address[:2]
    auth = "bearer token required" if token else "no token: loopback only"
    if dispatcher is not None:
        mode = "dry and live (workbench, gated) runs" if dispatcher.live_enabled else "dry runs"
        auth += f"; POST /runs on, {mode}, at most {dispatcher.max_concurrent} at once"
        if dispatcher.pressure is not None:
            auth += ", pressure gate on"
    print(f"loop-engine serve: listening on http://{host}:{port} ({auth})", flush=True)
    box_mode = (f"live on {boxes.target}, namespace {boxes.namespace}, at most {boxes.max_active} at once" if boxes.live
                else "dry runs only (live boxes off)")
    box_mode += (f"; box tokens on ({boxes.tokens.ttl} s)" if boxes.tokens is not None else "; box tokens off")
    box_mode += f"; terminal {ttys.mode}; watch sidecar {'available' if boxes.watch_image else 'off'}"
    schedule_mode = (f"on, a tick every {scheduler.tick_seconds} s" if scheduler.enabled
                     else "off (Run Now still starts a schedule's run)")
    print(f"{synced}\nloop-engine serve: secret vault {vault.name}\nloop-engine serve: agent boxes {box_mode}"
          f"\nloop-engine serve: scheduler {schedule_mode}", file=sys.stderr, flush=True)
    scheduler.start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        scheduler.stop()
        ttys.close_all()
        trigger_bus.close()
        server.server_close()
    return 0


def _where(args: argparse.Namespace) -> str:
    return f"--pg-dsn-env {args.pg_dsn_env}" if args.pg_dsn_env else f"--db {args.db}"


def _print_receipt(path: str, receipt: dict, args: argparse.Namespace) -> None:
    where = f"{receipt['status']} at {receipt['final_node']}"
    if receipt.get("outcome"):
        where += f" ({receipt['outcome']})"
    print(f"{path}: run {receipt['run_id']} {where}")
    if receipt.get("error"):
        print(f"  error: {receipt['error']}")
    print(
        f"  {_count(len(receipt['steps']), 'step')}, tokens in {receipt['total_tokens_in']}, "
        f"out {receipt['total_tokens_out']}"
    )
    for step in receipt["steps"]:
        print(f"  {step['step_index']:>3} {step['node']} round {step['round']}: {step['verdict'] or step['status']}")
    print(f"  receipt sha256 {receipt['receipt_sha256']}")
    if receipt["status"] == "PAUSED_ASK":
        print(f"  answer: loop-engine run {path} --resume {receipt['run_id']} {_where(args)} --answer YES|NO")
        if _wants_builder(args):
            print("  (with the same --repo, --branch, --builder-cmd, --checks and --worktree-root)")


def _run(args: argparse.Namespace) -> int:
    data, errors = load_file(args.graph)
    errors = errors or validate_graph(data)
    if errors:
        _print_text({"file": args.graph, "valid": False, "errors": [e.to_dict() for e in errors]})
        print("not run: the graph is invalid, so no step started and no token was spent")
        return 1
    try:
        if args.resume and args.run_id:
            raise _Usage("give --run-id for a new run or --resume for an old one, not both")
        if (args.answer or args.steer) and not args.resume:
            raise _Usage("--answer and --steer go with --resume")
        if args.db and args.pg_dsn_env:
            raise _Usage("give --db or --pg-dsn-env, not both")
        persistent = args.db or args.pg_dsn_env
        if not args.dry_run and not persistent:
            raise _Usage("a run needs --db or --pg-dsn-env, the checkpoints it can be resumed from")
        if args.resume and not persistent:
            raise _Usage("--resume needs the --db or --pg-dsn-env the run was checkpointed in")
        delivered = None
        if _wants_builder(args):
            if not persistent:
                raise _Usage("a builder run needs --db or --pg-dsn-env, the checkpoints it can be resumed from")
            receipt, delivered = _run_with_builder(args, data)
        else:
            executors, artifacts = _bindings(args)
            with _store(args) as store:
                if args.steer:
                    store.enqueue_steer(args.resume, args.steer)
                if args.answer:
                    store.answer_ask(args.resume, args.answer)
                receipt = run_graph(
                    data,
                    store,
                    executors,
                    artifacts,  # type: ignore[arg-type]
                    run_id=args.resume or args.run_id,
                    inputs=_inputs(args.input),
                    resume=bool(args.resume),
                    dry_run=bool(args.dry_run),
                )
    except (_Usage, ProviderError) as exc:
        print(f"loop-engine run: {exc}", file=sys.stderr)
        return 2
    except RunLockedError as exc:
        print(f"loop-engine run: {exc}", file=sys.stderr)
        return EXIT_LOCKED
    except (CheckpointError, ResumeError, GraphInvalid, _NotDelivered) as exc:
        print(f"loop-engine run: {exc}", file=sys.stderr)
        return 1
    if args.json:
        sys.stdout.write(json.dumps(receipt, indent=2, sort_keys=True) + "\n")
    else:
        _print_receipt(args.graph, receipt, args)
    if delivered is not None:
        line = f"delivered commit {delivered.commit} on branch {delivered.branch} (not pushed)"
        print(f"loop-engine run: {line}" if args.json else f"  {line}", file=sys.stderr if args.json else sys.stdout)
    return EXIT_FOR_STATUS.get(receipt.get("status", "FAILED"), 1)


class _NotDelivered(Exception):
    pass


def _run_with_builder(args: argparse.Namespace, data: dict) -> tuple[dict, DeliveredCommit | None]:
    """Spec 0023: the CLI builder as the worker and diff source, the OmniRoute adapter as the judges, the bound checks
    run in the builder's worktree. The run is locked before the worktree is touched; with --worktree-root a run that
    is not final leaves its worktree and branch for a --resume in another process."""
    from .providers import OmniRouteAdapter, ScriptExecutor

    adapter = OmniRouteAdapter.from_env()
    builder = _builder(args, adapter.redaction_values())
    checks = _checks(args.checks)
    errors = preflight(data, Executors(builder, adapter, ScriptExecutor(checks), adapters=("openai-compatible",)))
    if errors:
        raise GraphInvalid(errors)
    run_id = args.resume or args.run_id or f"run-{uuid.uuid4().hex[:16]}"
    inputs = _inputs(args.input)
    with _store(args) as store:
        store.lock_run(run_id)  # one controller, and so one process in the worktree, before anything is opened
        known = store.get_run(run_id)
        if args.resume and known is None:
            raise ResumeError(f"no run {run_id!r} to resume")
        if not args.resume and known is not None:
            raise _Usage(f"run {run_id!r} already exists; continue it with --resume")
        if known is not None and known.status == "ABORTED":
            return dict(known.receipt or {}), None  # final, and its branch was deleted: nothing to open
        try:
            builder.open()
        except BuilderError as exc:
            raise _Usage(str(exc)) from None
        keep = True
        try:
            secrets = adapter.redaction_values() + builder.redaction_values()
            script = ScriptExecutor(checks, cwd=builder.worktree, secrets=secrets)
            executors = Executors(builder, adapter, script, adapters=("openai-compatible",))
            if args.steer:
                store.enqueue_steer(run_id, args.steer)
            if args.answer:
                store.answer_ask(run_id, args.answer)
            receipt = run_graph(
                data, store, executors, builder, run_id=run_id, inputs=inputs, resume=bool(args.resume), dry_run=False
            )
            delivered = None
            if receipt.get("status") == "DELIVERED":
                store.lock_run(run_id)  # run_graph let it go; hold it again while committing
                try:
                    delivered = builder.deliver(receipt)
                except BuilderError as exc:
                    raise _NotDelivered(f"run {run_id!r} is DELIVERED but nothing was committed: {exc}") from None
            keep = receipt.get("status") not in FINAL_STATUSES
            return receipt, delivered
        finally:
            builder.close(keep=keep)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="loop-engine", description="Declarative loop graphs, checked before any run.")
    commands = parser.add_subparsers(dest="command", required=True)
    validate = commands.add_parser("validate", help="statically check graph files; runs nothing, spends no tokens")
    validate.add_argument(
        "--validate-only",
        action="store_true",
        help="check and stop (the only mode in slice 1; accepted so callers can be explicit)",
    )
    validate.add_argument("--json", action="store_true", help="print one JSON document with every result")
    validate.add_argument("files", nargs="+", metavar="FILE", help="graph JSON files")
    commands.add_parser("schema", help="print the graph JSON Schema (draft 2020-12)")
    run = commands.add_parser("run", help="validate a graph, then run it with checkpoints (spec 0019)")
    run.add_argument("graph", metavar="GRAPH", help="a graph JSON file")
    run.add_argument("--dry-run", action="store_true", help="stub executors: no model, no script, no token spent")
    run.add_argument("--db", help="the SQLite checkpoint file (a dry run keeps it in memory when not given)")
    run.add_argument(
        "--pg-dsn-env",
        nargs="?",
        const=PG_DSN_ENV,
        metavar="VAR",
        help=f"checkpoint in PostgreSQL's schema loop, the DSN read from VAR (default {PG_DSN_ENV}); needs the pg extra",
    )
    run.add_argument("--run-id", help="the new run's id (default: a random one)")
    run.add_argument("--resume", metavar="RUN_ID", help="continue a run from its recovery frontier")
    run.add_argument("--answer", choices=("YES", "NO"), help="answer the run's waiting ask, then resume")
    run.add_argument("--steer", help="leave a message for the run's next worker, then resume")
    run.add_argument("--input", action="append", default=[], metavar="KEY=VALUE", help="a run input (repeatable)")
    run.add_argument(
        "--changed-file", action="append", default=[], metavar="PATH", help="dry run: a changed path (repeatable)"
    )
    run.add_argument("--checks", help='JSON file binding each script check: {"<check id>": ["cmd", "arg", ...]}')
    run.add_argument("--repo", default=".", help="the checkout scripts run in and the diff is read from")
    run.add_argument("--base", help="the git revision the change is reviewed against (git diff BASE..HEAD)")
    run.add_argument("--json", action="store_true", help="print the receipt as JSON")
    run.add_argument("--branch", help="builder run: the new branch the CLI builder works on (spec 0023)")
    run.add_argument("--base-ref", help="builder run: the revision of --repo the branch starts from (default HEAD)")
    run.add_argument(
        "--builder-cmd",
        action="append",
        default=[],
        metavar="ARG",
        help='builder run: the command, a JSON array (\'["my-builder", "{prompt_file}"]\') or the flag once per argument',
    )
    run.add_argument(
        "--builder-env-allow",
        action="append",
        default=[],
        metavar="VAR",
        help="builder run: a variable passed to the builder (repeatable); its value is redacted from every output",
    )
    run.add_argument(
        "--worktree-root",
        metavar="DIR",
        help="builder run: keep the worktree under DIR, so a paused or failed run resumes in another process",
    )

    def pg_option(command: argparse.ArgumentParser, default: str | None = None) -> None:
        command.add_argument(
            "--pg-dsn-env",
            nargs="?",
            const=PG_DSN_ENV,
            default=default,
            metavar="VAR",
            help=f"PostgreSQL's schema loop, the DSN read from VAR (default {PG_DSN_ENV}); needs the pg extra",
        )

    migrate = commands.add_parser("migrate", help="apply sql/loop_schema.sql to PostgreSQL; safe to run again")
    pg_option(migrate, default=PG_DSN_ENV)
    emit = commands.add_parser("emit-facts", help="print a finished run's receipt as SQL for the fact graph")
    emit.add_argument("run_id", metavar="RUN_ID", help="a DELIVERED or ABORTED run")
    emit.add_argument("--db", help="the SQLite checkpoint file")
    pg_option(emit)
    serve = commands.add_parser("serve", help="the read and control API over HTTP, on loopback by default")
    serve.add_argument("--db", help="the SQLite checkpoint file")
    pg_option(serve)
    serve.add_argument("--host", default="127.0.0.1", help="the address to listen on (default 127.0.0.1)")
    serve.add_argument("--port", type=int, default=8090, help="the port (default 8090; 0 picks a free one)")
    serve.add_argument(
        "--bearer-token-env",
        metavar="VAR",
        help="require 'Authorization: Bearer <token>', the token read from VAR; needed for a host other than loopback",
    )
    serve.add_argument(
        "--graphs-dir",
        metavar="DIR",
        help="take POST /runs and POST /runs/<id>/resume: dry runs of the graph files in DIR, and only those",
    )
    serve.add_argument(
        "--max-concurrent-runs", type=int, metavar="N",
        help="with --graphs-dir: runs at once (default LOOP_ENGINE_MAX_CONCURRENT_RUNS, else 8; spec 0056)"
    )
    serve.add_argument(
        "--repo-gate-config", metavar="FILE",
        help="with --allow-live-workbench: a JSON file binding repo_gate's allowlisted check commands, run in a git "
        "worktree under the policy gate (spec 0056); also LOOP_ENGINE_REPO_GATE_CONFIG",
    )
    serve.add_argument(
        "--pressure-gate",
        action="store_true",
        help=f"with --graphs-dir: refuse a run (503) while /proc shows load, low memory or swapping, or cannot be "
        f"read; also {PRESSURE_GATE_ENV}=1",
    )
    serve.add_argument(
        "--allow-live-workbench",
        action="store_true",
        help=f"with --graphs-dir: also start live runs, each worker and judge as its workbench agent behind the policy "
        f"gate (spec 0040); off by default; also {LIVE_ENV}=1",
    )
    serve.add_argument(
        "--worker-token-env",
        metavar="VAR",
        help="a second bearer token, read from VAR, that reaches only the harness worker routes (spec 0044)",
    )
    serve.add_argument(
        "--mcp-token-env",
        metavar="VAR",
        help="a route-narrowed bearer token, read from VAR, that reaches only hub-mcp's routes and requires a verified "
        "mcp:* X-Central-Hub-Actor on mutations (D-0073 rule 5)",
    )
    serve.add_argument(
        "--chat-harness-wait", type=float, default=25.0, metavar="SECONDS",
        help="how long /chat waits for a subscription harness turn before it answers 202 (default 25)",
    )
    serve.add_argument(
        "--vault-backend", choices=("disabled", "file", "k8s-secret", "openbao"), default=None,
        help="the workbench's write-only secret vault (spec 0045); default LOOP_ENGINE_VAULT_BACKEND, else disabled",
    )
    serve.add_argument(
        "--enable-scheduler", action="store_true",
        help="start loop.scheduled_triggers' enabled loops every interval (spec 0047); off by default; also "
        "LOOP_ENGINE_ENABLE_SCHEDULER=1; needs --graphs-dir",
    )
    serve.add_argument(
        "--scheduler-tick-seconds", type=int, default=15, metavar="SECONDS",
        help="how often the scheduler looks for due triggers (default 15)",
    )
    serve.add_argument(
        "--allow-live-boxes", action="store_true",
        help="let POST /workbench/boxes apply an agent's Job and NetworkPolicy to the Kubernetes API (spec 0046); off "
        "by default; also LOOP_ENGINE_ALLOW_LIVE_BOXES=1",
    )
    sync = commands.add_parser("ontology-sync", help="write ontology.json's projection into loop.ontology_* (spec 0045)")
    sync.add_argument("--db", help="the SQLite workbench file")
    pg_option(sync)
    sync.add_argument("--json", action="store_true", help="print the result as JSON")
    seed = commands.add_parser("seed-starter", help="write the sourced, keyless starter rows once (spec 0053)")
    seed.add_argument("--db", help="the SQLite workbench file")
    pg_option(seed)
    seed.add_argument("--json", action="store_true", help="print what was written as JSON")
    seed.add_argument("--dry-run", action="store_true", help="say what would be written and write nothing")
    compose_cmd = commands.add_parser("compose", help="a loop specification to a validated graph file (spec 0057)")
    compose_cmd.add_argument("spec", metavar="SPEC.json", help="the structured loop specification")
    compose_cmd.add_argument("--out", metavar="FILE", help="write the graph here (else print it)")
    compose_cmd.add_argument("--force", action="store_true", help="replace --out when it exists")
    compose_cmd.add_argument("--pr-draft", metavar="FILE", help="write the pull request draft (JSON) here")
    compose_cmd.add_argument("--commit-to", metavar="REPO", help="commit the draft on a new local branch of REPO")
    compose_cmd.add_argument("--push", action="store_true", help="with --commit-to: push the branch (needs --yes)")
    compose_cmd.add_argument("--yes", action="store_true", help="confirm --push")
    versions = commands.add_parser("ontology-versions", help="the ontology's versions: list, propose, apply, "
                                   "rollback, export (spec 0057)")
    versions.add_argument("action", choices=("list", "propose", "apply", "rollback", "export"))
    versions.add_argument("--version-id", help="the version (apply; rollback and export default to the one in force)")
    versions.add_argument("--patch", metavar="FILE", help="propose: a G-Onto patch (JSON)")
    versions.add_argument("--actor", default="loop-engine-cli", help="who is recorded in the history")
    versions.add_argument("--db", help="the SQLite checkpoint file")
    pg_option(versions)
    from .harness_worker import add_arguments as worker_arguments
    from .rag_sync import add_arguments as rag_sync_arguments

    worker = commands.add_parser("worker", help="the subscription harness pull worker an agent box runs (spec 0044)")
    worker_arguments(worker)
    from . import operator_profile, pack_probe_daemon
    pack_probe_daemon.add_arguments(commands.add_parser("probe-packs", help="publish workstation probes"))
    rag_sync = commands.add_parser("rag-sync", help="idempotently sync Markdown corpora to POST /workbench/rag/ingest")
    rag_sync_arguments(rag_sync)
    operator_profile.add_arguments(commands.add_parser("export-profile", help="print or install the operator profile"))
    args = parser.parse_args(argv)
    if args.command == "export-profile":
        return operator_profile.export_profile(args)
    # A graph file may hold any text, even a lone surrogate, and a diagnostic may name it: print it escaped, never fail.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="backslashreplace")
    if args.command == "schema":
        sys.stdout.write(json.dumps(JSON_SCHEMA, indent=2) + "\n")
        return 0
    if args.command == "run":
        return _run(args)
    if args.command == "migrate":
        return _migrate(args)
    if args.command == "emit-facts":
        return _emit_facts(args)
    if args.command == "serve":
        return _serve(args)
    if args.command == "ontology-sync":
        return _ontology_sync(args)
    if args.command == "seed-starter":
        return _seed_starter(args)
    if args.command == "compose":
        return _compose(args)
    if args.command == "ontology-versions":
        return _ontology_versions(args)
    if args.command == "probe-packs":
        return pack_probe_daemon.main(args)
    if args.command == "worker":
        from .harness_worker import main as worker_main

        return worker_main(args)
    if args.command == "rag-sync":
        from .rag_sync import main as rag_sync_main

        return rag_sync_main(args)

    results = [_validate(f) for f in args.files]
    valid = all(r["valid"] for r in results)
    if args.json:
        json.dump({"valid": valid, "results": results}, sys.stdout, indent=2)
        sys.stdout.write("\n")
    else:
        for r in results:
            _print_text(r)
    return 0 if valid else 1
