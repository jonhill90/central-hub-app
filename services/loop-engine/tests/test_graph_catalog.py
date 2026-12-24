"""Spec 0026: the two new graphs run end to end on scripted executors, and `GET /graphs` lists the graphs in
--graphs-dir, validated and summed up, with no path, file text or diagnostic message, behind the bearer token."""

import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import threading

import pytest
from conftest import GRAPHS, SERVICE, starter
from fakes import artifact, fakes

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import MAX_GRAPH_BYTES, Dispatcher
from loop_engine.runner import run_graph

RESEARCH = "deep-research-verify-loop"
AUDIT = "high-risk-security-audit-loop"
TOKEN = "t0k-" + "y" * 28 + "-not-a-real-token"
LEAK = "sk-abcdefghijklmnopqrstuvwxyz0123"


def run(name, executors, paths=("services/web/src/app/page.tsx",)):
    return run_graph(starter(name), CheckpointStore(), executors, artifact(paths), run_id="r1")


def nodes(receipt):
    return [s["node"] for s in receipt["steps"]]


# --- deep-research-verify-loop --------------------------------------------------------------------------------------------


def test_research_delivers_only_after_citations_and_both_verifiers_pass():
    w, j, s, ex = fakes()
    receipt = run(RESEARCH, ex)
    assert (receipt["status"], receipt["final_node"], receipt["outcome"]) == (
        "DELIVERED",
        "deliver_report",
        "publish_report",
    )
    assert nodes(receipt) == ["gather", "synthesize", "citations", "source_check", "counter_check", "verify_panel"]
    assert set(j.calls) == {"source_check", "counter_check"}


def test_research_retries_a_failed_verification_twice_then_asks_a_person():
    w, j, _, ex = fakes(judges={"counter_check": "FAIL"})
    receipt = run(RESEARCH, ex)
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "unverifiable")
    assert w.calls["gather"] == 3 and j.calls["source_check"] == 3  # the first round and max_rounds 2 more


def test_research_retries_then_delivers_when_verification_passes_on_a_later_round():
    w, _, _, ex = fakes(judges={"source_check": ["FAIL", "PASS"]})
    receipt = run(RESEARCH, ex)
    assert (receipt["status"], w.calls["gather"]) == ("DELIVERED", 2)


@pytest.mark.parametrize(
    "plan",
    [{"scripts": {"citations": "BLOCKED"}}, {"judges": {"source_check": "BLOCKED"}}, {"judges": {"counter_check": "ESCALATE"}}],
    ids=["citations-blocked", "verifier-blocked", "verifier-escalates"],
)
def test_research_asks_a_person_when_the_claims_cannot_be_verified(plan):
    _, _, _, ex = fakes(**plan)
    receipt = run(RESEARCH, ex)
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "unverifiable")


def test_research_citation_failures_resynthesize_within_bounds():
    w, j, _, ex = fakes(scripts={"citations": "FAIL"})
    receipt = run(RESEARCH, ex)
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "unverifiable")
    assert (w.calls["gather"], w.calls["synthesize"], j.total()) == (1, 3, 0)


# --- high-risk-security-audit-loop ----------------------------------------------------------------------------------------


def test_a_low_risk_change_passes_the_blind_three_judge_panel_and_delivers_without_a_person():
    _, j, _, ex = fakes()
    receipt = run(AUDIT, ex)
    assert (receipt["status"], receipt["final_node"]) == ("DELIVERED", "deliver_audit")
    assert nodes(receipt) == ["scan", "risk", "security", "privacy", "least_privilege", "audit_panel"]
    assert set(j.calls) == {"security", "privacy", "least_privilege"}


@pytest.mark.parametrize("path", ["hosts/c1/values.yaml", ".github/workflows/ci.yml", "docs/standards/components.md"])
def test_a_high_risk_change_needs_a_persons_signoff_after_the_panel(path):
    _, _, _, ex = fakes()
    receipt = run(AUDIT, ex, paths=("docs/README.md", path))
    assert (receipt["status"], receipt["final_node"]) == ("PAUSED_ASK", "signoff")
    assert "high_risk_panel" in nodes(receipt) and "audit_panel" not in nodes(receipt)


