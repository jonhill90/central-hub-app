#!/usr/bin/env python3
"""Deterministic Integration Pack scaffolder (RB-0315).

Pure Python stdlib CLI (zero extra dependencies).
Generates:
  - <out-dir>/<id>/pack.json
  - <out-dir>/<id>/SKILL.md (<= 80 lines)
  - Optional <out-dir>/<id>/infra_claim.yaml (Option A GitOps values-only PR artifact)
  - Optional --register-tech-tree <path> deterministic update to tech-tree.json

Usage:
    python3 scripts/pack_scaffold.py --spec spec.json --out-dir packs/
    python3 scripts/pack_scaffold.py --spec spec.json --out-dir packs/ --check
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any


_SAFE_ID_RE = re.compile(r"[^a-z0-9-]+")


def _slugify(value: str) -> str:
    slug = _SAFE_ID_RE.sub("-", value.lower()).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)
    return slug[:60] if slug else "forged-pack"


def spec_from_openapi(
    openapi_path: Path,
    *,
    pack_id: str | None = None,
    license_id: str = "MIT",
) -> dict[str, Any]:
    """Build a pack scaffold spec from an OpenAPI 3.x JSON/YAML document (GET/HEAD read-only only)."""
    doc = _load_spec(openapi_path)
    info = doc.get("info") if isinstance(doc.get("info"), dict) else {}
    title = str(info.get("title") or openapi_path.stem)
    version = str(info.get("version") or "0.1.0")
    if not re.match(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version):
        version = "0.1.0"
    description = str(info.get("description") or f"Read-only forged pack for {title}.").strip().splitlines()[0]
    raw_lic = info.get("license")
    doc_license = ""
    if isinstance(raw_lic, dict):
        doc_license = str(raw_lic.get("identifier") or raw_lic.get("name") or "").strip()
    elif isinstance(raw_lic, str):
        doc_license = raw_lic.strip()
    resolved_license = doc_license or license_id
    resolved_id = _slugify(pack_id or title)

    actions: list[dict[str, Any]] = []
    paths = doc.get("paths") if isinstance(doc.get("paths"), dict) else {}
    for route in sorted(paths.keys()):
        item = paths[route]
        if not isinstance(item, dict):
            continue
        for method in ("get", "head"):
            op = item.get(method)
            if not isinstance(op, dict):
                continue
            raw_op_id = str(op.get("operationId") or f"{method}_{route}")
            action_id = _slugify(raw_op_id).replace("-", "_")
            summary = str(op.get("summary") or f"{method.upper()} {route}").strip()
            actions.append({
                "id": action_id,
                "method": method.upper(),
                "path": route,
                "read_only": True,
                "description": summary[:200],
            })

    probe_path = actions[0]["path"] if actions else "/health"
    return {
        "id": resolved_id,
        "name": title,
        "version": version,
        "license": resolved_license,
        "description": description[:240],
        "mode": "connect-existing",
        "read_only": True,
        "probe": {"type": "http", "path": probe_path},
        "auth": {"type": "none"},
        "actions": actions,
        "capabilities": {"read_probe": True, "mcp_read_tool": bool(actions)},
        "_forged_from_openapi": True,
    }


def render_admission_rego(spec: dict[str, Any]) -> str:
    """Render per-pack OPA Rego policy allowing only forged read-only actions."""
    pack_id = spec["id"]
    pkg_name = pack_id.replace("-", "_")
    allowed = sorted({
        a["id"]
        for a in spec.get("actions", [])
        if isinstance(a, dict) and a.get("read_only") is True and a.get("method") in {"GET", "HEAD"}
    })
    allowed_json = json.dumps(allowed)
    lines = [
        f"package central_hub.packs.{pkg_name}",
        "",
        "default allow := false",
        "",
        f"allowed_actions := {allowed_json}",
        "",
        "allow if {",
        '    input.method in {"GET", "HEAD"}',
        "    input.action in allowed_actions",
        "}",
        "",
        "deny contains msg if {",
        '    not input.method in {"GET", "HEAD"}',
        '    msg := sprintf("unsafe method denied for pack %s: %v", [input.pack_id, input.method])',
        "}",
        "",
        "deny contains msg if {",
        '    input.method in {"GET", "HEAD"}',
        "    not input.action in allowed_actions",
        '    msg := sprintf("unlisted action denied for pack %s: %v", [input.pack_id, input.action])',
        "}",
    ]
    return "\n".join(lines) + "\n"


def _load_spec(spec_path: Path) -> dict[str, Any]:
    raw = spec_path.read_text(encoding="utf-8")
    if spec_path.suffix.lower() in {".yaml", ".yml"}:
        try:
            import yaml  # type: ignore[import-untyped]
        except ImportError as exc:
            raise SystemExit(f"PyYAML required for {spec_path.suffix} specs (or pass JSON): {exc}") from exc
        data = yaml.safe_load(raw)
    else:
        data = json.loads(raw)
    if not isinstance(data, dict):
        raise SystemExit("Spec root must be a JSON/YAML object.")
    return data


def render_pack_json(spec: dict[str, Any]) -> str:
    pack_id = spec["id"]
    manifest: dict[str, Any] = {
        "schema_version": "1",
        "id": pack_id,
        "name": spec["name"],
        "version": spec.get("version", "0.1.0"),
        "license": spec.get("license", "MIT"),
        "description": spec["description"],
        "connector": {
            "mode": spec.get("mode", "connect-existing"),
            "read_only": bool(spec.get("read_only", True)),
            "probe": spec.get("probe", {"type": "http", "path": "/health"}),
            "auth": spec.get("auth", {"type": "none"}),
            "actions": spec.get("actions", []),
        },
        "widgets": spec.get(
            "widgets",
            [
                {
                    "id": f"{pack_id}-status",
                    "primitive": "status-list",
                    "title": f"{spec['name']} Status",
                }
            ],
        ),
        "skill_path": f"packs/{pack_id}/SKILL.md",
    }
    if spec.get("tags"):
        manifest["tags"] = list(spec["tags"])
    if spec.get("core_slot"):
        manifest["core_slot"] = spec["core_slot"]
    if spec.get("trust_zone"):
        manifest["trust_zone"] = spec["trust_zone"]
    if spec.get("capabilities"):
        manifest["capabilities"] = dict(spec["capabilities"])
    if spec.get("infra_claim"):
        claim = dict(spec["infra_claim"])
        claim["gitops_pr_only"] = True
        manifest["infra_claim"] = claim
    if spec.get("paid_edition_check"):
        manifest["paid_edition_check"] = dict(spec["paid_edition_check"])
    return json.dumps(manifest, indent=2) + "\n"


def render_skill_md(spec: dict[str, Any]) -> str:
    pack_id = spec["id"]
    name = spec["name"]
    desc = spec["description"]
    lic = spec.get("license", "MIT")
    probe = spec.get("probe", {"type": "http", "path": "/health"})
    lines = [
        f"# {name} (`{pack_id}`)",
        "",
        desc,
        "",
        "## License & Posture",
        f"- License: `{lic}` (STD-0006 strict-FOSS)",
        f"- Mode: `{spec.get('mode', 'connect-existing')}` (read-only by default)",
        "",
        "## Connectivity Probe",
        f"- Type: `{probe.get('type', 'http')}`",
    ]
    if probe.get("path"):
        lines.append(f"- Path: `{probe['path']}`")
    if probe.get("env"):
        lines.append(f"- Env Var: `{probe['env']}`")
    lines.extend([
        "",
        "## Safety Rules",
        "- Never store literal secrets, private hostnames, or local user paths.",
        "- Never mutate production infrastructure directly; use GitOps PRs only.",
    ])
    return "\n".join(lines[:80]) + "\n"


def render_infra_claim_yaml(spec: dict[str, Any]) -> str | None:
    claim = spec.get("infra_claim")
    if not claim:
        return None
    target = claim["target"]
    module_ref = claim["module_ref"]
    values = claim.get("values") or {}
    lines = [
        f"# Option A GitOps values-only PR artifact for {spec['id']}",
        "# Generated deterministically by scripts/pack_scaffold.py",
        "gitops_pr_only: true",
        f"pack_id: {spec['id']}",
        f"target: {target}",
        f"module_ref: {module_ref}",
        "values:",
    ]
    if values:
        for k in sorted(values.keys()):
            lines.append(f"  {k}: {json.dumps(values[k])}")
    else:
        lines.append("  {}")
    return "\n".join(lines) + "\n"


def _register_tech_tree(tree_path: Path, spec: dict[str, Any], check_only: bool) -> bool:
    tree = json.loads(tree_path.read_text(encoding="utf-8"))
    nodes = tree.setdefault("nodes", [])
    pack_id = spec["id"]
    if any(n.get("pack_id") == pack_id for n in nodes):
        return True
    node = {
        "id": pack_id,
        "pack_id": pack_id,
        "label": spec["name"],
        "tier": spec.get("tier", "extension"),
        "description": spec["description"],
    }
    nodes.append(node)
    rendered = json.dumps(tree, indent=2) + "\n"
    if check_only:
        return tree_path.read_text(encoding="utf-8") == rendered
    tree_path.write_text(rendered, encoding="utf-8")
    return True


def scaffold_pack(
    spec: dict[str, Any],
    out_dir: Path,
    *,
    check_only: bool = False,
    tech_tree_path: Path | None = None,
) -> list[str]:
    pack_dir = out_dir / spec["id"]
    outputs: dict[Path, str] = {
        pack_dir / "pack.json": render_pack_json(spec),
        pack_dir / "SKILL.md": render_skill_md(spec),
    }
    if spec.get("_forged_from_openapi"):
        outputs[pack_dir / "admission.rego"] = render_admission_rego(spec)
    claim_yaml = render_infra_claim_yaml(spec)
    if claim_yaml is not None:
        outputs[pack_dir / "infra_claim.yaml"] = claim_yaml

    mismatches: list[str] = []
    if check_only:
        for path, expected in outputs.items():
            if not path.is_file():
                mismatches.append(f"missing: {path}")
            elif path.read_text(encoding="utf-8") != expected:
                mismatches.append(f"diff: {path}")
        if tech_tree_path is not None and not _register_tech_tree(tech_tree_path, spec, True):
            mismatches.append(f"diff: {tech_tree_path}")
        return mismatches

    pack_dir.mkdir(parents=True, exist_ok=True)
    for path, content in outputs.items():
        path.write_text(content, encoding="utf-8")
    if tech_tree_path is not None:
        _register_tech_tree(tech_tree_path, spec, False)
    return []


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Deterministic Integration Pack scaffolder.")
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--spec", type=Path, help="Path to pack spec JSON/YAML file.")
    src.add_argument("--from-openapi", type=Path, help="Path to OpenAPI 3.x JSON/YAML spec to forge.")
    parser.add_argument("--id", dest="pack_id", default=None, help="Override forged pack ID.")
    parser.add_argument("--license", dest="license_id", default="MIT", help="SPDX license for forged pack.")
    parser.add_argument("--out-dir", default=Path("packs"), type=Path, help="Output packs root directory.")
    parser.add_argument("--register-tech-tree", type=Path, default=None, help="Optional tech-tree.json path.")
    parser.add_argument("--check", action="store_true", help="Verify generated output matches existing files.")
    args = parser.parse_args(argv)

    if args.from_openapi is not None:
        spec = spec_from_openapi(args.from_openapi, pack_id=args.pack_id, license_id=args.license_id)
    else:
        spec = _load_spec(args.spec)
    mismatches = scaffold_pack(
        spec,
        args.out_dir,
        check_only=args.check,
        tech_tree_path=args.register_tech_tree,
    )
    if mismatches:
        for m in mismatches:
            print(m, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
