"""Spec 0020: the PostgreSQL 16 checkpoint store, its per-run advisory lock, and the DSN that never shows.

Every test runs against a real PostgreSQL 16 server (the `pg_server` fixture in conftest.py: CI's service container,
or a throwaway cluster under /tmp), signing in with a password kept in a libpq password file, never in the DSN.
"""

import hashlib
import json
import os
import subprocess
import sys
import time

import psycopg
import pytest
from conftest import SERVICE, starter
from fakes import SimulatedCrash, artifact, fakes

from loop_engine.checkpoint import CheckpointError, CheckpointStore, RunLockedError
from loop_engine.cli import main
from loop_engine.pg_checkpoint import UNREACHABLE, PgCheckpointStore, check_dsn, lock_key
from loop_engine.runner import run_graph

PR = starter("pr-review-loop")


def rows(dsn: str, sql: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        return con.execute(sql, params).fetchall()


def ok_steps_twice(dsn: str, run_id: str) -> list[tuple]:
    """Step indices with more than one `ok` row: a settled step that ran twice."""
    return rows(
        dsn,
        "SELECT step_index, count(*) FROM loop.steps WHERE run_id = %s AND status = 'ok' "
        "GROUP BY step_index HAVING count(*) > 1",
        run_id,
    )


def no_chain(exc: BaseException) -> bool:
    """The driver's own exception, whose text can name the server or the DSN, is not chained to ours."""
    return exc.__cause__ is None and (exc.__context__ is None or exc.__suppress_context__)


def nodes(receipt: dict) -> list[str]:
    return [s["node"] for s in receipt["steps"]]


# --- The store ---------------------------------------------------------------------------------------------------------


def test_a_pr_review_loop_run_is_persisted_in_the_loop_schema(pg_db):
    """A two-round run with a FAIL, an escalation, a steer and an answer, all in loop.*, and the same receipt as the
    SQLite store gives for the same run: the two stores are interchangeable."""
    plan = {"code_review": ["FAIL", "PASS"], "security": "ESCALATE"}
    with PgCheckpointStore(pg_db) as store:
        _, _, _, ex = fakes(judges=plan)
        paused = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="pg-full-1", inputs={"brief": "b"})
        assert paused["status"] == "PAUSED_ASK"
        store.enqueue_steer("pg-full-1", "note the risk in the PR")
        store.answer_ask("pg-full-1", "YES")
        receipt = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="pg-full-1", resume=True)
    assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_pr")
    status, stored, stored_sha = rows(
        pg_db, "SELECT status, receipt, receipt_sha256 FROM loop.runs WHERE run_id = 'pg-full-1'"
    )[0]
    assert (status, stored, stored_sha) == ("DELIVERED", receipt, receipt["receipt_sha256"])
    kinds = [k for (k,) in rows(pg_db, "SELECT kind FROM loop.events WHERE run_id = 'pg-full-1' ORDER BY event_id")]
    assert kinds == ["created", "ask", "steer", "answer", "resumed", "finished"]
    verdicts = rows(pg_db, "SELECT DISTINCT verdict FROM loop.steps WHERE verdict IS NOT NULL ORDER BY 1")
    assert [v for (v,) in verdicts] == ["ESCALATE", "FAIL", "PASS", "YES"]
    assert ok_steps_twice(pg_db, "pg-full-1") == []

    with CheckpointStore() as sqlite:
        _, _, _, ex = fakes(judges=plan)
        run_graph(PR, sqlite, ex, artifact(("hosts/a",)), run_id="pg-full-1", inputs={"brief": "b"})
        sqlite.enqueue_steer("pg-full-1", "note the risk in the PR")
        sqlite.answer_ask("pg-full-1", "YES")
        same = run_graph(PR, sqlite, ex, artifact(("hosts/a",)), run_id="pg-full-1", resume=True)
    assert same == receipt


