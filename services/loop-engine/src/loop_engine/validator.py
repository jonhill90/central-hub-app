"""The static pre-flight validator: every check runs on the graph file alone, before any agent starts.

It reads no network, database, model or environment; it only reads the file it is given. Each diagnostic has a fixed
code (spec 0016):

    V01  schema: structure, types, required and unknown fields, node kinds, unique ids
    V02  references: the entry, every edge end, every panel member and every runner connection names something real
    V03  every node and panel is reachable from the entry
    V04  every node can reach a deliver or an abort (no dead ends)
    V05  every cycle, on_exhausted routes included, passes an edge with max_rounds, so every run is finite
    V06  verdicts are routed exhaustively, once each; joins and quorums are valid
    V07  no self-verification: a worker reaches a deliver only through a judge or script gate, never judged by itself
    V08  no secret-looking literal anywhere in the file

V08 always runs. When V01 or V02 fails, the graph is not well formed, so V03 to V07 are not run.
"""

from __future__ import annotations

import json
import re
from collections import deque
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any

from .schema import (
    GATE_KINDS,
    MAX_DEPTH,
    OTHERWISE,
    ROUTES,
    TERMINAL_KINDS,
    Edge,
    Graph,
    json_pointer,
    check_schema,
)

CODES = {
    "V01": "schema",
    "V02": "references",
    "V03": "reachable from the entry",
    "V04": "reaches a terminal",
    "V05": "bounded cycles",
    "V06": "verdicts routed",
    "V07": "no self-verification",
    "V08": "no secret literals",
}


@dataclass(frozen=True, order=True)
class ValidationError:
    code: str
    path: str
    message: str
    node: str | None = None
    edge: int | None = None

    def to_dict(self) -> dict:
        return asdict(self)

    def __str__(self) -> str:
        where = self.path
        if self.node is not None:
            where += f" [node {self.node}]"
        if self.edge is not None:
            where += f" [edge {self.edge}]"
        return f"{self.code} {where}: {self.message}"


# --- V08: secret-looking literals ------------------------------------------------------------------------------------

