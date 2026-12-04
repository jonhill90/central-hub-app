"""Spec 0028: the supervised-lane-loop graph, GET /graphs/<name>, the fail-closed pressure gate, the changed_files
collision check, UNKNOWN and reclaim, the added nullable columns (and migrate over an older schema on PostgreSQL 16),
and the stall detector."""

import contextlib
import http.client
import json
import os
import shutil
import subprocess
import sys
import threading
import time

import psycopg
import pytest
from conftest import SERVICE, starter
from fakes import Fake, artifact, fakes

from loop_engine import api
from loop_engine import dispatch as dispatch_module
from loop_engine.checkpoint import (
    OPEN_STATUSES,
    RUN_STATUSES,
    SLOT_STATUSES,
    TERMINAL_STATUSES,
    CheckpointError,
    CheckpointStore,
)
from loop_engine.cli import main
from loop_engine.dispatch import Dispatcher, DispatchRefused
from loop_engine.pg_checkpoint import PgCheckpointStore, migrate
from loop_engine.pressure import (
    PressureLimits,
    PressureProbes,
    check,
    linux_probes,
    read_free_mem_mb,
    read_load_per_core,
    read_swapouts,
    swapouts_delta,
)
from loop_engine.providers import NodeResult
from loop_engine.reclaim import ReclaimProbes, ReclaimRecord, assess, linux_reclaim_probes
from loop_engine.runner import Executors, run_graph
from loop_engine.stall import assess_stall
from loop_engine.validator import validate_file

SUPERVISED = "supervised-lane-loop"
TOKEN = "t0k-" + "z" * 28 + "-not-a-real-token"
SHA = "a" * 64
BEFORE_0028 = SERVICE / "tests" / "loop_schema_before_0028.sql"
ENV = "LOOP_ENGINE_TEST_DSN"


# --- helpers ---------------------------------------------------------------------------------------------------------


@pytest.fixture
def graphs(tmp_path):
    folder = tmp_path / "graphs"
    folder.mkdir()
    for name in (SUPERVISED, "pr-review-loop"):
        shutil.copy(SERVICE / "graphs" / f"{name}.json", folder / f"{name}.json")
    broken = starter(SUPERVISED)
    broken["edges"] = [e for e in broken["edges"] if e["from"] != "external_gate"]
    (folder / "broken.json").write_text(json.dumps(broken), encoding="utf-8")
    (tmp_path / "outside.json").write_text(json.dumps(starter(SUPERVISED)), encoding="utf-8")
    (folder / "escape.json").symlink_to(tmp_path / "outside.json")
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

    def start(factory, dispatcher=None, token=TOKEN):
        server = api.make_server(factory, "127.0.0.1", 0, token, quiet=True, dispatcher=dispatcher)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return server.server_address[1]

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def call(port, method, path, body=None, token=TOKEN):
    con = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers.update({"Content-Type": "application/json", "Content-Length": str(len(data))})
    con.request(method, path, body=data, headers=headers)
    res = con.getresponse()
    out = json.loads(res.read().decode())
    con.close()
    return res.status, out


def refused(dispatcher, body) -> DispatchRefused:
    with pytest.raises(DispatchRefused) as info:
        dispatcher.start(body)
    return info.value


def open_run(path, run_id, files=(), status="RUNNING"):
    with CheckpointStore(path) as store:
        store.create_run(run_id, "g/v1", SHA, {}, tuple(files))
        if status != "RUNNING":
            store.set_run_status(run_id, status)


def blocking_live(gate):
    def build(request):
        gate.wait(30)
        return NodeResult("ok", None, {"summary": "built"})

    return lambda: (Executors(Fake({"lane_worker": build}), Fake(), Fake()), artifact())


OK_PROBES = PressureProbes(
    load_per_core=lambda: 0.5, free_mem_mb=lambda: 4096, swapouts_delta=lambda: 0, worktree_count=lambda: 3
)


# --- 1. supervised-lane-loop ------------------------------------------------------------------------------------------


def test_supervised_lane_loop_passes_v01_to_v08_and_dry_runs_to_delivery(capsys):
    assert validate_file(SERVICE / "graphs" / f"{SUPERVISED}.json") == []
    assert main(["run", "--dry-run", str(SERVICE / "graphs" / f"{SUPERVISED}.json")]) == 0
    out = capsys.readouterr().out
    assert "DELIVERED at deliver_or_park" in out
    for node in ("health_gate", "read_do_not_relearn", "lane_worker", "external_gate", "diff_judges"):
        assert node in out


