"""Spec 0031: POST /runs/<id>/reclaim frees an UNKNOWN run's slot on evidence or keeps it, GET /pressure shows the
gate's verdict (or that it is off), and the reclaim_freed event kind, added to an older PostgreSQL 16 schema by
migrate run three times."""

import contextlib
import http.client
import json
import shutil
import threading
import time

import psycopg
import pytest
from conftest import SERVICE

from loop_engine import api
from loop_engine.checkpoint import EVENT_KINDS, CheckpointStore
from loop_engine.cli import main
from loop_engine.dispatch import PRESSURE_OFF, Dispatcher, DispatchRefused
from loop_engine.pg_checkpoint import SCHEMA_FILE, PgCheckpointStore
from loop_engine.pressure import PressureLimits, PressureProbes
from loop_engine.reclaim import ReclaimProbes

GRAPH = "supervised-lane-loop.json"
TOKEN = "t0k-" + "r" * 28 + "-not-a-real-token"
SHA = "a" * 64
ENV = "LOOP_ENGINE_TEST_DSN"
OK_PROBES = PressureProbes(load_per_core=lambda: 0.5, free_mem_mb=lambda: 4096, swapouts_delta=lambda: 0)
GONE = {"pid": 4242, "boot_time": 1000, "pid_running": False}  # booted long before; the pid is gone
ALIVE = {"pid": 4242, "boot_time": 1000, "pid_running": True, "pid_comm": "claude", "pid_start_time": 1500}


# --- helpers ---------------------------------------------------------------------------------------------------------


@pytest.fixture
def graphs(tmp_path):
    folder = tmp_path / "graphs"
    folder.mkdir()
    shutil.copy(SERVICE / "graphs" / GRAPH, folder / GRAPH)
    return folder


@pytest.fixture
def db(tmp_path):
    path = str(tmp_path / "runs.sqlite")
    CheckpointStore(path).close()
    return path


def factory_for(path):
    return lambda: CheckpointStore(path)


@pytest.fixture
def served():
    servers = []

    def start(factory, dispatcher=None):
        server = api.make_server(factory, "127.0.0.1", 0, TOKEN, quiet=True, dispatcher=dispatcher)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return server.server_address[1]

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def call(port, method, path, body=None, token=TOKEN, raw=None):
    con = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
    if data is not None:
        headers.update({"Content-Type": "application/json", "Content-Length": str(len(data))})
    con.request(method, path, body=data, headers=headers)
    res = con.getresponse()
    out = json.loads(res.read().decode())
    con.close()
    return res.status, out


def unknown_run(path, run_id, files=(), harness="claude"):
    with CheckpointStore(path) as store:
        store.create_run(run_id, "g/v1", SHA, {}, tuple(files))
        store.set_run_status(run_id, "UNKNOWN", final_node="lane_worker")
        store._db.execute("UPDATE runs SET harness = ? WHERE run_id = ?", (harness, run_id))


def snapshot(path, run_id):
    with CheckpointStore(path) as store:
        return store.run_summary(run_id), store.events(run_id)


def host(boot=None, running=True, comm="claude", started=None, broken=False):
    """The dispatcher's host probe seam, scripted."""

    def answer(value):
        if broken:
            raise OSError("no /proc")
        return value

    return ReclaimProbes(
        boot_time=lambda: answer(time.time() - 86400 if boot is None else boot),
        pid_running=lambda pid: answer(running),
        pid_comm=lambda pid: answer(comm),
        pid_start_time=lambda pid: answer(started),
    )


# --- 1. freed on evidence ----------------------------------------------------------------------------------------------