SECRET_PATTERNS = (
    ("API key (sk-)", re.compile(r"\bsk-[A-Za-z0-9_-]{16,}")),
    ("GitHub token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}")),
    ("GitLab token", re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}")),
    ("Slack token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}")),
    ("AWS access key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("private key", re.compile(r"BEGIN (?:[A-Z0-9]+ )*PRIVATE\s+KEY")),
    ("JSON web token", re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*")),
    ("bearer token", re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/-]{16,}")),
    (
        "credential assignment",
        re.compile(
            r"(?i)\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)\s*[=:]\s*\S"
        ),
    ),
    ("credentials in a URL", re.compile(r"\b[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s@]+@")),
)


def find_secrets(data: Any, path: tuple = ()) -> list[ValidationError]:
    """V08: every key and string value that looks like a secret. The value itself is never repeated in the message."""
    found: list[ValidationError] = []
    if isinstance(data, dict):
        for key, value in data.items():
            if isinstance(key, str):  # a key that is not a string (possible only from Python, not JSON) is V01's
                found += _secret_in(key, path + (key,), "field name")
            found += find_secrets(value, path + (key,))
    elif isinstance(data, list):
        for i, value in enumerate(data):
            found += find_secrets(value, path + (i,))
    elif isinstance(data, str):
        found += _secret_in(data, path, "value")
    return found


def _secret_in(text: str, path: tuple, what: str) -> list[ValidationError]:
    for label, pattern in SECRET_PATTERNS:
        if pattern.search(text):
            return [
                ValidationError(
                    "V08",
                    json_pointer(path),
                    f"{what} looks like a secret ({label}); a graph names a connection, never a credential",
                )
            ]
    return []


# --- Loading ---------------------------------------------------------------------------------------------------------


def _no_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict:
    seen: dict = {}
    for key, value in pairs:
        if key in seen:
            raise ValueError(f"duplicate field {key!r}")
        seen[key] = value
    return seen


def _no_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def parse_graph(text: str) -> tuple[Any, list[ValidationError]]:
    """Parse JSON strictly: a duplicate field, NaN or Infinity is a V01 error, not a silent last-one-wins."""
    try:
        return json.loads(text, object_pairs_hook=_no_duplicate_keys, parse_constant=_no_constant), []
    except RecursionError:
        return None, [ValidationError("V01", "/", f"not valid JSON: nested deeper than {MAX_DEPTH} levels")]
    except ValueError as exc:  # json.JSONDecodeError is a ValueError
        # A duplicate field's name is in the message, so it is redacted like every other diagnostic.
        return None, [_redacted(ValidationError("V01", "/", f"not valid JSON: {exc}"))]


def load_file(path: str | Path) -> tuple[Any, list[ValidationError]]:
    """Read and parse one graph file; an unreadable file is a V01 error naming the failure, never raised."""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        return None, [ValidationError("V01", "/", f"cannot read the file: {exc.__class__.__name__}")]
    return parse_graph(text)


def validate_file(path: str | Path) -> list[ValidationError]:
    data, errors = load_file(path)
    return errors if errors else validate_graph(data)


# --- The checks ------------------------------------------------------------------------------------------------------


def validate_graph(data: Any) -> list[ValidationError]:
    """Run every check on parsed graph data; an empty list means the graph is valid."""
    return sorted(_redacted(e) for e in _run_checks(data))


def _too_deep(data: Any) -> bool:
    """True when containers nest deeper than MAX_DEPTH; walked without recursion, before any recursive check."""
    stack = [(data, 1)]
    while stack:
        value, depth = stack.pop()
        if isinstance(value, (dict, list)):
            if depth > MAX_DEPTH:
                return True
            stack += [(v, depth + 1) for v in (value.values() if isinstance(value, dict) else value)]
    return False


def _run_checks(data: Any) -> list[ValidationError]:
    if _too_deep(data):
        return [ValidationError("V01", "/", f"nested deeper than {MAX_DEPTH} levels")]
    errors = find_secrets(data)
    structural = [ValidationError("V01", where, message) for where, message in check_schema(data)]
    if not structural:
        structural = _unique_ids(data)
    if structural:
        return errors + structural
    graph = Graph.from_data(data)
    references = _references(graph)
    if references:
        return errors + references
    succ = _successors(graph)
    errors += _reachable(graph, succ)
    errors += _terminates(graph, succ)
    errors += _bounded_cycles(graph, succ)
    errors += _routes(graph)
    errors += _no_self_verification(graph, succ)
    return errors


def _redact(text: str) -> str:
    for _, pattern in SECRET_PATTERNS:
        text = re.sub(pattern.pattern + r"\S*", "[redacted]", text)
    return text


def _redacted(error: ValidationError) -> ValidationError:
    """Messages and paths name ids and field names from the file; any of them that looks like a secret is replaced,
    so a diagnostic never prints what V08 found. A path is redacted one unescaped segment at a time, because its
    escaping (`/` as `~1`) would hide a URL from the patterns."""
    segments = [s.replace("~1", "/").replace("~0", "~") for s in error.path.split("/")]
    path = "/".join(_redact(s).replace("~", "~0").replace("/", "~1") for s in segments)
    node = None if error.node is None else _redact(error.node)
    return replace(error, message=_redact(error.message), path=path, node=node)


def _unique_ids(data: dict) -> list[ValidationError]:
    errors = []
    seen: dict[str, str] = {}
    items = [("nodes", i, n) for i, n in enumerate(data["nodes"])]
    items += [("panels", i, p) for i, p in enumerate(data.get("panels", []))]
    for group, i, item in items:
        where = f"/{group}/{i}/id"
        if item["id"] in seen:
            errors.append(
                ValidationError("V01", where, f"id {item['id']!r} is already used at {seen[item['id']]}", item["id"])
            )
        else:
            seen[item["id"]] = where
    return errors


def _edge_error(code: str, edge: Edge, message: str, field: str = "") -> ValidationError:
    path = f"/edges/{edge.index}" + (f"/{field}" if field else "")
    return ValidationError(code, path, f"{edge.source} -> {edge.target}: {message}", edge.source, edge.index)


def _node_path(graph: Graph, vertex: str) -> str:
    if vertex in graph.nodes:
        return f"/nodes/{graph.nodes[vertex].index}"
    return f"/panels/{graph.panels[vertex].index}"


def _references(graph: Graph) -> list[ValidationError]:
    errors = []
    members = graph.panel_members()
    kind = graph.kind(graph.entry)
    if kind is None:
        errors.append(ValidationError("V02", "/entry", f"entry {graph.entry!r} names no node or panel"))
    elif kind in TERMINAL_KINDS:
        errors.append(ValidationError("V02", "/entry", f"entry {graph.entry!r} is a {kind}; nothing would run"))
    elif graph.entry in members:
        errors.append(ValidationError("V02", "/entry", f"entry {graph.entry!r} is a panel member; enter its panel"))
    for edge in graph.edges:
        for name, value in (("from", edge.source), ("to", edge.target), ("on_exhausted", edge.on_exhausted)):
            if value is not None and graph.kind(value) is None:
                errors.append(_edge_error("V02", edge, f"{name} {value!r} names no node or panel", name))
    for panel in graph.panels.values():
        for i, judge in enumerate(panel.judges):
            if graph.kind(judge) != "judge":
                errors.append(
                    ValidationError(
                        "V02",
                        f"/panels/{panel.index}/judges/{i}",
                        f"panel member {judge!r} is not a judge node",
                        panel.id,
                    )
                )
    for node in graph.nodes.values():
        if node.runner and node.runner.connection not in graph.connections:
            errors.append(
                ValidationError(
                    "V02",
                    f"/nodes/{node.index}/runner/connection",
                    f"connection {node.runner.connection!r} is not declared in connections",
                    node.id,
                )
            )
    return errors


def _vertices(graph: Graph) -> list[str]:
    return [*graph.nodes, *graph.panels]


def _successors(graph: Graph) -> dict[str, list[str]]:
    """Where the run can go from each node or panel: every edge's target, and its on_exhausted escape."""
    succ: dict[str, list[str]] = {v: [] for v in _vertices(graph)}
    for edge in graph.edges:
        succ[edge.source].append(edge.target)
        if edge.on_exhausted is not None:
            succ[edge.source].append(edge.on_exhausted)
    return succ


def _reach(start: list[str], succ: dict[str, list[str]], graph: Graph, stop: tuple[str, ...] = ()) -> set[str]:
    """Every vertex reachable from `start`; a panel reaches its judges; kinds in `stop` are reached but not left."""
    seen = set(start)
    queue = deque(start)
    while queue:
        v = queue.popleft()
        if graph.kind(v) in stop:
            continue
        nexts = list(succ[v]) + (list(graph.panels[v].judges) if v in graph.panels else [])
        for w in nexts:
            if w not in seen:
                seen.add(w)
                queue.append(w)
    return seen


def _reach_order(entry: str, succ: dict[str, list[str]]) -> list[str]:
    seen = {entry: None}
    queue = deque([entry])
    while queue:
        for w in succ[queue.popleft()]:
            if w not in seen:
                seen[w] = None
                queue.append(w)
    return list(seen)


def _reachable(graph: Graph, succ: dict[str, list[str]]) -> list[ValidationError]:
    seen = _reach([graph.entry], succ, graph)
    return [
        ValidationError("V03", _node_path(graph, v), f"{v!r} cannot be reached from the entry {graph.entry!r}", v)
        for v in _vertices(graph)
        if v not in seen
    ]


def _terminates(graph: Graph, succ: dict[str, list[str]]) -> list[ValidationError]:
    pred: dict[str, list[str]] = {v: [] for v in succ}
    for v, nexts in succ.items():
        for w in nexts:
            pred[w].append(v)
    done = {v for v in succ if graph.kind(v) in TERMINAL_KINDS}
    queue = deque(done)
    while queue:
        for v in pred[queue.popleft()]:
            if v not in done:
                done.add(v)
                queue.append(v)
    members = graph.panel_members()
    return [
        ValidationError("V04", _node_path(graph, v), f"{v!r} cannot reach a deliver or an abort node (a dead end)", v)
        for v in _vertices(graph)
        if v not in done and v not in members
    ]


def _components(succ: dict[str, list[str]]) -> list[set[str]]:
    """Strongly connected components (Tarjan), iterative so graph size never meets the recursion limit."""
    index: dict[str, int] = {}
    low: dict[str, int] = {}
    stack: list[str] = []
    on_stack: set[str] = set()
    result: list[set[str]] = []
    counter = 0
    for root in succ:
        if root in index:
            continue
        work = [(root, iter(succ[root]))]
        index[root] = low[root] = counter
        counter += 1
        stack.append(root)
        on_stack.add(root)
        while work:
            v, children = work[-1]
            for w in children:
                if w not in index:
                    index[w] = low[w] = counter
                    counter += 1
                    stack.append(w)
                    on_stack.add(w)
                    work.append((w, iter(succ[w])))
                    break
                if w in on_stack:
                    low[v] = min(low[v], index[w])
            else:
                work.pop()
                if work:
                    low[work[-1][0]] = min(low[work[-1][0]], low[v])
                if low[v] == index[v]:
                    component = set()
                    while True:
                        w = stack.pop()
                        on_stack.discard(w)
                        component.add(w)
                        if w == v:
                            break
                    result.append(component)
    return result


def _find_cycle(order: list[str], vertices: set[str], edges: list[tuple[str, str]]) -> list[str] | None:
    """One cycle among `edges` inside `vertices`, or None when they are acyclic. The search starts from the vertex
    met first in `order` (run order from the entry) and follows edges in file order, so the cycle's last step is the
    loop-back edge as the graph's author wrote it."""
    succ: dict[str, list[str]] = {v: [] for v in vertices}
    for source, target in edges:
        succ[source].append(target)
    state: dict[str, int] = {}
    for root in (v for v in order if v in vertices):
        if root in state:
            continue
        path = [root]
        state[root] = 1
        work = [iter(succ[root])]
        while work:
            for w in work[-1]:
                if state.get(w) == 1:
                    return path[path.index(w) :] + [w]
                if w not in state:
                    state[w] = 1
                    path.append(w)
                    work.append(iter(succ[w]))
                    break
            else:
                state[path.pop()] = 2
                work.pop()
    return None


def _bounded_cycles(graph: Graph, succ: dict[str, list[str]]) -> list[ValidationError]:
    """Every cycle must pass through at least one edge with max_rounds, counting each on_exhausted route as an
    unbounded edge (it can be taken any number of times). This is what makes a run finite: a bounded edge is taken
    at most max_rounds times, so once the bounds are spent a run could only go on forever around a cycle of unbounded
    edges and escape routes, and there is none."""
    errors = []
    component_of: dict[str, int] = {}
    cyclic: list[set[str]] = []
    for component in _components(succ):
        is_cycle = len(component) > 1 or any(v in succ[v] for v in component)
        if is_cycle:
            cyclic.append(component)
        for v in component:
            component_of[v] = len(cyclic) - 1 if is_cycle else -1
    # Run order: breadth-first from the entry, then anything unreachable, so cycles are reported as a run meets them.
    order = list(dict.fromkeys([*_reach_order(graph.entry, succ), *sorted(succ)]))
    for edge in graph.edges:
        if edge.max_rounds is not None and (
            component_of[edge.source] < 0 or component_of[edge.target] != component_of[edge.source]
        ):
            errors.append(_edge_error("V05", edge, "max_rounds is set on an edge that closes no cycle", "max_rounds"))
    # The unbounded moves: every edge without max_rounds, and every bounded edge's escape to its on_exhausted.
    moves = [(e, e.target, "") for e in graph.edges if e.max_rounds is None]
    moves += [(e, e.on_exhausted, "on_exhausted") for e in graph.edges if e.max_rounds is not None]
    for i, component in enumerate(cyclic):
        inside = [m for m in moves if component_of[m[0].source] == i and component_of[m[1]] == i]
        cycle = _find_cycle(order, component, [(m[0].source, m[1]) for m in inside])
        if cycle:
            edge, _, field = next(m for m in inside if m[0].source == cycle[-2] and m[1] == cycle[-1])
            how = " (through on_exhausted)" if field else ""
            errors.append(
                _edge_error(
                    "V05",
                    edge,
                    "unbounded cycle " + " -> ".join(cycle) + how + ": every cycle needs an edge with max_rounds, "
                    "and an on_exhausted that does not lead back around it",
                    field,
                )
            )
    return errors


def _routes(graph: Graph) -> list[ValidationError]:
    errors = []
    members = graph.panel_members()
    by_source: dict[str, list[Edge]] = {v: [] for v in _vertices(graph)}
    for edge in graph.edges:
        by_source[edge.source].append(edge)
        kind = graph.kind(edge.source)
        if kind in TERMINAL_KINDS:
            errors.append(_edge_error("V06", edge, f"a {kind} node ends the run and has no outgoing edges"))
        elif edge.source in members:
            errors.append(_edge_error("V06", edge, "a panel member routes through its panel, not its own edges"))
        elif kind == "worker":
            if edge.on is not None:
                errors.append(_edge_error("V06", edge, "a worker's edge takes no verdict ('on')", "on"))
        elif edge.on is None:
            errors.append(_edge_error("V06", edge, f"a {kind}'s edge must name the verdict it routes ('on')"))
        elif edge.on not in ROUTES[kind]["allowed"] and not (edge.on == OTHERWISE and ROUTES[kind]["otherwise"]):
            allowed = list(ROUTES[kind]["allowed"]) + ([OTHERWISE] if ROUTES[kind]["otherwise"] else [])
            errors.append(
                _edge_error("V06", edge, f"a {kind} cannot route {edge.on}; it routes {', '.join(allowed)}", "on")
            )
        for name, value in (("to", edge.target), ("on_exhausted", edge.on_exhausted)):
            if value in members:
                errors.append(_edge_error("V06", edge, f"{name} {value!r} is a panel member; route to its panel", name))
    for vertex, edges in by_source.items():
        kind = graph.kind(vertex)
        if vertex in members or kind in TERMINAL_KINDS:
            continue
        path = _node_path(graph, vertex)
        if kind == "worker":
            if len(edges) > 1:
                errors.append(
                    ValidationError("V06", path, f"worker {vertex!r} has {len(edges)} edges; it has one", vertex)
                )
            continue
        seen: set[str] = set()
        for edge in edges:
            if edge.on in seen:
                errors.append(
                    _edge_error("V06", edge, f"{vertex!r} already routes {edge.on}; a route is ambiguous", "on")
                )
            seen.add(edge.on)
        rules = ROUTES[kind]
        missing = [v for v in rules["explicit"] if v not in seen]
        if OTHERWISE not in seen:
            missing += [v for v in rules["allowed"] if v not in seen and v not in missing]
        if missing:
            hint = f" or add an {OTHERWISE} edge" if rules["otherwise"] and OTHERWISE not in seen else ""
            errors.append(
                ValidationError(
                    "V06",
                    path,
                    f"{kind} {vertex!r} does not route {', '.join(missing)}: add an edge for each{hint}",
                    vertex,
                )
            )
    for panel in graph.panels.values():
        path = f"/panels/{panel.index}"
        if panel.join == "quorum":
            if panel.quorum is None:
                errors.append(ValidationError("V06", path, "join 'quorum' needs a quorum number", panel.id))
            elif not 1 <= panel.quorum <= len(panel.judges):
                errors.append(
                    ValidationError(
                        "V06",
                        path + "/quorum",
                        f"quorum {panel.quorum} must be between 1 and the panel's {len(panel.judges)} judges",
                        panel.id,
                    )
                )
        elif panel.quorum is not None:
            errors.append(ValidationError("V06", path + "/quorum", "quorum is set but join is 'all'", panel.id))
    return errors


def _no_self_verification(graph: Graph, succ: dict[str, list[str]]) -> list[ValidationError]:
    errors = []
    gates = (*GATE_KINDS, "panel")
    workers = [n for n in graph.nodes.values() if n.kind == "worker"]
    for worker in workers:
        # Walk on from the worker without passing any gate; a deliver found that way ships unchecked work.
        seen = _reach(list(succ[worker.id]), succ, graph, stop=gates)
        for v in sorted(seen):
            if graph.kind(v) == "deliver":
                errors.append(
                    ValidationError(
                        "V07",
                        f"/nodes/{worker.index}",
                        f"worker {worker.id!r} reaches deliver {v!r} without passing a judge or script gate",
                        worker.id,
                    )
                )
    for judge in (n for n in graph.nodes.values() if n.kind == "judge"):
        for worker in workers:
            if judge.runner == worker.runner:
                errors.append(
                    ValidationError(
                        "V07",
                        f"/nodes/{judge.index}/runner",
                        f"judge {judge.id!r} runs on the same connection and model as worker {worker.id!r}; "
                        "a builder never verifies its own work",
                        judge.id,
                    )
                )
    return errors


def summary(data: dict) -> dict:
    """Counts for a valid graph, shown by the CLI."""
    graph = Graph.from_data(data)
    bounded = [e for e in graph.edges if e.max_rounds is not None]
    return {
        "nodes": len(graph.nodes),
        "panels": len(graph.panels),
        "edges": len(graph.edges),
        "bounded_edges": len(bounded),
        "max_rounds_total": sum(e.max_rounds or 0 for e in bounded),
    }
