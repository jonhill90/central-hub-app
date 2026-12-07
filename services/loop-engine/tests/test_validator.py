"""Spec 0016's acceptance tests for the validator: the starter graphs pass, and each check (V01 to V08) rejects the
mutations it exists for with exactly its own code, so a broken graph is never blamed on the wrong rule."""

import socket
import subprocess

import pytest
from conftest import GRAPHS, edge, minimal, mutate, node, worker

from loop_engine import validate_file, validate_graph
from loop_engine.validator import parse_graph


def codes(data) -> set[str]:
    return {e.code for e in validate_graph(data)}


@pytest.mark.parametrize("path", GRAPHS, ids=lambda p: p.stem)
def test_starter_graphs_are_valid(path):
    assert validate_file(path) == []


def test_there_are_nineteen_starter_graphs():
    # Spec 0040 adds research-synthesize, plan-decompose and infra-change; spec 0047 task-dag-execute, error-recovery
    # and contradiction-resolve; spec 0048 saga-compensate, ontology-evolve, graph-evolve and topology-route; spec 0057
    # hook-loop, provenance-loop and zeroshot-loop.
    assert [p.stem for p in GRAPHS] == [
        "bugfix-reproduce-loop",
        "contradiction-resolve",
        "deep-research-verify-loop",
        "error-recovery",
        "graph-evolve",
        "high-risk-security-audit-loop",
        "hook-loop",
        "infra-change-loop",
        "ontology-evolve",
        "plan-decompose-loop",
        "pr-review-loop",
        "provenance-loop",
        "research-synthesize-loop",
        "saga-compensate",
        "scheduled-eval-loop",
        "supervised-lane-loop",
        "task-dag-execute",
        "topology-route",
        "zeroshot-loop",
    ]


def test_validator_needs_no_network_and_starts_no_process(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("the validator must not reach the network or start a process")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)
    monkeypatch.setattr(subprocess.Popen, "__init__", refuse)
    for path in GRAPHS:
        assert validate_file(path) == []


# --- V01: schema -----------------------------------------------------------------------------------------------------

V01_CASES = {
    "unknown top-level field": ("pr-review-loop", lambda d: d.update(extra=1)),
    "unknown node kind": ("pr-review-loop", lambda d: node(d, "build").update(kind="step")),
    "node kind as a list": ("pr-review-loop", lambda d: node(d, "build").update(kind=[])),
    "node kind as an object": ("pr-review-loop", lambda d: node(d, "build").update(kind={"a": 1})),
    "node as a string": ("pr-review-loop", lambda d: d["nodes"].__setitem__(0, "build")),
    "worker without a runner": ("pr-review-loop", lambda d: node(d, "build").pop("runner")),
    "judge without criteria": ("pr-review-loop", lambda d: node(d, "security").pop("criteria")),
    "missing entry": ("pr-review-loop", lambda d: d.pop("entry")),
    "wrong format": ("pr-review-loop", lambda d: d.update(format="loop-engine-graph/v2")),
    "max_rounds as a string": ("pr-review-loop", lambda d: edge(d, "gate", "FAIL").update(max_rounds="2")),
    "max_rounds 0": ("pr-review-loop", lambda d: edge(d, "gate", "FAIL").update(max_rounds=0)),
    "max_rounds above the ceiling": ("pr-review-loop", lambda d: edge(d, "gate", "FAIL").update(max_rounds=11)),
    "max_rounds without on_exhausted": ("pr-review-loop", lambda d: edge(d, "gate", "FAIL").pop("on_exhausted")),
    "unknown verdict": ("pr-review-loop", lambda d: edge(d, "gate", "PASS").update(on="UNKNOWN")),
    "connection with an endpoint field": (
        "pr-review-loop",
        lambda d: d["connections"]["omniroute"].update(endpoint="https://models.example.com"),
    ),
    "runner with an api key field": ("pr-review-loop", lambda d: node(d, "build")["runner"].update(api_key="x")),
    "panel with one judge": ("pr-review-loop", lambda d: d["panels"][0].update(judges=["acceptance"])),
    "unknown diamond fact": (
        "pr-review-loop",
        lambda d: node(d, "risk").update(condition={"any": ["touches.everything"]}),
    ),
    "id with capitals": ("pr-review-loop", lambda d: node(d, "rejected").update(id="Rejected")),
    "ask deadline over 30 days": ("pr-review-loop", lambda d: node(d, "escalate").update(deadline_days=31)),
    "schedule that is not cron": ("scheduled-eval-loop", lambda d: d.update(trigger={"schedule": "every monday"})),
    "duplicate node id": ("pr-review-loop", lambda d: node(d, "gate_failed").update(id="rejected")),
    "panel id clashing with a node id": ("pr-review-loop", lambda d: d["panels"][0].update(id="build")),
}