def test_reclaim_frees_an_unknown_run_on_evidence_records_reclaim_freed_and_lets_its_slot_and_files_go(
    served, graphs, db
):
    unknown_run(db, "lost-1", ("a.py",))
    dispatcher = Dispatcher(factory_for(db), graphs, 1, quiet=True)
    port = served(factory_for(db), dispatcher)
    blocked = call(port, "POST", "/runs", {"graph": GRAPH, "run_id": "next-1"})
    assert blocked[0] == 429  # the UNKNOWN run holds the only slot
    status, body = call(port, "POST", "/runs/lost-1/reclaim", {"evidence": GONE})
    assert (status, body) == (200, {"run_id": "lost-1", "status": "FAILED", "action": "free", "reason": "pid_gone"})
    summary, events = snapshot(db, "lost-1")
    assert summary["status"] == "FAILED" and summary["final_node"] == "lane_worker"
    assert [(e["kind"], e["body"]) for e in events][-1] == (
        "reclaim_freed", {"reason": "pid_gone", "source": "evidence"}
    )
    # Its slot and its changed files are free: a run naming the same file starts with no override.
    status, _ = call(port, "POST", "/runs", {"graph": GRAPH, "run_id": "next-1", "changed_files": ["a.py"]})
    assert status == 202
    dispatcher.join(30)
    # Reclaimed once: a second reclaim finds a FAILED run.
    status, body = call(port, "POST", "/runs/lost-1/reclaim", {"evidence": GONE})
    assert (status, body["reason"]) == (409, "not_unknown")


@pytest.mark.parametrize(
    "evidence, reason",
    [
        ({**GONE, "boot_time": 9e10}, "rebooted"),  # the host booted after the run was recorded
        ({**ALIVE, "pid_comm": "bash"}, "comm_mismatch"),
        ({**ALIVE, "pid_start_time": 9e10}, "pid_reused"),
        ({**ALIVE, "pid_comm": "codex", "harness": "codex"}, None),  # the row's harness (claude) wins: a mismatch
    ],
)
def test_each_kind_of_positive_evidence_frees_it(graphs, db, evidence, reason):
    unknown_run(db, "lost-1")
    out = Dispatcher(factory_for(db), graphs, quiet=True).reclaim("lost-1", {"evidence": evidence})
    assert out["action"] == "free" and out["reason"] == (reason or "comm_mismatch")


def test_the_host_probe_seam_frees_on_a_reboot_and_the_row_names_no_pid(graphs, db):
    unknown_run(db, "lost-1")
    dispatcher = Dispatcher(factory_for(db), graphs, quiet=True, reclaim_probes=host(boot=time.time() + 3600))
    assert dispatcher.reclaim("lost-1", {})["reason"] == "rebooted"
    _, events = snapshot(db, "lost-1")
    assert events[-1]["body"] == {"reason": "rebooted", "source": "host"}
    unknown_run(db, "lost-2")
    dispatcher.reclaim_probes = host(running=False)  # no pid is stored on a run, so the host cannot ask about one
    with pytest.raises(DispatchRefused) as info:
        dispatcher.reclaim("lost-2", {})
    assert info.value.extra == {"reason": "reclaim_kept", "reclaim_reason": "no_pid"}


# --- 2. kept: anything short of positive evidence ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "probes, body, reclaim_reason",
    [
        (None, {}, "probe_error"),  # no evidence and no host probes
        (host(broken=True), {}, "probe_error"),  # the host's /proc cannot be read
        (None, {"evidence": ALIVE}, "alive"),
        (None, {"evidence": {"pid": 4242}}, "probe_error"),  # no boot time: blind
        (None, {"evidence": {"pid": 4242, "boot_time": 1000}}, "probe_error"),  # no answer about the pid
        (None, {"evidence": {"boot_time": 1000, "pid_running": False}}, "no_pid"),
        (None, {"evidence": {**GONE, "pid_running": None}}, "probe_error"),  # null is not an answer
    ],
)
def test_anything_short_of_positive_evidence_keeps_the_run_unknown_and_its_slot(
    served, graphs, db, probes, body, reclaim_reason
):
    unknown_run(db, "lost-1")
    before = snapshot(db, "lost-1")
    dispatcher = Dispatcher(factory_for(db), graphs, 1, quiet=True, reclaim_probes=probes)
    port = served(factory_for(db), dispatcher)
    status, out = call(port, "POST", "/runs/lost-1/reclaim", body)
    assert status == 409
    assert out["reason"] == "reclaim_kept" and out["reclaim_reason"] == reclaim_reason
    assert snapshot(db, "lost-1") == before  # no status change, no event
    assert call(port, "POST", "/runs", {"graph": GRAPH})[0] == 429  # the slot is still held


