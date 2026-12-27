#!/usr/bin/env python3
"""Passive real-PR ROTI & trajectory collector (W58 / SPEC-0121).

Pure Python stdlib CLI (zero extra dependencies).
Extracts real PR/git diff statistics, CI duration, test counts, and optional
tool-call trajectory summaries, then posts to:
  - POST {HUB_API_URL}/api/v1/telemetry/roti
  - POST {HUB_API_URL}/api/v1/receipts/run

Offline-safe no-op: when HUB_API_URL is unset or empty, prints the collected
JSON summary to stdout and exits 0 without making any network calls.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


def _git_numstat(base_ref: str, head_ref: str) -> dict[str, Any]:
    """Return changed file count, insertions, deletions, and top-level categories."""
    cmd = ["git", "diff", "--numstat", f"{base_ref}...{head_ref}"]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=15)
    except (OSError, subprocess.TimeoutExpired):
        return {"files_changed": 0, "insertions": 0, "deletions": 0, "categories": {}}
    if proc.returncode != 0:
        return {"files_changed": 0, "insertions": 0, "deletions": 0, "categories": {}}

    files = 0
    insertions = 0
    deletions = 0
    categories: dict[str, int] = {}
    for line in proc.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        add_s, del_s, path = parts[0], parts[1], parts[2]
        files += 1
        if add_s.isdigit():
            insertions += int(add_s)
        if del_s.isdigit():
            deletions += int(del_s)
        top = path.split("/", 1)[0] if "/" in path else "(root)"
        categories[top] = categories.get(top, 0) + 1
    return {
        "files_changed": files,
        "insertions": insertions,
        "deletions": deletions,
        "categories": dict(sorted(categories.items())),
    }


def _load_trajectory_summary(path: Path | None) -> dict[str, Any] | None:
    if path is None or not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    return data


def _optional_float(value: str | None) -> float | None:
    if value is None or not value.strip():
        return None
    try:
        return float(value)
    except ValueError:
        return None


def _optional_int(value: str | None) -> int | None:
    if value is None or not value.strip():
        return None
    try:
        return int(value)
    except ValueError:
        return None


def _post_json(url: str, payload: dict[str, Any], token: str | None, timeout: float = 10.0) -> dict[str, Any]:
    body = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return {"ok": 200 <= resp.status < 300, "status": resp.status, "body": raw[:500]}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
        return {"ok": False, "status": exc.code, "body": raw[:500]}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"ok": False, "status": 0, "error": str(exc)}


def build_payloads(args: argparse.Namespace) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    repo = args.repo or os.environ.get("GITHUB_REPOSITORY") or "local/central-hub-app"
    pr_number = args.pr_number
    if pr_number is None:
        raw_pr = os.environ.get("PR_NUMBER") or os.environ.get("GITHUB_PR_NUMBER")
        pr_number = _optional_int(raw_pr)
    pr_id = args.pr_id or (f"{repo}#{pr_number}" if pr_number is not None else f"{repo}@head")

    git_stats = _git_numstat(args.base_ref, args.head_ref)
    traj = _load_trajectory_summary(args.trajectory)

    wall_seconds = args.ci_duration_seconds
    if wall_seconds is None:
        wall_seconds = _optional_float(os.environ.get("CI_DURATION_SECONDS"))

    input_tokens = args.input_tokens if args.input_tokens is not None else _optional_int(os.environ.get("ROTI_INPUT_TOKENS"))
    output_tokens = args.output_tokens if args.output_tokens is not None else _optional_int(os.environ.get("ROTI_OUTPUT_TOKENS"))
    pass_at_1: bool | None = None
    if args.pass_at_1 is not None:
        pass_at_1 = args.pass_at_1.lower() in {"1", "true", "yes"}
    elif os.environ.get("ROTI_PASS_AT_1"):
        pass_at_1 = os.environ["ROTI_PASS_AT_1"].lower() in {"1", "true", "yes"}

    harness = args.harness or os.environ.get("ROTI_HARNESS") or "github-actions"
    model = args.model or os.environ.get("ROTI_MODEL") or "ci-passive"
    effort = args.effort or os.environ.get("ROTI_EFFORT") or "low"

    roti_payload: dict[str, Any] = {
        "pr_id": pr_id,
        "repo": repo,
        "pr_number": pr_number,
        "wall_seconds": wall_seconds,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "pass_at_1": pass_at_1,
        "human_intervention_min": None,
        "accepted_human_min_saved": None,
        "harness": harness,
        "model": model,
        "effort": effort,
    }

    run_id = args.run_id or os.environ.get("GITHUB_RUN_ID") or f"pr-{hashlib.sha256(pr_id.encode('utf-8')).hexdigest()[:12]}"
    config_hash = hashlib.sha256(f"{harness}:{model}:{effort}".encode("utf-8")).hexdigest()[:16]
    tokens_used = (
        input_tokens + output_tokens
        if input_tokens is not None and output_tokens is not None
        else None
    )
    receipt_payload: dict[str, Any] = {
        "run_id": str(run_id),
        "agent_id": args.agent_id or harness,
        "config_hash": config_hash,
        "task_class": args.task_class or "ci-pr",
        "claimed_done": True,
        "verified_done": bool(pass_at_1) if pass_at_1 is not None else False,
        "first_pass_ci": bool(pass_at_1) if pass_at_1 is not None else False,
        "builder_family": args.builder_family or harness,
        "verifier_family": args.verifier_family or "ci",
        "verifier_verdict": "PASS" if pass_at_1 else ("FAIL" if pass_at_1 is False else "PENDING"),
        "wall_clock_sec": wall_seconds if wall_seconds is not None else 0.0,
        "tokens_used": tokens_used if tokens_used is not None else 0,
        "cost_usd": 0.0,
    }

    summary: dict[str, Any] = {
        "pr_id": pr_id,
        "git_stats": git_stats,
        "tests_passed": args.tests_passed,
        "tests_failed": args.tests_failed,
        "trajectory_summary": traj,
        "roti_payload": roti_payload,
        "receipt_payload": receipt_payload,
    }
    return roti_payload, receipt_payload, summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Passive real-PR ROTI & trajectory collector.")
    parser.add_argument("--repo", default=None, help="Repository slug (owner/name).")
    parser.add_argument("--pr-number", type=int, default=None, help="Pull request number.")
    parser.add_argument("--pr-id", default=None, help="Explicit PR identifier.")
    parser.add_argument("--base-ref", default="HEAD~1", help="Git base ref for diff --numstat.")
    parser.add_argument("--head-ref", default="HEAD", help="Git head ref for diff --numstat.")
    parser.add_argument("--ci-duration-seconds", type=float, default=None, help="CI wall clock duration in seconds.")
    parser.add_argument("--tests-passed", type=int, default=None, help="Optional passing test count.")
    parser.add_argument("--tests-failed", type=int, default=None, help="Optional failing test count.")
    parser.add_argument("--input-tokens", type=int, default=None, help="Optional input token count.")
    parser.add_argument("--output-tokens", type=int, default=None, help="Optional output token count.")
    parser.add_argument("--pass-at-1", default=None, help="Optional boolean (true/false).")
    parser.add_argument("--harness", default=None, help="Harness identifier.")
    parser.add_argument("--model", default=None, help="Model identifier.")
    parser.add_argument("--effort", default=None, help="Effort tier.")
    parser.add_argument("--agent-id", default=None, help="Agent ID for run receipt.")
    parser.add_argument("--task-class", default=None, help="Task class for run receipt.")
    parser.add_argument("--builder-family", default=None, help="Builder family for run receipt.")
    parser.add_argument("--verifier-family", default=None, help="Verifier family for run receipt.")
    parser.add_argument("--run-id", default=None, help="Explicit run_id for receipt.")
    parser.add_argument("--trajectory", type=Path, default=None, help="Optional trajectory JSON summary file.")
    parser.add_argument("--hub-url", default=None, help="Override HUB_API_URL.")
    parser.add_argument("--hub-token", default=None, help="Override HUB_API_TOKEN.")
    args = parser.parse_args(argv)

    roti_payload, receipt_payload, summary = build_payloads(args)
    hub_url = (args.hub_url if args.hub_url is not None else os.environ.get("HUB_API_URL", "")).strip().rstrip("/")
    hub_token = (args.hub_token if args.hub_token is not None else os.environ.get("HUB_API_TOKEN", "")).strip() or None

    if not hub_url:
        summary["mode"] = "offline_noop"
        print(json.dumps(summary, indent=2))
        return 0

    summary["mode"] = "live_post"
    summary["roti_post"] = _post_json(f"{hub_url}/api/v1/telemetry/roti", roti_payload, hub_token)
    summary["receipt_post"] = _post_json(f"{hub_url}/api/v1/receipts/run", receipt_payload, hub_token)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
