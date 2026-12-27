"""Bridge E2E wave stage timing spans onto StepTimingStore (W44-S1c).

Maps canonical wave stages onto the six StepTimingStore categories:
  - brief                -> intake
  - parallel-build       -> build
  - local-gate           -> ci
  - browser-gate         -> ci
  - cross-family-review  -> review
  - github-ci            -> ci
  - argocd-sync          -> deploy
  - notebook             -> wait

Preserves exact ``started_at``, ``ended_at``, and ``duration_ms`` (never fabricating ``0``
when a span is open or unmeasured) and computes real measured bottleneck ``%`` summaries
suitable for ``GET /api/v1/telemetry/spans``, ``GET /api/v1/speedrun``, and
``GET /api/v1/telemetry/roti``.
"""

from __future__ import annotations

from typing import Any

from .step_timing import (
    ALLOWED_CATEGORIES,
    StepTimingInvalid,
    StepTimingStore,
)

STAGE_TO_CATEGORY: dict[str, str] = {
    "brief": "intake",
    "parallel-build": "build",
    "local-gate": "ci",
    "browser-gate": "ci",
    "cross-family-review": "review",
    "github-ci": "ci",
    "argocd-sync": "deploy",
    "notebook": "wait",
}

WAVE_STAGES: tuple[str, ...] = tuple(STAGE_TO_CATEGORY.keys())


def resolve_stage_category(stage: str) -> str:
    """Return the StepTimingStore category for a canonical wave stage (or valid category)."""
    cleaned = (stage or "").strip().lower()
    if cleaned in STAGE_TO_CATEGORY:
        return STAGE_TO_CATEGORY[cleaned]
    if cleaned in ALLOWED_CATEGORIES:
        return cleaned
    raise StepTimingInvalid(
        f"stage must be one of {', '.join(WAVE_STAGES)} (or category {', '.join(ALLOWED_CATEGORIES)}); got {stage!r}"
    )


def record_wave_span(
    store: StepTimingStore,
    payload: Any,
    *,
    actor: str | None = None,
) -> dict[str, Any]:
    """Validate a wave stage timing payload and persist it in ``StepTimingStore``."""
    if not isinstance(payload, dict):
        raise StepTimingInvalid("body must be a JSON object")

    raw_stage = payload.get("stage") or payload.get("step_name")
    if not isinstance(raw_stage, str) or not raw_stage.strip():
        raise StepTimingInvalid("stage must be a non-empty string")
    stage = raw_stage.strip().lower()
    category = payload.get("category")
    resolved_category = (
        str(category).strip().lower()
        if isinstance(category, str) and category.strip()
        else resolve_stage_category(stage)
    )

    wave_id = payload.get("wave_id")
    if wave_id is not None and (not isinstance(wave_id, str) or not wave_id.strip()):
        raise StepTimingInvalid("wave_id must be a non-empty string or null")

    step_payload: dict[str, Any] = {
        "span_id": payload.get("span_id"),
        "run_id": payload.get("run_id"),
        "wave_id": wave_id,
        "slice_id": payload.get("slice_id"),
        "step_name": stage,
        "category": resolved_category,
        "started_at": payload.get("started_at"),
        "ended_at": payload.get("ended_at"),
        "duration_ms": payload.get("duration_ms"),
        "status": payload.get("status"),
    }
    span = store.upsert_span(step_payload, actor=actor)
    return {
        **span,
        "stage": stage,
    }


