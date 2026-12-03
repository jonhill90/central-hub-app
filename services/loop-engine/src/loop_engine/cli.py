"""loop-engine's command line.

    python -m loop_engine validate [--validate-only] [--json] FILE...
    python -m loop_engine schema      # prints the graph JSON Schema, the source of schemas/graph.schema.json
    python -m loop_engine run GRAPH [--dry-run] [--db FILE | --pg-dsn-env [VAR]]
                                    [--run-id ID | --resume ID [--answer YES|NO] [--steer TEXT]]
                                    [--input KEY=VALUE]... [--changed-file PATH]... [--checks FILE] [--repo DIR]
                                    [--base REV] [--json]
    python -m loop_engine migrate [--pg-dsn-env [VAR]]
    python -m loop_engine emit-facts RUN_ID (--db FILE | --pg-dsn-env [VAR])
    python -m loop_engine serve (--db FILE | --pg-dsn-env [VAR]) [--host HOST] [--port PORT] [--bearer-token-env VAR]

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
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from typing import Callable

from .checkpoint import CheckpointError, CheckpointStore, RunLockedError
from .providers import (
    GitDiffArtifact,
    OmniRouteAdapter,
    ProviderError,
    ScriptExecutor,
    StaticArtifact,
    StubExecutor,
)
from .runner import Executors, GraphInvalid, ResumeError, run_graph
from .schema import JSON_SCHEMA
from .validator import load_file, summary, validate_graph

EXIT_FOR_STATUS = {"DELIVERED": 0, "ABORTED": 1, "FAILED": 1, "PAUSED_ASK": 3}
INPUT = re.compile(r"^([a-z][a-z0-9_]{0,63})=(.*)$", re.DOTALL)
ENV_NAME = re.compile(r"^[A-Z_][A-Z0-9_]{0,127}$")
PG_DSN_ENV = "LOOP_ENGINE_PG_DSN"
EXIT_LOCKED = 4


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


def _serve(args: argparse.Namespace) -> int:
    from .api import StartupError, check_bind, make_server

    try:
        token = None
        if args.bearer_token_env is not None:
            if not ENV_NAME.match(args.bearer_token_env):
                raise _Usage("--bearer-token-env takes the name of an environment variable, not a token")
            token = os.environ.get(args.bearer_token_env, "")
            if not token:
                raise _Usage(f"{args.bearer_token_env} is not set; refusing to start")
        check_bind(args.host, token)  # before the store is opened: a refused host reaches nothing
        factory = _existing_store(args, "serve")
        factory().close()  # reach the store once now, so a bad setting stops the start, not the first request
        server = make_server(factory, args.host, args.port, token)
    except (_Usage, StartupError, CheckpointError) as exc:
        print(f"loop-engine serve: {exc}", file=sys.stderr)
        return 2
    except OSError as exc:
        print(f"loop-engine serve: cannot listen on {args.host}:{args.port} ({exc.strerror})", file=sys.stderr)
        return 2
    host, port = server.server_address[:2]
    auth = "bearer token required" if token else "no token: loopback only"
    print(f"loop-engine serve: listening on http://{host}:{port} ({auth})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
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
            )
    except (_Usage, ProviderError) as exc:
        print(f"loop-engine run: {exc}", file=sys.stderr)
        return 2
    except RunLockedError as exc:
        print(f"loop-engine run: {exc}", file=sys.stderr)
        return EXIT_LOCKED
    except (CheckpointError, ResumeError, GraphInvalid) as exc:
        print(f"loop-engine run: {exc}", file=sys.stderr)
        return 1
    if args.json:
        sys.stdout.write(json.dumps(receipt, indent=2, sort_keys=True) + "\n")
    else:
        _print_receipt(args.graph, receipt, args)
    return EXIT_FOR_STATUS.get(receipt.get("status", "FAILED"), 1)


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
    args = parser.parse_args(argv)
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

    results = [_validate(f) for f in args.files]
    valid = all(r["valid"] for r in results)
    if args.json:
        json.dump({"valid": valid, "results": results}, sys.stdout, indent=2)
        sys.stdout.write("\n")
    else:
        for r in results:
            _print_text(r)
    return 0 if valid else 1
