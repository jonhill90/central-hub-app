"""The published JSON Schema is the one in schema.py, is a valid draft 2020-12 schema, and agrees with the
validator's own V01 evaluator: jsonschema (a dev-only dependency) accepts every starter graph and rejects every V01
case that a JSON Schema can express. Unique ids cannot be expressed in JSON Schema, so only the validator checks
them."""

import json

import pytest
from conftest import GRAPHS, SERVICE, mutate
from jsonschema import Draft202012Validator
from test_validator import V01_CASES, V02_CASES, V06_CASES

from loop_engine.schema import JSON_SCHEMA, NODE_KINDS, check_schema

PUBLISHED = SERVICE / "schemas" / "graph.schema.json"
ONLY_THE_VALIDATOR = {"duplicate node id", "panel id clashing with a node id"}


def published() -> dict:
    return json.loads(PUBLISHED.read_text(encoding="utf-8"))


def test_published_schema_is_the_generated_one():
    # Regenerate with: PYTHONPATH=src python -m loop_engine schema > schemas/graph.schema.json
    assert PUBLISHED.read_text(encoding="utf-8") == json.dumps(JSON_SCHEMA, indent=2) + "\n"


def test_published_schema_is_valid_draft_2020_12():
    Draft202012Validator.check_schema(published())


def test_schema_names_the_seven_node_kinds():
    kinds = [published()["$defs"][k]["properties"]["kind"]["const"] for k in NODE_KINDS]
    assert kinds == ["worker", "judge", "script", "diamond", "ask", "deliver", "abort"]


@pytest.mark.parametrize("path", GRAPHS, ids=lambda p: p.stem)
def test_jsonschema_accepts_starter_graphs(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    assert list(Draft202012Validator(published()).iter_errors(data)) == []
    assert check_schema(data) == []


@pytest.mark.parametrize("case", sorted(set(V01_CASES) - ONLY_THE_VALIDATOR))
def test_jsonschema_rejects_what_v01_rejects(case):
    name, change = V01_CASES[case]
    data = mutate(name, change)
    assert list(Draft202012Validator(published()).iter_errors(data)) != []
    assert check_schema(data) != []


@pytest.mark.parametrize("case", sorted(V02_CASES))
def test_graph_rules_are_beyond_the_schema(case):
    # References (V02) and routing (V06) are graph rules: the schema accepts them, the later checks do not.
    data = mutate("pr-review-loop", V02_CASES[case])
    assert list(Draft202012Validator(published()).iter_errors(data)) == []
    assert check_schema(data) == []


@pytest.mark.parametrize("case", sorted(V06_CASES))
def test_routing_rules_are_beyond_the_schema(case):
    name, change = V06_CASES[case]
    data = mutate(name, change)
    assert list(Draft202012Validator(published()).iter_errors(data)) == []
