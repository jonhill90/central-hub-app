"""Tests for post-run trajectory -> procedural lesson & candidate skill distillation (skill_distill.py)
and read-only HTTP GET /runs/<id>/lessons (api.py).
"""

from __future__ import annotations

import hashlib
import http.client
import json
import threading
from pathlib import Path

import pytest
from conftest import starter
from fakes import artifact, fakes

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore, StepRecord
from loop_engine.dispatch import Dispatcher
from loop_engine.runner import graph_sha256, run_graph
from loop_engine.skill_distill import distill_run, redact_tainted_lessons, verify_candidate_skill
from loop_engine.workbench import SqliteWorkbenchStore

PR = starter("pr-review-loop")
CATALOG_PATH = Path(__file__).resolve().parents[1] / "src" / "loop_engine" / "skills_catalog.json"
TOKEN = "t0k-" + "d" * 28 + "-skill-distill"


def _catalog_sha256() -> str:
    return hashlib.sha256(CATALOG_PATH.read_bytes()).hexdigest()


def _step(
    seq: int,
    step_index: int,
    node_id: str,
    *,
    run_id: str = "run-1",
    round_num: int = 1,
    status: str = "ok",
    verdict: str | None = None,
    output: dict | None = None,
    next_node: str | None = None,
) -> StepRecord:
    return StepRecord(
        seq=seq,
        run_id=run_id,
        step_index=step_index,
        node_id=node_id,
        round_num=round_num,
        status=status,
        verdict=verdict,
        output=output or {},
        reviewed_diff_sha256=None,
        receipt_sha256="a" * 64,
        tokens_in=10,
        tokens_out=5,
        next_node=next_node,
    )


class _Client:
    def __init__(self, port: int, token: str | None = None) -> None:
        self.port, self.token = port, token

    def call(self, method: str, path: str, body=None, headers=None):
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        hdrs = dict(headers or {})
        if self.token is not None:
            hdrs.setdefault("Authorization", f"Bearer {self.token}")
        data = None if body is None else json.dumps(body).encode("utf-8")
        if data is not None:
            hdrs.setdefault("Content-Type", "application/json")
        con.request(method, path, body=data, headers=hdrs)
        res = con.getresponse()
        raw = res.read().decode("utf-8")
        con.close()
        return res.status, json.loads(raw), raw


@pytest.fixture
def served():
    servers = []

    def start(factory, *, token=None, dispatcher=None, workbench_factory=None):
        server = api.make_server(
            factory,
            "127.0.0.1",
            0,
            token=token,
            quiet=True,
            dispatcher=dispatcher,
            workbench_factory=workbench_factory,
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return _Client(server.server_address[1], token)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


# --- trajectory distillation unit tests -------------------------------------------------------------------------------


def test_delivered_clean_trajectory_distills_verified_pattern_and_passes_gate():
    before_sha = _catalog_sha256()
    with CheckpointStore(":memory:") as store:
        _, _, _, ex = fakes()
        receipt = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="delivered-clean-1")
        assert receipt["status"] == "DELIVERED"
        run = store.get_run("delivered-clean-1")
        steps = store.steps("delivered-clean-1")
        events = store.events("delivered-clean-1")

    distilled = distill_run(run, steps, events, PR)
    assert distilled["terminal"] is True
    assert distilled["note"] is None
    assert len(distilled["lessons"]) == 1

    lesson = distilled["lessons"][0]
    assert lesson["lesson_id"].startswith("lsn-") and len(lesson["lesson_id"]) == 20
    assert lesson["kind"] == "verified_pattern"
    assert lesson["provenance"] == {
        "run_id": "delivered-clean-1",
        "graph_id": PR["graph"],
        "graph_sha256": graph_sha256(PR),
        "status": "DELIVERED",
        "first_deviation": None,
        "recovery_frontier_node": None,
    }

    cand = distilled["candidate_skill"]
    assert cand["license"] == "Apache-2.0"
    assert cand["version"] == "0.1.0"
    assert cand["category"] == "distilled"
    for section in ("## Trigger", "## Avoid", "## Procedure", "## Provenance"):
        assert section in cand["markdown"]
    assert "license: Apache-2.0" in cand["markdown"]
    assert "version: 0.1.0" in cand["markdown"]
    assert "category: distilled" in cand["markdown"]

    ver = verify_candidate_skill(cand["markdown"], lessons=distilled["lessons"])
    assert ver["ok"] is True
    assert ver["reasons"] == []
    assert ver["duplicate_of"] is None
    assert ver["parsed"] is not None
    assert ver["parsed"]["id"] == cand["id"]
    assert ver["parsed"]["license"] == "Apache-2.0"
    assert ver["parsed"]["category"] == "distilled"
    assert ver["sha256"] == cand["sha256"]
    assert _catalog_sha256() == before_sha


