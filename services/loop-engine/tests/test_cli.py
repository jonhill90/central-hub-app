"""The command line, run as a real process the way CI and a person run it."""

import json
import os
import subprocess
import sys

from conftest import GRAPHS, SERVICE, edge, mutate


def run(*args: str, **env_extra: str) -> subprocess.CompletedProcess:
    env = {**os.environ, "PYTHONPATH": str(SERVICE / "src"), **env_extra}
    return subprocess.run(
        [sys.executable, "-B", "-m", "loop_engine", *args], capture_output=True, text=True, env=env, cwd=SERVICE
    )


def test_starter_graphs_exit_0():
    result = run("validate", *map(str, GRAPHS))
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.count(": valid ") == 19  # spec 0047: twelve; spec 0048: sixteen; spec 0057: nineteen


def test_validate_only_flag_is_accepted():
    result = run("validate", "--validate-only", "graphs/pr-review-loop.json")
    assert result.returncode == 0
    assert "valid pr-review-loop/v1 (10 nodes, 2 panels, 14 edges, 3 bounded loop-back edges)" in result.stdout


def test_json_output_for_valid_graphs():
    result = run("validate", "--json", *map(str, GRAPHS))
    assert result.returncode == 0
    out = json.loads(result.stdout)
    assert out["valid"] is True
    assert [r["graph"] for r in out["results"]] == [
        "bugfix-reproduce-loop/v1",
        "contradiction-resolve/v1",
        "deep-research-verify-loop/v1",
        "error-recovery/v1",
        "graph-evolve/v1",
        "high-risk-security-audit-loop/v1",
        "hook-loop/v1",
        "infra-change-loop/v1",
        "ontology-evolve/v1",
        "plan-decompose-loop/v1",
        "pr-review-loop/v1",
        "provenance-loop/v1",
        "research-synthesize-loop/v1",
        "saga-compensate/v1",
        "scheduled-eval-loop/v1",
        "supervised-lane-loop/v1",
        "task-dag-execute/v1",
        "topology-route/v1",
        "zeroshot-loop/v1",
    ]
    assert all(r["errors"] == [] for r in out["results"])
    assert next(r for r in out["results"] if r["graph"] == "pr-review-loop/v1")["summary"] == {
        "nodes": 10,
        "panels": 2,
        "edges": 14,
        "bounded_edges": 3,
        "max_rounds_total": 6,
    }


def test_invalid_graph_exits_1_with_code_and_location(tmp_path):
    def change(d):
        e = edge(d, "tests", "FAIL")
        del e["max_rounds"], e["on_exhausted"]

    bad = tmp_path / "unbounded.json"
    bad.write_text(json.dumps(mutate("bugfix-reproduce-loop", change)))
    result = run("validate", str(bad))
    assert result.returncode == 1
    assert "invalid, 1 problem(s)" in result.stdout
    assert "V05 /edges/4 [node tests] [edge 4]: tests -> fix: unbounded cycle" in result.stdout

    out = json.loads(run("validate", "--json", str(bad)).stdout)
    assert out["valid"] is False
    [error] = out["results"][0]["errors"]
    assert error["code"] == "V05" and error["path"] == "/edges/4" and error["node"] == "tests" and error["edge"] == 4


def test_one_invalid_file_fails_the_run(tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text("{")
    result = run("validate", str(GRAPHS[0]), str(bad))
    assert result.returncode == 1
    assert ": valid " in result.stdout and "V01 /: not valid JSON" in result.stdout


def test_missing_file_is_reported_not_raised(tmp_path):
    result = run("validate", "--json", str(tmp_path / "none.json"))
    assert result.returncode == 1
    assert json.loads(result.stdout)["results"][0]["errors"][0]["code"] == "V01"
    assert "Traceback" not in result.stderr


def test_unencodable_text_in_a_graph_is_printed_escaped(tmp_path):
    # A lone surrogate is valid JSON text but not UTF-8; the diagnostic that names it must still print.
    bad = tmp_path / "surrogate.json"
    bad.write_text(json.dumps(mutate("pr-review-loop", lambda d: d["nodes"][0].update({"\ud800": 1}))))
    for args in (["validate", str(bad)], ["validate", "--json", str(bad)]):
        result = run(*args, PYTHONIOENCODING="utf-8:strict")
        assert result.returncode == 1 and "Traceback" not in result.stderr, result.stderr
        assert "V01" in result.stdout


def test_non_json_python_values_are_refused_not_raised():
    # validate_graph is also an API: data that no JSON file could hold is a V01 error, never an exception.
    from loop_engine import validate_graph

    for data in ({1: "a"}, {"format": {None: 1}}, [float("nan")], {"nodes": {(1,): 2}}, b"{}", {"a": {3.5: []}}):
        assert {e.code for e in validate_graph(data)} == {"V01"}, data


def test_schema_command_prints_the_published_schema():
    result = run("schema")
    assert result.returncode == 0
    assert result.stdout == (SERVICE / "schemas" / "graph.schema.json").read_text(encoding="utf-8")


def test_usage_error_exits_2():
    assert run("validate").returncode == 2
    assert run("run", "graphs/pr-review-loop.json").returncode == 2