def test_the_pg_store_keeps_the_store_rules(pg_db):
    with PgCheckpointStore(pg_db) as store:
        run = store.create_run("rules-1", "g/v1", "a" * 64, {"k": "v"})
        assert (run.status, run.inputs) == ("RUNNING", {"k": "v"})
        with pytest.raises(CheckpointError, match="already exists"):
            store.create_run("rules-1", "g/v1", "a" * 64, {})
        with pytest.raises(CheckpointError, match="run id"):
            store.create_run("-bad", "g/v1", "a" * 64, {})
        with pytest.raises(CheckpointError, match="no run"):
            store.record_step("nope", 0, "n", 1, "ok", None, {}, "b" * 64)
        seq = store.record_step("rules-1", 0, "build", 1, "crash", None, {"e": 1}, "b" * 64)
        store.record_step("rules-1", 0, "build", 1, "ok", None, {}, "c" * 64, 5, 2, next_node="gate")
        frontier = store.load_frontier("rules-1")
        assert (frontier.next_step_index, frontier.next_node, seq > 0) == (1, "gate", True)
        first = store.enqueue_steer("rules-1", "one")
        store.enqueue_steer("rules-1", "two")
        assert store.consume_steer("rules-1", 1) == ["one", "two"]
        assert store.consume_steer("rules-1", 1) == ["one", "two"]  # a retried worker gets the same messages
        assert store.consume_steer("rules-1", 2) == [] and first > 0
        store.pause_for_ask("rules-1", "escalate", "ok?", 3)
        store.pause_for_ask("rules-1", "escalate", "ok?", 3)
        assert store.pending_ask("rules-1")["step_index"] == 3
        store.answer_ask("rules-1", "NO")
        assert (store.answer_for("rules-1", 3), store.pending_ask("rules-1")) == ("NO", None)
        store.set_run_status("rules-1", "ABORTED", "rejected", {"r": 1}, "d" * 64)
        with pytest.raises(CheckpointError, match="final"):
            store.set_run_status("rules-1", "RUNNING")
    with psycopg.connect(pg_db, autocommit=True) as con:
        with pytest.raises(psycopg.Error, match="append-only"):
            con.execute("UPDATE loop.steps SET node_id = 'x' WHERE run_id = 'rules-1'")


def test_a_database_without_the_loop_schema_is_refused(pg_server):
    name = pg_server.fresh_db(schema=False)
    try:
        with pytest.raises(CheckpointError, match="apply sql/loop_schema.sql"):
            PgCheckpointStore(pg_server.dsn(name))
    finally:
        pg_server.drop_db(name)


# --- Crash and resume ------------------------------------------------------------------------------------------------


def test_a_crash_mid_panel_resumes_on_a_new_connection_without_repeating_a_step(pg_db):
    """The process dies while code_review runs (acceptance already checkpointed); a brand-new store on a new
    connection resumes: acceptance is not asked again, no settled step has two `ok` rows, and the run delivers."""
    w, j, s, ex = fakes(judges={"code_review": "HARD"})
    store = PgCheckpointStore(pg_db)
    with pytest.raises(SimulatedCrash):
        run_graph(PR, store, ex, artifact(), run_id="pg-crash-1")
    store._db.close()  # the dead process's connection goes, with its session
    assert rows(pg_db, "SELECT status FROM loop.runs WHERE run_id = 'pg-crash-1'") == [("RUNNING",)]
    assert [n for (n,) in rows(pg_db, "SELECT node_id FROM loop.steps ORDER BY seq")] == [
        "build", "gate", "risk", "acceptance"
    ]

    w2, j2, s2, ex2 = fakes()
    with PgCheckpointStore(pg_db) as fresh:
        receipt = run_graph(PR, fresh, ex2, artifact(), run_id="pg-crash-1", resume=True)
    assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_pr")
    assert (j.calls["acceptance"], j2.calls["acceptance"], j2.calls["code_review"]) == (1, 0, 1)
    assert w2.total() + s2.total() == 0
    assert nodes(receipt) == ["build", "gate", "risk", "acceptance", "code_review", "base_panel"]
    assert ok_steps_twice(pg_db, "pg-crash-1") == []


# --- One controller per run ------------------------------------------------------------------------------------------


def test_the_lock_key_is_sha256_of_the_run_id_as_a_signed_bigint():
    digest = hashlib.sha256(b"run-1").digest()
    assert lock_key("run-1") == int.from_bytes(digest[:8], "big", signed=True)
    assert -(2**63) <= lock_key("x" * 128) < 2**63
    assert lock_key("run-1") != lock_key("run-2")