@pytest.mark.parametrize("judge", ["security", "privacy", "least_privilege"])
def test_any_blocked_judge_fails_the_audit_closed(judge):
    w, _, _, ex = fakes(judges={judge: "BLOCKED"})
    receipt = run(AUDIT, ex)
    assert (receipt["status"], receipt["final_node"], receipt["outcome"]) == ("ABORTED", "audit_blocked", "audit_blocked")
    assert w.total() == 0


def test_a_blocked_scan_fails_closed_and_an_escalating_judge_asks_a_person():
    _, j, _, ex = fakes(scripts={"scan": "BLOCKED"})
    assert run(AUDIT, ex)["final_node"] == "audit_blocked" and j.total() == 0
    _, _, _, ex = fakes(judges={"privacy": "ESCALATE"})
    assert run(AUDIT, ex)["final_node"] == "signoff"


def test_audit_findings_are_remediated_within_bounds_then_abort():
    w, _, _, ex = fakes(judges={"least_privilege": "FAIL"})
    receipt = run(AUDIT, ex)
    assert (receipt["status"], receipt["final_node"]) == ("ABORTED", "findings_unresolved")
    assert w.calls["remediate"] == 2
    w, _, _, ex = fakes(judges={"security": ["FAIL", "PASS"]})
    assert (run(AUDIT, ex)["status"], w.calls["remediate"]) == ("DELIVERED", 1)


# --- GET /graphs -------------------------------------------------------------------------------------------------------------


@pytest.fixture
def folder(tmp_path):
    """Every bundled starter graph, plus what the catalog must survive: bad JSON, a graph with a secret, an oversized file,
    a non-graph name, a subfolder, a link that leads out, and a link that stays in."""
    root = tmp_path / "graphs"
    root.mkdir()
    for path in GRAPHS:
        shutil.copy(path, root / path.name)
    (root / "broken-json.json").write_text('{"format": ', encoding="utf-8")
    leaky = starter("pr-review-loop")
    leaky["description"] = f"key {LEAK}"
    (root / "leaky.json").write_text(json.dumps(leaky), encoding="utf-8")
    (root / "huge.json").write_text(" " * (MAX_GRAPH_BYTES + 1), encoding="utf-8")
    (root / "notes.txt").write_text("not a graph", encoding="utf-8")
    (root / "_hidden.json").write_text("{}", encoding="utf-8")
    (root / "sub").mkdir()
    shutil.copy(GRAPHS[0], root / "sub" / "nested.json")
    (tmp_path / "outside.json").write_text(json.dumps(starter("pr-review-loop")), encoding="utf-8")
    (root / "escape.json").symlink_to(tmp_path / "outside.json")
    (root / "alias.json").symlink_to(root / "pr-review-loop.json")
    return root


def test_the_catalog_lists_valid_graphs_and_flags_invalid_ones_without_their_text(folder):
    catalog = Dispatcher(CheckpointStore, folder, quiet=True).catalog()
    names = [g["name"] for g in catalog]
    assert names == sorted(names)
    assert set(names) == {p.name for p in GRAPHS} | {"alias.json", "broken-json.json", "huge.json", "leaky.json"}
    by_name = {g["name"]: g for g in catalog}
    for path in GRAPHS:
        data = json.loads(path.read_text(encoding="utf-8"))
        assert by_name[path.name] == {
            "name": path.name,
            "valid": True,
            "id": data["graph"],
            "description": data["description"],
            "node_count": len(data["nodes"]),
            "max_rounds": max(e.get("max_rounds", 0) for e in data["edges"]),
        }
    assert by_name["broken-json.json"] == {"name": "broken-json.json", "valid": False, "error_codes": ["V01"]}
    assert by_name["leaky.json"] == {"name": "leaky.json", "valid": False, "error_codes": ["V08"]}
    assert by_name["huge.json"] == {"name": "huge.json", "valid": False, "error_codes": ["V01"]}
    text = json.dumps(catalog)
    assert LEAK[:12] not in text and str(folder) not in text and "outside" not in text


@pytest.fixture
def served():
    servers = []

    def start(dispatcher=None, token=TOKEN):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, token, quiet=True, dispatcher=dispatcher)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return server.server_address[1]

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def call(port, method, path, token=TOKEN):
    con = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    con.request(method, path, headers={"Authorization": f"Bearer {token}"} if token else {})
    res = con.getresponse()
    body = json.loads(res.read().decode())
    con.close()
    return res.status, body