def test_delivered_with_rework_emits_failure_avoidance_and_verified_pattern():
    with CheckpointStore(":memory:") as store:
        _, _, _, ex = fakes(judges={"code_review": ["FAIL", "PASS"]})
        receipt = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="delivered-rework-1")
        assert receipt["status"] == "DELIVERED"
        run = store.get_run("delivered-rework-1")
        steps = store.steps("delivered-rework-1")
        events = store.events("delivered-rework-1")

    distilled = distill_run(run, steps, events, PR)
    kinds = [lesson["kind"] for lesson in distilled["lessons"]]
    assert "failure_avoidance" in kinds
    assert "verified_pattern" in kinds

    fa = next(lesson for lesson in distilled["lessons"] if lesson["kind"] == "failure_avoidance")
    assert fa["provenance"]["first_deviation"]["node_id"] == "code_review"
    assert fa["provenance"]["first_deviation"]["verdict"] == "FAIL"
    assert fa["provenance"]["recovery_frontier_node"] == "build"
    assert "Rework at build" in fa["guidance"]

    ver = verify_candidate_skill(distilled["candidate_skill"]["markdown"], lessons=distilled["lessons"])
    assert ver["ok"] is True
    assert ver["reasons"] == []


def test_failed_trajectory_localizes_deviation_and_recovery_frontier():
    run = {
        "run_id": "failed-crash-1",
        "graph_id": PR["graph"],
        "graph_sha256": graph_sha256(PR),
        "status": "FAILED",
        "final_node": None,
    }
    steps = [
        _step(1, 0, "build", run_id="failed-crash-1", status="ok", next_node="review"),
        _step(
            2,
            1,
            "code_review",
            run_id="failed-crash-1",
            status="timeout",
            verdict=None,
            output={"error": "judge timed out waiting on diff"},
        ),
    ]
    events = [{"kind": "created", "body": {}}, {"kind": "finished", "body": {"status": "FAILED"}}]

    distilled = distill_run(run, steps, events, PR)
    assert distilled["terminal"] is True
    assert len(distilled["lessons"]) == 1
    lesson = distilled["lessons"][0]
    assert lesson["kind"] == "failure_avoidance"
    assert lesson["provenance"]["run_id"] == "failed-crash-1"
    assert lesson["provenance"]["status"] == "FAILED"
    assert lesson["provenance"]["first_deviation"]["node_id"] == "code_review"
    assert lesson["provenance"]["first_deviation"]["status"] == "timeout"
    assert lesson["provenance"]["recovery_frontier_node"] == "full_panel"
    assert "Retry from full_panel" in lesson["guidance"]
    assert "judge timed out waiting on diff" in lesson["guidance"]

    ver = verify_candidate_skill(distilled["candidate_skill"]["markdown"], lessons=distilled["lessons"])
    assert ver["ok"] is True


