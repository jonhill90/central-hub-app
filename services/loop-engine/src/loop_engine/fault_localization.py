"""Where a run went wrong, and the safe place to pick it up again (spec 0040). Pure; standard library only.

    diagnose(status, steps, events, next_node, graph) -> {"stall": {...}, "fault_localization": {...}}

Runtime state management after arXiv:2608.21156v2, section 4.4 (fig. 8): a run is read as a walk over its graph, and a
failure is localized before anything is re-run, so the work it did not touch is kept.

- **stall**: `stall.assess_stall` over the run's steps in order, each a tick whose artifact is its progress (a worker
  that finished, a PASS or a YES); an `ask` the run paused on is an escalation. `active` is true while the run is
  RUNNING, and `reason` says in words what the state means.
- **first deviation**: the earliest step of the run's unrecovered stretch that is a crash, timeout or malformed answer,
  or a FAIL or BLOCKED verdict. A later PASS or YES at a gate (judge, script, panel, diamond or ask) or a DELIVERED
  run ends a stretch, so a FAIL the loop already reworked is not blamed for what failed after it.
- **affected nodes**: every node and panel reachable from the deviation in the graph's topology (its edges and their
  on_exhausted routes, a panel with its judges; a judge in a panel counts from its panel). Without the graph, the nodes
  of the steps from the deviation on.
- **trusted nodes**: the nodes of settled, passing steps before the deviation that are not affected: work to keep.
- **recovery frontier**: the node to resume or re-execute from. A crash, timeout or malformed step is retried where it
  happened (its panel, for a panel's judge): `retry`. A FAIL is reworked at the worker whose output was judged, the
  last worker step before it: `rework`. A BLOCKED or ESCALATE verdict that was answered, not crashed, needs a person:
  `decide`, at the node itself. The checkpoint's own next node (`checkpoint_next_node`) is given beside it.

Only ids, kinds, statuses and verdicts are read and answered: never a step's output.
"""

from __future__ import annotations

from typing import Any, Iterable

from .stall import assess_stall

DEVIATING_STATUSES = ("crash", "timeout", "malformed")
DEVIATING_VERDICTS = ("FAIL", "BLOCKED", "ESCALATE")
PROGRESS_VERDICTS = ("PASS", "YES")
STALL_THRESHOLD = 3
STALL_REASONS = {
    "moving": "the run is making progress",
    "stalled_unacknowledged": "{n} steps in a row without progress, not escalated yet",
    "stalled_already_escalated": "{n} steps in a row without progress; a person was already asked",
    "unreadable": "the run's steps cannot be read as progress",
}


def _get(step: Any, name: str) -> Any:
    return step.get(name) if isinstance(step, dict) else getattr(step, name, None)


def _deviates(step: Any) -> bool:
    return _get(step, "status") in DEVIATING_STATUSES or _get(step, "verdict") in DEVIATING_VERDICTS


def _progress(step: Any) -> bool:
    if _get(step, "status") != "ok":
        return False
    verdict = _get(step, "verdict")
    return verdict is None or verdict in PROGRESS_VERDICTS


class _Topology:
    """The graph's kinds, panel membership and successors, from the graph file's JSON (or nothing)."""

    def __init__(self, graph: dict | None) -> None:
        self.known = isinstance(graph, dict) and isinstance(graph.get("nodes"), list)
        graph = graph if self.known else {}
        self.kind = {n["id"]: n["kind"] for n in graph.get("nodes", []) if isinstance(n, dict) and "id" in n}
        self.panels = {p["id"]: list(p.get("judges", [])) for p in graph.get("panels", []) if isinstance(p, dict)}
        for panel in self.panels:
            self.kind[panel] = "panel"
        self.panel_of = {j: p for p, judges in self.panels.items() for j in judges}
        self.succ: dict[str, list[str]] = {}
        for e in graph.get("edges", []):
            if isinstance(e, dict):
                self.succ.setdefault(e.get("from"), []).extend(t for t in (e.get("to"), e.get("on_exhausted")) if t)

    def reach(self, start: str) -> list[str]:
        """`start` and everything reachable from it, in the order first reached; a panel brings its judges."""
        origin = self.panel_of.get(start, start)
        seen: list[str] = []
        queue = [origin] + ([start] if origin != start else [])
        while queue:
            vertex = queue.pop(0)
            if vertex in seen:
                continue
            seen.append(vertex)
            queue.extend(self.panels.get(vertex, []))
            queue.extend(self.succ.get(vertex, []))
        return seen