def test_an_unknown_run_that_a_controller_holds_is_kept(graphs, db):
    unknown_run(db, "lost-1")
    dispatcher = Dispatcher(factory_for(db), graphs, quiet=True)
    dispatcher._active.add("lost-1")  # as a run this server is running
    with pytest.raises(DispatchRefused) as info:
        dispatcher.reclaim("lost-1", {"evidence": GONE})
    assert info.value.status == 409 and info.value.extra["reclaim_reason"] == "held"
    assert snapshot(db, "lost-1")[0]["status"] == "UNKNOWN"


# --- 3. only UNKNOWN; refusals --------------------------------------------------------------------------------------


@pytest.mark.parametrize("final", ["RUNNING", "PAUSED_ASK", "DELIVERED", "ABORTED", "FAILED"])
def test_a_run_in_any_other_status_is_409_not_unknown_and_never_touched(served, graphs, db, final):
    with CheckpointStore(db) as store:
        store.create_run("r-1", "g/v1", SHA, {}, ())
        if final != "RUNNING":
            store.set_run_status("r-1", final, final_node="deliver_or_park")
    before = snapshot(db, "r-1")
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True, reclaim_probes=host(boot=9e10)))
    status, body = call(port, "POST", "/runs/r-1/reclaim", {"evidence": GONE})
    assert status == 409 and body["reason"] == "not_unknown" and final in body["error"]
    assert snapshot(db, "r-1") == before


@pytest.mark.parametrize(
    "body",
    [
        {"evidence": GONE, "force": True},
        {"evidence": [1]},
        {"evidence": "gone"},
        {"evidence": {**GONE, "extra": 1}},
        {"evidence": {**GONE, "pid": True}},
        {"evidence": {**GONE, "pid": 0}},
        {"evidence": {**GONE, "pid": 4194305}},
        {"evidence": {**GONE, "pid": "4242"}},
        {"evidence": {**GONE, "pid": 1.5}},
        {"evidence": {**GONE, "boot_time": -1}},
        {"evidence": {**GONE, "boot_time": "1000"}},
        {"evidence": {**GONE, "boot_time": float("inf")}},
        {"evidence": {**GONE, "boot_time": float("nan")}},
        {"evidence": {**GONE, "pid_start_time": 1e12}},
        {"evidence": {**GONE, "pid_running": "no"}},
        {"evidence": {**GONE, "pid_running": 0}},
        {"evidence": {**ALIVE, "pid_comm": "c" * 16}},
        {"evidence": {**ALIVE, "pid_comm": ""}},
        {"evidence": {**ALIVE, "pid_comm": "cla\x00de"}},
        {"evidence": {**GONE, "harness": "Claude"}},
        {"evidence": {**GONE, "harness": "../x"}},
    ],
)
def test_a_body_that_is_not_the_schema_is_400_and_changes_nothing(served, graphs, db, body):
    unknown_run(db, "lost-1")
    before = snapshot(db, "lost-1")
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True))
    status, out = call(port, "POST", "/runs/lost-1/reclaim", body)
    assert status == 400, out
    assert snapshot(db, "lost-1") == before


