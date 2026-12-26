"""Complexity & Effort Auto-Shifter (W27-S2).

Pure Python stdlib deterministic scorer that maps task metadata to the right
model/effort tier, emits a ``downshift_warning`` when callers over-allocate
``requested_effort="high"`` to routine (``none``/``low``) work, and attaches
``D-0005`` 6+2 pillar checks.
"""

from __future__ import annotations

import re
from typing import Any

ALLOWED_EFFORTS = ("none", "low", "med", "high")
COMPLEXITY_TIERS = ("none", "low", "med", "high")

D0005_PILLARS = (
    "reliability",
    "security",
    "operational_excellence",
    "cost_optimization",
    "performance_efficiency",
    "sustainability",
    "replaceability",
    "understandability",
)

_HIGH_CLASSES = frozenset({"architecture", "novel_architecture", "design", "rfc", "adr"})
_MED_CLASSES = frozenset({"integration", "multi_file", "refactor", "feature", "migration"})
_NONE_CLASSES = frozenset({"trivial", "lint", "format", "typo", "rename", "lookup", "read_only", "noop"})
_LOW_CLASSES = frozenset({"routine", "triage", "bugfix", "docs", "test", "chore", "config"})

_HIGH_KEYWORDS = re.compile(
    r"\b(architect(?:ure|ural|ing|s)?|novel|rfc|adr|multi-region|zero-trust|consensus|distributed|protocol|schema redesign)\b",
    re.IGNORECASE,
)
_MED_KEYWORDS = re.compile(
    r"\b(integrat(?:e|es|ed|ing|ion|ions)?|refactor(?:s|ed|ing)?|migrat(?:e|es|ed|ing|ion|ions)?|multi-file|endpoint(?:s)?|workflow(?:s)?|pipeline(?:s)?|adapter(?:s)?)\b",
    re.IGNORECASE,
)
_NONE_KEYWORDS = re.compile(
    r"\b(typo(?:s)?|format(?:ting)?|lint(?:ing)?|rename(?:d|s|ing)?|whitespace|comment only|read-only|lookup)\b",
    re.IGNORECASE,
)


class EffortRouterInvalid(ValueError):
    """Raised when an effort routing request payload fails validation."""


def _build_pillar_checks(
    tier: str,
    recommended_model: str,
    recommended_effort: str,
    downshift_warning: str | None,
) -> dict[str, str]:
    return {
        "reliability": "deterministic rule-based scoring with bounded inputs and no network I/O",
        "security": "pure stdlib evaluation; no secrets read, stored, or echoed",
        "operational_excellence": f"routes task to tier={tier} ({recommended_model}, effort={recommended_effort})",
        "cost_optimization": (
            "over-allocation flagged; downshift recommended"
            if downshift_warning is not None
            else f"effort={recommended_effort} matched to complexity_tier={tier}"
        ),
        "performance_efficiency": "sub-millisecond in-process classification with zero external calls",
        "sustainability": "avoids unnecessary high-compute inference on routine tasks",
        "replaceability": "zero third-party dependencies; isolated pure-Python module",
        "understandability": "explicit keyword/flag thresholds with human-readable warnings",
    }


def validate_effort_payload(payload: Any) -> dict[str, Any]:
    """Validate and normalize a ``POST /api/v1/routing/effort`` payload."""
    if not isinstance(payload, dict):
        raise EffortRouterInvalid("body must be a JSON object")

    allowed = {"description", "task_class", "requested_effort", "file_count", "novel_architecture"}
    unknown = set(payload) - allowed
    if unknown:
        raise EffortRouterInvalid("unknown fields are not allowed")

    description = payload.get("description", "")
    if description is None:
        description = ""
    if not isinstance(description, str):
        raise EffortRouterInvalid("description must be a string")
    description = description.strip()
    if len(description) > 4000 or "\x00" in description:
        raise EffortRouterInvalid("description must be at most 4000 characters with no NUL byte")

    task_class = payload.get("task_class", "")
    if task_class is None:
        task_class = ""
    if not isinstance(task_class, str):
        raise EffortRouterInvalid("task_class must be a string")
    task_class = task_class.strip().lower()
    if len(task_class) > 64 or "\x00" in task_class:
        raise EffortRouterInvalid("task_class must be at most 64 characters with no NUL byte")

    requested_effort = payload.get("requested_effort")
    if requested_effort is not None:
        if not isinstance(requested_effort, str) or requested_effort.strip().lower() not in ALLOWED_EFFORTS:
            raise EffortRouterInvalid(f"requested_effort must be one of {', '.join(ALLOWED_EFFORTS)}")
        requested_effort = requested_effort.strip().lower()

    file_count = payload.get("file_count", 1)
    if file_count is None:
        file_count = 1
    if isinstance(file_count, bool) or not isinstance(file_count, int) or not 0 <= file_count <= 10_000:
        raise EffortRouterInvalid("file_count must be an integer from 0 to 10000")

    novel_architecture = payload.get("novel_architecture", False)
    if not isinstance(novel_architecture, bool):
        raise EffortRouterInvalid("novel_architecture must be a boolean")

    return {
        "description": description,
        "task_class": task_class,
        "requested_effort": requested_effort,
        "file_count": file_count,
        "novel_architecture": novel_architecture,
    }


def route_effort(payload: dict[str, Any]) -> dict[str, Any]:
    """Score task complexity and return model/effort recommendation with D-0005 pillar checks."""
    clean = validate_effort_payload(payload)
    description: str = clean["description"]
    task_class: str = clean["task_class"]
    requested_effort: str | None = clean["requested_effort"]
    file_count: int = clean["file_count"]
    novel_architecture: bool = clean["novel_architecture"]

    if novel_architecture or task_class in _HIGH_CLASSES:
        complexity_tier = "high"
        recommended_model = "gemini-neon"
        recommended_effort = "high"
    elif task_class in _NONE_CLASSES:
        complexity_tier = "none"
        recommended_model = "gemini-helium-low"
        recommended_effort = "none"
    elif task_class in _LOW_CLASSES and file_count < 4:
        complexity_tier = "low"
        recommended_model = "gemini-helium-low"
        recommended_effort = "low"
    elif task_class in _MED_CLASSES or file_count >= 4:
        complexity_tier = "med"
        recommended_model = "gemini-helium-med"
        recommended_effort = "med"
    elif _HIGH_KEYWORDS.search(description):
        complexity_tier = "high"
        recommended_model = "gemini-neon"
        recommended_effort = "high"
    elif _MED_KEYWORDS.search(description):
        complexity_tier = "med"
        recommended_model = "gemini-helium-med"
        recommended_effort = "med"
    elif (file_count == 0 and not description) or _NONE_KEYWORDS.search(description):
        complexity_tier = "none"
        recommended_model = "gemini-helium-low"
        recommended_effort = "none"
    else:
        complexity_tier = "low"
        recommended_model = "gemini-helium-low"
        recommended_effort = "low"

    downshift_warning: str | None = None
    if requested_effort == "high" and complexity_tier in ("none", "low"):
        downshift_warning = (
            f"Requested effort 'high' is over-allocated for complexity_tier='{complexity_tier}'; "
            f"downshift to '{recommended_effort}' ({recommended_model})."
        )

    return {
        "complexity_tier": complexity_tier,
        "recommended_model": recommended_model,
        "recommended_effort": recommended_effort,
        "downshift_warning": downshift_warning,
        "pillar_checks": _build_pillar_checks(
            complexity_tier,
            recommended_model,
            recommended_effort,
            downshift_warning,
        ),
    }