def test_aborted_trajectory_distills_failure_avoidance_for_escalate_and_clean_abort():
    with CheckpointStore(":memory:") as store:
        _, _, _, ex = fakes(judges={"security": "ESCALATE"})
        paused = run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="aborted-ask-1")
        assert paused["status"] == "PAUSED_ASK"
        store.answer_ask("aborted-ask-1", "NO")
        _, _, _, ex2 = fakes(judges={"security": "ESCALATE"})
        done = run_graph(PR, store, ex2, artifact(("hosts/a",)), run_id="aborted-ask-1", resume=True)
        assert done["status"] == "ABORTED"
        run = store.get_run("aborted-ask-1")
        steps = store.steps("aborted-ask-1")
        events = store.events("aborted-ask-1")

    distilled = distill_run(run, steps, events, PR)
    assert distilled["terminal"] is True
    assert len(distilled["lessons"]) == 1
    lesson = distilled["lessons"][0]
    assert lesson["kind"] == "failure_avoidance"
    assert lesson["provenance"]["status"] == "ABORTED"
    assert lesson["provenance"]["first_deviation"]["node_id"] in ("security", "full_panel")
    assert lesson["provenance"]["first_deviation"]["verdict"] == "ESCALATE"
    assert lesson["provenance"]["recovery_frontier_node"] == "full_panel"
    assert verify_candidate_skill(distilled["candidate_skill"]["markdown"], lessons=distilled["lessons"])["ok"] is True

    # Also test a terminal ABORTED run with no deviating status/verdict (e.g. direct NO decision).
    clean_abort_run = {
        "run_id": "aborted-no-dev-1",
        "graph_id": PR["graph"],
        "graph_sha256": graph_sha256(PR),
        "status": "ABORTED",
        "final_node": "rejected",
    }
    clean_abort_steps = [
        _step(1, 0, "build", run_id="aborted-no-dev-1", status="ok", next_node="escalate"),
        _step(2, 1, "escalate", run_id="aborted-no-dev-1", status="ok", verdict="NO", next_node="rejected"),
    ]
    clean_distilled = distill_run(clean_abort_run, clean_abort_steps, [], PR)
    assert clean_distilled["terminal"] is True
    assert len(clean_distilled["lessons"]) == 1
    assert clean_distilled["lessons"][0]["kind"] == "failure_avoidance"
    assert clean_distilled["lessons"][0]["provenance"]["recovery_frontier_node"] == "escalate"
    assert (
        verify_candidate_skill(clean_distilled["candidate_skill"]["markdown"], lessons=clean_distilled["lessons"])["ok"]
        is True
    )


@pytest.mark.parametrize("status", ["RUNNING", "PAUSED_ASK", "UNKNOWN", "WAITING_CHILDREN"])
def test_non_terminal_trajectories_return_empty_lessons_and_note(status):
    run = {
        "run_id": f"active-{status.lower()}",
        "graph_id": PR["graph"],
        "graph_sha256": graph_sha256(PR),
        "status": status,
        "final_node": None,
    }
    steps = [_step(1, 0, "build", run_id=run["run_id"], status="ok")]
    distilled = distill_run(run, steps, [], PR)
    assert distilled["terminal"] is False
    assert distilled["lessons"] == []
    assert distilled["candidate_skill"] is None
    assert distilled["note"] == "run not terminal yet"


def test_deterministic_lesson_id_and_candidate_skill_hash_stability():
    run = {
        "run_id": "det-run-42",
        "graph_id": PR["graph"],
        "graph_sha256": graph_sha256(PR),
        "status": "FAILED",
        "final_node": None,
    }
    s1 = _step(1, 0, "build", run_id="det-run-42", status="ok", next_node="review")
    s2 = _step(2, 1, "code_review", run_id="det-run-42", status="ok", verdict="FAIL", output={"note": "missing test"})
    events = [{"kind": "steer", "body": {"message": "run pytest before delivery"}}]

    first = distill_run(run, [s1, s2], events, PR)
    second = distill_run(run, [s2, s1], events, PR)  # out-of-order input still sorts deterministically by seq

    assert first["lessons"] == second["lessons"]
    assert first["candidate_skill"]["id"] == second["candidate_skill"]["id"]
    assert first["candidate_skill"]["markdown"] == second["candidate_skill"]["markdown"]
    assert first["candidate_skill"]["sha256"] == second["candidate_skill"]["sha256"]


