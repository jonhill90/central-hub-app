"""Pure-stdlib loader and strict validator for Dual-Unlock Integration Pack manifests (v1).

Scans ``packs/<pack_id>/pack.json`` (configurable via ``HUB_PACKS_DIR``), validates each
manifest against the v1 schema contract, fails closed on invalid manifests or path traversal,
and rejects secret literals or non-placeholder inline credentials.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

PACKS_DIR_ENV = "HUB_PACKS_DIR"
REQUIRED_FIELDS = (
    "schema_version",
    "id",
    "name",
    "version",
    "license",
    "description",
    "connector",
    "widgets",
)
OPTIONAL_FIELDS = (
    "category",
    "kind",
    "room",
    "skill_path",
    "deploy",
    "tags",
    "core_slot",
    "trust_zone",
    "capabilities",
    "infra_claim",
    "paid_edition_check",
    "digest_sha256",
)
ALLOWED_TOP_LEVEL_FIELDS = frozenset(REQUIRED_FIELDS + OPTIONAL_FIELDS)
CORE_SLOTS = frozenset({
    "compute-provider",
    "screen-provider",
    "browser-zone",
    "identity-zone",
})
# SPEC-0129: a pack is a third-party integration (a "mod") that ships placeable widgets (blocks) and live probes.
# It is never an agent skill; `skill_path` is only the operator note shipped beside the integration.
PACK_CATEGORIES = (
    "Agent Harnesses",
    "Compute & Infra",
    "Identity & Secrets",
    "Memory & Knowledge",
    "Browser & Desktop",
    "Apps & Ops",
)
PACK_KIND = "integration"
CONNECTOR_MODES = frozenset({"connect-existing", "deploy-optional"})
WIDGET_PRIMITIVES = frozenset({
    "stat-strip",
    "status-list",
    "data-table",
    "log-stream",
    "timeline",
    "key-value",
    "action-bar",
    "live-feed",
})
PACK_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
SEMVER_RE = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
    r"(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)
ENV_PLACEHOLDER_RE = re.compile(r"^(?:(?:Bearer|Basic)\s+)?\$\{[A-Z_][A-Z0-9_]*\}$", re.I)
SECRET_KEY_RE = re.compile(
    r"(passwords?|passwd|secrets?|tokens?|api[_-]?keys?|private[_-]?keys?|authorization|credentials?)",
    re.I,
)
SECRET_LITERAL_RE = re.compile(
    r"(sk-[A-Za-z0-9_-]{20,}"
    r"|gh[pousr]_[A-Za-z0-9]{20,}"
    r"|github_pat_[A-Za-z0-9_]{20,}"
    r"|AKIA[0-9A-Z]{16}"
    r"|-----BEGIN [A-Z ]*PRIVATE KEY-----"
    r"|\b(?:Bearer|Basic)\s+(?!\$\{[A-Z_][A-Z0-9_]*\})\S+)",
    re.I,
)


class PackError(Exception):
    """Base error for integration pack loading and validation."""


class PackNotFoundError(PackError):
    """Raised when a pack id is unknown or invalid."""


class PackValidationError(PackError):
    """Raised when a pack manifest fails strict schema or security validation."""


def default_packs_dir() -> Path:
    """Resolve the packs root directory from ``HUB_PACKS_DIR``, repo checkout, or container default."""
    env = os.environ.get(PACKS_DIR_ENV)
    if env:
        return Path(env)
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "packs"
        if candidate.is_dir():
            return candidate
    return Path("/app/packs")


def _check_no_secrets(value: Any, path: str = "$", *, sensitive_key: bool = False) -> None:
    if isinstance(value, str):
        if SECRET_LITERAL_RE.search(value):
            raise PackValidationError(f"{path}: secret literal detected in pack manifest")
        if sensitive_key and value.strip() and not ENV_PLACEHOLDER_RE.fullmatch(value.strip()):
            raise PackValidationError(
                f"{path}: inline credential value must be an env-var placeholder like ${{ENV_VAR}}"
            )
        return
    if isinstance(value, list):
        for idx, item in enumerate(value):
            _check_no_secrets(item, f"{path}[{idx}]", sensitive_key=sensitive_key)
        return
    if isinstance(value, dict):
        for key, item in value.items():
            key_str = str(key)
            child_path = f"{path}.{key_str}"
            is_sensitive = sensitive_key or bool(SECRET_KEY_RE.search(key_str))
            _check_no_secrets(item, child_path, sensitive_key=is_sensitive)
        return
    if sensitive_key and value is not None:
        raise PackValidationError(
            f"{path}: inline credential value must be an env-var placeholder like ${{ENV_VAR}}"
        )


def validate_pack(
    data: Any,
    *,
    expected_id: str | None = None,
    pack_dir: Path | None = None,
) -> dict[str, Any]:
    """Validate a parsed pack manifest dictionary and return a normalized shallow copy."""
    if not isinstance(data, dict):
        raise PackValidationError("pack manifest must be a JSON object")

    unknown_fields = sorted(set(data.keys()) - ALLOWED_TOP_LEVEL_FIELDS)
    if unknown_fields:
        raise PackValidationError(f"unknown top-level field(s): {', '.join(unknown_fields)}")

    for field in REQUIRED_FIELDS:
        if field not in data:
            raise PackValidationError(f"missing required field: {field}")

    if data["schema_version"] != "1":
        raise PackValidationError("schema_version must be '1'")

    pack_id = data["id"]
    if not isinstance(pack_id, str) or not PACK_ID_RE.fullmatch(pack_id):
        raise PackValidationError("id must match ^[a-z0-9][a-z0-9-]{1,62}$")
    if expected_id is not None and pack_id != expected_id:
        raise PackValidationError(f"pack id '{pack_id}' does not match directory '{expected_id}'")

    for text_field in ("name", "license", "description"):
        val = data[text_field]
        if not isinstance(val, str) or not val.strip():
            raise PackValidationError(f"{text_field} must be a non-empty string")

    version = data["version"]
    if not isinstance(version, str) or not SEMVER_RE.fullmatch(version):
        raise PackValidationError("version must be a valid semver string")

    connector = data["connector"]
    if not isinstance(connector, dict):
        raise PackValidationError("connector must be an object")
    for req in ("mode", "probe", "auth", "actions"):
        if req not in connector:
            raise PackValidationError(f"connector missing required field: {req}")
    if connector["mode"] not in CONNECTOR_MODES:
        raise PackValidationError(f"connector.mode must be one of {sorted(CONNECTOR_MODES)}")
    if not isinstance(connector["probe"], dict):
        raise PackValidationError("connector.probe must be an object")
    if not isinstance(connector["auth"], dict):
        raise PackValidationError("connector.auth must be an object")
    if not isinstance(connector["actions"], list):
        raise PackValidationError("connector.actions must be an array")
    normalized_actions: list[dict[str, Any]] = []
    for idx, action in enumerate(connector["actions"]):
        if not isinstance(action, dict):
            raise PackValidationError(f"connector.actions[{idx}] must be an object")
        action_id = action.get("id")
        if not isinstance(action_id, str) or not action_id.strip():
            raise PackValidationError(f"connector.actions[{idx}].id must be a non-empty string")
        if "summary" in action and not isinstance(action["summary"], str):
            raise PackValidationError(f"connector.actions[{idx}].summary must be a string")
        if "read_only" in action and not isinstance(action["read_only"], bool):
            raise PackValidationError(f"connector.actions[{idx}].read_only must be a boolean")
        normalized_actions.append({"read_only": True, **action})
    if "read_only" in connector and not isinstance(connector["read_only"], bool):
        raise PackValidationError("connector.read_only must be a boolean")

    widgets = data["widgets"]
    if not isinstance(widgets, list):
        raise PackValidationError("widgets must be an array")
    for idx, widget in enumerate(widgets):
        if not isinstance(widget, dict):
            raise PackValidationError(f"widgets[{idx}] must be an object")
        for req in ("id", "primitive", "title"):
            if req not in widget or not isinstance(widget[req], str) or not widget[req].strip():
                raise PackValidationError(f"widgets[{idx}].{req} must be a non-empty string")
        if widget["primitive"] not in WIDGET_PRIMITIVES:
            raise PackValidationError(
                f"widgets[{idx}].primitive '{widget['primitive']}' is not a valid widget primitive"
            )

    if "category" in data and data["category"] not in PACK_CATEGORIES:
        raise PackValidationError(f"category must be one of {list(PACK_CATEGORIES)}")
    if "kind" in data and data["kind"] != PACK_KIND:
        raise PackValidationError(f"kind must be '{PACK_KIND}': a pack is an integration, never a skill")
    if "room" in data and not isinstance(data["room"], dict):
        raise PackValidationError("room must be an object")
    if "deploy" in data and not isinstance(data["deploy"], dict):
        raise PackValidationError("deploy must be an object")
    if "skill_path" in data:
        skill_path = data["skill_path"]
        if (
            not isinstance(skill_path, str)
            or not skill_path.strip()
            or skill_path.startswith(("/", "\\"))
            or Path(skill_path).is_absolute()
            or ".." in Path(skill_path).parts
        ):
            raise PackValidationError("skill_path must be a safe relative path")
        if pack_dir is not None:
            resolved_dir = pack_dir.resolve()
            resolved_skill = (resolved_dir / skill_path).resolve()
            try:
                resolved_skill.relative_to(resolved_dir)
            except ValueError as exc:
                raise PackValidationError("skill_path escapes pack directory") from exc
    if "tags" in data:
        if not isinstance(data["tags"], list) or not all(isinstance(t, str) and t.strip() for t in data["tags"]):
            raise PackValidationError("tags must be an array of non-empty strings")
    if "core_slot" in data:
        core_slot = data["core_slot"]
        if not isinstance(core_slot, str) or core_slot not in CORE_SLOTS:
            raise PackValidationError(f"core_slot must be one of {sorted(CORE_SLOTS)}")
    if "trust_zone" in data:
        trust_zone = data["trust_zone"]
        if not isinstance(trust_zone, str) or not trust_zone.strip():
            raise PackValidationError("trust_zone must be a non-empty string")

    _check_no_secrets(data)

    normalized = dict(data)
    normalized["connector"] = {"read_only": True, **connector, "actions": normalized_actions}
    return normalized


def _resolve_pack_manifest(root: Path, pack_id: str) -> Path:
    if not isinstance(pack_id, str) or not PACK_ID_RE.fullmatch(pack_id):
        raise PackNotFoundError(f"invalid pack id: {pack_id!r}")
    root_resolved = root.resolve()
    manifest = (root_resolved / pack_id / "pack.json").resolve()
    try:
        manifest.relative_to(root_resolved)
    except ValueError as exc:
        raise PackValidationError(f"path traversal detected for pack id '{pack_id}'") from exc
    return manifest


def _load_manifest(manifest: Path, expected_id: str) -> dict[str, Any]:
    try:
        raw = manifest.read_text(encoding="utf-8")
    except OSError as exc:
        raise PackValidationError(f"unable to read pack manifest '{expected_id}': {exc}") from exc
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise PackValidationError(f"invalid JSON in pack manifest '{expected_id}': {exc}") from exc
    return validate_pack(data, expected_id=expected_id, pack_dir=manifest.parent)


def list_packs(packs_dir: Path | str | None = None) -> list[dict[str, Any]]:
    """Return all validated packs sorted deterministically by ``id``."""
    root = Path(packs_dir) if packs_dir is not None else default_packs_dir()
    if not root.exists():
        return []
    packs: list[dict[str, Any]] = []
    for entry in sorted(root.iterdir(), key=lambda p: p.name):
        if not entry.is_dir() or entry.name == "schema":
            continue
        manifest = entry / "pack.json"
        if not manifest.is_file():
            continue
        packs.append(_load_manifest(_resolve_pack_manifest(root, entry.name), expected_id=entry.name))
    packs.sort(key=lambda p: p["id"])
    return packs


def get_pack(pack_id: str, packs_dir: Path | str | None = None) -> dict[str, Any]:
    """Load and validate a single pack by ``pack_id``."""
    root = Path(packs_dir) if packs_dir is not None else default_packs_dir()
    manifest = _resolve_pack_manifest(root, pack_id)
    if not manifest.is_file():
        raise PackNotFoundError(f"pack not found: {pack_id}")
    return _load_manifest(manifest, expected_id=pack_id)


def list_packs_by_slot(slot: str, packs_dir: Path | str | None = None) -> list[dict[str, Any]]:
    """Return all validated packs bound to a specific SPEC-0087 ``core_slot``."""
    if not isinstance(slot, str) or slot not in CORE_SLOTS:
        raise PackValidationError(f"core_slot must be one of {sorted(CORE_SLOTS)}")
    return [pack for pack in list_packs(packs_dir=packs_dir) if pack.get("core_slot") == slot]


def list_pack_widgets(packs_dir: Path | str | None = None) -> list[dict[str, Any]]:
    """Aggregate typed widget specs and connector probe metadata across all loaded packs."""
    items: list[dict[str, Any]] = []
    for pack in list_packs(packs_dir=packs_dir):
        connector = pack.get("connector", {})
        probe = connector.get("probe", {}) if isinstance(connector, dict) else {}
        mode = connector.get("mode") if isinstance(connector, dict) else None
        read_only = bool(connector.get("read_only", True)) if isinstance(connector, dict) else True
        widgets = [
            {
                "id": w["id"],
                "primitive": w["primitive"],
                "title": w["title"],
                **({k: v for k, v in w.items() if k not in {"id", "primitive", "title"}}),
            }
            for w in pack.get("widgets", [])
        ]
        items.append({
            "pack_id": pack["id"],
            "name": pack["name"],
            "version": pack["version"],
            "mode": mode,
            "read_only": read_only,
            "status": "manifest_ready",
            "measured": False,
            "core_slot": pack.get("core_slot"),
            "trust_zone": pack.get("trust_zone"),
            "category": pack.get("category"),
            "kind": pack.get("kind", PACK_KIND),
            "description": pack.get("description"),
            "probe": probe,
            "widgets": widgets,
            "widget_count": len(widgets),
        })
    return items
