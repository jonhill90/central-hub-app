#!/usr/bin/env python3
"""Headless Playwright Chromium UI done-gate inside Agent-Box (SPEC-0109, Runtime #3).

Runs against a target URL using the pinned Python ``playwright`` package installed
in ``services/agent-box/Dockerfile.playwright``, captures Desktop (1440x900) and
Mobile (390x844) PNGs with ``0600`` permissions, enforces zero console/page/network
errors and zero unintended full-screen overlays, and guarantees clean browser teardown.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

VIEWPORTS = (
    ("desktop", 1440, 900),
    ("mobile", 390, 844),
)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Agent-Box headless Playwright UI done-gate")
    parser.add_argument("--url", default="http://127.0.0.1:3000", help="Target URL to verify")
    parser.add_argument("--out-dir", default="/tmp/agent-box-ui-gate", help="Directory for 0600 PNG output")
    parser.add_argument("--dry-run", action="store_true", help="Print plan JSON without launching Chromium")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.dry_run:
        print(
            json.dumps(
                {
                    "status": "dry_run",
                    "url": args.url,
                    "out_dir": args.out_dir,
                    "viewports": [f"{n}:{w}x{h}" for n, w, h in VIEWPORTS],
                    "png_mode": "0600",
                },
                indent=2,
            )
        )
        return 0

    from playwright.sync_api import sync_playwright  # type: ignore[import-not-found]

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(out_dir, 0o700)

    console_errors: list[str] = []
    page_errors: list[str] = []
    network_errors: list[str] = []
    layout_errors: list[str] = []
    screenshots: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            for name, width, height in VIEWPORTS:
                context = browser.new_context(viewport={"width": width, "height": height}, reduced_motion="reduce")
                page = context.new_page()
                page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                page.on("pageerror", lambda e: page_errors.append(str(e)))
                page.on("requestfailed", lambda r: network_errors.append(f"FAILED {r.method} {r.url}"))
                page.on("response", lambda r: network_errors.append(f"{r.status} {r.url}") if r.status >= 400 else None)
                page.goto(args.url, wait_until="load", timeout=30000)
                audit = page.evaluate(
                    """() => {
                        const vw = window.innerWidth, vh = window.innerHeight;
                        const overlays = Array.from(document.querySelectorAll('*'))
                          .filter((el) => {
                            const s = getComputedStyle(el);
                            if (!['fixed', 'absolute'].includes(s.position) || s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false;
                            const r = el.getBoundingClientRect();
                            return r.width >= vw * 0.8 && r.height >= vh * 0.8 && s.pointerEvents !== 'none';
                          })
                          .map((el) => el.tagName + '#' + el.id);
                        return { overlays, overflow: document.documentElement.scrollWidth > vw + 2 };
                    }"""
                )
                if audit.get("overlays"):
                    layout_errors.append(f"{name}: overlays={audit['overlays']}")
                if audit.get("overflow"):
                    layout_errors.append(f"{name}: horizontal_overflow")
                shot = out_dir / f"{name}-initial.png"
                page.screenshot(path=str(shot), full_page=False)
                os.chmod(shot, 0o600)
                screenshots.append(str(shot))
                context.close()
        finally:
            browser.close()

    ok = not (console_errors or page_errors or network_errors or layout_errors)
    print(
        json.dumps(
            {
                "status": "PASS" if ok else "FAIL",
                "url": args.url,
                "console_errors": console_errors,
                "page_errors": page_errors,
                "network_errors": network_errors,
                "layout_errors": layout_errors,
                "screenshots": screenshots,
            },
            indent=2,
        )
    )
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