# --- fail-closed verifier gate tests ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "secret",
    [
        "sk-1234567890abcdefghijklmnop",
        "ghp_1234567890abcdefghijklmnop1234",
        "AKIAIOSFODNN7EXAMPLE",
        "password=super_secret_lab_value",
    ],
)
def test_secret_tainted_step_or_event_note_fails_closed_without_echoing_secret(secret):
    run = {
        "run_id": "secret-step-1",
        "graph_id": PR["graph"],
        "graph_sha256": graph_sha256(PR),
        "status": "FAILED",
        "final_node": None,
    }
    # Secret in step output note
    step_tainted = distill_run(
        run,
        [
            _step(1, 0, "build", run_id="secret-step-1", status="ok"),
            _step(2, 1, "code_review", run_id="secret-step-1", status="crash", output={"note": f"leaked {secret}"}),
        ],
        [],
        PR,
    )
    ver_step = verify_candidate_skill(
        step_tainted["candidate_skill"]["markdown"],
        lessons=step_tainted["lessons"],
    )
    assert ver_step["ok"] is False
    assert "secret_egress_blocked" in ver_step["reasons"]
    assert ver_step["parsed"] is None
    assert secret not in json.dumps(ver_step)

    # Secret in event body note
    event_tainted = distill_run(
        run,
        [
            _step(1, 0, "build", run_id="secret-step-1", status="ok"),
            _step(2, 1, "code_review", run_id="secret-step-1", status="ok", verdict="FAIL"),
        ],
        [{"kind": "steer", "body": {"message": f"retry with {secret}"}}],
        PR,
    )
    ver_event = verify_candidate_skill(
        event_tainted["candidate_skill"]["markdown"],
        lessons=event_tainted["lessons"],
    )
    assert ver_event["ok"] is False
    assert "secret_egress_blocked" in ver_event["reasons"]
    assert ver_event["parsed"] is None
    assert secret not in json.dumps(ver_event)


@pytest.mark.parametrize("bad_license", ["BUSL-1.1", "SSPL-1.0", "ELv2", "Proprietary", "Commons-Clause", ""])
def test_non_foss_or_missing_license_fails_closed(bad_license):
    lessons = [
        {
            "lesson_id": "lsn-0123456789abcdef",
            "kind": "verified_pattern",
            "trigger": "Running graph pr-review-loop/v1",
            "guidance": "Keep passing checks before delivery.",
            "provenance": {"run_id": "run-lic-1"},
        }
    ]
    lic_line = f"license: {bad_license}\n" if bad_license else ""
    md = (
        "---\n"
        "name: distilled-license-check\n"
        "description: Candidate skill license gate test.\n"
        f"{lic_line}"
        "version: 0.1.0\n"
        "category: distilled\n"
        "---\n\n"
        "## Trigger\n- Test\n"
    )
    ver = verify_candidate_skill(md, lessons=lessons)
    assert ver["ok"] is False
    assert "license_not_foss" in ver["reasons"]


def test_missing_lessons_or_provenance_or_bad_manifest_fails_closed():
    valid_md = (
        "---\n"
        "name: distilled-prov-check\n"
        "description: Candidate skill provenance gate test.\n"
        "license: Apache-2.0\n"
        "version: 0.1.0\n"
        "category: distilled\n"
        "---\n\n"
        "## Trigger\n- Test\n"
    )
    ver_empty = verify_candidate_skill(valid_md, lessons=[])
    assert ver_empty["ok"] is False
    assert "missing_lessons_evidence" in ver_empty["reasons"]

    ver_no_run_id = verify_candidate_skill(
        valid_md,
        lessons=[
            {
                "lesson_id": "lsn-0123456789abcdef",
                "kind": "verified_pattern",
                "trigger": "t",
                "guidance": "g",
                "provenance": {},
            }
        ],
    )
    assert ver_no_run_id["ok"] is False
    assert "missing_run_provenance" in ver_no_run_id["reasons"]

    ver_bad_md = verify_candidate_skill("not front matter at all", lessons=[])
    assert ver_bad_md["ok"] is False
    assert "manifest_invalid" in ver_bad_md["reasons"]


