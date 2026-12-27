"""Tests for loop_engine.taste_ontology Living Knowledge Graph projection."""

from __future__ import annotations

import pytest

from loop_engine.taste_ontology import (
    EDGE_CONSTRAINS,
    EDGE_DECIDED_BY,
    EDGE_PREFERS,
    project_preferences_to_graph,
)


def test_empty_payload_returns_empty_graph() -> None:
    graph = project_preferences_to_graph({}, default_recorded_at="2026-12-27T10:00:00Z")
    assert graph["facts"] == []
    assert graph["meta"] == {}
    assert graph["counts"] == {
        "nodes": 0,
        "edges": 0,
        "prefers": 0,
        "constrains": 0,
        "decided_by": 0,
        "superseded": 0,
    }


def test_non_dict_payload_raises() -> None:
    with pytest.raises(ValueError, match="dict"):
        project_preferences_to_graph(["not-a-dict"])  # type: ignore[arg-type]


def test_projects_likes_dislikes_and_constraints_with_provenance() -> None:
    payload = {
        "source": "preferences.yaml",
        "likes": [
            {
                "id": "like-1",
                "text": "Prefer concise tables over walls of text",
                "scope": "ui",
                "created_at": "2026-12-20T08:00:00Z",
                "route": "/facts",
                "element": "LivingGraph",
            }
        ],
        "dislikes": [
            {
                "id": "dislike-1",
                "text": "No unverified claims",
                "scope": "global",
                "created_at": "2026-12-21T09:00:00Z",
            }
        ],
        "active_constraints": [
            {
                "id": "constraint-1",
                "rule": "Strict FOSS only (STD-0006)",
                "scope": "platform",
                "last_triggered_at": "2026-12-26T12:00:00Z",
            }
        ],
        "retired_constraints": [
            {
                "id": "constraint-2",
                "rule": "Legacy rule",
                "scope": "platform",
                "last_triggered_at": "2026-12-01T00:00:00Z",
                "retired_at": "2026-12-25T00:00:00Z",
                "reason": "superseded by STD-0006",
            }
        ],
    }

    graph = project_preferences_to_graph(
        payload,
        actor="jon",
        default_recorded_at="2026-12-27T10:00:00Z",
    )

    facts = graph["facts"]
    meta = graph["meta"]
    counts = graph["counts"]

    assert counts["prefers"] == 2
    assert counts["constrains"] == 2
    assert counts["superseded"] == 1
    assert counts["decided_by"] == 6  # 4 actors + 1 route + 1 element
    assert counts["edges"] == len(facts) == 10
    assert counts["nodes"] == len(meta)

    predicates = {f["predicate"] for f in facts}
    assert predicates == {EDGE_PREFERS, EDGE_CONSTRAINS, EDGE_DECIDED_BY}

    # Verify Living Graph Fact schema compatibility
    for f in facts:
        assert f["fact_id"]
        assert f["subject_id"] in meta
        assert f["object_value"] in meta
        assert f["trust_grade"] == "sourced"
        assert f["source"] == "runtime"
        assert f["recorded_at"] == "2026-12-27T10:00:00Z"
        assert "asserted by jon" in f["evidence"]["notes"]
        assert f["evidence"]["source_kind"] == "preferences"

    retired = [f for f in facts if f["fact_id"] == "taste:constraint-2:constrains"][0]
    assert retired["superseded_at"] == "2026-12-25T00:00:00Z"
    assert retired["valid_to"] == "2026-12-25T00:00:00Z"
    assert "superseded by STD-0006" in retired["evidence"]["notes"]

    # Route and element provenance links exist
    decided_targets = {f["object_value"] for f in facts if f["predicate"] == EDGE_DECIDED_BY}
    assert "agent:jon" in decided_targets
    assert "system:route:/facts" in decided_targets
    assert "note:element:livinggraph" in decided_targets
