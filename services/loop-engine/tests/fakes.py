"""Scripted executors for the runtime tests: no model, no network, no token. Each counts its calls per node."""

from __future__ import annotations

import threading
from collections import Counter

from loop_engine.checkpoint import CheckpointStore
from loop_engine.providers import NodeRequest, NodeResult, StaticArtifact
from loop_engine.runner import Executors

DIFF_PATHS = ("services/web/src/app/page.tsx", "docs/README.md")


class SimulatedCrash(BaseException):
    """Stands in for the process dying (a kill, a power cut): not an Exception, so nothing in the engine catches it."""


def judge_result(verdict: str, request: NodeRequest, tokens: int = 10, **extra) -> NodeResult:
    output = {
        "verdict": verdict,
        "judge": request.criteria,
        "reviewed_diff_sha256": request.reviewed_diff_sha256,
        "findings": extra.pop("findings", []),
        "feedback_for_builder": extra.pop("feedback", ""),
    }
    return NodeResult("ok", verdict, output, tokens, tokens // 2)


class Fake:
    """Plays a plan per node id: each call takes the next entry, and the last one repeats. An entry is a verdict
    (PASS, FAIL, BLOCKED, ESCALATE), "ok" (a worker that finished), "CRASH" (raises an Exception), "HARD" (raises
    SimulatedCrash), "MALFORMED" (an unknown verdict), "WRONG_SHA" (a PASS for another diff), or a callable."""

    def __init__(self, plan: dict | None = None) -> None:
        self.plan = {k: list(v) if isinstance(v, (list, tuple)) else [v] for k, v in (plan or {}).items()}
        self.calls: Counter = Counter()
        self.requests: list[NodeRequest] = []
        self._lock = threading.Lock()

    def execute(self, request: NodeRequest) -> NodeResult:
        with self._lock:
            self.calls[request.node_id] += 1
            self.requests.append(request)
            entries = self.plan.get(request.node_id)
            if entries:
                entry = entries.pop(0) if len(entries) > 1 else entries[0]
            else:
                entry = "ok" if request.kind == "worker" else "PASS"
        if callable(entry):
            return entry(request)
        if entry == "CRASH":
            raise RuntimeError("executor failed")
        if entry == "HARD":
            raise SimulatedCrash()
        if request.kind == "worker":
            return NodeResult("ok", None, {"summary": f"round {request.round_num}"}, 100, 50)
        if request.kind == "script":
            return NodeResult("ok", entry, {"check": request.check, "exit_code": 0 if entry == "PASS" else 1}, 0, 0)
        if entry == "MALFORMED":
            return NodeResult("ok", "LGTM", {"verdict": "LGTM"}, 10, 5)
        if entry == "WRONG_SHA":
            return NodeResult("ok", "PASS", {"verdict": "PASS", "reviewed_diff_sha256": "0" * 64}, 10, 5)
        return judge_result(entry, request, findings=[{"claim": f"{request.node_id} says {entry}"}])

    def total(self) -> int:
        return sum(self.calls.values())


def fakes(workers=None, judges=None, scripts=None) -> tuple[Fake, Fake, Fake, Executors]:
    w, j, s = Fake(workers), Fake(judges), Fake(scripts)
    return w, j, s, Executors(w, j, s)


def artifact(paths=DIFF_PATHS) -> StaticArtifact:
    return StaticArtifact(paths, ("diff --git\n" + "".join(f"+++ b/{p}\n" for p in paths)).encode())


class CrashAfterStep(CheckpointStore):
    """A store that dies right after it has written step `index`, as if the process were killed there."""

    def __init__(self, path: str, index: int) -> None:
        super().__init__(path)
        self.crash_index = index

    def record_step(self, run_id, step_index, *args, **kwargs):
        seq = super().record_step(run_id, step_index, *args, **kwargs)
        if step_index == self.crash_index:
            raise SimulatedCrash()
        return seq