@pytest.mark.parametrize("case", V01_CASES)
def test_v01_schema(case):
    name, change = V01_CASES[case]
    assert codes(mutate(name, change)) == {"V01"}


def test_v01_names_the_path():
    errors = validate_graph(mutate("pr-review-loop", lambda d: node(d, "build").update(kind="step")))
    assert [(e.code, e.path) for e in errors] == [("V01", "/nodes/0/kind")]


@pytest.mark.parametrize(
    "text",
    ["{", '{"format": "a", "format": "b"}', '{"x": NaN}', "[]", "null"],
    ids=["truncated", "duplicate field", "NaN", "array", "null"],
)
def test_v01_bad_json(text):
    data, errors = parse_graph(text)
    errors = errors or validate_graph(data)
    assert {e.code for e in errors} == {"V01"}


@pytest.mark.parametrize("depth", [65, 5_000, 200_000])
@pytest.mark.parametrize("shape", ["array", "object field"])
def test_v01_deep_nesting_is_refused_not_raised(depth, shape):
    text = "[" * depth + "]" * depth if shape == "array" else '{"nodes": ' + '{"a": ' * depth + "1" + "}" * depth + "}"
    data, errors = parse_graph(text)
    errors = errors or validate_graph(data)
    assert [e.code for e in errors] == ["V01"] and "nested deeper than 64 levels" in errors[0].message


# --- V02: references -------------------------------------------------------------------------------------------------

V02_CASES = {
    "entry names nothing": lambda d: d.update(entry="nowhere"),
    "entry is a deliver": lambda d: d.update(entry="deliver_pr"),
    "entry is a panel member": lambda d: d.update(entry="security"),
    "edge to an unknown node": lambda d: edge(d, "gate", "BLOCKED").update(to="nowhere"),
    "edge from an unknown node": lambda d: d["edges"].append({"from": "nowhere", "to": "build"}),
    "on_exhausted names nothing": lambda d: edge(d, "gate", "FAIL").update(on_exhausted="nowhere"),
    "panel member is not a judge": lambda d: d["panels"][1]["judges"].append("gate"),
    "panel member names nothing": lambda d: d["panels"][1]["judges"].append("ghost"),
    "runner connection not declared": lambda d: node(d, "build")["runner"].update(connection="direct"),
}


@pytest.mark.parametrize("case", V02_CASES)
def test_v02_references(case):
    assert codes(mutate("pr-review-loop", V02_CASES[case])) == {"V02"}


# --- V03: reachable from the entry -----------------------------------------------------------------------------------


def test_v03_unreachable_node():
    data = mutate("pr-review-loop", lambda d: d["nodes"].append({"id": "never", "kind": "abort", "reason": "never"}))
    errors = validate_graph(data)
    assert [(e.code, e.node) for e in errors] == [("V03", "never")]


def test_v03_unreachable_branch():
    def change(d):
        d["nodes"].append(worker("side"))
        d["edges"].append({"from": "side", "to": "gate"})

    assert codes(mutate("pr-review-loop", change)) == {"V03"}


