#!/usr/bin/env python3
"""Spec 0062 (XR-STREAM): record what loop-engine really emits, for the web app's replay test.

    python3 -I scripts/record_loop_events.py --loop-engine-python <python with loop-engine's deps> [--out FILE]
    python3 -I scripts/record_loop_events.py --loop-engine-python <python> --check

It runs loop-engine itself on a throwaway SQLite checkpoint file under /tmp, nothing hand-written in between:

- `loop-engine run <graph> --dry-run` for each graph in DRY_RUNS (stub executors, no model, no token): every bundled
  graph it names walks its real nodes, judges and panels, and plan-decompose-loop stops PAUSED_ASK at its sign-off ask;
- one pair of live-mode runs through loop-engine's own Dispatcher (stub executors, so still no model): `rec-lead`
  starts `rec-helper` as its child (parent_run_id), and while both are RUNNING the lead's `send_message` step sends the
  helper a message that the helper's `read_messages` step reads and acknowledges (spec 0062's RT-COMMUNICATION checks);
  the Dispatcher writes each delivered run's receipt facts into loop.runtime_facts (spec 0041), as serve does.

Then it reads the rows back the way the web app's src/lib/runs-pg.ts and runs.ts read loop.runs, loop.steps and
loop.events (tokens summed over steps, finished_at for an ended run, an event's body only for agent_message), and the
runtime facts the way src/lib/facts.ts's runtimeFact reads loop.runtime_facts, and writes them as the answers of
GET /api/v1/runs, GET /api/v1/runs/{runId} and the facts' rows, with the graphs' sha256 and the commit, to
services/web/tests/fixtures/recorded/loop-engine-runs.json. Times, ids and receipts are the engine's own.

--check records again into a temporary file and compares everything but times, receipts and message ids (which a new
run makes anew) with the checked-in recording: exit 0 when the engine still emits the same runs, steps, verdicts and
events, 1 when not, 2 when it could not run. Python standard library only.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOOP_ENGINE = ROOT / "services" / "loop-engine"
GRAPHS = LOOP_ENGINE / "graphs"
OUT = ROOT / "services" / "web" / "tests" / "fixtures" / "recorded" / "loop-engine-runs.json"
SCHEMA = "hub-recorded-loop-runs/1"
# (graph file, run id, CLI inputs): a dry run of each, in this order.
DRY_RUNS = (
    ("pr-review-loop.json", "rec-pr-review", ()),
    ("deep-research-verify-loop.json", "rec-deep-research", ()),
    ("task-dag-execute.json", "rec-task-dag", ()),
    ("supervised-lane-loop.json", "rec-supervised-lane", ()),
    ("hook-loop.json", "rec-hook", ()),
    ("plan-decompose-loop.json", "rec-plan-decompose", ()),
)
PAUSED = 3  # loop-engine run's exit code for a run that stopped on an ask
ENDED = ("DELIVERED", "ABORTED", "FAILED")
WAIT = 120

# The live pair, run by loop-engine's interpreter: its Dispatcher, its OpsExecutor checks, stub workers.
LIVE_PAIR = r'''
import contextlib, json, sys, time
from pathlib import Path
from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import Dispatcher
from loop_engine.providers import StaticArtifact, StubExecutor
from loop_engine.runner import Executors
from loop_engine.runtime_facts import SqliteRuntimeFactsStore

db, folder = sys.argv[1], Path(sys.argv[2])
conn = {"omniroute": {"adapter": "openai-compatible"}}
def graph(name, nodes, edges):
    return {"format": "loop-engine-graph/v1", "graph": f"{name}/v1", "entry": "w", "connections": conn,
            "nodes": nodes, "edges": edges}
worker = {"id": "w", "kind": "worker", "runner": {"connection": "omniroute", "model": "builder"}}
lead = graph("coordination-lead", [
    {**worker, "agent": "planner"}, {"id": "tell", "kind": "script", "check": "send_message"},
    {"id": "told", "kind": "deliver", "action": "told"}, {"id": "mute", "kind": "abort", "reason": "not_sent"}],
    [{"from": "w", "to": "tell"}, {"from": "tell", "on": "PASS", "to": "told"},
     {"from": "tell", "on": "OTHERWISE", "to": "mute"}])
helper = graph("coordination-helper", [
    {**worker, "agent": "reviewer"}, {"id": "inbox", "kind": "script", "check": "read_messages"},
    {"id": "heard", "kind": "deliver", "action": "heard"}, {"id": "deaf", "kind": "abort", "reason": "nothing_heard"}],
    [{"from": "w", "to": "inbox"}, {"from": "inbox", "on": "PASS", "to": "heard"},
     {"from": "inbox", "on": "OTHERWISE", "to": "deaf"}])
for name, data in (("coordination-lead.json", lead), ("coordination-helper.json", helper)):
    (folder / name).write_text(json.dumps(data), encoding="utf-8")
helper_waiting = []
class Stub:
    def execute(self, request):
        if request.kind == "worker" and request.run_id == "rec-lead":
            while not helper_waiting:
                time.sleep(0.05)
            time.sleep(0.5)
        result = StubExecutor().execute(request)
        if request.kind == "worker" and request.run_id == "rec-helper":
            helper_waiting.append(True)
        return result
def live(data, run_id):
    ex = Stub()
    return Executors(ex, ex, ex), StaticArtifact(())
d = Dispatcher(lambda: CheckpointStore(db), folder, 4, live=live, quiet=True,
               runtime_facts=lambda: SqliteRuntimeFactsStore(db))
d.start({"graph": "coordination-lead.json", "run_id": "rec-lead", "dry_run": False,
         "inputs": {"peer_run_id": "rec-helper", "message_channel": "review", "message_type": "handoff",
                    "message": "The plan is ready: review its task graph before it goes on the board."}})
d.start({"graph": "coordination-helper.json", "run_id": "rec-helper", "dry_run": False,
         "inputs": {"message_channel": "review", "wait_seconds": "60"}}, parent_run_id="rec-lead")
d.join(110)
with contextlib.closing(CheckpointStore(db)) as store:
    print(json.dumps({r: store.get_run(r).status for r in ("rec-lead", "rec-helper")}))
'''


class RecordError(Exception):
    """The recording could not be made; its text names no path outside the repository."""


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def iso(value: str | None) -> str | None:
    """loop-engine's SQLite time (isoformat, +00:00) as the web app's reader writes a time (…Z, microseconds)."""
    if value is None:
        return None
    return value.replace("+00:00", "Z") if value.endswith("+00:00") else value


def run_rows(con: sqlite3.Connection) -> list[dict]:
    """GET /api/v1/runs' runs: runs-pg.ts's RUN_SELECT over the SQLite tables, newest change first."""
    con.row_factory = sqlite3.Row
    rows = con.execute(
        "SELECT r.run_id, r.graph_id, r.status, r.final_node, r.receipt_sha256, r.created_at, r.updated_at,"
        " r.parent_run_id, COALESCE((SELECT SUM(tokens_in) FROM steps s WHERE s.run_id = r.run_id), 0) AS tokens_in,"
        " COALESCE((SELECT SUM(tokens_out) FROM steps s WHERE s.run_id = r.run_id), 0) AS tokens_out"
        " FROM runs r ORDER BY r.updated_at DESC, r.run_id").fetchall()
    out = []
    for r in rows:
        run = {"run_id": r["run_id"], "graph_id": r["graph_id"], "status": r["status"], "final_node": r["final_node"],
               "total_tokens_in": int(r["tokens_in"]), "total_tokens_out": int(r["tokens_out"]),
               "created_at": iso(r["created_at"]), "updated_at": iso(r["updated_at"]),
               "finished_at": iso(r["updated_at"]) if r["status"] in ENDED else None,
               "receipt_sha256": r["receipt_sha256"]}
        if r["parent_run_id"]:
            run["parent_run_id"] = r["parent_run_id"]
        out.append(run)
    return out


def detail_rows(con: sqlite3.Connection, run_id: str) -> dict:
    """GET /api/v1/runs/{runId}'s steps and events: STEPS_SQL and EVENTS_SQL (the body of agent_message only)."""
    con.row_factory = sqlite3.Row
    steps = [{"step_index": s["step_index"], "node_id": s["node_id"], "round_num": s["round_num"], "status": s["status"],
              "verdict": s["verdict"], "tokens_in": s["tokens_in"], "tokens_out": s["tokens_out"],
              "receipt_sha256": s["receipt_sha256"], "created_at": iso(s["created_at"])}
             for s in con.execute("SELECT * FROM steps WHERE run_id = ? ORDER BY step_index, seq", (run_id,))]
    events = []
    for e in con.execute("SELECT * FROM events WHERE run_id = ? ORDER BY event_id", (run_id,)):
        row = {"kind": e["kind"], "node_id": e["node_id"], "step_index": e["step_index"], "created_at": iso(e["created_at"])}
        if e["kind"] == "agent_message":
            row["body"] = json.loads(e["body"])
        events.append(row)
    return {"steps": steps, "events": events}