def run_supervised(**plans):
    w, _, _, ex = fakes(**plans)
    return run_graph(starter(SUPERVISED), CheckpointStore(), ex, artifact(), run_id="lane-1"), w


def test_supervised_lane_loop_health_is_a_hard_gate():
    receipt, w = run_supervised(scripts={"health_gate": "BLOCKED"})
    assert (receipt["status"], receipt["final_node"]) == ("ABORTED", "health_unavailable")
    assert w.calls["lane_worker"] == 0
    receipt, _ = run_supervised(scripts={"health_gate": "FAIL"})
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "health_degraded_ask")


def test_supervised_lane_loop_retries_within_bounds_then_asks_and_the_panel_fails_closed():
    receipt, w = run_supervised(scripts={"external_gate": "FAIL"})
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "escalate")
    assert w.calls["lane_worker"] == 4  # the first round and max_rounds 3 more
    receipt, _ = run_supervised(judges={"diff_scope": "BLOCKED"})
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "escalate")
    receipt, w = run_supervised(judges={"diff_claims": ["FAIL", "PASS"]})
    assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_or_park")
    assert w.calls["lane_worker"] == 2


# --- 2. GET /graphs/<name> --------------------------------------------------------------------------------------------


def test_get_graph_topology_answers_real_nodes_and_edges_without_a_path_or_connection(served, graphs, db):
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True))
    status, body = call(port, "GET", f"/graphs/{SUPERVISED}.json")
    assert status == 200
    data = starter(SUPERVISED)
    assert {k: body[k] for k in ("name", "id", "format", "entry", "valid", "max_rounds", "node_count")} == {
        "name": f"{SUPERVISED}.json", "id": "supervised-lane-loop/v1", "format": "loop-engine-graph/v1",
        "entry": "health_gate", "valid": True, "max_rounds": 3, "node_count": 13,
    }
    assert [(n["id"], n["kind"]) for n in body["nodes"]] == [(n["id"], n["kind"]) for n in data["nodes"]]
    assert [(e["from"], e["to"], e["on"]) for e in body["edges"]] == [
        (e["from"], e["to"], e.get("on")) for e in data["edges"]
    ]
    assert body["panels"] == [{k: p[k] for k in ("id", "description", "judges", "join")} for p in data["panels"]]
    assert next(n for n in body["nodes"] if n["id"] == "lane_worker")["model"] == "builder"
    text = json.dumps(body)
    assert "connection" not in text and "omniroute" not in text and str(graphs) not in text


def test_get_graph_topology_refuses_bad_names_links_out_and_no_graphs_dir(served, graphs, db):
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True))
    assert call(port, "GET", f"/graphs/{SUPERVISED}.json", token=None) == (401, {"error": "unauthorized"})
    assert call(port, "GET", "/graphs/missing.json")[0] == 404
    for bad in ("..%2Fevil.json", "a%2Fb.json", "foo/bar.json", "../graphs/escape.json", "x.yaml", "..json",
                "escape.json"):
        assert call(port, "GET", f"/graphs/{bad}")[0] == 400, bad
    assert call(port, "POST", f"/graphs/{SUPERVISED}.json")[0] == 405
    assert call(port, "GET", f"/graphs/{SUPERVISED}.json?x=1")[0] == 400
    status, body = call(port, "GET", "/graphs/broken.json")
    assert status == 200 and body["valid"] is False and body["error_codes"] and "nodes" not in body
    bare = served(factory_for(db))
    assert call(bare, "GET", f"/graphs/{SUPERVISED}.json")[0] == 404


# --- 3. the pressure gate ---------------------------------------------------------------------------------------------


def test_the_gate_passes_when_every_enabled_probe_is_within_its_limit():
    verdict = check(OK_PROBES)
    assert verdict.ok and verdict.reasons == ()
    assert check(PressureProbes()).ok  # every probe off: nothing to refuse on