def test_v03_unreachable_panel():
    def change(d):
        d["panels"].append({"id": "spare_panel", "judges": ["acceptance", "security"], "join": "all"})
        d["edges"] += [
            {"from": "spare_panel", "on": "PASS", "to": "deliver_pr"},
            {"from": "spare_panel", "on": "OTHERWISE", "to": "escalate"},
        ]

    assert codes(mutate("pr-review-loop", change)) == {"V03"}


# --- V04: every node reaches a terminal ------------------------------------------------------------------------------


def test_v04_dead_end_node():
    def change(d):
        d["nodes"].append(worker("notes"))
        edge(d, "gate", "BLOCKED").update(to="notes")

    errors = validate_graph(mutate("pr-review-loop", change))
    assert [(e.code, e.node) for e in errors] == [("V04", "notes")]


def test_v04_trap_with_no_way_out():
    # Two asks that only send the run to each other: neither can reach a deliver or an abort. A trap is a cycle
    # with no escape, so V05 names it too.
    def change(d):
        d["nodes"] += [
            {"id": "ask_a", "kind": "ask", "question": "a?"},
            {"id": "ask_b", "kind": "ask", "question": "b?"},
        ]
        edge(d, "gate", "BLOCKED").update(to="ask_a")
        d["edges"] += [
            {"from": "ask_a", "on": "YES", "to": "ask_b"},
            {"from": "ask_a", "on": "NO", "to": "ask_b"},
            {"from": "ask_b", "on": "YES", "to": "ask_a", "max_rounds": 1, "on_exhausted": "ask_a"},
            {"from": "ask_b", "on": "NO", "to": "ask_a", "max_rounds": 1, "on_exhausted": "ask_a"},
        ]

    assert codes(mutate("pr-review-loop", change)) == {"V04", "V05"}


# --- V05: bounded cycles ---------------------------------------------------------------------------------------------


def test_v05_unbounded_loop():
    def change(d):
        e = edge(d, "tests", "FAIL")
        del e["max_rounds"], e["on_exhausted"]

    errors = validate_graph(mutate("bugfix-reproduce-loop", change))
    assert [e.code for e in errors] == ["V05"]
    assert errors[0].edge is not None and errors[0].node == "tests"
    assert "fix -> tests -> fix" in errors[0].message


def test_v05_unbounded_self_loop():
    data = minimal(
        [
            {"id": "s", "kind": "script", "check": "lint"},
            {"id": "done", "kind": "deliver", "action": "report"},
            {"id": "stop", "kind": "abort", "reason": "blocked"},
        ],
        [
            {"from": "s", "on": "PASS", "to": "done"},
            {"from": "s", "on": "FAIL", "to": "s"},
            {"from": "s", "on": "BLOCKED", "to": "stop"},
        ],
        entry="s",
    )
    assert codes(data) == {"V05"}


def test_v05_bound_on_only_one_of_two_cycles():
    # tests -> fix stays bounded, but review_panel's loop-back loses its bound: that second cycle is unbounded.
    def change(d):
        e = edge(d, "review_panel", "FAIL")
        del e["max_rounds"], e["on_exhausted"]

    assert codes(mutate("bugfix-reproduce-loop", change)) == {"V05"}


def test_v05_escape_inside_the_cycle():
    # Escaping back to the loop's own start goes round again with no bound: fix -> tests -> fix, forever.
    errors = validate_graph(
        mutate("bugfix-reproduce-loop", lambda d: edge(d, "tests", "FAIL").update(on_exhausted="fix"))
    )
    assert [(e.code, e.path) for e in errors] == [("V05", "/edges/4/on_exhausted")]
    assert "(through on_exhausted)" in errors[0].message


