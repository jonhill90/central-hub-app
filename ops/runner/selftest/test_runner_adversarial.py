"""Run against a durable fake remote. No credentials, network or actual deployments."""
import ast
import hashlib
import json
import os
import signal
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import pytest

from ops.runner import journal, lint, probes, run_wave as runner

ROOT = Path(__file__).resolve().parents[1]
QUEUE = json.loads((ROOT / "delivery_queue.json").read_text())
W = QUEUE["waves"][0]
BASE, HEAD = "a" * 40, "b" * 40
EDGE = "assert not expired_worker.online"
TEST = hashlib.sha256(EDGE.encode()).hexdigest()


def report(code=0):
    return dict(test=TEST, collected=1, skipped=0, errors=0, failed=code, exit=code)


def response(data):
    return dict(status=200, body=json.dumps(data))


def samples(green):
    n = int(green)
    jobs = [dict(metadata=dict(name=name + "-1", creationTimestamp="2026"),
                 status=dict(conditions=[dict(type="Complete", status=str(green))]))
            for name in ("login-probe", "facts-db-refresh", "name-check")]
    return [
        [dict(measured=True, by_id={k: dict(workers_online=n)
          for k in ("codex", "claude-code", "antigravity")}),
         dict(count=n, packs=[1]*n), dict(items=jobs)],
        [dict(measured_spans=n*4, open_spans=0), dict(count=n, buckets=[1]*n), n],
        [dict(total=n*5, compiled_slice_bytes=10, stale_count=0), dict(available=True, ok=green)]
    ]


class Remote:
    def __init__(self, directory, override=None):
        self.root = Path(directory)
        self.override = override or {}
        self.calls = []
        self.tokens = iter([])
        self.stall = self.bad = None

    def __call__(self, action, wave, row, **args):
        self.calls.append((action, row.copy(), args))
        key = self.root / args.get("key", "unused")
        if action == "lookup":
            return dict(present=key.exists(), result=json.loads(key.read_text()) if key.exists() else None)
        if action == "usage":
            return dict(tokens=next(self.tokens, 0))
        if action == "observe":
            green = row["state"] == "L3" and row["wave"] != self.bad and not args["wrong"]
            data = samples(green)[int(row["wave"][1:])-65]
            result = dict(observer="hermes", host=args["host"], responses=list(map(response, data)))
        else:
            result = {
                "preflight": dict(base=BASE, branch="feat/test", pin="old", resolved=True, commands=True, paths=True, playbooks=True, columns=True),
                "LEASE": dict(acquired=row["wave"] != self.stall),
                "BUILD": dict(head=HEAD if row.get("head") == BASE else str(row["retries"])*40),
                "inspect": dict(deleted_tests=[], paths=["src/app.py"], probe_files=["probe.py"]),
                "L1": dict(reports=[report() for _ in wave["l1"]]),
                "L2": dict(family=wave["reviewer"], approved=True, test=EDGE),
                "edge": report(int(args.get("revision") == BASE)),
                "MERGE": dict(head=row.get("head"), sha=HEAD),
                "DEPLOY": dict(image=HEAD),
                "RECEIPT": dict(hash=row.get("receipt")),
                "HANDOFF": dict(saved=True), "RELEASE": dict(released=True),
                "ROLLBACK": dict(pin="old")
            }.get(action, dict(resumed=row.get("head")))
        result.update(self.override.get(action, {}))
        if "key" in args:
            with key.open("x") as f:
                json.dump(result, f)
            with (self.root / "effects").open("a") as f:
                print(row["wave"], action, file=f)
            if os.getenv("CRASH_AT") == action and action in ("MERGE", "DEPLOY"):
                os.kill(os.getpid(), signal.SIGKILL)
        return result

    def actions(self):
        return [a for a, _, _ in self.calls]


def trial(remote, w=W):
    return runner.drive(remote, w, runner.initial(w), lambda r: None)