def _compute_by_stage(
    store: StepTimingStore,
    *,
    total_measured_ms: int,
    threshold_pct: float,
    wave_id: str | None = None,
    run_id: str | None = None,
    slice_id: str | None = None,
) -> dict[str, dict[str, Any]]:
    if hasattr(store, "list_spans"):
        rows = store.list_spans(run_id=run_id, wave_id=wave_id, slice_id=slice_id)
    else:
        clauses: list[str] = []
        args: list[str] = []
        if run_id is not None:
            clauses.append("run_id = ?")
            args.append(run_id)
        if wave_id is not None:
            clauses.append("wave_id = ?")
            args.append(wave_id)
        if slice_id is not None:
            clauses.append("slice_id = ?")
            args.append(slice_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        with store._lock:
            rows = store._conn.execute(
                f"SELECT step_name, category, started_at, ended_at, duration_ms, status FROM step_timing_spans {where}",
                args,
            ).fetchall()

    stage_buckets: dict[str, dict[str, Any]] = {}
    for stage in WAVE_STAGES:
        stage_buckets[stage] = {
            "category": STAGE_TO_CATEGORY[stage],
            "duration_sum": 0,
            "span_count": 0,
            "open_span_count": 0,
            "started_at": None,
            "ended_at": None,
        }

    for row in rows:
        stage = str(row["step_name"] or "").strip().lower()
        if not stage:
            continue
        bucket = stage_buckets.setdefault(
            stage,
            {
                "category": row["category"],
                "duration_sum": 0,
                "span_count": 0,
                "open_span_count": 0,
                "started_at": None,
                "ended_at": None,
            },
        )
        started_at = row["started_at"]
        ended_at = row["ended_at"]
        if started_at and (bucket["started_at"] is None or started_at < bucket["started_at"]):
            bucket["started_at"] = started_at
        if ended_at and (bucket["ended_at"] is None or ended_at > bucket["ended_at"]):
            bucket["ended_at"] = ended_at

        dur = row["duration_ms"]
        status = row["status"]
        if dur is None or status in ("in_progress", "unmeasured"):
            bucket["open_span_count"] += 1
            continue
        bucket["span_count"] += 1
        bucket["duration_sum"] += int(dur)

    by_stage: dict[str, dict[str, Any]] = {}
    for stage, bucket in stage_buckets.items():
        count = bucket["span_count"]
        if count == 0:
            dur_ms: int | None = None
            share_pct: float | None = None
            is_bottleneck = False
        else:
            dur_ms = bucket["duration_sum"]
            raw_share = (dur_ms / total_measured_ms) * 100.0 if total_measured_ms > 0 else None
            share_pct = round(raw_share, 2) if raw_share is not None else None
            is_bottleneck = bool(raw_share is not None and raw_share >= threshold_pct)
        by_stage[stage] = {
            "category": bucket["category"],
            "duration_ms": dur_ms,
            "share_pct": share_pct,
            "span_count": count,
            "open_span_count": bucket["open_span_count"],
            "started_at": bucket["started_at"],
            "ended_at": bucket["ended_at"],
            "bottleneck": is_bottleneck,
        }
    return by_stage


def get_wave_spans_summary(
    store: StepTimingStore,
    *,
    wave_id: str | None = None,
    run_id: str | None = None,
    slice_id: str | None = None,
) -> dict[str, Any]:
    """Return measured E2E wave stage timing summary and bottleneck percentages."""
    summary = store.get_summary(run_id=run_id, wave_id=wave_id, slice_id=slice_id)
    total_ms = summary["total_measured_ms"]
    threshold_pct = float(summary.get("bottleneck_threshold_pct", 40.0))
    by_stage = _compute_by_stage(
        store,
        total_measured_ms=total_ms,
        threshold_pct=threshold_pct,
        wave_id=wave_id,
        run_id=run_id,
        slice_id=slice_id,
    )
    bottlenecks_detail: list[dict[str, Any]] = []
    for cat in summary["bottlenecks"]:
        info = summary["by_category"][cat]
        bottlenecks_detail.append(
            {
                "category": cat,
                "duration_ms": info["duration_ms"],
                "share_pct": info["share_pct"],
                "span_count": info["span_count"],
            }
        )
    return {
        **summary,
        "stages": list(WAVE_STAGES),
        "stage_to_category": dict(STAGE_TO_CATEGORY),
        "measured": summary["measured_spans"] > 0 and total_ms > 0,
        "by_stage": by_stage,
        "bottleneck_details": bottlenecks_detail,
    }