def test_a_second_controller_is_refused_while_the_first_holds_the_run(pg_db):
    """Connection A holds the run; B's resume raises RunLockedError at once and runs, reads and writes nothing. Once
    A's connection closes, B takes the lock and resumes cleanly."""
    with PgCheckpointStore(pg_db) as setup:
        _, _, _, ex = fakes(judges={"code_review": "ESCALATE"})
        assert run_graph(PR, setup, ex, artifact(), run_id="pg-lock-1")["status"] == "PAUSED_ASK"
        setup.answer_ask("pg-lock-1", "YES")
    before = rows(pg_db, "SELECT count(*) FROM loop.steps")[0][0]

    holder = PgCheckpointStore(pg_db)
    holder.lock_run("pg-lock-1")
    w, j, s, ex = fakes()
    with PgCheckpointStore(pg_db) as second:
        started = time.monotonic()
        with pytest.raises(RunLockedError, match="held by another controller"):
            run_graph(PR, second, ex, artifact(), run_id="pg-lock-1", resume=True)
        assert time.monotonic() - started < 5  # refused at once, never waiting on the lock
        with pytest.raises(RunLockedError):
            run_graph(PR, second, ex, artifact(), run_id="pg-lock-1")  # a new run under that id too
        assert w.total() + j.total() + s.total() == 0
        assert rows(pg_db, "SELECT count(*) FROM loop.steps")[0][0] == before
        assert [k for (k,) in rows(pg_db, "SELECT kind FROM loop.events ORDER BY event_id")][-1] == "answer"

        holder.close()
        receipt = run_graph(PR, second, ex, artifact(), run_id="pg-lock-1", resume=True)
        assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_pr")
        assert w.total() + j.total() + s.total() == 0  # everything before the ask was settled already
        second.lock_run("pg-lock-1")  # run_graph let the lock go when it returned
    assert ok_steps_twice(pg_db, "pg-lock-1") == []


def test_a_killed_controllers_lock_goes_with_its_session(pg_db):
    """A controller process holding a run is SIGKILLed (as Kubernetes kills a pod): PostgreSQL drops its session,
    and with it the advisory lock, so another controller can take the run."""
    with PgCheckpointStore(pg_db) as store:
        store.create_run("pg-kill-1", "g/v1", "a" * 64, {})
    child = (
        "import sys, time\n"
        "from loop_engine.pg_checkpoint import PgCheckpointStore\n"
        "store = PgCheckpointStore(sys.argv[1])\n"
        "store.lock_run('pg-kill-1')\n"
        "print('locked', flush=True)\n"
        "time.sleep(120)\n"
    )
    env = {**os.environ, "PYTHONPATH": str(SERVICE / "src")}
    proc = subprocess.Popen([sys.executable, "-c", child, pg_db], stdout=subprocess.PIPE, env=env)
    try:
        assert proc.stdout.readline().strip() == b"locked"
        with PgCheckpointStore(pg_db) as other:
            with pytest.raises(RunLockedError):
                other.lock_run("pg-kill-1")
            proc.kill()
            proc.wait(timeout=30)
            for _ in range(100):  # the server notices the dropped connection within moments
                try:
                    other.lock_run("pg-kill-1")
                    break
                except RunLockedError:
                    time.sleep(0.1)
            else:
                pytest.fail("the killed controller's lock was never released")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=30)


# --- The DSN never shows ---------------------------------------------------------------------------------------------


def test_a_dsn_with_a_password_is_refused_without_repeating_it(pg_server):
    dsn = pg_server.dsn() + " password=hunter2-SECRET"
    for attempt in (lambda: PgCheckpointStore(dsn), lambda: check_dsn(dsn)):
        with pytest.raises(CheckpointError) as caught:
            attempt()
        assert "PGPASSFILE" in str(caught.value)
        assert "hunter2-SECRET" not in str(caught.value) and pg_server.passfile not in str(caught.value)
        assert no_chain(caught.value)
    with pytest.raises(CheckpointError, match="not a libpq connection string"):
        check_dsn("host='unterminated")


def test_a_failed_sign_in_names_neither_the_dsn_nor_the_password(pg_server, tmp_path):
    wrong = tmp_path / "pgpass"
    wrong.write_text("*:*:*:*:not-the-password-XYZ\n", encoding="utf-8")
    wrong.chmod(0o600)
    for dsn in (pg_server.dsn(passfile=str(wrong)), pg_server.dsn(port="1", connect_timeout="2")):
        with pytest.raises(CheckpointError) as caught:
            PgCheckpointStore(dsn)
        text = str(caught.value) + repr(caught.value)
        assert str(caught.value) == UNREACHABLE
        for leaked in ("not-the-password-XYZ", pg_server.password, str(wrong), pg_server.passfile,
                       str(pg_server.base.get("host"))):
            assert leaked not in text
        assert no_chain(caught.value)


