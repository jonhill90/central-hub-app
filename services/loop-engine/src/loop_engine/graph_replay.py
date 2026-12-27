"""Stateless-node wave execution graph checkpoint replay and span emission (W46-S1b).

Provides deterministic, secret-scrubbed replay payloads for inspecting live or completed
graph runs step-by-step with exact measured ``duration_ms`` values. All free-text fields
are scrubbed through ``agy_adapter.scrub_text`` so credentials and emails never leak into
replay views.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from .agy_adapter import scrub_text
from .step_timing import StepTimingStore
from .wave_spans import record_wave_span

WAVE_GRAPH_ID = "wave-intake-parallel/v1"

WAVE_NODE_ORDER: tuple[str, ...] = (
    "intake",
    "brief",
    "parallel_build",
    "static_gate",
    "browser_gate",
    "cross_family_review",
    "release_sync",
)

NODE_TO_WAVE_STAGE: dict[str, str] = {
    "intake": "brief",
    "brief": "brief",
    "parallel_build": "parallel-build",
    "static_gate": "local-gate",
    "browser_gate": "browser-gate",
    "cross_family_review": "cross-family-review",
    "release_sync": "argocd-sync",
}

_ACTIVE_STATUSES = frozenset({"running", "in_progress", "active", "pending", "queued"})


def _parse_iso(ts: Any) -> datetime | None:
    if not isinstance(ts, str) or not ts.strip():
        return None
    raw = ts.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _compute_duration_ms(
    explicit: Any,
    started_at: Any,
    ended_at: Any,
) -> int | None:
    if isinstance(explicit, (int, float)) and not isinstance(explicit, bool) and explicit >= 0:
        return int(round(explicit))
    start_dt = _parse_iso(started_at)
    end_dt = _parse_iso(ended_at)
    if start_dt is not None and end_dt is not None and end_dt >= start_dt:
        return int(round((end_dt - start_dt).total_seconds() * 1000.0))
    return None


def _scrub_value(value: Any) -> Any:
    if isinstance(value, str):
        return scrub_text(value)
    if isinstance(value, list):
        return [_scrub_value(item) for item in value]
    if isinstance(value, dict):
        return {str(k): _scrub_value(v) for k, v in value.items()}
    return value


def _step_sort_key(step: dict[str, Any], fallback_idx: int) -> tuple[int, str, int]:
    raw_idx = step.get("index")
    if isinstance(raw_idx, int) and not isinstance(raw_idx, bool):
        return (0, "", raw_idx)
    node_id = str(step.get("node_id") or "")
    if node_id in WAVE_NODE_ORDER and not step.get("started_at"):
        return (1, "", WAVE_NODE_ORDER.index(node_id))
    started = str(step.get("started_at") or step.get("created_at") or "")
    if started:
        return (2, started, fallback_idx)
    return (3, "", fallback_idx)


def _read_spans_for_run(timing_store: StepTimingStore, run_id: str) -> list[dict[str, Any]]:
    if hasattr(timing_store, "list_spans"):
        return list(timing_store.list_spans(run_id=run_id))
    with timing_store._lock:
        rows = timing_store._conn.execute(
            """
            SELECT span_id, run_id, wave_id, slice_id, step_name, category,
                   started_at, ended_at, duration_ms, status, updated_at
            FROM step_timing_spans
            WHERE run_id = ?
            ORDER BY COALESCE(started_at, updated_at) ASC, span_id ASC
            """,
            (run_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def _normalize_span_status(status: Any) -> str:
    raw = str(status or "").strip().lower()
    if raw in {"in_progress", "running", "active"}:
        return "in_progress"
    if raw in {"completed", "done", "pass", "passed", "succeeded", "delivered"}:
        return "completed"
    if raw in {"failed", "fail", "error"}:
        return "failed"
    if raw in {"cancelled", "canceled", "aborted"}:
        return "cancelled"
    return "unmeasured"


def _scrub_event(event: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in event.items():
        if key in {"message", "summary", "detail", "text", "output", "error", "reason", "payload"}:
            out[key] = _scrub_value(value)
        elif isinstance(value, str):
            out[key] = scrub_text(value)
        elif isinstance(value, (dict, list)):
            out[key] = _scrub_value(value)
        else:
            out[key] = value
    return out


def _match_events_for_step(
    events: list[dict[str, Any]],
    *,
    step_id: str,
    node_id: str,
) -> list[dict[str, Any]]:
    matched: list[dict[str, Any]] = []
    for event in events:
        ev_step = event.get("step_id")
        ev_node = event.get("node_id") or event.get("node")
        if (step_id and ev_step == step_id) or (node_id and ev_node == node_id):
            matched.append(_scrub_event(event))
    return matched


def _checkpoint_summary(step: dict[str, Any]) -> str:
    for key in ("checkpoint_summary", "summary", "message", "verdict", "status"):
        val = step.get(key)
        if isinstance(val, str) and val.strip():
            return scrub_text(val.strip())
    return ""


def build_run_replay(
    run: dict[str, Any],
    steps: list[dict[str, Any]],
    events: list[dict[str, Any]],
    *,
    timing_store: StepTimingStore | None = None,
) -> dict[str, Any]:
    """Build an ordered, secret-scrubbed replay payload for a graph execution run."""
    run_id = str(run.get("run_id") or run.get("id") or "")
    graph_id = str(run.get("graph_id") or run.get("graph") or WAVE_GRAPH_ID)
    status = scrub_text(str(run.get("status") or "unknown"))

    spans_by_node: dict[str, dict[str, Any]] = {}
    if timing_store is not None and run_id:
        for span in _read_spans_for_run(timing_store, run_id):
            step_name = str(span.get("step_name") or "").strip().lower()
            slice_id = str(span.get("slice_id") or "").strip().lower()
            if slice_id in WAVE_NODE_ORDER:
                spans_by_node[slice_id] = span
            elif step_name:
                spans_by_node[step_name] = span

    indexed_steps = sorted(
        enumerate(steps),
        key=lambda pair: _step_sort_key(pair[1], pair[0]),
    )

    nodes: list[dict[str, Any]] = []
    total_ms = 0
    measured_any = False
    active_node_id: str | None = None

    for out_idx, (_, step) in enumerate(indexed_steps):
        node_id = str(step.get("node_id") or step.get("node") or step.get("step_name") or f"node_{out_idx}")
        step_id = str(step.get("step_id") or step.get("id") or f"{run_id}:{node_id}:{out_idx}")
        node_status = scrub_text(str(step.get("status") or "unmeasured"))
        started_at = step.get("started_at")
        ended_at = step.get("ended_at")
        duration_ms = _compute_duration_ms(step.get("duration_ms"), started_at, ended_at)

        span = spans_by_node.get(node_id.lower()) or spans_by_node.get(
            NODE_TO_WAVE_STAGE.get(node_id.lower(), "")
        )
        if span is not None:
            if started_at is None:
                started_at = span.get("started_at")
            if ended_at is None:
                ended_at = span.get("ended_at")
            if duration_ms is None:
                duration_ms = _compute_duration_ms(span.get("duration_ms"), started_at, ended_at)

        if duration_ms is not None:
            total_ms += duration_ms
            measured_any = True

        if active_node_id is None and node_status.lower() in _ACTIVE_STATUSES:
            active_node_id = node_id

        nodes.append(
            {
                "index": out_idx,
                "step_id": step_id,
                "node_id": node_id,
                "status": node_status,
                "started_at": started_at if isinstance(started_at, str) else None,
                "ended_at": ended_at if isinstance(ended_at, str) else None,
                "duration_ms": duration_ms,
                "checkpoint_summary": _checkpoint_summary(step),
                "scrubbed_events": _match_events_for_step(
                    events,
                    step_id=step_id,
                    node_id=node_id,
                ),
            }
        )

    return {
        "run_id": run_id,
        "graph_id": graph_id,
        "status": status,
        "total_duration_ms": total_ms if measured_any else None,
        "measured": measured_any,
        "active_node_id": active_node_id,
        "nodes": nodes,
    }


def record_node_transition_span(
    timing_store: StepTimingStore,
    *,
    run_id: str,
    wave_id: str | None,
    node_id: str,
    started_at: str | None,
    ended_at: str | None,
    status: str,
    actor: str | None = None,
) -> dict[str, Any]:
    """Emit a real timing span for a wave graph node transition onto ``wave_spans``."""
    cleaned_node = (node_id or "").strip().lower()
    stage = NODE_TO_WAVE_STAGE.get(cleaned_node, cleaned_node)
    duration_ms = _compute_duration_ms(None, started_at, ended_at)
    span_id = f"gr_{run_id}_{cleaned_node}"
    return record_wave_span(
        timing_store,
        {
            "span_id": span_id,
            "run_id": run_id,
            "wave_id": wave_id,
            "slice_id": cleaned_node,
            "stage": stage,
            "started_at": started_at,
            "ended_at": ended_at,
            "duration_ms": duration_ms,
            "status": _normalize_span_status(status),
        },
        actor=actor,
    )


def build_demo_wave_replay(
    run_id: str,
    timing_store: StepTimingStore | None = None,
) -> dict[str, Any]:
    """Return a structured replay view for ``wave-intake-parallel`` using only real spans.

    Never fabricates timestamps or durations: nodes with no recorded span in
    ``timing_store`` report ``status="unmeasured"`` and ``duration_ms=None``.
    """
    span_by_node: dict[str, dict[str, Any]] = {}
    if timing_store is not None and run_id:
        for span in _read_spans_for_run(timing_store, run_id):
            slice_id = str(span.get("slice_id") or "").strip().lower()
            step_name = str(span.get("step_name") or "").strip().lower()
            if slice_id in WAVE_NODE_ORDER:
                span_by_node[slice_id] = span
            elif step_name in NODE_TO_WAVE_STAGE.values():
                for node_id, stage in NODE_TO_WAVE_STAGE.items():
                    if stage == step_name and node_id not in span_by_node:
                        span_by_node[node_id] = span

    steps: list[dict[str, Any]] = []
    any_completed = False
    any_active = False
    for idx, node_id in enumerate(WAVE_NODE_ORDER):
        span = span_by_node.get(node_id)
        if span is not None:
            st = str(span.get("status") or "unmeasured")
            if st == "in_progress":
                any_active = True
            elif st == "completed":
                any_completed = True
            steps.append(
                {
                    "index": idx,
                    "step_id": span.get("span_id") or f"{run_id}:{node_id}",
                    "node_id": node_id,
                    "status": st,
                    "started_at": span.get("started_at"),
                    "ended_at": span.get("ended_at"),
                    "duration_ms": span.get("duration_ms"),
                    "checkpoint_summary": f"Recorded span for {node_id} ({st})",
                }
            )
        else:
            steps.append(
                {
                    "index": idx,
                    "step_id": f"{run_id}:{node_id}",
                    "node_id": node_id,
                    "status": "unmeasured",
                    "started_at": None,
                    "ended_at": None,
                    "duration_ms": None,
                    "checkpoint_summary": f"No recorded checkpoint span for {node_id}",
                }
            )

    if any_active:
        overall_status = "running"
    elif any_completed:
        overall_status = "completed"
    else:
        overall_status = "unmeasured"

    return build_run_replay(
        {
            "run_id": run_id,
            "graph_id": WAVE_GRAPH_ID,
            "status": overall_status,
        },
        steps,
        [],
        timing_store=None,
    )