@pytest.mark.parametrize(
    "probes, reason",
    [
        (PressureProbes(load_per_core=lambda: 3.5), "load_per_core 3.5 >= 3"),
        (PressureProbes(free_mem_mb=lambda: 100), "free_mem_mb 100 < 512"),
        (PressureProbes(swapouts_delta=lambda: 7), "swapouts_delta 7 > 0"),
        (PressureProbes(in_flight_runs=lambda: 6), "in_flight_runs 6 >= 6"),
        (PressureProbes(worktree_count=lambda: 40), "worktree_count 40 >= 40"),
        (PressureProbes(load_per_core=lambda: None), "load_per_core unmeasurable"),
        (PressureProbes(free_mem_mb=lambda: 1 / 0), "free_mem_mb unmeasurable"),
        (PressureProbes(swapouts_delta=lambda: float("nan")), "swapouts_delta unmeasurable"),
        (PressureProbes(in_flight_runs=lambda: "3"), "in_flight_runs unmeasurable"),
        (PressureProbes(worktree_count=lambda: -1), "worktree_count unmeasurable"),
    ],
)
def test_the_gate_refuses_on_any_limit_or_any_unmeasurable_probe(probes, reason):
    verdict = check(probes)
    assert verdict.ok is False and verdict.reasons == (reason,)


def test_swapouts_delta_refuses_a_counter_that_goes_backwards():
    samples = iter([500, 120])
    with pytest.raises(ValueError):
        swapouts_delta(lambda: next(samples), 0, lambda s: None)
    samples = iter([500, 120])
    probe = lambda: swapouts_delta(lambda: next(samples), 0, lambda s: None)  # noqa: E731
    assert check(PressureProbes(swapouts_delta=probe)).reasons == ("swapouts_delta unmeasurable",)
    samples = iter([500, 503])
    assert swapouts_delta(lambda: next(samples), 0, lambda s: None) == 3


def test_the_linux_readers_read_proc_and_refuse_when_it_is_missing(tmp_path):
    proc = tmp_path / "proc"
    proc.mkdir()
    (proc / "loadavg").write_text("8.00 4.00 2.00 3/400 12345\n")
    (proc / "meminfo").write_text("MemTotal:       16384000 kB\nMemAvailable:    2097152 kB\n")
    (proc / "vmstat").write_text("pswpin 10\npswpout 42\n")
    assert read_load_per_core(str(proc / "loadavg"), cpus=4) == 2.0
    assert read_free_mem_mb(str(proc / "meminfo")) == 2048
    assert read_swapouts(str(proc / "vmstat")) == 42
    verdict = check(linux_probes(interval=0, proc=str(proc)))
    assert verdict.reading["free_mem_mb"] == 2048 and verdict.reading["swapouts_delta"] == 0
    missing = check(linux_probes(interval=0, proc=str(tmp_path / "no-proc")))
    assert missing.ok is False and len(missing.reasons) == 3
    assert all(r.endswith("unmeasurable") for r in missing.reasons) and str(tmp_path) not in str(missing)


def test_a_refused_dispatch_is_503_with_reasons_and_starts_nothing(served, graphs, db):
    probes = PressureProbes(load_per_core=lambda: None, free_mem_mb=lambda: 64)
    dispatcher = Dispatcher(factory_for(db), graphs, pressure=probes, quiet=True)
    port = served(factory_for(db), dispatcher)
    status, body = call(port, "POST", "/runs", {"graph": f"{SUPERVISED}.json", "run_id": "hot-1"})
    assert status == 503
    assert body == {
        "error": "pressure gate refused dispatch",
        "reason": "pressure_gate_refused",
        "reasons": ["load_per_core unmeasurable", "free_mem_mb 64 < 512"],
    }
    with CheckpointStore(db) as store:
        assert store.get_run("hot-1") is None
    assert dispatcher.active() == set()


def test_the_gate_is_off_by_default_and_passes_a_healthy_host(graphs, db):
    assert Dispatcher(factory_for(db), graphs, quiet=True).pressure is None
    dispatcher = Dispatcher(factory_for(db), graphs, pressure=OK_PROBES, quiet=True)
    assert dispatcher.start({"graph": f"{SUPERVISED}.json", "run_id": "cool-1"})["status"] == "RUNNING"
    dispatcher.join(30)
    with CheckpointStore(db) as store:
        assert store.get_run("cool-1").status == "DELIVERED"


