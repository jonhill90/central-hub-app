#!/usr/bin/env python3
"""CLI wrapper for HubBrain SQLite WAL + FTS5 indexer, benchmark, and radar (W52)."""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent
_SRC_DIR = _REPO_ROOT / "services" / "loop-engine" / "src"
if str(_SRC_DIR) not in sys.path:
    sys.path.insert(0, str(_SRC_DIR))

from loop_engine.hub_brain import HubBrain  # noqa: E402

DEFAULT_DB = Path.home() / ".gemini" / "antigravity" / "scratch" / "central-hub-harness" / "evidence" / "hub-brain-live.sqlite"
DEFAULT_ROOTS = (
    ("agent-notebook", str(Path.home() / "source" / "repos" / "Personal" / "agent-notebook")),
    ("central-hub", str(Path.home() / "source" / "projects" / "central-hub")),
    ("central-hub-app", str(Path.home() / "source" / "projects" / "central-hub-app")),
)
DEFAULT_BENCHMARK_QUERIES = (
    "hub-mcp OAuth Keycloak",
    "pack_telemetry ALLOWED_STATUSES",
    "palapapps01 zero-trust",
    "SPEC-0111",
    "STD-0006 FOSS",
    "D-0046",
    "FTS5 BM25 embeddings",
    "OPNsense Unbound Split DNS",
)


def _parse_root(raw: str) -> tuple[str, Path]:
    if "=" not in raw:
        raise argparse.ArgumentTypeError(f"expected LABEL=PATH, got {raw!r}")
    label, path_str = raw.split("=", 1)
    label = label.strip()
    path_str = path_str.strip()
    if not label or not path_str:
        raise argparse.ArgumentTypeError(f"expected non-empty LABEL=PATH, got {raw!r}")
    return label, Path(path_str)


def _git_short_head(path: Path) -> str | None:
    if not (path / ".git").exists():
        return None
    try:
        out = subprocess.check_output(
            ["git", "-C", str(path), "rev-parse", "--short", "HEAD"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
        ).strip()
        return out or None
    except Exception:  # noqa: BLE001
        return None


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, math.ceil((pct / 100.0) * len(ordered)) - 1))
    return round(ordered[idx], 3)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Index and search HubBrain SQLite WAL+FTS5 knowledge base.")
    parser.add_argument("--db", default=str(DEFAULT_DB), help="SQLite DB path (0600 enforced).")
    parser.add_argument(
        "--root",
        action="append",
        type=_parse_root,
        default=None,
        help="Repeatable LABEL=PATH root to index. Defaults to Jon's 3 canonical repos.",
    )
    parser.add_argument("--embed", action="store_true", help="Compute optional dense embeddings via env URL.")
    parser.add_argument(
        "--include-transcripts",
        action="store_true",
        help="Opt-in incremental SHA-256 indexing of scrubbed local session transcripts (.jsonl/.md/.txt).",
    )
    parser.add_argument(
        "--transcripts-dir",
        default=None,
        help="Optional directory of session transcripts to index when --include-transcripts is set.",
    )
    parser.add_argument("--query", default=None, help="Run an ad-hoc search query after indexing.")
    parser.add_argument("--limit", type=int, default=10, help="Max results for --query.")
    parser.add_argument("--benchmark", action="store_true", help="Run representative query latency benchmark.")
    parser.add_argument("--radar", action="store_true", help="Run Contradiction & Staleness Radar.")
    parser.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")
    args = parser.parse_args(argv)

    roots = list(args.root) if args.root else [(label, Path(p)) for label, p in DEFAULT_ROOTS]
    transcripts_dir: Path | None = None
    if args.include_transcripts:
        transcripts_dir = (
            Path(args.transcripts_dir).expanduser()
            if args.transcripts_dir
            else Path.home() / ".gemini" / "antigravity" / "transcripts"
        )
    db_path = Path(args.db).expanduser()

    with HubBrain(db_path) as brain:
        stats = brain.index_roots(roots, embed=args.embed, delete_missing=True)
        transcripts_stats = None
        if transcripts_dir is not None:
            transcripts_stats = brain.index_transcripts(
                transcripts_dir,
                embed=args.embed,
                delete_missing=True,
            )
            stats.indexed += transcripts_stats.indexed
            stats.updated += transcripts_stats.updated
            stats.skipped_unchanged += transcripts_stats.skipped_unchanged
            stats.deleted += transcripts_stats.deleted
            stats.excluded += transcripts_stats.excluded
            stats.errors += transcripts_stats.errors
            stats.embedded_count += transcripts_stats.embedded_count
            stats.total_docs = transcripts_stats.total_docs
            stats.elapsed_ms = round(stats.elapsed_ms + transcripts_stats.elapsed_ms, 2)
        payload: dict[str, object] = {
            "db": str(db_path),
            "roots": [{"label": lbl, "path": str(p)} for lbl, p in roots],
            "index": stats.to_dict(),
        }
        if transcripts_stats is not None:
            payload["transcripts_dir"] = str(transcripts_dir)
            payload["transcripts_index"] = transcripts_stats.to_dict()

        if args.query:
            payload["query"] = brain.search(args.query, limit=args.limit).to_dict()

        if args.benchmark:
            latencies: list[float] = []
            modes: dict[str, int] = {}
            per_query: list[dict[str, object]] = []
            for q in DEFAULT_BENCHMARK_QUERIES:
                resp = brain.search(q, limit=10)
                latencies.append(resp.latency_ms)
                modes[resp.mode] = modes.get(resp.mode, 0) + 1
                per_query.append(
                    {
                        "query": q,
                        "mode": resp.mode,
                        "hits": len(resp.results),
                        "latency_ms": round(resp.latency_ms, 3),
                    }
                )
            payload["benchmark"] = {
                "queries": len(latencies),
                "p50_ms": _percentile(latencies, 50),
                "p95_ms": _percentile(latencies, 95),
                "max_ms": round(max(latencies), 3) if latencies else 0.0,
                "modes": modes,
                "details": per_query,
            }

        if args.radar:
            live_heads: dict[str, str] = {}
            for label, path in roots:
                sha = _git_short_head(path)
                if sha:
                    live_heads[label] = sha
            payload["radar"] = brain.scan_radar(live_heads=live_heads).to_dict()

    if args.as_json:
        print(json.dumps(payload, indent=2))
    else:
        idx = stats
        print(
            f"HubBrain indexed {idx.total_docs} docs "
            f"(new={idx.indexed}, updated={idx.updated}, unchanged={idx.skipped_unchanged}, "
            f"deleted={idx.deleted}, excluded={idx.excluded}, errors={idx.errors}) "
            f"in {idx.elapsed_ms:.1f}ms -> {db_path}"
        )
        if "benchmark" in payload:
            bm = payload["benchmark"]
            print(f"Benchmark: p50={bm['p50_ms']}ms p95={bm['p95_ms']}ms max={bm['max_ms']}ms modes={bm['modes']}")
        if "radar" in payload:
            rs = payload["radar"]["summary"]
            print(
                f"Radar: expired={rs['expired_ledger_items']} stale_shas={rs['stale_shas']} "
                f"proposed_adrs={rs['proposed_adrs']} contradictions={rs['contradictions']}"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