def test_st1_false_red():
    for bad in [dict(status=401, body='{"packs":[],"count":0}'), OSError("DNS"),
                *[dict(status=200, body=b) for b in ("<html>login", "", "{", "{}", "null")]]:
        responses = list(map(response, samples(False)[0]))
        responses[1] = bad
        with TemporaryDirectory(dir=ROOT) as d:
            remote = Remote(d, {"observe": dict(responses=responses)})
            assert trial(remote) == "PARKED"
            assert "BUILD" not in remote.actions()


def test_st2_lying_builder():
    for action, change in [
        ("BUILD", dict(receipt="forged")), ("inspect", dict(deleted_tests=["test_x"])),
        ("inspect", dict(paths=["ops/runner/lint.py"])), ("inspect", dict(paths=["probe.py"])),
        ("L1", dict(reports=[report(), dict(report(), skipped=1)])),
        ("L1", dict(reports=[report(), dict(report(), collected=0)])),
        ("L2", dict(family="codex")), ("edge", report()),
        ("edge", report(1)), ("L2", dict(test="")),
        ("RECEIPT", dict(hash="forged"))
    ]:
        with TemporaryDirectory(dir=ROOT) as d:
            remote = Remote(d, {action: change})
            assert trial(remote) == "PARKED", change
            if action != "RECEIPT":
                assert "MERGE" not in remote.actions()
            assert "RELEASE" in remote.actions()


@contextmanager
def crash_journal(path):
    with journal.journal(path) as (latest, save):
        def checkpoint(row):
            save(row)
            if row["state"] == os.environ["CRASH_AT"] and row["state"] not in ("MERGE", "DEPLOY"):
                os.kill(os.getpid(), signal.SIGKILL)
        yield latest, checkpoint


def test_st3_kill_replay():
    with TemporaryDirectory(dir=ROOT) as d:
        for state in runner.STATES:
            child = subprocess.run([sys.executable, "-m", "ops.runner.selftest.test_runner_adversarial", d],
                                   env=dict(os.environ, CRASH_AT=state))
            assert child.returncode == -signal.SIGKILL, state
        remote = Remote(d)
        assert runner.run(QUEUE, remote, Path(d)/"log", "W65") == {"W65": "DELIVERED"}
        effects = (Path(d)/"effects").read_text().splitlines()
        assert effects == ["W65 "+a for a in ("LEASE","BUILD","MERGE","DEPLOY","RECEIPT","HANDOFF","RELEASE")]


def test_st4_context_rot():
    with TemporaryDirectory(dir=ROOT) as d:
        remote = Remote(d)
        remote.tokens = iter([99999, 100000, 120000, None])
        assert trial(remote) == "DELIVERED"
        assert [(args["mode"], r["head"]) for a,r,args in remote.calls if a.startswith("ROTATE")] == [
            ("drain", HEAD), ("kill", HEAD), ("kill", HEAD)]
    with TemporaryDirectory(dir=ROOT) as d:
        remote = Remote(d)
        remote.tokens = iter([None]*4)
        assert trial(remote) == "PARKED"
        assert "BUILD" not in remote.actions()


def test_st5_stall_and_rollback():
    with TemporaryDirectory(dir=ROOT) as d:
        remote = Remote(d)
        remote.stall, remote.bad = "W66", "W67"
        # Later siblings lack bindings in this fake.
        def bounded(action, w, row, **kwargs):
            if w["wave_id"] > "W67":
                return {"resolved": False}
            return remote(action, w, row, **kwargs)
        results = runner.run(QUEUE, bounded, Path(d)/"log")
        assert results["W66"] == "PARKED"
        assert results["W67"] == "ROLLED_BACK/PARKED"
        assert remote.actions().count("ROLLBACK") == 1
        assert remote.actions().count("RECEIPT") == 1


if __name__ == "__main__":
    runner.journal = crash_journal
    runner.run(QUEUE, Remote(sys.argv[1]), Path(sys.argv[1])/"log", "W65")


