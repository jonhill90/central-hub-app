#!/usr/bin/env python3
"""Fast deterministic doc-inventory verification for central-hub-app.

Checks that key counts quoted in README.md, docs/PRD.md, docs/architecture.md,
and docs/specs/README.md match live repository code. Exits non-zero on drift.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import yaml


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    errors: list[str] = []

    # 1. MCP tool counts
    server_py = (root / "services/mcp/src/hub_mcp/server.py").read_text()
    default_mcp = len(re.findall(r"^@mcp\.tool\(\)", server_py, re.M))
    opt_in_server = len(re.findall(r"^\s+mcp\.tool\(", server_py, re.M))
    cp_py = (root / "services/mcp/src/hub_mcp/control_plane.py").read_text()
    be_py = (root / "services/mcp/src/hub_mcp/box_exec.py").read_text()
    opt_in_cp = len(re.findall(r"mcp\.tool\(", cp_py))
    opt_in_be = len(re.findall(r"mcp\.tool\(", be_py))
    opt_in_total = opt_in_server + opt_in_cp + opt_in_be
    total_mcp = default_mcp + opt_in_total

    # 2. OpenAPI paths & operations
    spec = yaml.safe_load((root / "services/web/openapi/hub-api.yaml").read_text())
    paths = spec.get("paths", {})
    methods = {"get", "post", "put", "delete", "patch", "head", "options"}
    openapi_paths = len(paths)
    openapi_ops = sum(
        1 for p in paths.values() if isinstance(p, dict) for k in p if k.lower() in methods
    )

    # 3. Frontend page.tsx routes
    routes = len(list((root / "services/web/src/app").rglob("page.tsx")))

    # 4. Bundled loop graphs
    graphs = len(list((root / "services/loop-engine/graphs").glob("*.json")))

    # 5. Specs & docs/specs/README.md completeness
    spec_files = sorted((root / "docs/specs").glob("[0-9]*.md"))
    spec_count = len(spec_files)
    specs_readme = root / "docs/specs/README.md"
    if not specs_readme.is_file():
        errors.append("missing docs/specs/README.md")
    else:
        idx_text = specs_readme.read_text()
        missing = [sf.name for sf in spec_files if f"({sf.name})" not in idx_text]
        if missing:
            errors.append(f"docs/specs/README.md missing {len(missing)} specs: {missing[:5]}")
        # Verify each spec's status in the index matches its front matter
        for sf in spec_files:
            fm_m = re.match(r"^---\n(.*?)\n---", sf.read_text(), re.S)
            if not fm_m:
                continue
            sm = re.search(r"^status:\s*(.+)$", fm_m.group(1), re.M)
            if not sm:
                continue
            st = sm.group(1).strip().strip('"\'')
            row_re = re.compile(rf"\({re.escape(sf.name)}\)\s*\|\s*`([^`]+)`")
            rm = row_re.search(idx_text)
            if rm and rm.group(1) != st:
                errors.append(f"docs/specs/README.md status mismatch for {sf.name}: {rm.group(1)!r} != {st!r}")

    # 6. Doc assertions
    checks = [
        ("README.md", f"`{default_mcp}` default tools"),
        ("README.md", f"`{opt_in_total}` opt-in"),
        ("README.md", f"`{total_mcp}` total"),
        ("README.md", f"`{openapi_ops}` OpenAPI operations across `{openapi_paths}` paths"),
        ("README.md", f"`{routes}` `page.tsx` routes"),
        ("README.md", f"`{graphs}` bundled"),
        ("docs/PRD.md", f"`{openapi_ops}` OpenAPI operations across `{openapi_paths}` paths"),
        ("docs/PRD.md", f"`{openapi_ops}` operations"),
        ("docs/PRD.md", f"`{routes}` `page.tsx` UI routes"),
        ("docs/PRD.md", f"`{graphs}` bundled loop graphs"),
        ("docs/architecture.md", f"{openapi_ops}-op /api/v1"),
        ("docs/README.md", f"`{openapi_ops}` OpenAPI operations"),
        ("docs/runbooks/README.md", f"`{openapi_ops}`-op OpenAPI"),
        ("docs/runbooks/build-and-test-web.md", f"`{openapi_ops}` operations"),
        ("docs/reference/web-app.md", f"`{openapi_ops}` OpenAPI operations"),
        ("docs/reference/web-app.md", f"record `{openapi_ops}` operations"),
    ]
    for rel, needle in checks:
        txt = (root / rel).read_text()
        if needle not in txt:
            errors.append(f"{rel}: expected substring {needle!r} not found")

    if errors:
        print("check_doc_facts: FAILED")
        for err in errors:
            print(f"  - {err}")
        return 1

    print(
        f"check_doc_facts: OK "
        f"(mcp={default_mcp}+{opt_in_total}={total_mcp}, "
        f"openapi={openapi_paths}p/{openapi_ops}op, "
        f"routes={routes}, graphs={graphs}, specs={spec_count})"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
