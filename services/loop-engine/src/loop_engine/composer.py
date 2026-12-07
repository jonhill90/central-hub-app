"""The Loop Composer: a structured loop specification to a validated loop-engine-graph/v1 file (spec 0057).

Standard library only, deterministic: the same specification always gives the same bytes.

    graph = compose(spec)                       # ComposeError with the V01-V08 diagnostics, or a valid graph
    write_graph(graph, "graphs/triage-loop.json")
    draft = pr_draft(graph, spec)               # the branch, title, body and files a pull request would carry
    submit_pr(draft, repo_dir, push=False)      # a local branch and commit; a push only with push=True, confirm=True

A specification names the loop and its goal, its stages in order and its bounds:

    {"name": "triage-loop", "goal": "...", "version": 1,
     "stages": [{"id": "draft", "kind": "worker", "agent": "builder", "model": "builder", "description": "..."},
                {"id": "lint", "kind": "script", "check": "repo_gate"},
                {"id": "review", "kind": "panel", "join": "all", "judges": [
                    {"id": "acceptance", "agent": "reviewer", "model": "judge-acceptance", "criteria": "acceptance"}]}],
     "bounds": {"max_rounds": 2},
     "deliver": {"action": "ready_pull_request"},
     "escalate": {"question": "...", "deadline_days": 7}}

The stages run in order. Each gate (a script, a judge or a panel) sends PASS on to the next stage (the last one to the
deliver node), FAIL back to the nearest worker before it within `max_rounds` (then to the escalation ask), and any
other verdict to the ask; a gate with no worker before it FAILs to an abort. The ask's YES delivers, its NO aborts.
`"escalate": false` replaces the ask with an abort. `"edges"` given in the specification are used as they are
instead. The result passes every rule of the validator (V01-V08) or is refused: a worker's work reaches the deliver
node only through a gate, every cycle is bounded, every verdict is routed.

`pr_draft` never touches a repository; `submit_pr` writes the graph and its web fixture on a new local branch and
commits them, and pushes only when asked twice (`push=True` and `confirm=True`), through `git` alone: no forge API,
no token here. A person opens the pull request.
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
from typing import Any, Callable

from .runner import sha256_hex
from .validator import validate_graph

NAME = re.compile(r"^[a-z][a-z0-9-]{0,63}$")
STAGE_ID = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
STAGE_KINDS = ("worker", "script", "judge", "panel")
CONNECTION = {"omniroute": {
    "adapter": "openai-compatible",
    "description": "The model routing layer. Its endpoint and credential are bound by the runner at run time, never "
                   "written here."}}
SPEC_KEYS = {"name", "goal", "version", "stages", "bounds", "deliver", "escalate", "edges", "connection"}
STAGES_MAX = 24
MAX_ROUNDS_MAX = 10
NODE_FIELDS = ("id", "kind", "description", "check", "criteria", "question", "deadline_days", "action", "reason",
               "condition", "agent", "engine")  # dispatch.py's NODE_FIELDS: what GET /graphs/<name> keeps
PANEL_FIELDS = ("id", "description", "judges", "join", "quorum")


class ComposeError(Exception):
    """A specification that makes no valid graph: `problems` lists why (a V-code diagnostic where one applies)."""

    def __init__(self, problems: list[str]) -> None:
        super().__init__("; ".join(problems[:5]))
        self.problems = problems


def compose(spec: Any) -> dict:
    """The graph a specification describes (the module says how), checked by V01-V08."""
    problems = _check_spec(spec)
    if problems:
        raise ComposeError(problems)
    name, version = spec["name"], spec.get("version", 1)
    nodes: list[dict] = []
    panels: list[dict] = []
    order: list[tuple[str, str]] = []  # (vertex id, kind) in stage order; a panel is one vertex
    for stage in spec["stages"]:
        kind = stage["kind"]
        if kind == "panel":
            judges = [_judge(j) for j in stage["judges"]]
            nodes.extend(judges)
            panel = {"id": stage["id"], "description": stage.get("description") or f"The {stage['id']} panel.",
                     "judges": [j["id"] for j in judges], "join": stage.get("join", "all")}
            if panel["join"] == "quorum":
                panel["quorum"] = stage.get("quorum", len(judges))
            panels.append(panel)
        elif kind == "judge":
            nodes.append(_judge(stage))
        elif kind == "script":
            nodes.append({"id": stage["id"], "kind": "script", "description": stage.get("description") or
                          f"The {stage['check']} check.", "check": stage["check"]})
        else:
            node = {"id": stage["id"], "kind": "worker", "description": stage.get("description") or
                    f"The {stage['id']} step of the goal.", "runner": {"connection": "omniroute",
                                                                       "model": stage.get("model", "builder")}}
            if stage.get("agent"):
                node["agent"] = stage["agent"]
            nodes.append(node)
        order.append((stage["id"], kind))
    deliver = spec.get("deliver") or {}
    deliver_id = deliver.get("id", "deliver")
    escalate = spec.get("escalate", {})
    ask_id = "escalate" if escalate is not False else None
    nodes.append({"id": deliver_id, "kind": "deliver", "description": deliver.get("description") or
                  "The goal is met and every gate passed.", "action": deliver.get("action", f"{name.replace('-', '_')}_delivered")})
    if ask_id:
        nodes.append({"id": ask_id, "kind": "ask", "description": "A person decides when a gate is blocked or the "
                      "rounds run out.", "question": (escalate or {}).get("question") or
                      "The loop could not finish on its own. Deliver its work as it is?",
                      "deadline_days": (escalate or {}).get("deadline_days", 7)})
    nodes.append({"id": "rejected", "kind": "abort", "description": "Stopped: rejected, blocked or out of rounds.",
                  "reason": "rejected"})
    if spec.get("edges"):
        edges = [dict(e) for e in spec["edges"]]
    else:
        edges = _edges(order, deliver_id, ask_id, spec.get("bounds", {}).get("max_rounds", 2))
    graph = {"format": "loop-engine-graph/v1", "graph": f"{name}/v{version}", "description": spec["goal"],
             "entry": order[0][0], "connections": CONNECTION, "nodes": nodes}
    if panels:
        graph["panels"] = panels
    graph["edges"] = edges
    errors = validate_graph(graph)
    if errors:
        raise ComposeError([str(e) for e in errors])
    return graph


def _judge(stage: dict) -> dict:
    node = {"id": stage["id"], "kind": "judge", "description": stage.get("description") or
            f"Does the work meet {stage.get('criteria', stage['id'])}?",
            "runner": {"connection": "omniroute", "model": stage.get("model", f"judge-{stage['id'].replace('_', '-')}")},
            "criteria": stage.get("criteria", stage["id"])}
    if stage.get("agent"):
        node["agent"] = stage["agent"]
    return node


def _edges(order: list[tuple[str, str]], deliver: str, ask: str | None, rounds: int) -> list[dict]:
    stop = ask or "rejected"
    edges: list[dict] = []
    last_worker = None
    for i, (vertex, kind) in enumerate(order):
        after = order[i + 1][0] if i + 1 < len(order) else deliver
        if kind == "worker":
            edges.append({"from": vertex, "to": after})
            last_worker = vertex
            continue
        edges.append({"from": vertex, "on": "PASS", "to": after})
        if last_worker is not None:
            edges.append({"from": vertex, "on": "FAIL", "to": last_worker, "max_rounds": rounds, "on_exhausted": stop})
        else:
            edges.append({"from": vertex, "on": "FAIL", "to": "rejected"})
        edges.append({"from": vertex, "on": "OTHERWISE", "to": stop})
    if ask:
        edges += [{"from": ask, "on": "YES", "to": deliver}, {"from": ask, "on": "NO", "to": "rejected"}]
    return edges


def _check_spec(spec: Any) -> list[str]:
    if not isinstance(spec, dict):
        return ["the specification is a JSON object"]
    problems = []
    unknown = set(spec) - SPEC_KEYS
    if unknown:
        problems.append(f"unknown field(s): {', '.join(sorted(unknown))}")
    if not isinstance(spec.get("name"), str) or not NAME.match(spec["name"]):
        problems.append("name is 1 to 64 lower-case letters, digits or '-', starting with a letter")
    if not isinstance(spec.get("goal"), str) or not 1 <= len(spec["goal"].strip()) <= 500:
        problems.append("goal is 1 to 500 characters")
    version = spec.get("version", 1)
    if type(version) is not int or not 1 <= version <= 999:
        problems.append("version is a whole number from 1 to 999")
    rounds = (spec.get("bounds") or {}).get("max_rounds", 2)
    if type(rounds) is not int or not 1 <= rounds <= MAX_ROUNDS_MAX:
        problems.append(f"bounds.max_rounds is a whole number from 1 to {MAX_ROUNDS_MAX}")
    if spec.get("connection", "omniroute") != "omniroute":
        problems.append("connection is omniroute, the one the runner binds")
    stages = spec.get("stages")
    if not isinstance(stages, list) or not 1 <= len(stages) <= STAGES_MAX:
        return problems + [f"stages is a list of 1 to {STAGES_MAX} stages"]
    seen: set[str] = set()
    for i, stage in enumerate(stages):
        where = f"stage {i + 1}"
        if not isinstance(stage, dict) or stage.get("kind") not in STAGE_KINDS:
            problems.append(f"{where}: kind is one of {', '.join(STAGE_KINDS)}")
            continue
        ids = [stage.get("id")] + [j.get("id") for j in stage.get("judges", []) if isinstance(j, dict)]
        for sid in ids:
            if not isinstance(sid, str) or not STAGE_ID.match(sid) or sid in ("deliver", "escalate", "rejected"):
                problems.append(f"{where}: an id is 1 to 64 lower-case letters, digits or '_', not a reserved name")
            elif sid in seen:
                problems.append(f"{where}: the id {sid} is used twice")
            else:
                seen.add(sid)
        if stage["kind"] == "script" and not (isinstance(stage.get("check"), str) and STAGE_ID.match(stage["check"])):
            problems.append(f"{where}: a script names its check")
        if stage["kind"] == "panel":
            judges = stage.get("judges")
            if not isinstance(judges, list) or not judges or not all(isinstance(j, dict) for j in judges):
                problems.append(f"{where}: a panel lists its judges")
            if stage.get("join", "all") not in ("all", "any", "quorum"):
                problems.append(f"{where}: join is all, any or quorum")
    if stages and isinstance(stages[-1], dict) and stages[-1].get("kind") == "worker" and not spec.get("edges"):
        problems.append("the last stage is a gate (a script, a judge or a panel): a worker never delivers unchecked")
    return problems


def format_graph(graph: dict) -> str:
    """The graph file's text in this repository's layout: two-space indents, one edge per line, a final newline."""
    parts = []
    for key, value in graph.items():
        if key in ("nodes", "panels"):
            items = ["\n".join("    " + line for line in json.dumps(v, indent=2, ensure_ascii=False).split("\n"))
                     for v in value]
            parts.append(f'  "{key}": [\n' + ",\n".join(items) + "\n  ]")
        elif key == "edges":
            parts.append('  "edges": [\n' + ",\n".join("    " + json.dumps(e, ensure_ascii=False) for e in value)
                         + "\n  ]")
        else:
            lines = json.dumps(value, indent=2, ensure_ascii=False).split("\n")
            parts.append(f"  {json.dumps(key)}: " + "\n".join([lines[0]] + ["  " + line for line in lines[1:]]))
    return "{\n" + ",\n".join(parts) + "\n}\n"


def write_graph(graph: dict, path: str | Path, *, overwrite: bool = False) -> Path:
    """Write a valid graph to `path` (a new file unless `overwrite`); ComposeError for an invalid one."""
    errors = validate_graph(graph)
    if errors:
        raise ComposeError([str(e) for e in errors])
    target = Path(path)
    if target.exists() and not overwrite:
        raise ComposeError([f"{target.name} exists already: pass overwrite to replace it"])
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(format_graph(graph), encoding="utf-8")
    return target


def topology_fixture(graph: dict, file_name: str) -> dict:
    """The web app's copy of GET /graphs/<name> for the graph (services/web/tests/fixtures/loop-graphs/)."""
    def pick(item: dict, keys: tuple[str, ...]) -> dict:
        out = {k: item[k] for k in keys if k in item}
        if isinstance(item.get("runner"), dict) and "model" in item["runner"]:
            out["model"] = item["runner"]["model"]
        return out

    return {"name": file_name, "valid": True, "id": graph["graph"], "description": graph.get("description"),
            "node_count": len(graph["nodes"]), "max_rounds": max((e.get("max_rounds", 0) for e in graph["edges"]),
                                                                 default=0),
            "format": graph["format"], "entry": graph["entry"], "nodes": [pick(n, NODE_FIELDS) for n in graph["nodes"]],
            "panels": [pick(p, PANEL_FIELDS) for p in graph.get("panels", [])],
            "edges": [{"from": e["from"], "to": e["to"], "on": e.get("on"),
                       **{k: e[k] for k in ("max_rounds", "on_exhausted") if k in e}} for e in graph["edges"]]}


