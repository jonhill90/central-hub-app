"""Post-run trajectory to procedural lesson and candidate skill distillation. Pure Python stdlib.

Implements post-run procedural lesson extraction and candidate SKILL.md synthesis with a fail-closed
verification gate (no database schema migrations, no writes to `skills_catalog.json` or live skill files):

- `distill_run(run, steps, events, graph=None, *, catalog_skills=None)`:
  Deterministic extraction over a terminal run's checkpoint trajectory (`DELIVERED`, `FAILED`, `ABORTED`)
  using `fault_localization.diagnose(...)`. Active/non-terminal runs return `lessons: []` and
  `note: "run not terminal yet"`.
- `verify_candidate_skill(candidate_md, *, lessons, catalog_skills=None)`:
  Fail-closed deterministic verifier enforcing pre-egress secret scanning (`PolicyGate.admit_egress_text`),
  `SKILL.md` manifest parsing (`marketplace_import.parse_manifest("skill", ...)`), strict FOSS licensing
  (`PolicyGate.admit_license`, STD-0006), non-empty `run_id` lesson provenance, and read-only duplicate
  collision checks against `skills_catalog.json`.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any, Iterable, Mapping

from .checkpoint import TERMINAL_STATUSES, canonical_json
from .connector_actions import ConnectorRefused
from .fault_localization import DEVIATING_STATUSES, DEVIATING_VERDICTS, PROGRESS_VERDICTS, diagnose
from .marketplace import catalog as load_catalog
from .marketplace_import import parse_manifest
from .policy_gate import PolicyGate, iter_egress_texts

CANDIDATE_LICENSE = "Apache-2.0"
CANDIDATE_VERSION = "0.1.0"
CANDIDATE_CATEGORY = "distilled"
LESSON_KINDS = ("failure_avoidance", "verified_pattern")
MAX_NOTE_CHARS = 240
MAX_NOTES = 5

_STEP_NOTE_KEYS = ("note", "feedback_for_builder", "reason", "error", "message", "summary", "detail")
_EVENT_NOTE_KEYS = ("message", "note", "reason", "question", "error", "summary", "detail")
_SLUG_CLEAN = re.compile(r"[^a-z0-9-]+")
_REDACT_MARKER = "[redacted: secret_egress_blocked]"


def _get(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, Mapping):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _deviates(step: Any) -> bool:
    return _get(step, "status") in DEVIATING_STATUSES or _get(step, "verdict") in DEVIATING_VERDICTS


def _outcome_label(step: Any) -> str:
    verdict = _get(step, "verdict")
    status = _get(step, "status")
    return str(verdict or status or "unknown")


def _normalize_note(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = " ".join(value.split())
    if not cleaned:
        return None
    return cleaned[:MAX_NOTE_CHARS]


def _collect_notes(ordered_steps: list[Any], events: Iterable[Any]) -> tuple[dict[int, list[str]], list[str]]:
    """Extract concise, deduplicated recorded notes from steps and events in chronological order."""
    seen: set[str] = set()
    step_notes: dict[int, list[str]] = {}
    all_notes: list[str] = []

    def _add(text: str | None, step_pos: int | None = None) -> None:
        if text is None or text in seen or len(all_notes) >= MAX_NOTES:
            return
        seen.add(text)
        all_notes.append(text)
        if step_pos is not None:
            step_notes.setdefault(step_pos, []).append(text)

    for idx, step in enumerate(ordered_steps):
        _add(_normalize_note(_get(step, "note")), idx)
        output = _get(step, "output")
        if isinstance(output, Mapping):
            for key in _STEP_NOTE_KEYS:
                _add(_normalize_note(output.get(key)), idx)

    for event in events:
        _add(_normalize_note(_get(event, "note")))
        body = _get(event, "body")
        if isinstance(body, str):
            _add(_normalize_note(body))
        elif isinstance(body, Mapping):
            for key in _EVENT_NOTE_KEYS:
                _add(_normalize_note(body.get(key)))

    return step_notes, all_notes


def _lesson_id(kind: str, trigger: str, guidance: str, provenance: dict[str, Any]) -> str:
    payload = canonical_json(
        {
            "kind": kind,
            "trigger": trigger,
            "guidance": guidance,
            "provenance": provenance,
        }
    )
    return "lsn-" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def _build_provenance(
    *,
    run_id: str,
    graph_id: str,
    graph_sha256: str,
    status: str,
    first_deviation: dict[str, Any] | None,
    recovery_frontier_node: str | None,
) -> dict[str, Any]:
    return {
        "run_id": run_id,
        "graph_id": graph_id,
        "graph_sha256": graph_sha256,
        "status": status,
        "first_deviation": first_deviation,
        "recovery_frontier_node": recovery_frontier_node,
    }


def _make_lesson(
    *,
    kind: str,
    trigger: str,
    guidance: str,
    provenance: dict[str, Any],
) -> dict[str, Any]:
    return {
        "lesson_id": _lesson_id(kind, trigger, guidance, provenance),
        "kind": kind,
        "trigger": trigger,
        "guidance": guidance,
        "provenance": provenance,
    }


def _graph_slug(graph_id: str) -> str:
    slug = _SLUG_CLEAN.sub("-", (graph_id or "").lower()).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)[:16].strip("-")
    if not slug or not slug[0].isalnum():
        return "graph"
    return slug


def _candidate_name(graph_id: str, run_id: str, graph_sha256: str, lessons: list[dict[str, Any]]) -> str:
    digest = hashlib.sha256(
        canonical_json(
            {
                "run_id": run_id,
                "graph_id": graph_id,
                "graph_sha256": graph_sha256,
                "lesson_ids": [lesson["lesson_id"] for lesson in lessons],
            }
        ).encode("utf-8")
    ).hexdigest()[:8]
    return f"distilled-{_graph_slug(graph_id)}-{digest}"


def _safe_description(graph_id: str, status: str, lessons: list[dict[str, Any]]) -> str:
    kinds = sorted({lesson["kind"] for lesson in lessons})
    kind_label = ", ".join(kinds) if kinds else "procedural"
    return f"Distilled {kind_label} lessons for {_graph_slug(graph_id)} ({status})."


def _graph_node_kinds(graph: dict | None) -> dict[str, str]:
    if not isinstance(graph, Mapping) or not isinstance(graph.get("nodes"), list):
        return {}
    kinds: dict[str, str] = {}
    for node in graph.get("nodes", []):
        if isinstance(node, Mapping) and "id" in node and "kind" in node:
            kinds[str(node["id"])] = str(node["kind"])
    for panel in graph.get("panels", []) or []:
        if isinstance(panel, Mapping) and "id" in panel:
            kinds[str(panel["id"])] = "panel"
    return kinds


def _panel_of(graph: dict | None) -> dict[str, str]:
    if not isinstance(graph, Mapping):
        return {}
    mapping: dict[str, str] = {}
    for panel in graph.get("panels", []) or []:
        if isinstance(panel, Mapping) and "id" in panel:
            for judge in panel.get("judges", []) or []:
                mapping[str(judge)] = str(panel["id"])
    return mapping


def _find_recovered_deviations(
    ordered_steps: list[Any],
    graph: dict | None,
    *,
    final_node: str | None = None,
) -> list[dict[str, Any]]:
    """Find earliest deviating step per recovered stretch in a run that later passed a gate or delivered."""
    node_kinds = _graph_node_kinds(graph)
    panel_map = _panel_of(graph)
    known_graph = bool(node_kinds)
    recovered: list[dict[str, Any]] = []
    first_idx: int | None = None

    def _record(dev_idx: int, recovered_at: str | None) -> None:
        dev = ordered_steps[dev_idx]
        dev_node = _get(dev, "node_id")
        if _get(dev, "status") in DEVIATING_STATUSES:
            frontier, action = panel_map.get(dev_node, dev_node), "retry"
        elif _get(dev, "verdict") == "FAIL":
            producer = next(
                (
                    _get(prev, "node_id")
                    for prev in reversed(ordered_steps[:dev_idx])
                    if ((node_kinds.get(_get(prev, "node_id")) == "worker") if known_graph else (_get(prev, "verdict") is None))
                    and _get(prev, "status") == "ok"
                ),
                None,
            )
            frontier, action = (producer, "rework") if producer else (panel_map.get(dev_node, dev_node), "retry")
        else:
            frontier, action = panel_map.get(dev_node, dev_node), "decide"
        recovered.append(
            {
                "first_deviation": {
                    "node_id": dev_node,
                    "step_index": _get(dev, "step_index"),
                    "status": _get(dev, "status"),
                    "verdict": _get(dev, "verdict"),
                    "kind": node_kinds.get(dev_node),
                    "panel": panel_map.get(dev_node),
                },
                "recovery_frontier_node": frontier,
                "recovery_action": action,
                "recovered_at_node": recovered_at,
                "step_pos": dev_idx,
            }
        )

    for idx, step in enumerate(ordered_steps):
        node = _get(step, "node_id")
        is_gate = (node_kinds.get(node) not in (None, "worker")) if known_graph else (_get(step, "verdict") is not None)
        passed_gate = (
            first_idx is not None
            and is_gate
            and _get(step, "status") == "ok"
            and _get(step, "verdict") in PROGRESS_VERDICTS
        )
        if passed_gate:
            _record(first_idx, node)
            first_idx = None
        if first_idx is None and _deviates(step):
            first_idx = idx

    if first_idx is not None:
        _record(first_idx, final_node or "DELIVERED")

    return recovered


def _format_failure_guidance(
    *,
    dev: dict[str, Any],
    frontier: str | None,
    action: str | None,
    trusted: list[str],
    affected: list[str],
    recovered_at: str | None = None,
    stall_reason: str | None = None,
    notes: list[str] | None = None,
) -> str:
    node = dev.get("node_id") or "unknown"
    outcome = dev.get("verdict") or dev.get("status") or "deviation"
    target = frontier or node
    trusted_text = ", ".join(trusted) if trusted else "none"
    affected_text = ", ".join(affected) if affected else str(node)

    if action == "rework":
        base = (
            f"Rework at {target} before re-running {node} after {outcome}; "
            f"preserve {len(trusted)} trusted upstream node(s) ({trusted_text}) "
            f"and re-verify affected node(s) ({affected_text})."
        )
    elif action == "decide":
        base = (
            f"Escalate for human decision at {target} after {outcome} at {node}; "
            f"hold affected node(s) ({affected_text}) while preserving "
            f"{len(trusted)} trusted upstream node(s) ({trusted_text})."
        )
    else:
        base = (
            f"Retry from {target} after {outcome} at {node}; "
            f"preserve {len(trusted)} trusted upstream node(s) ({trusted_text}) "
            f"and re-run affected node(s) ({affected_text})."
        )

    parts = [base]
    if recovered_at:
        parts.append(f"Subsequent pass recorded at {recovered_at}.")
    if stall_reason:
        parts.append(f"Stall state: {stall_reason}.")
    if notes:
        parts.append(f"Recorded note: {notes[0]}")
    return " ".join(parts)


def _render_skill_md(
    *,
    name: str,
    description: str,
    lessons: list[dict[str, Any]],
    run_id: str,
    graph_id: str,
    graph_sha256: str,
    status: str,
    first_deviation: dict[str, Any] | None,
    recovery_frontier_node: str | None,
    all_notes: list[str],
) -> str:
    triggers: list[str] = []
    avoid_lines: list[str] = []
    procedure_lines: list[str] = []

    for lesson in lessons:
        if lesson["trigger"] not in triggers:
            triggers.append(lesson["trigger"])
        if lesson["kind"] == "failure_avoidance":
            avoid_lines.append(lesson["guidance"])
            procedure_lines.append(f"[{lesson['lesson_id']}] {lesson['guidance']}")
        else:
            procedure_lines.append(f"[{lesson['lesson_id']}] {lesson['guidance']}")

    for note in all_notes:
        note_line = f"Recorded trajectory note: {note}"
        if not any(note in line for line in procedure_lines):
            procedure_lines.append(note_line)

    if not avoid_lines:
        avoid_lines.append("No unrecovered deviations recorded in this trajectory.")

    first_dev_label = (
        f"{first_deviation['node_id']} ({first_deviation.get('verdict') or first_deviation.get('status')})"
        if isinstance(first_deviation, Mapping) and first_deviation.get("node_id")
        else "none"
    )
    lesson_ids_text = ", ".join(lesson["lesson_id"] for lesson in lessons) if lessons else "none"

    lines = [
        "---",
        f"name: {name}",
        f"description: {description}",
        f"license: {CANDIDATE_LICENSE}",
        f"version: {CANDIDATE_VERSION}",
        f"category: {CANDIDATE_CATEGORY}",
        "---",
        "",
        f"# {name}",
        "",
        "## Trigger",
        *[f"- {item}" for item in triggers],
        "",
        "## Avoid",
        *[f"- {item}" for item in avoid_lines],
        "",
        "## Procedure",
        *[f"- {item}" for item in procedure_lines],
        "",
        "## Provenance",
        f"- run_id: {run_id}",
        f"- graph_id: {graph_id}",
        f"- graph_sha256: {graph_sha256}",
        f"- status: {status}",
        f"- first_deviation: {first_dev_label}",
        f"- recovery_frontier_node: {recovery_frontier_node or 'none'}",
        f"- lesson_ids: {lesson_ids_text}",
        "",
    ]
    return "\n".join(lines)


def _catalog_entries(catalog_skills: Iterable[Any] | None) -> list[tuple[str, set[str]]]:
    """Read-only view of catalog skill identifiers for collision checks. Never mutates catalog files."""
    raw = load_catalog().get("skills", []) if catalog_skills is None else list(catalog_skills)
    entries: list[tuple[str, set[str]]] = []
    for item in raw:
        if isinstance(item, str):
            text = item.strip()
            if not text:
                continue
            low = text.lower()
            slug = low.split(":", 1)[1] if ":" in low else low
            canonical = text if ":" in text else f"skill:{slug}"
            entries.append((canonical, {low, slug, canonical.lower()}))
        elif isinstance(item, Mapping):
            item_id = str(item.get("id") or "").strip()
            slug = str(item.get("slug") or "").strip()
            name = str(item.get("name") or "").strip()
            keys = {k.lower() for k in (item_id, slug, name) if k}
            if ":" in item_id:
                keys.add(item_id.split(":", 1)[1].lower())
            canonical = item_id or (f"skill:{slug}" if slug else name)
            if canonical and keys:
                entries.append((canonical, keys))
    return entries


def _find_duplicate(parsed_item: Mapping[str, Any], catalog_skills: Iterable[Any] | None) -> str | None:
    cid = str(parsed_item.get("id") or "").strip().lower()
    cname = str(parsed_item.get("name") or "").strip().lower()
    cslug = cid.split(":", 1)[1] if ":" in cid else cid
    candidate_keys = {k for k in (cid, cname, cslug) if k}
    if not candidate_keys:
        return None
    for canonical, entry_keys in _catalog_entries(catalog_skills):
        if candidate_keys & entry_keys:
            return canonical
    return None


def distill_run(
    run: Any,
    steps: Iterable[Any],
    events: Iterable[Any],
    graph: dict | None = None,
    *,
    catalog_skills: Iterable[Any] | None = None,
) -> dict[str, Any]:
    """Distill a completed/failed/aborted run's checkpoint trajectory into procedural lessons and a candidate SKILL.md.

    Pure and deterministic: performs zero I/O mutations and never writes to `skills_catalog.json`.
    """
    run_id = str(_get(run, "run_id") or "")
    graph_id = str(_get(run, "graph_id") or "unknown/v1")
    graph_sha256 = str(_get(run, "graph_sha256") or "")
    status = str(_get(run, "status") or "UNKNOWN")
    final_node = _get(run, "final_node")

    ordered = sorted(steps, key=lambda s: (_get(s, "seq") or 0, _get(s, "step_index") or 0))
    event_list = list(events)
    next_node = _get(run, "next_node")
    if next_node is None and ordered:
        next_node = _get(ordered[-1], "next_node")
    if next_node is None:
        next_node = final_node

    diagnostics = diagnose(status, ordered, event_list, next_node, graph)

    if status not in TERMINAL_STATUSES:
        return {
            "run_id": run_id,
            "graph_id": graph_id,
            "graph_sha256": graph_sha256,
            "status": status,
            "terminal": False,
            "note": "run not terminal yet",
            "diagnostics": diagnostics,
            "lessons": [],
            "candidate_skill": None,
        }

    fl = diagnostics["fault_localization"]
    stall = diagnostics["stall"]
    step_notes, all_notes = _collect_notes(ordered, event_list)
    lessons: list[dict[str, Any]] = []

    if status == "DELIVERED":
        recovered = _find_recovered_deviations(ordered, graph, final_node=final_node)
        for item in recovered:
            dev = item["first_deviation"]
            frontier = item["recovery_frontier_node"]
            action = item["recovery_action"]
            dev_notes = step_notes.get(item["step_pos"], [])
            provenance = _build_provenance(
                run_id=run_id,
                graph_id=graph_id,
                graph_sha256=graph_sha256,
                status=status,
                first_deviation=dev,
                recovery_frontier_node=frontier,
            )
            outcome = dev.get("verdict") or dev.get("status") or "deviation"
            trigger = f"Graph {graph_id} hits {outcome} at {dev['node_id']} before final delivery"
            guidance = _format_failure_guidance(
                dev=dev,
                frontier=frontier,
                action=action,
                trusted=list(fl["trusted_nodes"]),
                affected=[dev["node_id"]],
                recovered_at=item["recovered_at_node"],
                notes=dev_notes,
            )
            lessons.append(
                _make_lesson(
                    kind="failure_avoidance",
                    trigger=trigger,
                    guidance=guidance,
                    provenance=provenance,
                )
            )

        trusted = list(fl["trusted_nodes"])
        trusted_chain = " -> ".join(trusted) if trusted else (str(final_node) if final_node else "terminal")
        provenance = _build_provenance(
            run_id=run_id,
            graph_id=graph_id,
            graph_sha256=graph_sha256,
            status=status,
            first_deviation=None,
            recovery_frontier_node=None,
        )
        trigger = f"Executing {graph_id} toward delivery at {final_node or 'deliver'}"
        guidance_parts = [
            f"Follow verified passing path ({trusted_chain}) across {len(ordered)} recorded step(s) "
            f"to reach {final_node or 'DELIVERED'}."
        ]
        if all_notes and not recovered:
            guidance_parts.append(f"Recorded note: {all_notes[0]}")
        lessons.append(
            _make_lesson(
                kind="verified_pattern",
                trigger=trigger,
                guidance=" ".join(guidance_parts),
                provenance=provenance,
            )
        )
    else:
        # FAILED or ABORTED
        first_dev = fl["first_deviation"]
        frontier = fl["recovery_frontier_node"]
        action = fl["recovery_action"]
        stall_reason = stall["reason"] if stall.get("stalled") else None

        if first_dev is not None:
            dev_pos = next(
                (
                    i
                    for i, s in enumerate(ordered)
                    if _get(s, "node_id") == first_dev["node_id"]
                    and _get(s, "step_index") == first_dev["step_index"]
                    and _deviates(s)
                ),
                None,
            )
            dev_notes = step_notes.get(dev_pos, []) if dev_pos is not None else []
            if not dev_notes and all_notes:
                dev_notes = all_notes[:1]
            provenance = _build_provenance(
                run_id=run_id,
                graph_id=graph_id,
                graph_sha256=graph_sha256,
                status=status,
                first_deviation=first_dev,
                recovery_frontier_node=frontier,
            )
            outcome = first_dev.get("verdict") or first_dev.get("status") or status
            trigger = f"Graph {graph_id} reaches {first_dev['node_id']} and records {outcome} ({status})"
            guidance = _format_failure_guidance(
                dev=first_dev,
                frontier=frontier,
                action=action,
                trusted=list(fl["trusted_nodes"]),
                affected=list(fl["affected_nodes"]),
                stall_reason=stall_reason,
                notes=dev_notes,
            )
            lessons.append(
                _make_lesson(
                    kind="failure_avoidance",
                    trigger=trigger,
                    guidance=guidance,
                    provenance=provenance,
                )
            )
        else:
            # Terminal FAILED/ABORTED without a deviating status/verdict (e.g. ask answered NO or zero steps).
            trusted = list(fl["trusted_nodes"])
            trusted_text = ", ".join(trusted) if trusted else "none"
            no_step = next((s for s in reversed(ordered) if _get(s, "verdict") == "NO"), None)
            stop_node = _get(no_step, "node_id") if no_step is not None else (final_node or next_node or "entry")
            provenance = _build_provenance(
                run_id=run_id,
                graph_id=graph_id,
                graph_sha256=graph_sha256,
                status=status,
                first_deviation=None,
                recovery_frontier_node=stop_node,
            )
            trigger = f"Graph {graph_id} terminates as {status} at {stop_node}"
            guidance_parts = [
                f"Inspect decision or preconditions at {stop_node} before re-running {graph_id}; "
                f"preserve {len(trusted)} trusted upstream node(s) ({trusted_text})."
            ]
            if stall_reason:
                guidance_parts.append(f"Stall state: {stall_reason}.")
            if all_notes:
                guidance_parts.append(f"Recorded note: {all_notes[0]}")
            lessons.append(
                _make_lesson(
                    kind="failure_avoidance",
                    trigger=trigger,
                    guidance=" ".join(guidance_parts),
                    provenance=provenance,
                )
            )

    primary_dev = fl["first_deviation"]
    primary_frontier = fl["recovery_frontier_node"]
    if primary_dev is None and lessons:
        primary_dev = lessons[0]["provenance"]["first_deviation"]
        primary_frontier = lessons[0]["provenance"]["recovery_frontier_node"]

    name = _candidate_name(graph_id, run_id, graph_sha256, lessons)
    description = _safe_description(graph_id, status, lessons)
    candidate_md = _render_skill_md(
        name=name,
        description=description,
        lessons=lessons,
        run_id=run_id,
        graph_id=graph_id,
        graph_sha256=graph_sha256,
        status=status,
        first_deviation=primary_dev,
        recovery_frontier_node=primary_frontier,
        all_notes=all_notes,
    )
    digest = hashlib.sha256(candidate_md.encode("utf-8")).hexdigest()
    skill_id = f"skill:{name}"
    duplicate_of = _find_duplicate({"id": skill_id, "name": name}, catalog_skills)

    candidate_skill = {
        "id": skill_id,
        "name": name,
        "slug": name,
        "description": description,
        "license": CANDIDATE_LICENSE,
        "version": CANDIDATE_VERSION,
        "category": CANDIDATE_CATEGORY,
        "duplicate_of": duplicate_of,
        "markdown": candidate_md,
        "sha256": digest,
    }

    return {
        "run_id": run_id,
        "graph_id": graph_id,
        "graph_sha256": graph_sha256,
        "status": status,
        "terminal": True,
        "note": None,
        "diagnostics": diagnostics,
        "lessons": lessons,
        "candidate_skill": candidate_skill,
    }


def verify_candidate_skill(
    candidate_md: str,
    *,
    lessons: list[dict[str, Any]],
    catalog_skills: Iterable[Any] | None = None,
) -> dict[str, Any]:
    """Fail-closed deterministic verifier for a distilled candidate SKILL.md.

    Never echoes secret substrings and never mutates `skills_catalog.json` or any live skill file.
    """
    reasons: list[str] = []

    def _add_reason(code: str) -> None:
        if code not in reasons:
            reasons.append(code)

    if not isinstance(candidate_md, str) or not candidate_md.strip():
        return {
            "ok": False,
            "reasons": ["manifest_invalid"],
            "parsed": None,
            "duplicate_of": None,
            "sha256": "",
        }

    sha256 = hashlib.sha256(candidate_md.encode("utf-8")).hexdigest()

    # 1. Pre-egress secret scan over candidate markdown and lesson evidence (never echoes secrets).
    egress = PolicyGate.admit_egress_text((candidate_md,))
    if not egress.allowed:
        _add_reason("secret_egress_blocked")
    if isinstance(lessons, list) and lessons:
        lessons_egress = PolicyGate.admit_egress_text(iter_egress_texts(lessons))
        if not lessons_egress.allowed:
            _add_reason("secret_egress_blocked")

    # 2. Manifest schema check via marketplace_import.parse_manifest("skill", ...).
    parsed: dict[str, Any] | None = None
    try:
        items = parse_manifest("skill", candidate_md.encode("utf-8"))
        parsed = items[0] if items else None
    except ConnectorRefused as exc:
        _add_reason(exc.code)

    # 3. Strict FOSS SPDX license gate (STD-0006).
    if parsed is not None:
        lic_decision = PolicyGate.admit_license(parsed.get("license"))
        if not lic_decision.allowed:
            _add_reason("license_not_foss")

    # 4. Non-empty lessons evidence with run_id provenance.
    if not isinstance(lessons, list) or not lessons:
        _add_reason("missing_lessons_evidence")
    else:
        for lesson in lessons:
            if not isinstance(lesson, Mapping):
                _add_reason("missing_run_provenance")
                break
            prov = lesson.get("provenance")
            if (
                not isinstance(lesson.get("lesson_id"), str)
                or not lesson["lesson_id"].strip()
                or lesson.get("kind") not in LESSON_KINDS
                or not isinstance(lesson.get("trigger"), str)
                or not lesson["trigger"].strip()
                or not isinstance(lesson.get("guidance"), str)
                or not lesson["guidance"].strip()
                or not isinstance(prov, Mapping)
                or not isinstance(prov.get("run_id"), str)
                or not prov["run_id"].strip()
            ):
                _add_reason("missing_run_provenance")
                break

    # 5. Duplicate name/id collision check against skills_catalog.json (read-only).
    duplicate_of = _find_duplicate(parsed, catalog_skills) if parsed is not None else None
    if duplicate_of is not None:
        _add_reason("duplicate_skill_collision")

    secret_blocked = "secret_egress_blocked" in reasons
    return {
        "ok": len(reasons) == 0,
        "reasons": reasons,
        "parsed": None if secret_blocked else parsed,
        "duplicate_of": duplicate_of,
        "sha256": sha256,
    }


def _redact_value(value: Any) -> Any:
    """Recursively replace any secret-bearing string value with `_REDACT_MARKER`."""
    if isinstance(value, str):
        return value if PolicyGate.admit_egress_text((value,)).allowed else _REDACT_MARKER
    if isinstance(value, Mapping):
        out: dict[Any, Any] = {}
        for k, v in value.items():
            safe_k = _redact_value(k) if isinstance(k, str) else k
            out[safe_k] = _redact_value(v)
        return out
    if isinstance(value, list):
        return [_redact_value(item) for item in value]
    if isinstance(value, tuple):
        return tuple(_redact_value(item) for item in value)
    return value


def redact_tainted_lessons(lessons: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Recursively redact any secret-bearing string across every lesson field (including provenance)."""
    return [_redact_value(lesson) for lesson in lessons]


__all__ = [
    "CANDIDATE_CATEGORY",
    "CANDIDATE_LICENSE",
    "CANDIDATE_VERSION",
    "LESSON_KINDS",
    "distill_run",
    "redact_tainted_lessons",
    "verify_candidate_skill",
]
