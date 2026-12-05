"""Traversal and reasoning over a list of facts (spec 0041). Pure, standard library only, deterministic.

Each fact is a dict with `fact_id`, `subject`, `predicate`, `object`, `trust_grade`, `source` (`notebook` or `runtime`)
and `active` (not superseded and still valid); any list will do, so the same functions read loop.runtime_facts alone or
the notebook's public.facts merged with it. Only active facts between two entities are edges: an object is an entity
when it is an ontology entity key or some fact's subject; any other object is a value and never a step on a path.

- `neighbors(facts, entity, depth)`: the entities within `depth` (1 or 2) edges either way, the edges among them, and
  the entity's own values;
- `shortest_path(facts, source, target, max_hops)`: breadth-first over the edges taken both ways, the fewest hops, ties
  broken by the neighbour's key, then the predicate, then the fact id, so the same facts always give the same path;
- `blast_radius(facts, entity, max_hops)`: what fails with `entity`. A dependency fact `X p Y` (p one of
  `DEPENDENCY_PREDICATES`: runs_on, reads, writes, depends_on, uses, blocked_by, includes) means X is hit when Y fails, so
  the walk goes from object to subject, hop by hop;
- `contradictions(facts, single_valued)`: each (subject, predicate) of a single-valued predicate with two or more
  different active objects.
"""

from __future__ import annotations

from collections import deque
from typing import Iterable

from .ontology import DEPENDENCY_PREDICATES, SINGLE_VALUED, parse_entity

MAX_DEPTH = 2
MAX_HOPS = 8
EDGE_FIELDS = ("fact_id", "subject", "predicate", "object", "trust_grade", "source")


def _kind(key: str) -> str | None:
    parsed = parse_entity(key)
    return parsed[0] if parsed else None


def _active(facts: Iterable[dict]) -> list[dict]:
    return [f for f in facts if f.get("active", True)]


def entity_edges(facts: Iterable[dict]) -> list[dict]:
    """The active facts whose object is an entity, sorted by fact id."""
    live = _active(facts)
    subjects = {f["subject"] for f in live}
    return sorted((f for f in live if f["object"] in subjects or parse_entity(f["object"]) is not None),
                  key=lambda f: f["fact_id"])


def _edge(f: dict, direction: str) -> dict:
    return {**{k: f.get(k) for k in EDGE_FIELDS}, "direction": direction}


def _adjacency(edges: list[dict]) -> dict[str, list[tuple[str, dict, str]]]:
    adj: dict[str, list[tuple[str, dict, str]]] = {}
    for f in edges:
        adj.setdefault(f["subject"], []).append((f["object"], f, "out"))
        adj.setdefault(f["object"], []).append((f["subject"], f, "in"))
    for items in adj.values():
        items.sort(key=lambda t: (t[0], t[1]["predicate"], t[1]["fact_id"]))
    return adj


def neighbors(facts: Iterable[dict], entity: str, depth: int = 1) -> dict:
    facts = list(facts)
    if type(depth) is not int or not 1 <= depth <= MAX_DEPTH:
        raise ValueError(f"depth is 1 to {MAX_DEPTH}")
    edges = entity_edges(facts)
    adj = _adjacency(edges)
    hops = {entity: 0}
    queue = deque([entity])
    while queue:
        at = queue.popleft()
        if hops[at] == depth:
            continue
        for other, _, _ in adj.get(at, []):
            if other not in hops:
                hops[other] = hops[at] + 1
                queue.append(other)
    shown = [f for f in edges if f["subject"] in hops and f["object"] in hops
             and min(hops[f["subject"]], hops[f["object"]]) < depth]
    linked = {f["fact_id"] for f in edges}
    values = sorted((f for f in _active(facts) if f["subject"] == entity and f["fact_id"] not in linked),
                    key=lambda f: (f["predicate"], f["object"], f["fact_id"]))
    return {
        "entity": entity,
        "kind": _kind(entity),
        "depth": depth,
        "found": entity in adj or bool(values),
        "nodes": [{"entity": k, "kind": _kind(k), "hops": h} for k, h in sorted(hops.items(), key=lambda t: (t[1], t[0]))],
        "edges": [_edge(f, "out" if f["subject"] == entity else "in" if f["object"] == entity else "between")
                  for f in shown],
        "values": [{k: f.get(k) for k in EDGE_FIELDS} for f in values],
    }