def test_v05_bounded_retry_chain_is_valid():
    # Each escape lands in the same strongly connected component, but every cycle, escapes included, still passes a
    # bounded edge, so the run is finite: FAIL retries once, then asks; YES retries once more, then stops.
    data = minimal(
        [
            worker("work"),
            {"id": "check", "kind": "script", "check": "tests"},
            {"id": "ask", "kind": "ask", "question": "Try once more?"},
            {"id": "done", "kind": "deliver", "action": "ship"},
            {"id": "stop", "kind": "abort", "reason": "failed"},
        ],
        [
            {"from": "work", "to": "check"},
            {"from": "check", "on": "PASS", "to": "done"},
            {"from": "check", "on": "FAIL", "to": "work", "max_rounds": 1, "on_exhausted": "ask"},
            {"from": "check", "on": "BLOCKED", "to": "ask"},
            {"from": "ask", "on": "YES", "to": "work", "max_rounds": 1, "on_exhausted": "stop"},
            {"from": "ask", "on": "NO", "to": "stop"},
        ],
        entry="work",
    )
    assert validate_graph(data) == []


def test_v05_escapes_that_chase_each_other():
    # Two bounded edges whose escapes lead to each other's source: once both are spent the run would alternate
    # between the two escapes for ever, so the cycle of escapes is refused.
    data = minimal(
        [
            worker("work"),
            {"id": "a", "kind": "script", "check": "a"},
            {"id": "b", "kind": "script", "check": "b"},
            {"id": "done", "kind": "deliver", "action": "ship"},
        ],
        [
            {"from": "work", "to": "a"},
            {"from": "a", "on": "PASS", "to": "done"},
            {"from": "a", "on": "OTHERWISE", "to": "work", "max_rounds": 1, "on_exhausted": "b"},
            {"from": "b", "on": "PASS", "to": "done"},
            {"from": "b", "on": "OTHERWISE", "to": "work", "max_rounds": 1, "on_exhausted": "a"},
        ],
        entry="work",
    )
    errors = validate_graph(data)
    assert [e.code for e in errors] == ["V05"] and "(through on_exhausted)" in errors[0].message


def test_v05_bound_on_an_edge_that_closes_no_cycle():
    def change(d):
        edge(d, "tests", "BLOCKED").update(max_rounds=1, on_exhausted="rejected")

    assert codes(mutate("bugfix-reproduce-loop", change)) == {"V05"}


# --- V06: verdicts routed exhaustively -------------------------------------------------------------------------------


def _drop(d, source, on):
    d["edges"].remove(edge(d, source, on))


V06_CASES = {
    "judge does not route FAIL": ("scheduled-eval-loop", lambda d: _drop(d, "keep_base", "FAIL")),
    "judge does not route PASS": ("scheduled-eval-loop", lambda d: edge(d, "keep_base", "PASS").update(on="OTHERWISE")),
    "panel does not route ESCALATE or BLOCKED": (
        "bugfix-reproduce-loop",
        lambda d: edge(d, "review_panel", "OTHERWISE").update(on="ESCALATE"),
    ),
    "script does not route BLOCKED": ("bugfix-reproduce-loop", lambda d: _drop(d, "tests", "BLOCKED")),
    "diamond does not route NO": ("pr-review-loop", lambda d: edge(d, "risk", "NO").update(on="PASS")),
    "diamond uses OTHERWISE": ("pr-review-loop", lambda d: edge(d, "risk", "NO").update(on="OTHERWISE")),
    "ask does not route NO": ("pr-review-loop", lambda d: edge(d, "escalate", "NO").update(on="FAIL")),
    "script routes ESCALATE": ("bugfix-reproduce-loop", lambda d: edge(d, "tests", "BLOCKED").update(on="ESCALATE")),
    "same verdict routed twice": (
        "pr-review-loop",
        lambda d: d["edges"].append({"from": "gate", "on": "PASS", "to": "escalate"}),
    ),
    "worker edge names a verdict": ("pr-review-loop", lambda d: edge(d, "build").update(on="PASS")),
    "worker with two edges": ("pr-review-loop", lambda d: d["edges"].append({"from": "build", "to": "risk"})),
    "judge edge without a verdict": ("scheduled-eval-loop", lambda d: edge(d, "keep_base", "ESCALATE").pop("on")),
    "terminal with an outgoing edge": (
        "pr-review-loop",
        lambda d: d["edges"].append({"from": "rejected", "to": "gate_failed"}),
    ),
    "panel member with its own edge": (
        "pr-review-loop",
        lambda d: d["edges"].append({"from": "security", "on": "PASS", "to": "deliver_pr"}),
    ),
    "edge into a panel member": ("pr-review-loop", lambda d: edge(d, "gate", "BLOCKED").update(to="security")),
    "escape into a panel member": (
        "bugfix-reproduce-loop",
        lambda d: edge(d, "tests", "FAIL").update(on_exhausted="acceptance"),
    ),
    "quorum above the panel size": (
        "bugfix-reproduce-loop",
        lambda d: d["panels"][0].update(join="quorum", quorum=3),
    ),
    "quorum of zero": ("bugfix-reproduce-loop", lambda d: d["panels"][0].update(join="quorum", quorum=0)),
    "quorum join without a number": ("bugfix-reproduce-loop", lambda d: d["panels"][0].update(join="quorum")),
    "quorum number on an all join": ("bugfix-reproduce-loop", lambda d: d["panels"][0].update(quorum=2)),
}