def pr_draft(graph: dict, spec: dict, *, lane: str = "loop-composer") -> dict:
    """What a pull request adding the graph carries: branch, title, body and files (the graph and its web fixture).
    Touches nothing."""
    name = graph["graph"].split("/")[0]
    file_name = f"{name}.json"
    rows = "\n".join(f"| `{n['id']}` | {n['kind']} | {n.get('check') or n.get('criteria') or n.get('action') or ''} |"
                     for n in graph["nodes"])
    body = (f"Adds the `{graph['graph']}` loop graph, composed by `loop-engine compose` from a structured "
            f"specification.\n\n**Goal.** {spec.get('goal', '')}\n\n| Node | Kind | Check, criteria or action |\n"
            f"|---|---|---|\n{rows}\n\n**Validation.** V01-V08: valid ({len(graph['nodes'])} nodes, "
            f"{len(graph['edges'])} edges). Graph sha256 `{sha256_hex(graph)}`.\n\nAfter merge, run "
            "`python3 -I scripts/sync_bundled_graphs.py` and update the bundled-graph counts.\n\n"
            f"Author-Lane: {lane}\n")
    return {"format": "loop-engine-pr-draft/v1", "branch": f"feat/loop-{name}"[:60],
            "title": f"feat: add the {name} loop graph", "body": body, "graph_sha256": sha256_hex(graph),
            "files": [{"path": f"services/loop-engine/graphs/{file_name}", "content": format_graph(graph)},
                      {"path": f"services/web/tests/fixtures/loop-graphs/{file_name}",
                       "content": json.dumps(topology_fixture(graph, file_name), indent=1, ensure_ascii=False) + "\n"}]}