def test_duplicate_skill_collision_refused_and_skills_catalog_untouched():
    before_sha = _catalog_sha256()
    lessons = [
        {
            "lesson_id": "lsn-0123456789abcdef",
            "kind": "verified_pattern",
            "trigger": "Running tests",
            "guidance": "Write a failing test first.",
            "provenance": {"run_id": "run-dup-1"},
        }
    ]
    # Collides with bundled `skill:tdd` in skills_catalog.json
    colliding_md = (
        "---\n"
        "name: tdd\n"
        "description: Attempt to overwrite bundled tdd skill.\n"
        "license: Apache-2.0\n"
        "version: 0.1.0\n"
        "category: distilled\n"
        "---\n\n"
        "## Trigger\n- Collision test\n"
    )
    ver = verify_candidate_skill(colliding_md, lessons=lessons)
    assert ver["ok"] is False
    assert ver["duplicate_of"] == "skill:tdd"
    assert "duplicate_skill_collision" in ver["reasons"]

    # Also test collision against a custom catalog_skills list
    custom_ver = verify_candidate_skill(
        colliding_md.replace("name: tdd", "name: distilled-custom-dup"),
        lessons=lessons,
        catalog_skills=[{"id": "skill:distilled-custom-dup", "slug": "distilled-custom-dup", "name": "distilled-custom-dup"}],
    )
    assert custom_ver["ok"] is False
    assert custom_ver["duplicate_of"] == "skill:distilled-custom-dup"
    assert "duplicate_skill_collision" in custom_ver["reasons"]

    # Hard invariant: skills_catalog.json is byte-identical before and after.
    assert _catalog_sha256() == before_sha


# --- real loopback HTTP GET /runs/<id>/lessons tests ------------------------------------------------------------------


def test_http_get_runs_lessons_200_404_405_and_auth(served, tmp_path):
    before_sha = _catalog_sha256()
    db_path = str(tmp_path / "runs.sqlite")
    graphs_dir = tmp_path / "graphs"
    graphs_dir.mkdir()
    (graphs_dir / "pr-review-loop.json").write_text(json.dumps(PR), encoding="utf-8")

    secret = "sk-9876543210zyxwvutsrqponmlk"
    with CheckpointStore(db_path) as store:
        # 1. DELIVERED run (with rework)
        _, _, _, ex = fakes(judges={"code_review": ["FAIL", "PASS"]})
        run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="http-done-1")

        # 2. ABORTED run
        _, _, _, ex_esc = fakes(judges={"security": "ESCALATE"})
        run_graph(PR, store, ex_esc, artifact(("hosts/a",)), run_id="http-abort-1")
        store.answer_ask("http-abort-1", "NO")
        _, _, _, ex_esc2 = fakes(judges={"security": "ESCALATE"})
        run_graph(PR, store, ex_esc2, artifact(("hosts/a",)), run_id="http-abort-1", resume=True)

        # 3. RUNNING (non-terminal) run
        store.create_run("http-live-1", PR["graph"], graph_sha256(PR), {"brief": "active"})

        # 4. FAILED run with secret-tainted step note
        store.create_run("http-secret-1", PR["graph"], graph_sha256(PR), {"brief": "secret-test"})
        store.record_step(
            "http-secret-1",
            0,
            "build",
            1,
            "ok",
            None,
            {"summary": "built"},
            "1" * 64,
            10,
            5,
            next_node="full_panel",
        )
        store.record_step(
            "http-secret-1",
            1,
            "code_review",
            1,
            "crash",
            None,
            {"error": f"exposed {secret}"},
            "2" * 64,
            10,
            5,
            next_node=None,
        )
        store.set_run_status("http-secret-1", "FAILED")

    dispatcher = Dispatcher(lambda: CheckpointStore(db_path), graphs_dir)
    c = served(lambda: CheckpointStore(db_path), token=TOKEN, dispatcher=dispatcher)

    # Auth required (401 without token)
    anon = _Client(c.port)
    status_unauth, body_unauth, _ = anon.call("GET", "/runs/http-done-1/lessons")
    assert status_unauth == 401 and body_unauth == {"error": "unauthorized"}

    # 200 on DELIVERED run
    status, body, _ = c.call("GET", "/runs/http-done-1/lessons")
    assert status == 200
    assert body["run_id"] == "http-done-1"
    assert body["status"] == "DELIVERED"
    assert len(body["lessons"]) >= 1
    assert body["verification"]["ok"] is True
    assert body["candidate_skill"]["license"] == "Apache-2.0"

    # 200 on ABORTED run
    status_ab, body_ab, _ = c.call("GET", "/runs/http-abort-1/lessons")
    assert status_ab == 200
    assert body_ab["status"] == "ABORTED"
    assert body_ab["lessons"][0]["kind"] == "failure_avoidance"
    assert body_ab["verification"]["ok"] is True

    # 200 on active/non-terminal RUNNING run (never crashes)
    status_live, body_live, _ = c.call("GET", "/runs/http-live-1/lessons")
    assert status_live == 200
    assert body_live["run_id"] == "http-live-1"
    assert body_live["lessons"] == []
    assert body_live["note"] == "run not terminal yet"
    assert body_live["verification"]["ok"] is False

    # 200 on secret-tainted FAILED run: fail-closed verification AND secret never echoed in HTTP response!
    status_sec, body_sec, raw_sec = c.call("GET", "/runs/http-secret-1/lessons")
    assert status_sec == 200
    assert body_sec["verification"]["ok"] is False
    assert "secret_egress_blocked" in body_sec["verification"]["reasons"]
    assert body_sec["candidate_skill"]["redacted"] is True
    assert body_sec["candidate_skill"]["markdown"] is None
    assert secret not in raw_sec

    # 404 on missing run
    status_404, body_404, _ = c.call("GET", "/runs/no-such-run-99/lessons")
    assert status_404 == 404 and body_404 == {"error": "no such run"}

    # 405 on non-GET methods
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        status_405, body_405, _ = c.call(method, "/runs/http-done-1/lessons", body={})
        assert status_405 == 405 and body_405 == {"error": "method not allowed"}

    # 400 on unexpected query string
    status_400, _, _ = c.call("GET", "/runs/http-done-1/lessons?foo=bar")
    assert status_400 == 400

    # Access-log route sanitization keeps 'lessons' literal and masks the run_id
    assert api._logged_route("/runs/http-done-1/lessons") == "/runs/*/lessons"

    # Hard invariant: skills_catalog.json untouched after full HTTP suite
    assert _catalog_sha256() == before_sha


