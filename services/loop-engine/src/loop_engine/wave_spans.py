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
        "bottleneck_details": bottlenecks_detail,
    }