def runtime_fact_rows(con: sqlite3.Connection) -> list[dict]:
    """loop.runtime_facts as src/lib/facts.ts's runtimeFact answers each row: its evidence is its own reference, its
    notes name the actor that asserted it, and a row a later one supersedes says when."""
    con.row_factory = sqlite3.Row
    if con.execute("SELECT 1 FROM sqlite_master WHERE name = 'runtime_facts'").fetchone() is None:
        return []
    rows = con.execute("SELECT * FROM runtime_facts ORDER BY recorded_at, fact_id").fetchall()
    later = {r["supersedes_fact_id"]: r for r in rows if r["supersedes_fact_id"]}
    out = []
    for r in rows:
        fid, by = r["fact_id"], later.get(r["fact_id"])
        out.append({"fact_id": fid, "subject_id": r["subject"], "predicate": r["predicate"], "object_value": r["object"],
                    "trust_grade": r["trust_grade"], "evidence_id": f"evidence:{fid}", "valid_from": iso(r["valid_from"]),
                    "valid_to": iso(r["valid_to"]), "recorded_at": iso(r["recorded_at"]),
                    "superseded_at": iso(by["recorded_at"]) if by else None, "superseded_by": by["fact_id"] if by else None,
                    "evidence": {"evidence_id": f"evidence:{fid}", "source_kind": r["evidence_kind"],
                                 "source_ref": r["evidence_ref"], "content_sha256": r["evidence_sha256"],
                                 "observed_at": iso(r["recorded_at"]), "notes": f"runtime fact asserted by {r['actor']}"},
                    "source": "runtime"})
    return out


