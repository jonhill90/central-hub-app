#!/usr/bin/env python3
"""Fail when a relative link in a tracked markdown file names a file or folder that does not exist.

Usage: scripts/check-links.py   (from anywhere in the repository)
Web links (http, https, mailto) and same-page anchors are not checked. The web app's test fixtures are a sample
notebook with deliberately broken links, so services/web/tests/fixtures/ is not read.
"""
import os
import re
import subprocess
import sys

root = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True).stdout.strip()
os.chdir(root)
files = subprocess.run(["git", "ls-files", "-z", "*.md"], capture_output=True, text=True, check=True).stdout.split("\0")
link = re.compile(r"\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
fence = re.compile(r"^\s*(```|~~~)")
bad = 0
for f in files:
    if not f or f.startswith("services/web/tests/fixtures/") or os.path.islink(f):
        continue
    in_fence = False
    for n, line in enumerate(open(f, encoding="utf-8"), 1):
        if fence.match(line):
            in_fence = not in_fence
        if in_fence:
            continue
        for target in link.findall(re.sub(r"`[^`]*`", "", line)):
            if re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I) or target.startswith("#"):
                continue
            path = target.split("#", 1)[0]
            base = "." if path.startswith("/") else os.path.dirname(f)
            full = os.path.normpath(os.path.join(base, path.lstrip("/")))
            if not os.path.exists(full):
                print(f"{f}:{n}: broken link {target}")
                bad = 1
print("links: ok" if not bad else "links: broken links found", file=sys.stderr)
sys.exit(bad)
