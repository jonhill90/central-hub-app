"""Tests for Agent-Box headless Playwright Chromium runtime (SPEC-0109, D-0032)."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess

REPO_ROOT = Path(__file__).resolve().parents[3]
AGENT_BOX_DIR = REPO_ROOT / "services" / "agent-box"
DOCKERFILE = AGENT_BOX_DIR / "Dockerfile"
DOCKERFILE_PW = AGENT_BOX_DIR / "Dockerfile.playwright"
ENTRYPOINT = AGENT_BOX_DIR / "agent-box-entrypoint.sh"
AGENT_BOX_README = AGENT_BOX_DIR / "README.md"
UI_GATE = REPO_ROOT / "scripts" / "agent-box-ui-gate.mjs"
SPEC_0109 = REPO_ROOT / "docs" / "specs" / "0109-swappable-screen-packs-four-core-slots-and-agent-box-playwright.md"
ADR_0032 = REPO_ROOT / "docs" / "decisions" / "0032-keep-agent-box-compute-screens-and-browser-behind-four-swappable-pack-slots.md"

PRIVATE_LEAK_RE = re.compile(r"(/Users/[A-Za-z0-9._-]+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|192\.168\.\d+\.\d+)")


def test_dockerfiles_keep_non_root_digest_pin_and_no_secrets() -> None:
    base_text = DOCKERFILE.read_text(encoding="utf-8")
    pw_text = DOCKERFILE_PW.read_text(encoding="utf-8")

    for text in (base_text, pw_text):
        assert "USER 1000:1000" in text
        assert "@sha256:" in text
        assert "TOKEN=" not in text
        assert "API_KEY=" not in text
        assert "PASSWORD=" not in text

    assert "PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright" in pw_text
    assert "playwright install chromium" in pw_text
    assert 'ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint"]' in pw_text


def test_entrypoint_syntax_and_self_check_reports_playwright(tmp_path: Path) -> None:
    bash_check = subprocess.run(["bash", "-n", str(ENTRYPOINT)], capture_output=True, text=True)
    assert bash_check.returncode == 0, bash_check.stderr

    env = os.environ.copy()
    env["PLAYWRIGHT_BROWSERS_PATH"] = str(tmp_path / "missing-browsers")
    env["PATH"] = "/usr/bin:/bin"
    result = subprocess.run(
        ["bash", str(ENTRYPOINT), "--self-check"],
        capture_output=True,
        text=True,
        env=env,
    )
    assert "playwright:" in result.stdout
    assert "playwright: absent" in result.stdout or "playwright: ready" in result.stdout


def test_ui_gate_syntax_help_dry_run_and_contract() -> None:
    node_check = subprocess.run(["node", "--check", str(UI_GATE)], capture_output=True, text=True)
    assert node_check.returncode == 0, node_check.stderr

    help_res = subprocess.run(["node", str(UI_GATE), "--help"], capture_output=True, text=True)
    assert help_res.returncode == 0
    assert "--url" in help_res.stdout
    assert "--out-dir" in help_res.stdout
    assert "--dry-run" in help_res.stdout

    dry_res = subprocess.run(
        ["node", str(UI_GATE), "--dry-run", "--url", "http://127.0.0.1:3000"],
        capture_output=True,
        text=True,
    )
    assert dry_res.returncode == 0, dry_res.stderr
    plan = json.loads(dry_res.stdout)
    assert plan["mode"] == "dry-run"
    assert plan["fileMode"] == "0600"
    assert [(v["width"], v["height"]) for v in plan["viewports"]] == [(1440, 900), (390, 844)]

    src = UI_GATE.read_text(encoding="utf-8")
    assert "fs.chmodSync(shotPath, 0o600)" in src
    assert "await browser?.close()" in src
    assert src.index('page.on("console"') < src.index("page.goto(")
    assert src.index('page.on("pageerror"') < src.index("page.goto(")
    assert src.index('page.on("requestfailed"') < src.index("page.goto(")
    assert src.index('page.on("response"') < src.index("page.goto(")


def test_no_d0013_private_leaks_in_new_files() -> None:
    for path in (DOCKERFILE_PW, ENTRYPOINT, AGENT_BOX_README, UI_GATE, SPEC_0109, ADR_0032):
        text = path.read_text(encoding="utf-8")
        match = PRIVATE_LEAK_RE.search(text)
        assert match is None, f"D-0013 leak {match.group(0)!r} found in {path}"
