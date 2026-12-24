"""The graph format: its vocabulary, its JSON Schema and a typed model of a graph that passed the schema.

The JSON Schema below is the one source of truth for the format. `schemas/graph.schema.json` is its committed copy
(tests/test_schema.py fails when they differ), and the validator's V01 check evaluates it with `check_schema`, a small
evaluator for exactly the keywords this schema uses, so the format needs no third-party library at run time.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

FORMAT = "loop-engine-graph/v1"

NODE_KINDS = ("worker", "judge", "script", "diamond", "ask", "deliver", "abort")
TERMINAL_KINDS = ("deliver", "abort")
# Gates are the nodes that check a worker's output; a deliver is reachable from a worker only through one (V07).
GATE_KINDS = ("judge", "script")

VERDICTS = ("PASS", "FAIL", "BLOCKED", "ESCALATE", "YES", "NO")
# Routes an edge may name besides a verdict: OTHERWISE takes every verdict the node has no edge of its own for.
OTHERWISE = "OTHERWISE"

# What each kind of source may route on, and which of those must have an edge of their own (OTHERWISE never stands in
# for these). A missing optional verdict needs an OTHERWISE edge. Workers have one edge with no `on`.
ROUTES = {
    "judge": {"allowed": ("PASS", "FAIL", "BLOCKED", "ESCALATE"), "explicit": ("PASS",), "otherwise": True},
    "panel": {"allowed": ("PASS", "FAIL", "BLOCKED", "ESCALATE"), "explicit": ("PASS",), "otherwise": True},
    "script": {"allowed": ("PASS", "FAIL", "BLOCKED"), "explicit": ("PASS",), "otherwise": True},
    "diamond": {"allowed": ("YES", "NO"), "explicit": ("YES", "NO"), "otherwise": False},
    "ask": {"allowed": ("YES", "NO"), "explicit": ("YES", "NO"), "otherwise": False},
}

# Facts a diamond may test. The engine computes them from the diff (`git diff --name-only base..head`), never a model.
KNOWN_FACTS = (
    "touches.hosts",
    "touches.secrets",
    "touches.ci",
    "touches.migrations",
    "touches.foss_register",
)

# How a named connection is reached. Endpoints and credentials are bound at run time, outside the graph.
ADAPTERS = ("openai-compatible", "claude-code", "codex", "gemini")
MATURITY_LEVELS = ("verified", "experimental")

MAX_NODES = 256
MAX_EDGES = 1024
MAX_ROUNDS = 10
MAX_PANEL_JUDGES = 16
# A graph nests about 5 levels; the ceiling keeps every recursive walk far below Python's recursion limit.
MAX_DEPTH = 64

ID = r"^[a-z][a-z0-9_]{0,63}$"
NAME = r"^[a-z][a-z0-9-]{0,63}$"
MODEL = r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$"
# Spec 0040: a worker or judge may name the workbench agent whose model, provider, key and policy a live run uses.
AGENT = r"^[a-z0-9][a-z0-9_-]{0,63}$"
# Spec 0044: a judge the engine decides itself in a live run, from the runtime facts (graph_analyze.py), not a model.
ENGINES = ("blast_radius", "contradictions")


def _text(max_length: int) -> dict:
    return {"type": "string", "minLength": 1, "maxLength": max_length}


_ID = {"type": "string", "pattern": ID}
_DESCRIPTION = _text(500)


def _node(kind: str, required: tuple[str, ...] = (), **props: Any) -> dict:
    return {
        "type": "object",
        "properties": {"id": {"$ref": "#/$defs/id"}, "kind": {"const": kind}, "description": _DESCRIPTION, **props},
        "required": ["id", "kind", *required],
        "additionalProperties": False,
    }


JSON_SCHEMA: dict = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "loop-engine graph, " + FORMAT,
    "description": (
        "A declarative workflow graph for loop-engine (spec 0016). Routes are data; nodes name runtime connections, "
        "never endpoints or credentials. Generated from services/loop-engine/src/loop_engine/schema.py."
    ),
    "type": "object",
    "properties": {
        "format": {"const": FORMAT},
        "graph": {"type": "string", "pattern": r"^[a-z][a-z0-9-]{0,63}/v[0-9]{1,3}$"},
        "description": _DESCRIPTION,
        "maturity": {"enum": list(MATURITY_LEVELS)},
        "trigger": {
            "type": "object",
            "properties": {"schedule": {"type": "string", "pattern": r"^[0-9*/,-]+( [0-9*/,-]+){4}$"}},
            "required": ["schedule"],
            "additionalProperties": False,
        },
        "entry": {"$ref": "#/$defs/id"},
        "connections": {
            "type": "object",
            "propertyNames": {"pattern": NAME},
            "additionalProperties": {"$ref": "#/$defs/connection"},
            "minProperties": 1,
        },
        "nodes": {"type": "array", "items": {"$ref": "#/$defs/node"}, "minItems": 1, "maxItems": MAX_NODES},
        "panels": {"type": "array", "items": {"$ref": "#/$defs/panel"}, "maxItems": MAX_NODES},
        "edges": {"type": "array", "items": {"$ref": "#/$defs/edge"}, "maxItems": MAX_EDGES},
    },
    "required": ["format", "graph", "entry", "nodes", "edges"],
    "additionalProperties": False,
    "$defs": {
        "id": _ID,
        "connection": {
            "type": "object",
            "properties": {"adapter": {"enum": list(ADAPTERS)}, "description": _DESCRIPTION},
            "required": ["adapter"],
            "additionalProperties": False,
        },
        "runner": {
            "type": "object",
            "properties": {
                "connection": {"type": "string", "pattern": NAME},
                "model": {"type": "string", "pattern": MODEL},
            },
            "required": ["connection", "model"],
            "additionalProperties": False,
        },
        "node": {
            "oneOf": [
                {"$ref": "#/$defs/worker"},
                {"$ref": "#/$defs/judge"},
                {"$ref": "#/$defs/script"},
                {"$ref": "#/$defs/diamond"},
                {"$ref": "#/$defs/ask"},
                {"$ref": "#/$defs/deliver"},
                {"$ref": "#/$defs/abort"},
            ]
        },
        "agent": {"type": "string", "pattern": AGENT},
        "worker": _node("worker", ("runner",), runner={"$ref": "#/$defs/runner"}, agent={"$ref": "#/$defs/agent"}),
        "judge": _node(
            "judge", ("runner", "criteria"), runner={"$ref": "#/$defs/runner"}, criteria=_ID, agent={"$ref": "#/$defs/agent"},
            engine={"enum": list(ENGINES)},
        ),
        "script": _node("script", ("check",), check=_ID),
        "diamond": _node(
            "diamond",
            ("condition",),
            condition={
                "type": "object",
                "properties": {
                    "any": {"type": "array", "items": {"enum": list(KNOWN_FACTS)}, "minItems": 1, "uniqueItems": True},
                    "all": {"type": "array", "items": {"enum": list(KNOWN_FACTS)}, "minItems": 1, "uniqueItems": True},
                },
                "minProperties": 1,
                "maxProperties": 1,
                "additionalProperties": False,
            },
        ),
        "ask": _node(
            "ask",
            ("question",),
            question=_text(500),
            deadline_days={"type": "integer", "minimum": 1, "maximum": 30},
        ),
        "deliver": _node("deliver", ("action",), action=_ID),
        "abort": _node("abort", ("reason",), reason=_ID),
        "panel": {
            "type": "object",
            "properties": {
                "id": {"$ref": "#/$defs/id"},
                "description": _DESCRIPTION,
                "judges": {
                    "type": "array",
                    "items": {"$ref": "#/$defs/id"},
                    "minItems": 2,
                    "maxItems": MAX_PANEL_JUDGES,
                    "uniqueItems": True,
                },
                "join": {"enum": ["all", "quorum"]},
                "quorum": {"type": "integer"},
            },
            "required": ["id", "judges", "join"],
            "additionalProperties": False,
        },
        "edge": {
            "type": "object",
            "properties": {
                "from": {"$ref": "#/$defs/id"},
                "to": {"$ref": "#/$defs/id"},
                "on": {"enum": [*VERDICTS, OTHERWISE]},
                "max_rounds": {"type": "integer", "minimum": 1, "maximum": MAX_ROUNDS},
                "on_exhausted": {"$ref": "#/$defs/id"},
            },
            "required": ["from", "to"],
            "dependentRequired": {"max_rounds": ["on_exhausted"], "on_exhausted": ["max_rounds"]},
            "additionalProperties": False,
        },
    },
}


# --- A small evaluator for the keywords JSON_SCHEMA uses -------------------------------------------------------------

_TYPES = {
    "object": lambda v: isinstance(v, dict),
    "array": lambda v: isinstance(v, list),
    "string": lambda v: isinstance(v, str),
    "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "boolean": lambda v: isinstance(v, bool),
}


def json_pointer(path: tuple) -> str:
    return "".join("/" + str(p).replace("~", "~0").replace("/", "~1") for p in path) or "/"


def check_schema(value: Any, schema: dict | None = None, path: tuple = ()) -> list[tuple[str, str]]:
    """Return (JSON pointer, message) for every place `value` breaks `schema` (JSON_SCHEMA when not given)."""
    root = JSON_SCHEMA
    return _check(value, root if schema is None else schema, path, root)


def _resolve(schema: dict, root: dict) -> dict:
    while "$ref" in schema:
        schema = root["$defs"][schema["$ref"].removeprefix("#/$defs/")]
    return schema


def _check(value: Any, schema: dict, path: tuple, root: dict) -> list[tuple[str, str]]:
    schema = _resolve(schema, root)
    where = json_pointer(path)
    if "oneOf" in schema:
        # Every oneOf here is a node, told apart by its `kind` constant, so the error names the right kind's rules.
        branches = [_resolve(b, root) for b in schema["oneOf"]]
        kinds = {b["properties"]["kind"]["const"]: b for b in branches}
        if not isinstance(value, dict):
            return [(where, "must be an object")]
        kind = value.get("kind")
        if not isinstance(kind, str) or kind not in kinds:
            # The value is not repeated: whatever was written there could be a pasted secret (V08).
            return [(json_pointer(path + ("kind",)), f"kind must be one of {', '.join(kinds)}")]
        return _check(value, kinds[kind], path, root)
    if "const" in schema and value != schema["const"]:
        return [(where, f"must be {schema['const']!r}")]
    if "enum" in schema and value not in schema["enum"]:
        return [(where, f"must be one of {', '.join(map(str, schema['enum']))}")]
    kind = schema.get("type")
    if kind and not _TYPES[kind](value):
        return [(where, f"must be of type {kind}")]
    errors: list[tuple[str, str]] = []
    if isinstance(value, str):
        if len(value) < schema.get("minLength", 0):
            errors.append((where, "must not be empty"))
        if len(value) > schema.get("maxLength", len(value)):
            errors.append((where, f"must be at most {schema['maxLength']} characters"))
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errors.append((where, f"must match {schema['pattern']}"))
    if isinstance(value, int) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append((where, f"must be at least {schema['minimum']}"))
        if "maximum" in schema and value > schema["maximum"]:
            errors.append((where, f"must be at most {schema['maximum']}"))
    if isinstance(value, list):
        if len(value) < schema.get("minItems", 0):
            errors.append((where, f"must have at least {schema['minItems']} items"))
        if len(value) > schema.get("maxItems", len(value)):
            errors.append((where, f"must have at most {schema['maxItems']} items"))
        if schema.get("uniqueItems") and len({repr(v) for v in value}) != len(value):
            errors.append((where, "items must be unique"))
        if "items" in schema:
            for i, item in enumerate(value):
                errors += _check(item, schema["items"], path + (i,), root)
    if isinstance(value, dict):
        props = schema.get("properties", {})
        for name in schema.get("required", []):
            if name not in value:
                errors.append((where, f"missing required field {name!r}"))
        for name, needs in schema.get("dependentRequired", {}).items():
            if name in value:
                errors += [(where, f"{name!r} needs {n!r}") for n in needs if n not in value]
        if len(value) < schema.get("minProperties", 0):
            errors.append((where, f"must have at least {schema['minProperties']} field(s)"))
        if len(value) > schema.get("maxProperties", len(value)):
            errors.append((where, f"must have at most {schema['maxProperties']} field(s)"))
        extra = schema.get("additionalProperties", True)
        for name, item in value.items():
            if "propertyNames" in schema:
                errors += _check(name, {"type": "string", **schema["propertyNames"]}, path + (name,), root)
            if name in props:
                errors += _check(item, props[name], path + (name,), root)
            elif extra is False:
                errors.append((json_pointer(path + (name,)), f"unknown field {name!r}"))
            elif isinstance(extra, dict):
                errors += _check(item, extra, path + (name,), root)
    return errors


# --- The typed model, built only from data that passed check_schema --------------------------------------------------


@dataclass(frozen=True)
class Runner:
    connection: str
    model: str


@dataclass(frozen=True)
class Node:
    id: str
    kind: str
    index: int
    runner: Runner | None = None
    agent: str | None = None


@dataclass(frozen=True)
class Panel:
    id: str
    index: int
    judges: tuple[str, ...]
    join: str
    quorum: int | None


@dataclass(frozen=True)
class Edge:
    index: int
    source: str
    target: str
    on: str | None
    max_rounds: int | None
    on_exhausted: str | None


@dataclass
class Graph:
    name: str
    entry: str
    connections: dict[str, str]
    nodes: dict[str, Node] = field(default_factory=dict)
    panels: dict[str, Panel] = field(default_factory=dict)
    edges: list[Edge] = field(default_factory=list)

    @classmethod
    def from_data(cls, data: dict) -> Graph:
        graph = cls(
            name=data["graph"],
            entry=data["entry"],
            connections={k: v["adapter"] for k, v in data.get("connections", {}).items()},
        )
        for i, n in enumerate(data["nodes"]):
            runner = Runner(n["runner"]["connection"], n["runner"]["model"]) if "runner" in n else None
            graph.nodes.setdefault(n["id"], Node(n["id"], n["kind"], i, runner, n.get("agent")))
        for i, p in enumerate(data.get("panels", [])):
            graph.panels.setdefault(p["id"], Panel(p["id"], i, tuple(p["judges"]), p["join"], p.get("quorum")))
        for i, e in enumerate(data["edges"]):
            graph.edges.append(Edge(i, e["from"], e["to"], e.get("on"), e.get("max_rounds"), e.get("on_exhausted")))
        return graph

    def kind(self, vertex: str) -> str | None:
        """The kind of a node, "panel" for a panel, None for a name that is neither."""
        if vertex in self.nodes:
            return self.nodes[vertex].kind
        return "panel" if vertex in self.panels else None

    def panel_members(self) -> set[str]:
        return {j for p in self.panels.values() for j in p.judges}