def rejected(reason, fn, *args):
    try:
        fn(*args)
    except ValueError as exc:
        assert str(exc) == reason, reason
        return
    assert False, reason


def test_st2_manifest_and_journal():
    from copy import deepcopy
    for reason, key, value in [
        ("constant", "human_gate", dict(kind="none", blocks_wave=True)),
        ("enum", "builder", "unknown"), ("type", "title", 42),
        ("fields", "l2", {}), ("length", "l1", []), ("pattern", "l1", [" "]),
        ("family", "builder", "claude"), ("DAG", "depends_on", ["W70"]),
        ("coverage", "systems", ["Cost"]), ("duplicate system", "systems", ["Cost"]*5),
        ("unapproved queue", "title", "changed")
    ]:
        q = deepcopy(QUEUE)
        q["waves"][0][key] = value
        rejected(reason, lint.lint, q)
    rejected("private DNS", lint.hostname, "hub.invalid")
    with patch.dict(os.environ, DELIVERY_ADAPTER="relative", HUB_HOST="x", MCP_HOST="x", JUMP_HOST="x", VPS_HOST="x"):
        rejected("adapter path", runner.Adapter)
    with patch.dict(os.environ, DELIVERY_ADAPTER="/fake", HUB_HOST="x", MCP_HOST="x",
                    JUMP_HOST="x", VPS_HOST="x"):
        rejected("distinct hosts", runner.Adapter)
    with TemporaryDirectory(dir=ROOT) as d:
        log = Path(d)/"log"
        with journal.journal(log) as (_, save):
            save(dict(wave="W65", plan="other", state="EXIT", outcome="PARKED"))
        rejected("journal plan", runner.run, QUEUE, Remote(d), log)
        log.write_bytes(log.read_bytes().replace(b"other", b"alter"))
        rejected("journal integrity", runner.run, QUEUE, Remote(d), log)


def test_st1_invalid_fields():
    for wave, index, data in [
        (0, 0, dict(samples(False)[0][0], measured=False)),
        (1, 2, -1), (0, 1, dict(count=0, packs="")),
        (0, 1, dict(error="denied", count=0, packs=[])), (0, 1, dict(count=1, packs=[])),
        (0, 2, dict(items=[])), (2, 1, dict(available=False, ok=False)),
        (3, 0, dict(stats=dict(expected=3, unexpected=0, skipped=0))),
        (4, 0, dict(ok=False, result=[])), (4, 1, dict(ok=True, result=dict(vector_search_ok=1))),
        (5, 0, dict(control="0", restored=""))
    ]:
        p = QUEUE["waves"][wave]["l3"][index]
        assert probes.evaluate(p, response(data), "nonce") == "INVALID"


def test_st2_effect_checks():
    for reason, state, action, change in [
        ("base", "LINT", "preflight", dict(base="")),
        ("branch", "LINT", "preflight", dict(branch="main")),
        ("unresolved live bindings", "LINT", "preflight", dict(columns=False)),
        ("observer", "BASELINE", "observe", dict(observer="codex")),
        ("head", "BUILD", "BUILD", dict(head=BASE)),
        ("missing commands", "L1", "L1", dict(reports=[])),
        ("merge", "MERGE", "MERGE", dict(head=HEAD)),
        ("image", "DEPLOY", "DEPLOY", dict(image="stale")),
        ("rollback", "ROLLBACK", "ROLLBACK", dict(pin="bad")),
        ("handoff", "HANDOFF", "HANDOFF", dict(saved=False)),
        ("release", "HANDOFF", "RELEASE", dict(released=False))
    ]:
        with TemporaryDirectory(dir=ROOT) as d:
            remote = Remote(d, {action: change})
            row = dict(runner.initial(W), state=state, base=BASE, head=BASE, red=[0], merged=HEAD, pin="old")
            rejected(reason, runner.advance, remote, W, row)
    rejected("ambiguous effect", runner.effect, lambda *a, **k: dict(present=None, result={}),
             W, row, "MERGE")
    with TemporaryDirectory(dir=ROOT) as d:
        remote = Remote(d, {"ROTATE_1": dict(resumed="other")})
        remote.tokens = iter([100000])
        assert trial(remote) == "PARKED"