def test_the_route_needs_the_token_post_a_json_body_a_dispatcher_and_a_run(served, graphs, db):
    unknown_run(db, "lost-1")
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True))
    assert call(port, "POST", "/runs/lost-1/reclaim", {"evidence": GONE}, token=None) == (401, {"error": "unauthorized"})
    assert call(port, "GET", "/runs/lost-1/reclaim")[0] == 405
    assert call(port, "POST", "/runs/nope/reclaim", {})[0] == 404
    assert call(port, "POST", "/runs/lost-1/reclaim", raw=b"[1]")[0] == 400
    assert call(port, "POST", "/runs/lost-1/reclaim", raw=b"{" + b" " * (api.MAX_BODY + 1) + b"}")[0] == 413
    off = served(factory_for(db))  # serve without --graphs-dir
    assert call(off, "POST", "/runs/lost-1/reclaim", {"evidence": GONE})[0] == 403
    assert snapshot(db, "lost-1")[0]["status"] == "UNKNOWN"


# --- 4. GET /pressure -------------------------------------------------------------------------------------------------


def test_get_pressure_with_the_gate_off_is_a_typed_absence_never_a_pass(served, graphs, db):
    expected = {"enabled": False, "known": False, "ok": None, "reasons": ["pressure gate is off"]}
    assert PRESSURE_OFF == expected
    for dispatcher in (None, Dispatcher(factory_for(db), graphs, quiet=True)):
        port = served(factory_for(db), dispatcher)
        assert call(port, "GET", "/pressure") == (200, expected)


def test_get_pressure_with_the_gate_on_answers_its_verdict_and_reasons(served, graphs, db, tmp_path):
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True, pressure=OK_PROBES))
    assert call(port, "GET", "/pressure") == (200, {"enabled": True, "known": True, "ok": True, "reasons": []})
    low = PressureProbes(load_per_core=lambda: 0.5, free_mem_mb=lambda: 100, swapouts_delta=lambda: 0)
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True, pressure=low))
    assert call(port, "GET", "/pressure") == (
        200, {"enabled": True, "known": True, "ok": False, "reasons": ["free_mem_mb 100 < 512"]}
    )
    blind = PressureProbes(load_per_core=lambda: open(str(tmp_path / "no" / "loadavg")).read())
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True, pressure=blind))
    status, body = call(port, "GET", "/pressure")
    assert body == {"enabled": True, "known": True, "ok": False, "reasons": ["load_per_core unmeasurable"]}
    assert str(tmp_path) not in json.dumps(body)


def test_get_pressure_counts_the_runs_in_flight_as_post_runs_would(served, graphs, db):
    with CheckpointStore(db) as store:
        store.create_run("busy-1", "g/v1", SHA, {}, ())
    limits = PressureLimits(max_in_flight=1)
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, 2, quiet=True, pressure=OK_PROBES,
                                              pressure_limits=limits))
    assert call(port, "GET", "/pressure")[1]["reasons"] == ["in_flight_runs 1 >= 1"]
    status, body = call(port, "POST", "/runs", {"graph": GRAPH})
    assert (status, body["reasons"]) == (503, ["in_flight_runs 1 >= 1"])


def test_get_pressure_needs_the_token_get_and_no_query(served, graphs, db):
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True))
    assert call(port, "GET", "/pressure", token=None)[0] == 401
    assert call(port, "POST", "/pressure", {})[0] == 405
    assert call(port, "GET", "/pressure?x=1")[0] == 400


# --- 5. reclaim_freed in the schemas; PostgreSQL 16 ------------------------------------------------------------------


def test_reclaim_freed_is_an_event_kind_in_both_stores():
    assert "reclaim_freed" in EVENT_KINDS
    text = SCHEMA_FILE.read_text(encoding="utf-8")
    assert text.count("'reclaim_freed'") == 2  # in CREATE TABLE and in the CHECK added again on an older table


def q(dsn, sql, *params):
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(sql, params)
        return cur.fetchall() if cur.description else None