@pytest.mark.parametrize("case", V06_CASES)
def test_v06_routes(case):
    name, change = V06_CASES[case]
    assert codes(mutate(name, change)) == {"V06"}


@pytest.mark.parametrize("quorum", [1, 2])
def test_v06_valid_quorum_passes(quorum):
    assert (
        codes(mutate("bugfix-reproduce-loop", lambda d: d["panels"][0].update(join="quorum", quorum=quorum))) == set()
    )


# --- V07: no self-verification ---------------------------------------------------------------------------------------


def test_v07_worker_to_deliver_shortcut():
    data = minimal([worker("w"), {"id": "ship", "kind": "deliver", "action": "merge"}], [{"from": "w", "to": "ship"}])
    errors = validate_graph(data)
    assert [(e.code, e.node) for e in errors] == [("V07", "w")]


def test_v07_shortcut_through_a_diamond():
    # A diamond is not a gate: a route that skips the script gate and the panel ships unchecked work.
    def change(d):
        d["nodes"].append({"id": "skip_review", "kind": "diamond", "condition": {"all": ["touches.ci"]}})
        edge(d, "build").update(to="skip_review")
        d["edges"] += [
            {"from": "skip_review", "on": "YES", "to": "deliver_pr"},
            {"from": "skip_review", "on": "NO", "to": "gate"},
        ]

    assert codes(mutate("pr-review-loop", change)) == {"V07"}


def test_v07_shortcut_through_an_ask():
    # A person's YES is not a check of the work: an ask between a worker and a deliver is no gate.
    data = minimal(
        [
            worker("w"),
            {"id": "approve", "kind": "ask", "question": "Ship it?"},
            {"id": "ship", "kind": "deliver", "action": "merge"},
            {"id": "stop", "kind": "abort", "reason": "declined"},
        ],
        [
            {"from": "w", "to": "approve"},
            {"from": "approve", "on": "YES", "to": "ship"},
            {"from": "approve", "on": "NO", "to": "stop"},
        ],
    )
    assert codes(data) == {"V07"}


def test_v07_judge_on_the_builders_model():
    def change(d):
        node(d, "code_review").update(runner={"connection": "omniroute", "model": "builder"})

    errors = validate_graph(mutate("pr-review-loop", change))
    assert [(e.code, e.node) for e in errors] == [("V07", "code_review")]


# --- V08: no secret literals -----------------------------------------------------------------------------------------

