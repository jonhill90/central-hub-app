"""Project ``loop.preferences`` into provenance-backed Living Knowledge Graph nodes and edges.

Pure, deterministic projection matching ``services/web/src/lib/living-graph.ts`` so Taste
(likes, dislikes, active/retired constraints) and Ontology share one graph model with
``PREFERS``, ``CONSTRAINS``, and ``DECIDED_BY`` edges.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

EDGE_PREFERS = "PREFERS"
EDGE_CONSTRAINS = "CONSTRAINS"
EDGE_DECIDED_BY = "DECIDED_BY"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _norm_id_part(value: str) -> str:
    return value.strip().lower().replace(" ", "_")[:64] or "global"


def _clip_label(text: str, limit: int = 48) -> str:
    s = " ".join(str(text or "").split())
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


def _make_fact(
    *,
    fact_id: str,
    subject_id: str,
    predicate: str,
    object_value: str,
    observed_at: str,
    recorded_at: str,
    source_ref: str,
    actor: str,
    valid_to: str | None = None,
    superseded_at: str | None = None,
    trust_grade: str = "sourced",
    notes: str | None = None,
) -> dict[str, Any]:
    note_suffix = f"asserted by {actor}"
    full_notes = f"{notes}; {note_suffix}" if notes else note_suffix
    return {
        "fact_id": fact_id,
        "subject_id": subject_id,
        "predicate": predicate,
        "object_value": object_value,
        "trust_grade": trust_grade,
        "source": "runtime",
        "valid_from": observed_at,
        "valid_to": valid_to,
        "recorded_at": recorded_at,
        "superseded_at": superseded_at,
        "evidence": {
            "source_kind": "preferences",
            "source_ref": source_ref,
            "observed_at": observed_at,
            "notes": full_notes,
        },
    }


def project_preferences_to_graph(
    payload: dict[str, Any],
    *,
    actor: str = "owner",
    default_recorded_at: str | None = None,
) -> dict[str, Any]:
    """Project a ``PreferencesStore.get_payload()`` dict into Living Graph ``facts`` + ``meta``.

    Edge semantics:
    - ``PREFERS``: ``scope:<scope>`` -> ``pref:<id>`` for likes and dislikes (polarity in notes/meta).
    - ``CONSTRAINS``: ``pref:<id>`` -> ``scope:<scope>`` for active and retired constraints
      (retired constraints carry ``valid_to`` and ``superseded_at``).
    - ``DECIDED_BY``: ``pref:<id>`` -> ``agent:<actor>`` (and optional ``route:<route>`` /
      ``element:<element>`` provenance links) so every node traces back to its decision source.
    """
    if not isinstance(payload, dict):
        raise ValueError("payload must be a dict")

    now_iso = default_recorded_at or _utc_now_iso()
    source_name = str(payload.get("source") or "preferences.yaml")
    actor_id = f"agent:{_norm_id_part(actor)}"

    facts: list[dict[str, Any]] = []
    meta: dict[str, dict[str, str]] = {}
    counts = {
        "prefers": 0,
        "constrains": 0,
        "decided_by": 0,
        "superseded": 0,
    }

    def ensure_meta(entity_id: str, label: str, kind: str) -> None:
        if entity_id not in meta:
            meta[entity_id] = {"label": _clip_label(label), "kind": kind}

    def add_decided_by(item_id: str, pref_node: str, item: dict[str, Any], observed_at: str, ref: str) -> None:
        ensure_meta(actor_id, actor, "agent")
        facts.append(
            _make_fact(
                fact_id=f"taste:{item_id}:decided_by:actor",
                subject_id=pref_node,
                predicate=EDGE_DECIDED_BY,
                object_value=actor_id,
                observed_at=observed_at,
                recorded_at=now_iso,
                source_ref=ref,
                actor=actor,
                notes=f"source={source_name}",
            )
        )
        counts["decided_by"] += 1

        route = str(item.get("route") or "").strip()
        if route:
            route_node = f"system:route:{_norm_id_part(route)}"
            ensure_meta(route_node, route, "system")
            facts.append(
                _make_fact(
                    fact_id=f"taste:{item_id}:decided_by:route",
                    subject_id=pref_node,
                    predicate=EDGE_DECIDED_BY,
                    object_value=route_node,
                    observed_at=observed_at,
                    recorded_at=now_iso,
                    source_ref=ref,
                    actor=actor,
                    notes=f"route={route}",
                )
            )
            counts["decided_by"] += 1

        element = str(item.get("element") or "").strip()
        if element:
            el_node = f"note:element:{_norm_id_part(element)}"
            ensure_meta(el_node, element, "note")
            facts.append(
                _make_fact(
                    fact_id=f"taste:{item_id}:decided_by:element",
                    subject_id=pref_node,
                    predicate=EDGE_DECIDED_BY,
                    object_value=el_node,
                    observed_at=observed_at,
                    recorded_at=now_iso,
                    source_ref=ref,
                    actor=actor,
                    notes=f"element={element}",
                )
            )
            counts["decided_by"] += 1

    # 1. Likes & dislikes -> PREFERS edges
    for bucket, polarity in (("likes", "like"), ("dislikes", "dislike")):
        for item in payload.get(bucket) or []:
            if not isinstance(item, dict):
                continue
            item_id = str(item.get("id") or "").strip()
            if not item_id:
                continue
            scope = _norm_id_part(str(item.get("scope") or "global"))
            scope_node = f"area:{scope}"
            pref_node = f"requirement:{item_id}"
            text = str(item.get("text") or item_id)
            observed_at = str(item.get("created_at") or now_iso)
            ref = f"loop.preferences:{item_id}"

            ensure_meta(scope_node, scope, "area")
            ensure_meta(pref_node, f"[{polarity}] {text}", "requirement")

            facts.append(
                _make_fact(
                    fact_id=f"taste:{item_id}:prefers",
                    subject_id=scope_node,
                    predicate=EDGE_PREFERS,
                    object_value=pref_node,
                    observed_at=observed_at,
                    recorded_at=now_iso,
                    source_ref=ref,
                    actor=actor,
                    notes=f"polarity={polarity}",
                )
            )
            counts["prefers"] += 1
            add_decided_by(item_id, pref_node, item, observed_at, ref)

    # 2. Active & retired constraints -> CONSTRAINS edges
    for bucket, retired in (("active_constraints", False), ("retired_constraints", True)):
        for item in payload.get(bucket) or []:
            if not isinstance(item, dict):
                continue
            item_id = str(item.get("id") or "").strip()
            if not item_id:
                continue
            scope = _norm_id_part(str(item.get("scope") or "global"))
            scope_node = f"area:{scope}"
            pref_node = f"decision:{item_id}"
            rule = str(item.get("rule") or item.get("text") or item_id)
            observed_at = str(item.get("last_triggered_at") or item.get("created_at") or now_iso)
            retired_at = str(item.get("retired_at")) if retired and item.get("retired_at") else None
            reason = str(item.get("reason") or "").strip()
            ref = f"loop.preferences:{item_id}"

            ensure_meta(scope_node, scope, "area")
            label_prefix = "[retired] " if retired else ""
            ensure_meta(pref_node, f"{label_prefix}{rule}", "decision")

            note_parts = [f"bucket={bucket}"]
            if reason:
                note_parts.append(f"reason={reason}")
            facts.append(
                _make_fact(
                    fact_id=f"taste:{item_id}:constrains",
                    subject_id=pref_node,
                    predicate=EDGE_CONSTRAINS,
                    object_value=scope_node,
                    observed_at=observed_at,
                    recorded_at=now_iso,
                    source_ref=ref,
                    actor=actor,
                    valid_to=retired_at,
                    superseded_at=retired_at,
                    notes=", ".join(note_parts),
                )
            )
            counts["constrains"] += 1
            if retired_at:
                counts["superseded"] += 1
            add_decided_by(item_id, pref_node, item, observed_at, ref)

    return {
        "facts": facts,
        "meta": meta,
        "counts": {
            "nodes": len(meta),
            "edges": len(facts),
            **counts,
        },
    }