def test_retried_worker_crash_on_delivered_and_long_graph_id_pass_gate():
    long_graph_id = "very-long-production-deployment-verification-loop-pipeline/v12"
    run = {
        "run_id": "run-" + "f" * 40,
        "graph_id": long_graph_id,
        "graph_sha256": "c" * 64,
        "status": "DELIVERED",
        "final_node": "deliver",
    }
    steps = [
        _step(1, 0, "build", run_id=run["run_id"], status="crash", output={"detail": "transient exit 1"}),
        _step(2, 0, "build", run_id=run["run_id"], round_num=2, status="ok", next_node="deliver"),
    ]
    distilled = distill_run(run, steps, [], graph=None)
    kinds = [lesson["kind"] for lesson in distilled["lessons"]]
    assert kinds == ["failure_avoidance", "verified_pattern"]
    assert "Retry from build" in distilled["lessons"][0]["guidance"]
    assert len(distilled["candidate_skill"]["name"]) < 40

    ver = verify_candidate_skill(distilled["candidate_skill"]["markdown"], lessons=distilled["lessons"])
    assert ver["ok"] is True
    assert ver["reasons"] == []


def test_redact_tainted_lessons_recursively_redacts_provenance_and_nested_fields():
    secret_a = "sk-111122223333444455556666"
    secret_b = "ghp_1234567890abcdefghijklmnop9999"
    secret_c = "AKIAIOSFODNN7EXAMPLE"
    lessons = [
        {
            "lesson_id": "lsn-0123456789abcdef",
            "kind": "failure_avoidance",
            "trigger": "clean trigger",
            "guidance": "clean guidance",
            "provenance": {
                "run_id": f"run-{secret_a}",
                "graph_id": f"graph-{secret_b}/v1",
                "graph_sha256": "a" * 64,
                "status": "FAILED",
                "first_deviation": {
                    "node_id": f"node-{secret_c}",
                    "step_index": 1,
                    "status": "crash",
                    "verdict": None,
                },
                "recovery_frontier_node": f"frontier-{secret_a}",
                "tags": [f"tag-{secret_b}", "safe-tag"],
            },
        }
    ]
    redacted = redact_tainted_lessons(lessons)
    dumped = json.dumps(redacted)
    for sec in (secret_a, secret_b, secret_c):
        assert sec not in dumped
    prov = redacted[0]["provenance"]
    assert prov["run_id"] == "[redacted: secret_egress_blocked]"
    assert prov["graph_id"] == "[redacted: secret_egress_blocked]"
    assert prov["first_deviation"]["node_id"] == "[redacted: secret_egress_blocked]"
    assert prov["recovery_frontier_node"] == "[redacted: secret_egress_blocked]"
    assert prov["tags"] == ["[redacted: secret_egress_blocked]", "safe-tag"]
    assert prov["status"] == "FAILED"
    assert redacted[0]["trigger"] == "clean trigger"