def git_sha() -> str:
    proc = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True)
    return proc.stdout.strip() if proc.returncode == 0 else "unknown"


def record(python: str) -> dict:
    env = {"PATH": os.environ.get("PATH", ""), "PYTHONPATH": str(LOOP_ENGINE / "src"), "LC_ALL": "C.UTF-8"}
    with tempfile.TemporaryDirectory(prefix="rec-loop-", dir="/tmp") as tmp:
        db = str(Path(tmp) / "runs.sqlite")
        commands = []
        for graph, run_id, inputs in DRY_RUNS:
            argv = [python, "-B", "-m", "loop_engine", "run", str(GRAPHS / graph), "--dry-run", "--db", db,
                    "--run-id", run_id, "--json", *[a for kv in inputs for a in ("--input", kv)]]
            proc = subprocess.run(argv, cwd=LOOP_ENGINE, env=env, capture_output=True, text=True, timeout=WAIT)
            if proc.returncode not in (0, PAUSED):
                raise RecordError(f"loop-engine run {graph} exited {proc.returncode}")
            commands.append(f"loop-engine run graphs/{graph} --dry-run --run-id {run_id}")
        folder = Path(tmp) / "graphs"
        folder.mkdir()
        proc = subprocess.run([python, "-B", "-c", LIVE_PAIR, db, str(folder)], cwd=LOOP_ENGINE, env=env,
                              capture_output=True, text=True, timeout=WAIT)
        if proc.returncode != 0 or json.loads(proc.stdout or "{}") != {"rec-lead": "DELIVERED", "rec-helper": "DELIVERED"}:
            raise RecordError(f"the live pair did not deliver ({proc.returncode}): {proc.stderr.strip()[-300:]}")
        commands.append("Dispatcher: rec-lead (send_message) and its child rec-helper (read_messages), live mode, "
                        "stub executors")
        con = sqlite3.connect(db)
        try:
            runs = run_rows(con)
            details = {r["run_id"]: detail_rows(con, r["run_id"]) for r in runs}
            facts = runtime_fact_rows(con)
        finally:
            con.close()
    return {
        "schema": SCHEMA,
        "about": "Recorded by scripts/record_loop_events.py from real loop-engine runs (spec 0062); not hand-written.",
        "loop_engine_commit": git_sha(),
        "graphs_sha256": {g: sha256_file(GRAPHS / g) for g, _, _ in DRY_RUNS},
        "commands": commands,
        "runs": runs,
        "details": details,
        "runtime_facts": facts,
    }


VOLATILE = ("created_at", "updated_at", "finished_at", "receipt_sha256", "message_id", "valid_from", "recorded_at",
            "observed_at", "content_sha256", "object_value")


def comparable(rec: dict) -> object:
    """A recording without what a new run makes anew: times, receipts, message ids and the commit."""
    def strip(x: object) -> object:
        if isinstance(x, dict):
            return {k: strip(v) for k, v in x.items() if k not in VOLATILE}
        if isinstance(x, list):
            return [strip(v) for v in x]
        return x
    runs = sorted(strip(rec["runs"]), key=lambda r: r["run_id"])  # type: ignore[arg-type]
    facts = sorted(strip(rec.get("runtime_facts", [])), key=lambda f: f["fact_id"])  # type: ignore[arg-type]
    return {"graphs_sha256": rec["graphs_sha256"], "runs": runs, "details": strip(rec["details"]), "runtime_facts": facts}


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n", 1)[0])
    p.add_argument("--loop-engine-python", default=os.environ.get("REALDATA_LOOP_ENGINE_PYTHON") or sys.executable,
                   help="an interpreter with loop-engine's dependencies")
    p.add_argument("--out", default=str(OUT), help="where the recording goes (default: the web app's fixture)")
    p.add_argument("--check", action="store_true", help="record again and compare with --out; write nothing")
    args = p.parse_args(argv)
    try:
        rec = record(args.loop_engine_python)
    except (RecordError, subprocess.SubprocessError, OSError, ValueError) as exc:
        print(f"record_loop_events: could not record: {exc}", file=sys.stderr)
        return 2
    out = Path(args.out)
    if args.check:
        same = comparable(json.loads(out.read_text(encoding="utf-8"))) == comparable(rec)
        print(f"record_loop_events: {'the same' if same else 'DIFFERENT from'} {out.name}")
        return 0 if same else 1
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rec, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    print(f"record_loop_events: {len(rec['runs'])} runs, "
          f"{sum(len(d['steps']) for d in rec['details'].values())} steps, "
          f"{sum(len(d['events']) for d in rec['details'].values())} events, {len(rec['runtime_facts'])} runtime facts "
          f"-> {out.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