@pytest.fixture
def db_0028(pg_server):
    """A database made by the schema file before this spec (no reclaim_freed), with a run and events in it."""
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    text = SCHEMA_FILE.read_text(encoding="utf-8")
    old = text.replace(",\n                                         'collision_override', 'reclaim_freed'",
                       ",\n                                         'collision_override'")
    old = old.replace("'collision_override',\n                  'reclaim_freed'", "'collision_override'")
    assert "'reclaim_freed'" not in old
    with psycopg.connect(dsn, autocommit=True) as con:
        con.execute(old)
    with PgCheckpointStore(dsn) as store:
        store.create_run("old-lost", "g/v1", SHA, {}, ("a.py",))
        store.record_event("old-lost", "collision_override", {"reason": "r", "conflicts": []})
        store.set_run_status("old-lost", "UNKNOWN")
        with pytest.raises(Exception, match="SQLSTATE 23514"):  # check_violation: the old list
            store.record_event("old-lost", "reclaim_freed", {"reason": "pid_gone", "source": "evidence"})
    yield dsn
    pg_server.drop_db(name)


def test_migrate_three_times_over_a_0028_schema_keeps_every_row_and_accepts_reclaim_freed(db_0028, monkeypatch):
    rows = "SELECT run_id, status, changed_files_json FROM loop.runs ORDER BY run_id"
    events = "SELECT event_id, run_id, kind, body FROM loop.events ORDER BY event_id"
    before_runs, before_events = q(db_0028, rows), q(db_0028, events)
    monkeypatch.setenv(ENV, db_0028)
    for _ in range(3):
        assert main(["migrate", "--pg-dsn-env", ENV]) == 0
    assert q(db_0028, rows) == before_runs and q(db_0028, events) == before_events
    check = q(db_0028, "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'events_kind_check'")
    assert len(check) == 1 and "reclaim_freed" in check[0][0]
    with PgCheckpointStore(db_0028) as store:
        store.lock_run("old-lost")
        assert store.reclaim_unknown("old-lost", "pid_gone", "evidence") is True
        assert store.reclaim_unknown("old-lost", "pid_gone", "evidence") is False  # FAILED now: nothing more
    assert q(db_0028, rows) == [("old-lost", "FAILED", '["a.py"]')]
    assert q(db_0028, events)[-1][2:] == ("reclaim_freed", {"reason": "pid_gone", "source": "evidence"})
    with pytest.raises(psycopg.errors.CheckViolation):
        q(db_0028, "INSERT INTO loop.events (run_id, kind, body, created_at) VALUES ('old-lost', 'bogus', '{}', now())")


def test_reclaim_on_postgres_frees_on_evidence_and_keeps_a_run_another_controller_holds(served, graphs, pg_db):
    factory = lambda: PgCheckpointStore(pg_db)  # noqa: E731
    with contextlib.closing(factory()) as store:
        for run_id in ("pg-lost", "pg-held"):
            store.create_run(run_id, "g/v1", SHA, {}, ("a.py",))
            store.set_run_status(run_id, "UNKNOWN")
    q(pg_db, "UPDATE loop.runs SET harness = 'codex'")
    port = served(factory, Dispatcher(factory, graphs, quiet=True))
    status, body = call(port, "POST", "/runs/pg-lost/reclaim", {"evidence": {**ALIVE, "pid_comm": "claude"}})
    assert (status, body["reason"]) == (200, "comm_mismatch")  # a codex run's pid now runs claude
    with contextlib.closing(factory()) as other:
        other.lock_run("pg-held")  # a controller on another server
        status, body = call(port, "POST", "/runs/pg-held/reclaim", {"evidence": GONE})
        assert (status, body["reclaim_reason"]) == (409, "held")
    assert q(pg_db, "SELECT run_id, status FROM loop.runs ORDER BY run_id") == [
        ("pg-held", "UNKNOWN"), ("pg-lost", "FAILED")
    ]
    assert q(pg_db, "SELECT kind, body FROM loop.events WHERE run_id = 'pg-lost' ORDER BY event_id")[-1] == (
        "reclaim_freed", {"reason": "comm_mismatch", "source": "evidence"}
    )