def assess(steps: Iterable[Any], events: Iterable[Any], status: str, threshold: int = STALL_THRESHOLD) -> dict:
    """The stall part: the state, whether the run is active and stalled, idle steps, and the reason in words."""
    asked = {_get(e, "step_index") for e in events if _get(e, "kind") == "ask"}
    ticks: list[dict] = []
    for step in steps:
        ticks.append({"kind": "tick", "artifact": "progress" if _progress(step) else None})
        if _get(step, "step_index") in asked:
            ticks.append({"kind": "escalated"})
    verdict = assess_stall(ticks, threshold)
    return {
        "state": verdict.state, "code": verdict.code, "stalled": verdict.stalled, "idle_steps": verdict.idle_ticks,
        "threshold": threshold, "active": status == "RUNNING",
        "reason": STALL_REASONS[verdict.state].format(n=verdict.idle_ticks),
    }


def localize(status: str, steps: list[Any], next_node: str | None, graph: dict | None) -> dict:
    """The fault localization part (see the module's text)."""
    topo = _Topology(graph)
    ordered = sorted(steps, key=lambda s: (_get(s, "seq") or 0))
    out: dict[str, Any] = {
        "first_deviation_node": None, "first_deviation": None, "trusted_nodes": [], "affected_nodes": [],
        "recovery_frontier_node": None, "recovery_action": None, "checkpoint_next_node": next_node,
        "basis": "graph" if topo.known else "steps",
    }
    first = None
    if status != "DELIVERED":
        for i, step in enumerate(ordered):
            node = _get(step, "node_id")
            gate = topo.kind.get(node) not in (None, "worker") if topo.known else _get(step, "verdict") is not None
            if first is not None and gate and _progress(step) and _get(step, "verdict") in PROGRESS_VERDICTS:
                first = None  # the loop recovered: a gate passed after the deviation
            if first is None and _deviates(step):
                first = i
    if first is None:
        out["trusted_nodes"] = _unique(_get(s, "node_id") for s in ordered if _progress(s))
        out["summary"] = ("no step has run yet" if not ordered else
                          "the run delivered; nothing to recover" if status == "DELIVERED" else
                          "no step deviated: every settled step passed or is in progress")
        return out
    dev = ordered[first]
    node = _get(dev, "node_id")
    out["first_deviation_node"] = node
    out["first_deviation"] = {
        "node_id": node, "step_index": _get(dev, "step_index"), "status": _get(dev, "status"),
        "verdict": _get(dev, "verdict"), "kind": topo.kind.get(node), "panel": topo.panel_of.get(node),
    }
    affected = topo.reach(node) if topo.known else _unique(_get(s, "node_id") for s in ordered[first:])
    out["affected_nodes"] = affected
    out["trusted_nodes"] = [
        n for n in _unique(_get(s, "node_id") for s in ordered[:first] if _progress(s)) if n not in affected
    ]
    if _get(dev, "status") in DEVIATING_STATUSES:
        frontier, action = topo.panel_of.get(node, node), "retry"
    elif _get(dev, "verdict") == "FAIL":
        producer = next((_get(s, "node_id") for s in reversed(ordered[:first])
                         if _worker(s, topo) and _get(s, "status") == "ok"), None)
        frontier, action = (producer, "rework") if producer else (topo.panel_of.get(node, node), "retry")
    else:
        frontier, action = topo.panel_of.get(node, node), "decide"
    out["recovery_frontier_node"], out["recovery_action"] = frontier, action
    kept = len(out["trusted_nodes"])
    out["summary"] = (
        f"first deviation at {node} ({_get(dev, 'verdict') or _get(dev, 'status')}); {action} from {frontier}, "
        f"keeping {kept} trusted node{'' if kept == 1 else 's'} upstream"
    )
    return out


def _worker(step: Any, topo: _Topology) -> bool:
    if topo.known:
        return topo.kind.get(_get(step, "node_id")) == "worker"
    return _get(step, "verdict") is None


def _unique(items: Iterable[Any]) -> list:
    out: list = []
    for item in items:
        if item is not None and item not in out:
            out.append(item)
    return out


def diagnose(status: str, steps: list[Any], events: list[Any], next_node: str | None, graph: dict | None) -> dict:
    """GET /runs/<id>'s `diagnostics`: the stall and the fault localization of one run."""
    return {"stall": assess(sorted(steps, key=lambda s: (_get(s, "seq") or 0)), events, status),
            "fault_localization": localize(status, steps, next_node, graph)}
