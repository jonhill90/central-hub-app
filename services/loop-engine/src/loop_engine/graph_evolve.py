"""G-Evolve's candidate graphs and their counterfactual replay (spec 0057). Standard library only.

graph-evolve (spec 0048) reads the runs' telemetry and drafts bounded tuning recommendations. Spec 0057 makes each
recommendation that changes a graph's structure a real candidate `loop-engine-graph/v1` file:

- `candidate_graph(data, findings)`: the graph with the bounded changes its findings ask for (each `max_rounds` up by
  one, never past 10, for `excessive_rounds` and `low_pass_rate`; a noisy judge told to decide by an explicit
  checklist), its id's version one higher (`pr-review-loop/v1` -> `pr-review-loop/v2`). None when no finding changes
  the structure (an `unstable` graph is scheduled for error-recovery instead).
- `check_candidate(candidate)`: every V01-V08 diagnostic of the validator, the same rules every graph file passes.
- `counterfactual(candidate, runs)`: each recorded run of the baseline graph walked again on the candidate by the real
  runner (`runner.run_graph`) against a throwaway in-memory checkpoint store, its workers, judges, scripts and asks
  answered from that run's own recorded steps in order (`ReplayExecutor`). The runner decides the route exactly as a
  live run would (rounds, bounds, panels, diamonds over the run's changed files); nothing is written to any store,
  nothing reaches a model, a board or a network. A node asked more often than the run recorded repeats its last
  recorded verdict (the run is marked `extrapolated`); a node the run never reached answers BLOCKED (`unobserved`).
  The result compares each run's recorded end with the candidate's: a run that delivered and would not is a
  regression, the reverse an improvement.

A candidate passes when it is valid and its replay has no regression; graph-evolve then attaches the candidate (its
JSON) and the replay to the /work ticket it opens, and no graph file is ever written.
"""

from __future__ import annotations

import copy
import re
from typing import Any

from .checkpoint import CheckpointStore
from .providers import NodeRequest, NodeResult, StaticArtifact
from .runner import Executors, GraphInvalid, ResumeError, graph_sha256, run_graph
from .validator import validate_graph

MAX_ROUNDS_CAP = 10
REPLAY_RUNS_MAX = 20
REPLAY_STEPS_MAX = 200
CHECKLIST = " Decide by an explicit checklist, each item with its pass threshold (G-Evolve)."
_VERSIONED = re.compile(r"^(?P<name>[a-z][a-z0-9-]{0,63})/v(?P<n>[0-9]{1,3})$")
STRUCTURAL = ("excessive_rounds", "low_pass_rate", "noisy_judge")


def bump_id(graph_id: str) -> str:
    """`name/vN` -> `name/v(N+1)`, at most v999."""
    match = _VERSIONED.match(graph_id or "")
    if match is None:
        raise ValueError("a graph id is <name>/v<N>")
    return f"{match['name']}/v{min(int(match['n']) + 1, 999)}"


def candidate_graph(data: dict, findings: list[dict]) -> tuple[dict | None, list[str]]:
    """(the candidate, the changes made) for one graph's findings; (None, []) when nothing structural changes."""
    candidate = copy.deepcopy(data)
    changes: list[str] = []
    kinds = {f.get("finding") for f in findings}
    if kinds & {"excessive_rounds", "low_pass_rate"}:
        for edge in candidate.get("edges", []):
            bound = edge.get("max_rounds")
            if isinstance(bound, int) and bound < MAX_ROUNDS_CAP:
                edge["max_rounds"] = bound + 1
                changes.append(f"{edge['from']} -{edge.get('on') or 'next'}-> {edge['to']}: max_rounds {bound} -> "
                               f"{bound + 1}")
    noisy = {f.get("value") for f in findings if f.get("finding") == "noisy_judge"}
    for node in candidate.get("nodes", []):
        if node.get("id") in noisy and node.get("kind") == "judge" and CHECKLIST.strip() not in node.get(
                "description", ""):
            node["description"] = (node.get("description", "")[:500 - len(CHECKLIST)] + CHECKLIST).strip()
            changes.append(f"{node['id']}: decides by an explicit checklist with pass thresholds")
    if not changes:
        return None, []
    candidate["graph"] = bump_id(data["graph"])
    return candidate, changes


def check_candidate(candidate: Any) -> list[dict]:
    """Every V01-V08 diagnostic of the candidate, [] when it is a valid graph."""
    return [e.to_dict() for e in validate_graph(candidate)]


