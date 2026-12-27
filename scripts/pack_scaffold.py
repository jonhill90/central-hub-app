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
import sys
from pathlib import Path
from typing import Any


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
    parser.add_argument("--spec", required=True, type=Path, help="Path to pack spec JSON/YAML file.")
    parser.add_argument("--out-dir", default=Path("packs"), type=Path, help="Output packs root directory.")
    parser.add_argument("--register-tech-tree", type=Path, default=None, help="Optional tech-tree.json path.")
    parser.add_argument("--check", action="store_true", help="Verify generated output matches existing files.")
    args = parser.parse_args(argv)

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