Runner = Callable[..., Any]


def submit_pr(draft: dict, repo: str | Path, *, push: bool = False, confirm: bool = False,
              runner: Runner = subprocess.run) -> dict:
    """Put a draft on a new local branch of `repo` and commit it; push the branch only with push=True and
    confirm=True (never to the default branch). The git argv run, in order; `runner` is subprocess.run's shape."""
    if push and not confirm:
        raise ComposeError(["a push needs confirm=True as well: nothing was pushed"])
    branch = draft["branch"]
    if not re.fullmatch(r"(feat|fix|docs|chore|refactor|ci|test|revert)/[a-z0-9][a-z0-9-]{0,59}", branch):
        raise ComposeError(["the branch is <type>/<short-description>"])
    root = Path(repo)
    ran: list[list[str]] = []

    def git(*args: str) -> None:
        argv = ["git", "-C", str(root), *args]
        ran.append(argv)
        runner(argv, check=True, capture_output=True, shell=False, timeout=60)

    git("switch", "-c", branch)
    for item in draft["files"]:
        path = (root / item["path"]).resolve()
        if root.resolve() not in path.parents:
            raise ComposeError(["a file leads out of the repository"])
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(item["content"], encoding="utf-8")
        git("add", "--", item["path"])
    git("commit", "-m", draft["title"])
    if push:
        git("push", "-u", "origin", branch)
    return {"branch": branch, "pushed": push, "commands": ran}


__all__ = ["ComposeError", "compose", "format_graph", "pr_draft", "submit_pr", "topology_fixture", "write_graph"]
