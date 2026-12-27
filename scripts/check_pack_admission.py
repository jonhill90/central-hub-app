#!/usr/bin/env python3
"""Run the 6-layer pack admission gate across all packs under packs/."""

from __future__ import annotations

import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
LOOP_ENGINE_SRC = REPO_ROOT / "services" / "loop-engine" / "src"
if str(LOOP_ENGINE_SRC) not in sys.path:
    sys.path.insert(0, str(LOOP_ENGINE_SRC))

from loop_engine.pack_admission import evaluate_all_packs  # noqa: E402


def main() -> int:
    packs_root = REPO_ROOT / "packs"
    results = evaluate_all_packs(packs_root)
    failed = [r for r in results if r["status"] != "admitted"]
    print(json.dumps({
        "total": len(results),
        "admitted": len(results) - len(failed),
        "quarantined": len(failed),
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
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