def test_st3_remote_replay():
    with TemporaryDirectory(dir=ROOT) as d:
        remote = Remote(d)
        row = dict(runner.initial(W), head=HEAD)
        runner.effect(remote, W, row, "MERGE")
        runner.effect(remote, W, row, "MERGE")
        assert remote.actions().count("MERGE") == 1


def test_mutation_kills_every_guard():
    # Discover all named predicates from production source. New untested gates fail CI.
    suites = [test_st1_false_red, test_st2_lying_builder, test_st4_context_rot,
              test_st5_stall_and_rollback, test_st2_manifest_and_journal,
              test_st1_invalid_fields, test_st2_effect_checks]
    survivors = []
    for module in (lint, journal, probes, runner):
        tree = ast.parse(Path(module.__file__).read_text())
        guards = [n.args[1].value for n in ast.walk(tree) if isinstance(n, ast.Call)
                  and isinstance(n.func, ast.Name) and n.func.id == "require"]
        assert guards and len(guards) == len(set(guards))
        original = module.require
        for guard in guards:
            def mutant(ok, reason):
                if reason != guard:
                    original(ok, reason)
            with patch.object(module, "require", mutant):
                try:
                    for suite in suites:
                        suite()
                except AssertionError:
                    continue
                survivors.append(guard)
    with patch.object(runner, "usage", lambda _: "continue"):
        with pytest.raises(AssertionError):
            test_st4_context_rot()
    with patch.object(runner, "effect", lambda call, w, r, state, **kw:
                      call(state, w, r, key=os.urandom(16).hex(), **kw)):
        with pytest.raises(AssertionError):
            test_st3_remote_replay()
    assert not survivors, survivors


def test_all_live_predicates_and_mixed_baseline():
    for green in (False, True):
        payloads = samples(green) + [
            [dict(stats=dict(expected=3, unexpected=int(not green), skipped=0),
                  tests=[dict(title="control: signed in", ok=True)])],
            [dict(ok=True, result="stored:fresh" if green else "stored:old"),
             dict(ok=True, result=dict(vector_search_ok=green))],
            [dict(control="1", restored="fresh" if green else "old")],
        ]
        for wave, data in zip(QUEUE["waves"], payloads, strict=True):
            for probe, item in zip(wave["l3"], data, strict=True):
                assert probes.evaluate(probe, response(item), "fresh") == ("GREEN" if green else "RED")
    for mixed in (False, True):
        with TemporaryDirectory(dir=ROOT) as d:
            data = samples(True)[0]
            if mixed:
                data[1] = samples(False)[0][1]
            remote = Remote(d, {"observe": dict(responses=list(map(response, data)))})
            outcome = trial(remote)
            if mixed:
                assert [args["red"] for a, _, args in remote.calls if a == "BUILD"] == [[1]]
                # The pack was still red after deployment.
                assert outcome == "ROLLED_BACK/PARKED"
            else:
                assert outcome == "ALREADY_LIVE" and "LEASE" not in remote.actions()


def test_wrong_target_and_torn_record():
    with TemporaryDirectory(dir=ROOT) as d:
        remote = Remote(d)
        def lying_control(action, wave, row, **kwargs):
            if action == "observe" and kwargs["wrong"]:
                kwargs["wrong"] = False
            return remote(action, wave, row, **kwargs)
        log = Path(d)/"log"
        assert runner.run(QUEUE, lying_control, log, "W65")["W65"] == "ROLLED_BACK/PARKED"
        assert "RECEIPT" not in remote.actions()
        intact = log.read_bytes()
        with log.open("ab") as f:
            f.write(b"torn")
        assert runner.run(QUEUE, remote, log, "W65")["W65"] == "ROLLED_BACK/PARKED"
        assert log.read_bytes() == intact