def test_http_lessons_redacts_tainted_provenance_and_catches_imported_skill_collision(served, tmp_path):
    before_sha = _catalog_sha256()
    db_path = str(tmp_path / "runs.sqlite")
    wb_path = str(tmp_path / "workbench.sqlite")
    secret = "ghp_99887766554433221100abcdefghij"

    with CheckpointStore(db_path) as store:
        # 1. Clean DELIVERED run whose candidate skill we will collide against an imported workbench skill
        _, _, _, ex = fakes()
        run_graph(PR, store, ex, artifact(("hosts/a",)), run_id="http-dup-wb-1")

        # 2. FAILED run where provenance (graph_id & node_id) holds a secret-like string
        store.create_run("http-prov-sec-1", f"leak-{secret}/v1", "d" * 64, {"brief": "x"})
        store.record_step(
            "http-prov-sec-1",
            0,
            f"node-{secret}",
            1,
            "crash",
            None,
            {"summary": "boom"},
            "3" * 64,
            10,
            5,
        )
        store.set_run_status("http-prov-sec-1", "FAILED")

    # Compute the deterministic candidate id for http-dup-wb-1 and install it in WorkbenchStore
    with CheckpointStore(db_path) as store:
        run = store.get_run("http-dup-wb-1")
        distilled = distill_run(run, store.steps("http-dup-wb-1"), store.events("http-dup-wb-1"))
    cand_id = distilled["candidate_skill"]["id"]
    cand_name = distilled["candidate_skill"]["name"]

    with SqliteWorkbenchStore(wb_path) as wb:
        wb.create_plugin(
            {
                "id": cand_id,
                "name": cand_name,
                "kind": "skill",
                "category": "distilled",
                "source_repo": "example/imported-skills",
                "pinned_ref": "a" * 40,
                "sha256": "b" * 64,
                "description": "Previously imported live skill.",
                "enabled": True,
            },
            actor="admin",
        )

    c = served(
        lambda: CheckpointStore(db_path),
        workbench_factory=lambda: SqliteWorkbenchStore(wb_path),
    )

    # Collision with installed workbench skill must be detected and refused
    status_dup, body_dup, _ = c.call("GET", "/runs/http-dup-wb-1/lessons")
    assert status_dup == 200
    assert body_dup["verification"]["ok"] is False
    assert body_dup["verification"]["duplicate_of"] == cand_id
    assert "duplicate_skill_collision" in body_dup["verification"]["reasons"]

    # Secret in provenance fields must be redacted recursively in HTTP response
    status_sec, body_sec, raw_sec = c.call("GET", "/runs/http-prov-sec-1/lessons")
    assert status_sec == 200
    assert body_sec["verification"]["ok"] is False
    assert "secret_egress_blocked" in body_sec["verification"]["reasons"]
    assert body_sec["candidate_skill"]["redacted"] is True
    assert secret not in raw_sec
    assert body_sec["lessons"][0]["provenance"]["graph_id"] == "[redacted: secret_egress_blocked]"
    assert body_sec["lessons"][0]["provenance"]["first_deviation"]["node_id"] == "[redacted: secret_egress_blocked]"

    assert _catalog_sha256() == before_sha