def test_the_gate_is_checked_under_the_slot_lock_so_two_requests_at_once_cannot_both_pass(graphs, db):
    """max_in_flight 1 with 4 slots: two starts at once, the first held running by a live worker. The in-flight
    probe is read under the lock, so exactly one passes (agent-estate's check-then-act race, closed)."""
    gate = threading.Event()
    slow = PressureProbes(load_per_core=lambda: (time.sleep(0.2), 0.1)[1])
    dispatcher = Dispatcher(
        factory_for(db), graphs, 4, live=blocking_live(gate), pressure=slow,
        pressure_limits=PressureLimits(max_in_flight=1), quiet=True,
    )
    barrier, results = threading.Barrier(2), []

    def start(run_id):
        barrier.wait()
        try:
            results.append(dispatcher.start({"graph": f"{SUPERVISED}.json", "run_id": run_id, "dry_run": False}))
        except DispatchRefused as exc:
            results.append(exc)

    threads = [threading.Thread(target=start, args=(f"race-{i}",)) for i in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    gate.set()
    dispatcher.join(30)
    started = [r for r in results if isinstance(r, dict)]
    refusals = [r for r in results if isinstance(r, DispatchRefused)]
    assert len(started) == 1 and len(refusals) == 1
    assert refusals[0].status == 503 and refusals[0].extra["reasons"] == ["in_flight_runs 1 >= 1"]


def test_serve_takes_the_pressure_gate_only_with_graphs_dir(tmp_path, db, monkeypatch, capsys):
    assert main(["serve", "--db", db, "--pressure-gate"]) == 2
    assert "--pressure-gate (LOOP_ENGINE_PRESSURE_GATE=1) goes with --graphs-dir" in capsys.readouterr().err
    monkeypatch.setenv("LOOP_ENGINE_PRESSURE_GATE", "1")
    assert main(["serve", "--db", db]) == 2


def test_serve_with_the_gate_on_a_host_without_proc_refuses_every_run(tmp_path, db):
    """`loop-engine serve --pressure-gate` as a process. Where /proc cannot be read (macOS), every POST /runs is 503;
    on Linux the gate reads it, so the run starts or is refused on the host's real pressure, never on blindness."""
    proc = subprocess.Popen(
        [sys.executable, "-B", "-m", "loop_engine", "serve", "--db", db, "--port", "0", "--graphs-dir",
         str(SERVICE / "graphs"), "--pressure-gate"],
        cwd=SERVICE, env={"PYTHONPATH": str(SERVICE / "src"), "PATH": "/usr/bin:/bin"},
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        line = proc.stdout.readline()
        assert "pressure gate on" in line, line
        port = int(line.split("127.0.0.1:")[1].split(" ")[0])
        status, body = call(port, "POST", "/runs", {"graph": f"{SUPERVISED}.json", "run_id": "gated-1"}, token=None)
    finally:
        proc.terminate()
        proc.communicate(timeout=10)
    if not os.path.exists("/proc/loadavg"):
        assert status == 503 and body["reason"] == "pressure_gate_refused"
        assert all(r.endswith("unmeasurable") for r in body["reasons"][:3])
    else:
        assert status in (202, 503)


# --- 4. the changed_files collision check -----------------------------------------------------------------------------


@pytest.mark.parametrize("status", OPEN_STATUSES)
def test_an_overlap_with_an_open_run_is_409_with_the_conflicts(served, graphs, db, status):
    open_run(db, "busy-1", ("services/web/a.ts", "docs/x.md"), status)
    open_run(db, "done-1", ("services/web/b.ts",), "FAILED")  # not open: never a conflict
    port = served(factory_for(db), Dispatcher(factory_for(db), graphs, quiet=True))
    files = ["services/web/a.ts", "services/web/b.ts", "README.md"]
    status_code, body = call(port, "POST", "/runs", {"graph": f"{SUPERVISED}.json", "run_id": "new-1",
                                                     "changed_files": files})
    assert status_code == 409
    assert body["reason"] == "changed_files_conflict"
    assert body["conflicts"] == [{"run_id": "busy-1", "files": ["services/web/a.ts"]}]
    with CheckpointStore(db) as store:
        assert store.get_run("new-1") is None


def test_no_overlap_starts_and_records_the_runs_changed_files(graphs, db):
    open_run(db, "busy-1", ("a.py",))
    dispatcher = Dispatcher(factory_for(db), graphs, quiet=True)
    dispatcher.start({"graph": f"{SUPERVISED}.json", "run_id": "free-1", "changed_files": ["b.py"]})
    dispatcher.start({"graph": f"{SUPERVISED}.json", "run_id": "none-1"})  # names no files: never a conflict
    dispatcher.join(30)
    with CheckpointStore(db) as store:
        assert store.get_run("free-1").changed_files == ("b.py",)
        assert store.get_run("none-1").changed_files == ()
        with pytest.raises(Exception, match="changed files never change"):
            store._db.execute("UPDATE runs SET changed_files_json = '[]' WHERE run_id = 'busy-1'")


def test_force_reason_starts_anyway_and_records_a_collision_override_event(graphs, db):
    open_run(db, "busy-1", ("a.py", "b.py"))
    dispatcher = Dispatcher(factory_for(db), graphs, quiet=True)
    body = {"graph": f"{SUPERVISED}.json", "run_id": "forced-1", "changed_files": ["b.py"],
            "force_reason": "  the other lane only renames b.py  "}
    assert dispatcher.start(body)["status"] == "RUNNING"
    dispatcher.join(30)
    with CheckpointStore(db) as store:
        events = [e for e in store.events("forced-1") if e["kind"] == "collision_override"]
    assert [e["body"] for e in events] == [
        {"reason": "the other lane only renames b.py", "conflicts": [{"run_id": "busy-1", "files": ["b.py"]}]}
    ]


@pytest.mark.parametrize("reason", ["", "   ", "x" * 501, 7, "a\x00b"])
def test_a_bad_force_reason_is_422_before_anything(graphs, db, reason):
    dispatcher = Dispatcher(factory_for(db), graphs, quiet=True)
    exc = refused(dispatcher, {"graph": f"{SUPERVISED}.json", "changed_files": ["a.py"], "force_reason": reason})
    assert exc.status == 422


def test_two_starts_at_once_naming_the_same_file_cannot_both_pass(graphs, db):
    """The first holds its claim on the file from the lock until its row exists, so a second at once sees it."""
    dispatcher = Dispatcher(factory_for(db), graphs, 4, quiet=True)
    dispatcher._claims["starting-1"] = ("a.py",)  # as a start that passed the lock but has not written its row
    exc = refused(dispatcher, {"graph": f"{SUPERVISED}.json", "run_id": "second", "changed_files": ["a.py"]})
    assert exc.status == 409 and exc.extra["conflicts"] == [{"run_id": "starting-1", "files": ["a.py"]}]


@pytest.mark.parametrize("where", [(threading, "Thread"), (dispatch_module, "_Handoff")], ids=["thread", "handoff"])
def test_a_thread_that_cannot_start_lets_the_slot_and_claim_go(graphs, db, monkeypatch, where):
    dispatcher = Dispatcher(factory_for(db), graphs, 1, quiet=True)

    def refuse(*args, **kwargs):
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr(*where, refuse)
    with pytest.raises(RuntimeError):
        dispatcher.start({"graph": f"{SUPERVISED}.json", "run_id": "t-1", "changed_files": ["a.py"]})
    monkeypatch.undo()
    assert dispatcher.active() == set() and dispatcher._claims == {}
    assert dispatcher.start({"graph": f"{SUPERVISED}.json", "run_id": "t-2", "changed_files": ["a.py"]})["status"]
    dispatcher.join(30)


# --- 5. UNKNOWN and reclaim -------------------------------------------------------------------------------------------


def test_unknown_is_a_status_that_is_not_terminal_and_holds_a_slot():
    assert "UNKNOWN" in RUN_STATUSES and "UNKNOWN" not in TERMINAL_STATUSES
    assert "UNKNOWN" in SLOT_STATUSES and "UNKNOWN" in OPEN_STATUSES


def test_an_unknown_run_holds_its_slot_and_does_not_resume(graphs, db):
    open_run(db, "lost-1", (), "UNKNOWN")
    dispatcher = Dispatcher(factory_for(db), graphs, 1, quiet=True)
    assert refused(dispatcher, {"graph": f"{SUPERVISED}.json"}).status == 429
    with pytest.raises(DispatchRefused) as info:
        dispatcher.resume("lost-1", {})
    assert info.value.status == 409 and "UNKNOWN" in info.value.message
    with CheckpointStore(db) as store:
        store.set_run_status("lost-1", "FAILED")  # reclaimed on evidence
    assert dispatcher.start({"graph": f"{SUPERVISED}.json"})["status"] == "RUNNING"
    dispatcher.join(30)


class Host:
    """Scripted /proc: boot at 1000; pid 4242 started at 1500 as `comm`."""

    def __init__(self, comm="claude", running=True, started=1500.0, boot=1000.0, broken=None):
        self.comm, self.running, self.started, self.boot, self.broken = comm, running, started, boot, broken

    def _maybe(self, name, value):
        if self.broken == name:
            raise OSError("cannot read")
        return value

    def probes(self):
        return ReclaimProbes(
            boot_time=lambda: self._maybe("boot", self.boot),
            pid_running=lambda pid: self._maybe("running", self.running and pid == 4242),
            pid_comm=lambda pid: self._maybe("comm", self.comm + "\n"),
            pid_start_time=lambda pid: self._maybe("start", self.started),
        )


@pytest.mark.parametrize("harness", ["claude", "codex"])
@pytest.mark.parametrize(
    "host, record_at, pid, expected",
    [
        (dict(), 1500.0, 4242, ("keep", "alive")),
        (dict(), 1495.0, 4242, ("keep", "alive")),  # started 5 s after the record: within the slack
        (dict(boot=2000.0), 1500.0, 4242, ("free", "rebooted")),
        (dict(running=False), 1500.0, 4242, ("free", "pid_gone")),
        (dict(comm="bash"), 1500.0, 4242, ("free", "comm_mismatch")),
        (dict(started=1600.0), 1500.0, 4242, ("free", "pid_reused")),
        (dict(), 1500.0, None, ("keep", "no_pid")),
        (dict(broken="boot"), 1500.0, 4242, ("keep", "probe_error")),
        (dict(broken="running"), 1500.0, 4242, ("keep", "probe_error")),
        (dict(broken="comm"), 1500.0, 4242, ("keep", "probe_error")),
        (dict(broken="start"), 1500.0, 4242, ("keep", "probe_error")),
    ],
)
def test_reclaim_frees_only_on_positive_evidence_for_each_harness(harness, host, record_at, pid, expected):
    host = Host(**{"comm": harness, **host})
    decision = assess(ReclaimRecord("run-1", harness, pid, record_at), host.probes())
    assert (decision.action, decision.reason) == expected


def test_a_live_codex_run_is_never_read_as_a_reused_claude_pid():
    """agent-estate's defect: a constant `claude` name read a live codex turn as a reused pid and freed it."""
    codex = Host(comm="codex").probes()
    assert assess(ReclaimRecord("run-1", "codex", 4242, 1500.0), codex).action == "keep"
    assert assess(ReclaimRecord("run-1", "claude", 4242, 1500.0), codex).reason == "comm_mismatch"
    assert assess(ReclaimRecord("run-1", "gemini", 4242, 1500.0), codex).reason == "unknown_harness"


@pytest.mark.parametrize("blind", ["boot_time", "pid_running", "pid_comm", "pid_start_time"])
def test_a_probe_that_answers_none_keeps_the_slot(blind):
    """None is not an answer: a probe that returns it, rather than raising, is blind too, never 'pid gone'."""
    probes = Host(comm="codex").probes()
    none = ReclaimProbes(**{**probes.__dict__, blind: (lambda *a: None)})
    assert (assess(ReclaimRecord("run-1", "codex", 4242, 1500.0), none).action, blind) == ("keep", blind)
    assert assess(ReclaimRecord("run-1", "codex", 4242, 1500.0), none).reason == "probe_error"


def test_the_linux_reclaim_probes_read_proc(tmp_path):
    proc = tmp_path / "proc"
    (proc / "77").mkdir(parents=True)
    (proc / "stat").write_text("cpu  1 2 3\nbtime 1000\n")
    (proc / "77" / "comm").write_text("codex\n")
    fields = ["S"] + ["0"] * 18 + ["5000"]  # starttime, field 22, in clock ticks since boot
    (proc / "77" / "stat").write_text("77 (co dex)) " + " ".join(fields) + " 0 0\n")
    probes = linux_reclaim_probes(str(proc))
    assert probes.boot_time() == 1000.0 and probes.pid_comm(77) == "codex\n"
    assert probes.pid_start_time(77) == 1000.0 + 5000 / os.sysconf("SC_CLK_TCK")
    assert probes.pid_running(os.getpid()) is True
    assert assess(ReclaimRecord("r", "codex", 77, 0.0), linux_reclaim_probes(str(tmp_path / "none"))).reason == (
        "probe_error"
    )


# --- 6. nullable cost and the added columns -------------------------------------------------------------------------


def test_a_cost_not_reported_is_null_never_zero_on_sqlite():
    with CheckpointStore() as store:
        store.create_run("r1", "g/v1", SHA, {})
        store.record_step("r1", 0, "w", 1, "ok", None, {}, SHA)
        store.record_step("r1", 1, "w", 1, "ok", None, {}, SHA, cost_usd=0, by_model={"m": {"cost_usd": 0}})
        store.record_step("r1", 2, "w", 1, "ok", None, {}, SHA, cost_usd=0.012345)
        assert [s.cost_usd for s in store.steps("r1")] == [None, 0.0, 0.012345]
        assert [s.by_model for s in store.steps("r1")] == [None, {"m": {"cost_usd": 0}}, None]
        row = store._db.execute("SELECT cost_usd, harness, session_id, base_sha, head_sha FROM runs").fetchone()
        assert tuple(row) == (None, None, None, None, None)
        for bad in (-1, 10000, True, "1", float("nan")):
            with pytest.raises(CheckpointError):
                store.record_step("r1", 3, "w", 1, "ok", None, {}, SHA, cost_usd=bad)


def test_an_older_sqlite_file_gains_the_new_columns_and_keeps_its_rows(tmp_path):
    import sqlite3

    path = tmp_path / "old.sqlite"
    old = sqlite3.connect(path)
    old.executescript(
        "CREATE TABLE runs (run_id TEXT PRIMARY KEY, graph_id TEXT NOT NULL, graph_sha256 TEXT NOT NULL, inputs TEXT"
        " NOT NULL, status TEXT NOT NULL, final_node TEXT, receipt TEXT, receipt_sha256 TEXT, created_at TEXT NOT NULL,"
        " updated_at TEXT NOT NULL);"
        f"INSERT INTO runs VALUES ('old-1', 'g/v1', '{SHA}', '{{}}', 'RUNNING', NULL, NULL, NULL, 't', 't');"
    )
    old.close()
    with CheckpointStore(str(path)) as store:
        assert store.get_run("old-1").changed_files == ()
        assert [r["run_id"] for r in store.open_runs()] == ["old-1"]
    CheckpointStore(str(path)).close()  # a second open adds nothing


# --- 7. PostgreSQL 16: migrate over an older schema, three times --------------------------------------------------------


def q(dsn, sql, *params):
    with psycopg.connect(dsn, autocommit=True) as con:
        return con.execute(sql, params).fetchall()


@pytest.fixture
def old_db(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    with psycopg.connect(dsn, autocommit=True) as con:
        con.execute(BEFORE_0028.read_text(encoding="utf-8"))
        con.execute(
            "INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at)"
            " VALUES ('old-run', 'g/v1', %s, '{}', 'RUNNING', now(), now()),"
            " ('old-done', 'g/v1', %s, '{}', 'RUNNING', now(), now())",
            (SHA, SHA),
        )
        con.execute(
            "INSERT INTO loop.steps (run_id, step_index, node_id, round_num, status, output, receipt_sha256,"
            " tokens_in, tokens_out, created_at) VALUES ('old-run', 0, 'w', 1, 'ok', '{}', %s, 12, 3, now())",
            (SHA,),
        )
        con.execute("UPDATE loop.runs SET status = 'DELIVERED' WHERE run_id = 'old-done'")
        with pytest.raises(psycopg.errors.CheckViolation):
            con.execute("UPDATE loop.runs SET status = 'UNKNOWN' WHERE run_id = 'old-run'")
    yield dsn
    pg_server.drop_db(name)


def test_migrate_three_times_over_a_pre_0028_schema_keeps_every_row_and_adds_the_columns(old_db, pg_db, monkeypatch):
    before = q(old_db, "SELECT run_id, status, inputs FROM loop.runs ORDER BY run_id")
    steps = q(old_db, "SELECT seq, run_id, tokens_in, tokens_out FROM loop.steps ORDER BY seq")
    monkeypatch.setenv(ENV, old_db)
    for _ in range(3):
        assert main(["migrate", "--pg-dsn-env", ENV]) == 0
    assert q(old_db, "SELECT run_id, status, inputs FROM loop.runs ORDER BY run_id") == before
    assert q(old_db, "SELECT seq, run_id, tokens_in, tokens_out FROM loop.steps ORDER BY seq") == steps
    assert q(old_db, "SELECT changed_files_json, cost_usd, harness, head_sha FROM loop.runs WHERE run_id = 'old-run'") == [
        ("[]", None, None, None)
    ]
    assert q(old_db, "SELECT cost_usd, by_model_json FROM loop.steps") == [(None, None)]
    columns = (
        "SELECT table_name, string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns"
        " WHERE table_schema = 'loop' GROUP BY 1 ORDER BY 1"
    )
    assert q(old_db, columns) == q(pg_db, columns)  # upgraded and new: the same columns, in the same order
    with PgCheckpointStore(old_db) as store:
        store.set_run_status("old-run", "UNKNOWN")
        assert [(r["run_id"], r["status"]) for r in store.open_runs()] == [("old-run", "UNKNOWN")]
        assert store.get_run("old-run").changed_files == ()
        store.record_event("old-run", "collision_override", {"reason": "r", "conflicts": []})
    with pytest.raises(psycopg.errors.CheckViolation):
        q(old_db, "UPDATE loop.runs SET status = 'BOGUS' WHERE run_id = 'old-run'")
    with pytest.raises(psycopg.Error, match="final"):
        q(old_db, "UPDATE loop.runs SET status = 'RUNNING' WHERE run_id = 'old-done'")


def test_postgres_keeps_changed_files_and_a_null_cost(pg_db):
    with PgCheckpointStore(pg_db) as store:
        store.create_run("pg-1", "g/v1", SHA, {}, ("a.py", "b/c.ts"))
        store.record_step("pg-1", 0, "w", 1, "ok", None, {}, SHA)
        store.record_step("pg-1", 1, "w", 1, "ok", None, {}, SHA, cost_usd=1.5, by_model={"m": {"in": 1}})
        assert store.get_run("pg-1").changed_files == ("a.py", "b/c.ts")
        assert [(s.cost_usd, s.by_model) for s in store.steps("pg-1")] == [(None, None), (1.5, {"m": {"in": 1}})]
        assert store.open_runs() == [{"run_id": "pg-1", "status": "RUNNING", "changed_files": ["a.py", "b/c.ts"]}]
    with pytest.raises(psycopg.Error, match="changed files never change"):
        q(pg_db, "UPDATE loop.runs SET changed_files_json = '[]' WHERE run_id = 'pg-1'")
    with pytest.raises(psycopg.errors.CheckViolation):
        q(pg_db, "UPDATE loop.runs SET cost_usd = -1 WHERE run_id = 'pg-1'")


def test_the_collision_check_reads_open_runs_from_postgres(graphs, pg_db):
    factory = lambda: PgCheckpointStore(pg_db)  # noqa: E731
    with contextlib.closing(factory()) as store:
        store.create_run("pg-busy", "g/v1", SHA, {}, ("a.py",))
        store.set_run_status("pg-busy", "UNKNOWN")
    dispatcher = Dispatcher(factory, graphs, 2, quiet=True)
    exc = refused(dispatcher, {"graph": f"{SUPERVISED}.json", "changed_files": ["a.py"]})
    assert exc.status == 409 and exc.extra["conflicts"] == [{"run_id": "pg-busy", "files": ["a.py"]}]
    dispatcher.start({"graph": f"{SUPERVISED}.json", "run_id": "pg-forced", "changed_files": ["a.py"],
                      "force_reason": "reviewed by hand"})
    dispatcher.join(30)
    with contextlib.closing(factory()) as store:
        assert store.get_run("pg-forced").status == "DELIVERED"
        assert [e["kind"] for e in store.events("pg-forced")][:2] == ["created", "collision_override"]


# --- 8. the stall detector --------------------------------------------------------------------------------------------


def tick(artifact=None):
    return {"kind": "tick", "artifact": artifact}


@pytest.mark.parametrize(
    "events, state, code",
    [
        ([], "moving", 0),
        ([tick("pr/1"), tick(), tick()], "moving", 0),
        ([tick("pr/1"), tick(), tick(), tick()], "stalled_unacknowledged", 1),
        ([tick(), tick(), tick(), {"kind": "escalated"}], "stalled_already_escalated", 3),
        ([tick(), tick(), tick(), {"kind": "escalated"}, tick(), tick()], "stalled_already_escalated", 3),
        ([tick(), tick(), tick(), {"kind": "escalated"}, tick("sha")], "moving", 0),
        ([tick(), tick(), tick(), {"kind": "escalated"}, tick("sha"), tick(), tick(), tick()],
         "stalled_unacknowledged", 1),
        ([{"kind": "escalated"}, tick(), tick(), tick()], "stalled_unacknowledged", 1),
        ([tick(""), tick([]), tick({})], "stalled_unacknowledged", 1),
        ([tick("pr/1"), "garbage"], "unreadable", 2),
        ([tick(), {"kind": "phase_item"}], "unreadable", 2),
    ],
)
def test_the_stall_detector(events, state, code):
    verdict = assess_stall(events, threshold=3)
    assert (verdict.state, verdict.code) == (state, code)


def test_the_stall_detector_takes_its_threshold_and_refuses_a_bad_one():
    assert assess_stall([tick()], threshold=1).state == "stalled_unacknowledged"
    assert assess_stall(None).state == "unreadable"
    for bad in (0, -1, 2.0, True):
        with pytest.raises(ValueError):
            assess_stall([], threshold=bad)