class ReplayExecutor:
    """Answers a node from one recorded run's settled steps, in order (the module says how). Never writes."""

    def __init__(self, steps: list) -> None:
        self.queues: dict[str, list[str | None]] = {}
        for step in steps:
            if step.status == "ok" or step.verdict is not None:
                self.queues.setdefault(step.node_id, []).append(step.verdict)
        self.used: dict[str, int] = {}
        self.extrapolated: set[str] = set()
        self.unobserved: set[str] = set()

    def next_verdict(self, node_id: str) -> str | None:
        queue = self.queues.get(node_id)
        if not queue:
            self.unobserved.add(node_id)
            return "BLOCKED"
        index = self.used.get(node_id, 0)
        self.used[node_id] = index + 1
        if index < len(queue):
            return queue[index]
        self.extrapolated.add(node_id)
        return queue[-1]

    def execute(self, request: NodeRequest) -> NodeResult:
        verdict = self.next_verdict(request.node_id)
        if request.kind == "worker":
            return NodeResult("ok", None, {"replayed": True})
        if request.kind == "judge":
            return NodeResult("ok", verdict or "BLOCKED", {
                "verdict": verdict or "BLOCKED", "judge": request.criteria, "findings": [], "feedback_for_builder": "",
                "reviewed_diff_sha256": request.reviewed_diff_sha256, "replayed": True})
        return NodeResult("ok", verdict or "BLOCKED", {"check": request.check, "replayed": True})


def replay_run(candidate: dict, run: Any, steps: list) -> dict:
    """One recorded run walked on the candidate (the module says how): its recorded and counterfactual ends."""
    replay = ReplayExecutor(steps)
    executors = Executors(replay, replay, replay)
    artifacts = StaticArtifact(tuple(getattr(run, "changed_files", ()) or ()))
    store = CheckpointStore(":memory:")  # thrown away: the replay writes nowhere else
    run_id = "replay"
    receipt: dict = {}
    try:
        receipt = run_graph(candidate, store, executors, artifacts, run_id=run_id, inputs=dict(run.inputs or {}),
                            max_steps=REPLAY_STEPS_MAX, dry_run=True)
        for _ in range(REPLAY_STEPS_MAX):
            if receipt.get("status") != "PAUSED_ASK":
                break
            answer = replay.next_verdict(receipt.get("final_node"))
            if answer not in ("YES", "NO"):
                break  # the run never answered this question: a person would decide
            store.answer_ask(run_id, answer)
            receipt = run_graph(candidate, store, executors, artifacts, run_id=run_id, resume=True,
                                max_steps=REPLAY_STEPS_MAX, dry_run=True)
    except (GraphInvalid, ResumeError) as exc:
        return {"run_id": run.run_id, "error": str(exc)[:300]}
    finally:
        store.close()
    status = receipt.get("status")
    out = {"run_id": run.run_id, "recorded": {"status": run.status, "final_node": run.final_node,
                                              "steps": len([s for s in steps if s.status == "ok" or s.verdict])},
           "counterfactual": {"status": status, "final_node": receipt.get("final_node"),
                              "steps": len(receipt.get("steps") or []), "rounds": receipt.get("rounds") or {}},
           "extrapolated": sorted(replay.extrapolated), "unobserved": sorted(replay.unobserved)}
    was, now = run.status == "DELIVERED", status == "DELIVERED"
    out["change"] = "regressed" if was and not now else "improved" if now and not was else "unchanged"
    if status == "PAUSED_ASK":
        out["change"] = "regressed" if was else "unchanged"
        out["needs_person"] = receipt.get("final_node")
    return out


def counterfactual(candidate: dict, runs: list[tuple[Any, list]]) -> dict:
    """The candidate replayed over up to REPLAY_RUNS_MAX recorded runs (newest first as given): each run's ends and a
    summary; `regressions` 0 and `errors` 0 is the candidate's fail-closed pass."""
    results = [replay_run(candidate, run, steps) for run, steps in runs[:REPLAY_RUNS_MAX]]
    ok = [r for r in results if "error" not in r]
    errors = len(results) - len(ok)
    return {
        "candidate_sha256": graph_sha256(candidate), "runs_replayed": len(ok), "errors": errors,
        "baseline_delivered": sum(1 for r in ok if r["recorded"]["status"] == "DELIVERED"),
        "candidate_delivered": sum(1 for r in ok if r["counterfactual"]["status"] == "DELIVERED"),
        "regressions": sum(1 for r in ok if r["change"] == "regressed"),
        "improvements": sum(1 for r in ok if r["change"] == "improved"),
        "unchanged": sum(1 for r in ok if r["change"] == "unchanged"),
        "extrapolated_runs": sum(1 for r in ok if r["extrapolated"]),
        "passed": (errors == 0 and sum(1 for r in ok if r["change"] == "regressed") == 0),
        "side_effects": "none: an in-memory checkpoint store, replayed verdicts, no deliver hook",
        "runs": results,
    }


__all__ = ["ReplayExecutor", "bump_id", "candidate_graph", "check_candidate", "counterfactual", "replay_run"]
