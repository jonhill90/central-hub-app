#!/usr/bin/env python3
"""Run the 6-layer pack admission gate across all packs under packs/.

Runs the deterministic Python admission mirror across every pack directory, and
additionally runs ``conftest test`` against ``policies/pack_admission.rego``
when ``conftest`` is available on PATH.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
LOOP_ENGINE_SRC = REPO_ROOT / "services" / "loop-engine" / "src"
if str(LOOP_ENGINE_SRC) not in sys.path:
    sys.path.insert(0, str(LOOP_ENGINE_SRC))

from loop_engine.pack_admission import evaluate_all_packs  # noqa: E402


def _run_conftest(packs_root: Path) -> dict[str, object]:
    conftest_bin = shutil.which("conftest")
    policy_path = REPO_ROOT / "policies" / "pack_admission.rego"
    if not conftest_bin or not policy_path.is_file():
        return {"ran": False, "reason": "conftest_or_policy_unavailable"}
    manifests = sorted(str(p) for p in packs_root.glob("*/pack.json"))
    if not manifests:
        return {"ran": False, "reason": "no_manifests"}
    proc = subprocess.run(
        [conftest_bin, "test", "--policy", str(policy_path), "--namespace", "central_hub.pack_admission", *manifests],
        shell=False,
        capture_output=True,
        text=True,
        check=False,
    )
    return {
        "ran": True,
        "returncode": proc.returncode,
        "ok": proc.returncode == 0,
    }


def main() -> int:
    packs_root = REPO_ROOT / "packs"
    results = evaluate_all_packs(packs_root)
    failed = [r for r in results if r["status"] != "admitted"]
    conftest_status = _run_conftest(packs_root)
    conftest_failed = bool(conftest_status.get("ran")) and not bool(conftest_status.get("ok"))
    print(json.dumps({
        "total": len(results),
        "admitted": len(results) - len(failed),
        "quarantined": len(failed),
        "conftest": conftest_status,
        "results": [
            {
                "pack_id": r["pack_id"],
                "status": r["status"],
                "isolation_tier": r["isolation_tier"],
                "violations": r["violations"],
            }
            for r in results
        ],
    }, indent=2))
    return 1 if (failed or conftest_failed) else 0


if __name__ == "__main__":
    raise SystemExit(main())