def test_no_dsn_or_password_reaches_a_row_receipt_or_repr(pg_db, pg_server):
    with PgCheckpointStore(pg_db) as store:
        _, _, _, ex = fakes()
        receipt = run_graph(PR, store, ex, artifact(), run_id="pg-clean-1")
        assert "dsn=<from LOOP_ENGINE_PG_DSN>" in repr(store)
        assert pg_db not in repr(store) and pg_server.passfile not in repr(store)
    dumped = json.dumps(receipt) + json.dumps(
        rows(pg_db, "SELECT row_to_json(r)::text FROM (SELECT * FROM loop.runs) r")
        + rows(pg_db, "SELECT row_to_json(s)::text FROM (SELECT * FROM loop.steps) s")
        + rows(pg_db, "SELECT row_to_json(e)::text FROM (SELECT * FROM loop.events) e")
    )
    for leaked in (pg_server.password, pg_server.passfile, pg_db):
        assert leaked not in dumped


# --- The command line ------------------------------------------------------------------------------------------------


def test_cli_runs_and_resumes_in_postgres(pg_db, monkeypatch, capsys):
    monkeypatch.setenv("LOOP_PG_TEST_DSN", pg_db)
    graph = str(SERVICE / "graphs" / "pr-review-loop.json")
    code = main(["run", graph, "--dry-run", "--pg-dsn-env", "LOOP_PG_TEST_DSN", "--run-id", "cli-pg-1", "--json"])
    receipt = json.loads(capsys.readouterr().out)
    assert (code, receipt["status"]) == (0, "DELIVERED")
    assert rows(pg_db, "SELECT status, receipt_sha256 FROM loop.runs WHERE run_id = 'cli-pg-1'") == [
        ("DELIVERED", receipt["receipt_sha256"])
    ]
    assert main(["run", graph, "--dry-run", "--pg-dsn-env", "LOOP_PG_TEST_DSN", "--resume", "cli-pg-1"]) == 0
    assert "DELIVERED" in capsys.readouterr().out

    with PgCheckpointStore(pg_db) as holder:
        holder.lock_run("cli-pg-1")
        assert main(["run", graph, "--dry-run", "--pg-dsn-env", "LOOP_PG_TEST_DSN", "--resume", "cli-pg-1"]) == 4
        assert "held by another controller" in capsys.readouterr().err


def test_cli_pg_usage_errors_never_print_the_dsn(pg_server, monkeypatch, capsys):
    graph = str(SERVICE / "graphs" / "pr-review-loop.json")
    secret_dsn = pg_server.dsn() + " password=cli-SECRET-pw"
    monkeypatch.setenv("LOOP_ENGINE_PG_DSN", secret_dsn)
    monkeypatch.delenv("LOOP_UNSET_DSN", raising=False)
    cases = [
        (["--pg-dsn-env"], "must not set password"),
        (["--pg-dsn-env", "LOOP_UNSET_DSN"], "LOOP_UNSET_DSN is not set"),
        (["--pg-dsn-env", "host=x"], "name of an environment variable"),
        (["--pg-dsn-env", "--db", "x.sqlite"], "not both"),
    ]
    for extra, message in cases:
        assert main(["run", graph, "--dry-run", *extra]) == 2
        err = capsys.readouterr().err
        assert message in err
        assert "cli-SECRET-pw" not in err and pg_server.passfile not in err


def test_validate_and_a_dry_run_need_no_driver():
    """Without site-packages (so without psycopg), validate and a SQLite dry run still work, and --pg-dsn-env says
    what is missing: the driver is the `pg` extra's alone."""
    probe = (
        "import sys; sys.path.insert(0, sys.argv[1])\n"
        "from loop_engine.cli import main\n"
        "import importlib.util; assert importlib.util.find_spec('psycopg') is None\n"
        "graph = sys.argv[2]\n"
        "assert main(['validate', '--validate-only', graph]) == 0\n"
        "assert main(['run', '--dry-run', graph]) == 0\n"
        "assert main(['run', '--dry-run', graph, '--pg-dsn-env']) == 2\n"
        "assert 'psycopg' not in sys.modules\n"
    )
    graph = str(SERVICE / "graphs" / "pr-review-loop.json")
    proc = subprocess.run(
        [sys.executable, "-I", "-S", "-B", "-c", probe, str(SERVICE / "src"), graph],
        capture_output=True, text=True, timeout=60,
    )
    assert proc.returncode == 0, proc.stderr
    assert "needs the pg extra" in proc.stderr