def test_get_graphs_without_a_graphs_dir_is_an_empty_unconfigured_list(served):
    port = served()
    assert call(port, "GET", "/graphs") == (200, {"graphs": [], "graphs_dir_configured": False, "live_enabled": False})


def test_get_graphs_is_behind_the_bearer_token_and_read_only(served, folder):
    port = served(Dispatcher(CheckpointStore, folder, quiet=True))
    assert call(port, "GET", "/graphs", token=None) == (401, {"error": "unauthorized"})
    assert call(port, "GET", "/graphs", token="guess-" + TOKEN)[0] == 401
    assert call(port, "POST", "/graphs") == (405, {"error": "method not allowed"})
    assert call(port, "DELETE", "/graphs")[0] == 405
    assert call(port, "GET", "/graphs?all=1") == (400, {"error": "GET /graphs takes no query"})
    assert call(port, "GET", "/graphs/pr-review-loop.json")[0] == 200  # spec 0028: one graph's topology
    assert call(port, "GET", "/graphs/pr-review-loop.json/x")[0] == 400  # a name holds no '/'
    assert call(port, "GET", "/graphz") == (404, {"error": "not found"})
    status, body = call(port, "GET", "/graphs")
    assert status == 200 and body["graphs_dir_configured"] is True
    assert {g["name"] for g in body["graphs"] if g["valid"]} >= {p.name for p in GRAPHS}
    assert str(folder) not in json.dumps(body) and LEAK[:12] not in json.dumps(body)


def test_the_serve_command_lists_the_starter_graphs(tmp_path):
    """`loop-engine serve --graphs-dir graphs` as a process: GET /graphs answers every bundled starter graph, valid."""
    CheckpointStore(str(tmp_path / "runs.sqlite")).close()
    proc = subprocess.Popen(
        [sys.executable, "-B", "-m", "loop_engine", "serve", "--db", str(tmp_path / "runs.sqlite"), "--port", "0",
         "--bearer-token-env", "LE_TEST_TOKEN", "--graphs-dir", str(SERVICE / "graphs")],
        cwd=SERVICE,
        env={**os.environ, "PYTHONPATH": str(SERVICE / "src"), "LE_TEST_TOKEN": TOKEN},
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        line = proc.stdout.readline()
        match = re.search(r"listening on http://127\.0\.0\.1:(\d+)", line)
        assert match, line
        status, body = call(int(match.group(1)), "GET", "/graphs")
    finally:
        proc.terminate()
        proc.communicate(timeout=10)
    assert status == 200 and body["graphs_dir_configured"] is True
    assert [g["name"] for g in body["graphs"]] == [p.name for p in GRAPHS]
    assert len(GRAPHS) == 19 and all(g["valid"] for g in body["graphs"])  # spec 0047 adds three, 0048 four, 0057 three
    assert {g["id"] for g in body["graphs"]} >= {f"{RESEARCH}/v1", f"{AUDIT}/v1"}
    assert str(SERVICE) not in json.dumps(body)


CORE_VERIFIED_GRAPHS = frozenset({
    "task-dag-execute.json",
    "pr-review-loop.json",
    "bugfix-reproduce-loop.json",
    "high-risk-security-audit-loop.json",
    "scheduled-eval-loop.json",
    "supervised-lane-loop.json",
    "hook-loop.json",
    "contradiction-resolve.json",
    "topology-route.json",
    "graph-evolve.json",
    "ontology-evolve.json",
    "saga-compensate.json",
    "error-recovery.json",
    "zeroshot-loop.json",
})


def test_every_starter_graph_declares_valid_maturity():
    registry_path = SERVICE / "src" / "loop_engine" / "graph_maturity.json"
    registry = json.loads(registry_path.read_text(encoding="utf-8"))["graphs"]
    graph_names = {p.name for p in GRAPHS}
    assert set(registry.keys()) == graph_names
    verified, experimental = set(), set()
    for name, entry in registry.items():
        maturity = entry.get("maturity")
        assert maturity in ("verified", "experimental"), f"{name}: missing or invalid maturity {maturity!r}"
        (verified if maturity == "verified" else experimental).add(name)
    assert verified == CORE_VERIFIED_GRAPHS
    assert len(experimental) == 5
    assert verified.isdisjoint(experimental)