# Built from pieces so this file holds no whole secret-looking string for a scanner to flag.
FAKE_SECRETS = {
    "sk- key": "sk-" + "a1B2c3D4e5F6g7H8i9J0",
    "GitHub token": "ghp" + "_" + "A" * 36,
    "GitHub fine-grained token": "github" + "_pat_" + "B" * 40,
    "private key": "-----BEGIN " + "OPENSSH PRIVATE" + " KEY-----",
    "password assignment": "pass" + "word=" + "hunter22",
    "token assignment": "tok" + "en: " + "abc",
    "URL with credentials": "https://user:" + "pw" + "@models.example.com",
    "AWS key": "AKIA" + "Z" * 16,
    "bearer token": "Bearer " + "x" * 24,
}


@pytest.mark.parametrize("case", FAKE_SECRETS)
def test_v08_secret_literal(case):
    secret = FAKE_SECRETS[case]
    errors = validate_graph(mutate("pr-review-loop", lambda d: node(d, "build").update(description=f"use {secret}")))
    assert [(e.code, e.path) for e in errors] == [("V08", "/nodes/0/description")]
    assert secret not in errors[0].message


def test_v08_runs_even_when_the_schema_fails():
    secret = "sk-" + "Z" * 24
    data = mutate("pr-review-loop", lambda d: d["connections"]["omniroute"].update(endpoint=secret))
    assert codes(data) == {"V01", "V08"}


def test_v08_secret_in_a_question():
    secret = "-----BEGIN " + "PRIVATE" + " KEY-----"
    assert codes(mutate("pr-review-loop", lambda d: node(d, "escalate").update(question=secret))) == {"V08"}


SECRET = "ghp" + "_" + "a" * 36  # lower case, so it is also a well-formed id


SECRET_PLACES = {
    "node kind": lambda d: node(d, "build").update(kind=SECRET),
    "edge verdict": lambda d: edge(d, "build").update(on=SECRET),
    "unknown field name": lambda d: node(d, "build").update({SECRET: 1}),
    "connection name": lambda d: d["connections"].update({SECRET: {"adapter": "codex"}}),
    "entry": lambda d: d.update(entry=SECRET),
    "edge target": lambda d: edge(d, "build").update(to=SECRET),
    "node id": lambda d: node(d, "rejected").update(id=SECRET),
    "adapter": lambda d: d["connections"]["omniroute"].update(adapter=SECRET),
}


@pytest.mark.parametrize("where", SECRET_PLACES)
def test_no_diagnostic_prints_a_secret(where):
    errors = validate_graph(mutate("pr-review-loop", SECRET_PLACES[where]))
    assert "V08" in {e.code for e in errors}
    for e in errors:
        assert SECRET not in f"{e.message} {e.path} {e.node}", e


@pytest.mark.parametrize(
    "secret",
    ["https://user:" + "pw" + "@models.example.com", "https://user:" + "pw" + "@models.example.com/v1/x", SECRET],
)
def test_no_path_prints_a_secret_field_name(secret):
    # A path escapes "/" as "~1"; redaction must still see the URL inside it.
    errors = validate_graph(mutate("pr-review-loop", lambda d: node(d, "build").update({secret: 1})))
    assert {e.code for e in errors} == {"V01", "V08"}
    for e in errors:
        assert e.path == "/nodes/0/[redacted]", e
        assert "pw@" not in e.message and SECRET not in e.message, e


def test_duplicate_secret_field_is_not_echoed():
    data, errors = parse_graph('{"%s": 1, "%s": 2}' % (SECRET, SECRET))
    assert data is None and [e.code for e in errors] == ["V01"]
    assert "duplicate field" in errors[0].message and SECRET not in errors[0].message


def test_plain_words_are_not_secrets():
    text = "The token budget and the secret store are bound at run time; a password manager is out of scope."
    assert codes(mutate("pr-review-loop", lambda d: node(d, "build").update(description=text))) == set()