def shortest_path(facts: Iterable[dict], source: str, target: str, max_hops: int = 6) -> dict:
    if type(max_hops) is not int or not 1 <= max_hops <= MAX_HOPS:
        raise ValueError(f"max_hops is 1 to {MAX_HOPS}")
    adj = _adjacency(entity_edges(facts))
    out = {"source": source, "target": target, "max_hops": max_hops, "found": False, "hops": None, "path": []}
    if source == target:
        return {**out, "found": source in adj, "hops": 0 if source in adj else None}
    came: dict[str, tuple[str, dict, str]] = {}
    depth = {source: 0}
    queue = deque([source])
    while queue:
        at = queue.popleft()
        if at == target or depth[at] == max_hops:
            continue
        for other, f, way in adj.get(at, []):
            if other not in depth:
                depth[other] = depth[at] + 1
                came[other] = (at, f, way)
                queue.append(other)
    if target not in came:
        return out
    steps, at = [], target
    while at != source:
        prev, f, way = came[at]
        steps.append({"from": prev, "to": at, **_edge(f, "forward" if way == "out" else "backward")})
        at = prev
    steps.reverse()
    return {**out, "found": True, "hops": len(steps), "path": steps}


def blast_radius(facts: Iterable[dict], entity: str, max_hops: int = 4) -> dict:
    if type(max_hops) is not int or not 1 <= max_hops <= MAX_HOPS:
        raise ValueError(f"max_hops is 1 to {MAX_HOPS}")
    hit_by: dict[str, list[dict]] = {}
    for f in entity_edges(facts):
        if f["predicate"] in DEPENDENCY_PREDICATES:
            hit_by.setdefault(f["object"], []).append(f)
    for items in hit_by.values():
        items.sort(key=lambda f: (f["subject"], f["predicate"], f["fact_id"]))
    seen = {entity: 0}
    impacted: list[dict] = []
    queue = deque([entity])
    while queue:
        at = queue.popleft()
        if seen[at] == max_hops:
            continue
        for f in hit_by.get(at, []):
            if f["subject"] not in seen:
                seen[f["subject"]] = seen[at] + 1
                impacted.append({"entity": f["subject"], "kind": _kind(f["subject"]), "hops": seen[at] + 1,
                                 "via": {"predicate": f["predicate"], "object": at, "fact_id": f["fact_id"],
                                         "trust_grade": f.get("trust_grade"), "source": f.get("source")}})
                queue.append(f["subject"])
    impacted.sort(key=lambda i: (i["hops"], i["entity"]))
    return {"entity": entity, "kind": _kind(entity), "max_hops": max_hops, "count": len(impacted),
            "impacted": impacted, "predicates": list(DEPENDENCY_PREDICATES)}


def contradictions(facts: Iterable[dict], single_valued: Iterable[str] = SINGLE_VALUED) -> list[dict]:
    single = set(single_valued)
    groups: dict[tuple[str, str], list[dict]] = {}
    for f in _active(facts):
        if f["predicate"] in single:
            groups.setdefault((f["subject"], f["predicate"]), []).append(f)
    out = []
    for (subject, pred), items in sorted(groups.items()):
        if len({f["object"] for f in items}) < 2:
            continue
        values = sorted(items, key=lambda f: (f["object"], f["fact_id"]))
        out.append({"subject": subject, "predicate": pred, "objects": sorted({f["object"] for f in items}),
                    "facts": [{k: f.get(k) for k in (*EDGE_FIELDS, "recorded_at")} for f in values]})
    return out
