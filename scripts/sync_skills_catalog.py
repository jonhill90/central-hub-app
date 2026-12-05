#!/usr/bin/env python3
"""Build the pinned skills catalog (spec 0042) from a local checkout of jonhill90/skills, read-only.

    python3 -I scripts/sync_skills_catalog.py --skills-repo <path to a jonhill90/skills checkout> --ref <commit>

Every byte comes from the commit named, through `git show` and `git ls-tree` (never the working tree, never a write to
that repository): each `skills/<slug>/SKILL.md`'s front-matter `name` and `description`, and the sha256 of the file. A
description is cut to its first sentence (at most DESCRIPTION_MAX characters) and refused when it holds anything that
looks private (an address in the 10/8 or 100.64/10 ranges, a tailnet name, a home directory, a key). The category is this
file's own judgement (CATEGORY), and a skill it does not name fails the build, so a new skill is placed on purpose.

It writes the same bytes to the three copies, which CI's docs job and scripts/test_skills_catalog.py compare:
services/loop-engine/schemas/skills_catalog.json (the published copy), services/loop-engine/src/loop_engine/
skills_catalog.json (what `loop-engine serve` loads) and services/web/src/lib/skills-catalog.json (what the pages show).
Standard library only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COPIES = (
    ROOT / "services/loop-engine/schemas/skills_catalog.json",
    ROOT / "services/loop-engine/src/loop_engine/skills_catalog.json",
    ROOT / "services/web/src/lib/skills-catalog.json",
)
SOURCE_REPO = "jonhill90/skills"
FORMAT = "central-hub-skills-catalog/v1"
DESCRIPTION_MAX = 240
SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")

CATEGORIES = (
    ("planning", "Planning", "Decide what to build and how, before building it"),
    ("verification", "Verification", "Check reasoning, results and instruments before trusting them"),
    ("engineering", "Engineering", "Write, test and change code safely"),
    ("orchestration", "Orchestration", "Run loops, lanes and subagents"),
    ("knowledge", "Knowledge", "Docs, memory, notes and orientation"),
    ("integrations", "Integrations", "Drive an outside tool or service"),
)
CATEGORY = {
    "adopt-or-build": "planning", "close-the-loop": "planning", "decide-by-variant": "planning",
    "determine-intent": "planning", "determine-signals": "planning", "plan-parallel-execution": "planning",
    "prd": "planning", "spec": "planning", "spec-driven-development": "planning",
    "ask-a-council": "verification", "derive-independently-then-compare": "verification",
    "devils-advocate": "verification", "keep-me-honest": "verification", "research-the-limit": "verification",
    "sanity-check": "verification", "test-in-the-consumer-context": "verification",
    "verify-the-instrument": "verification",
    "create-skill": "engineering", "durable-fact-before-label": "engineering", "failing-test-first": "engineering",
    "mechanize": "engineering", "refuse-invented-identity": "engineering", "safe-deletion": "engineering",
    "tdd": "engineering", "wire-it-when-you-write-it": "engineering",
    "dispatch-brief": "orchestration", "dispatching-subagents": "orchestration", "loop-contract": "orchestration",
    "loop-memory": "orchestration", "mine-transcripts": "orchestration", "notify": "orchestration",
    "prompt-corpus": "orchestration", "supervised-lane-loop": "orchestration",
    "distill": "knowledge", "doc-standards": "knowledge", "memory-conventions": "knowledge",
    "obsidian": "knowledge", "organize-repository": "knowledge", "primer": "knowledge",
    "progressive-disclosure": "knowledge",
    "central-hub-mcp": "integrations", "github-cli": "integrations", "linear": "integrations", "tmux": "integrations",
}
# Plugins the marketplace offers beside the skills: none is a dependency of this repository, and none is pinned here,
# so each says how it is pinned before use.
PLUGINS = (
    {"id": "plugin:chrome-devtools", "kind": "plugin", "name": "Chrome DevTools MCP", "category": "integrations",
     "source_repo": "ChromeDevTools/chrome-devtools-mcp", "pinned_ref": "", "sha256": "", "license": "Apache-2.0",
     "description": "Drive a headless Chrome from an agent box: pages, console, network and screenshots. Not pinned "
                    "here: pin a release by digest in the box image before an agent is given it."},
    {"id": "mcp_bundle:hub-mcp", "kind": "mcp_bundle", "name": "hub-mcp", "category": "integrations",
     "source_repo": "jonhill90/central-hub-app", "pinned_ref": "", "sha256": "", "license": "MIT",
     "description": "The Central Hub's own MCP server (services/mcp): read tools over the hub, the fact graph and the "
                    "task board, and opt-in loop and task changes. Pinned by the app's own release."},
    {"id": "plugin:agent-box-k8s", "kind": "plugin", "name": "Agent box (Kubernetes Job)", "category": "orchestration",
     "source_repo": "jonhill90/central-hub-app", "pinned_ref": "", "sha256": "", "license": "MIT",
     "description": "loop-engine's box_runner: a hardened Kubernetes Job and default-deny NetworkPolicy per agent, "
                    "for a person to apply. Nothing is applied from the hub."},
)
PRIVATE = re.compile(
    r"(\b10\.\d+\.\d+\.\d+\b|\b100\.\d+\.\d+\.\d+\b|ts\.net|/Users/|/home/[a-z]|BEGIN [A-Z ]*PRIVATE KEY"
    r"|(?:^|[\s:/=])(?:sk-|ghp_|github_pat_))",
    re.IGNORECASE,
)


def git(repo: Path, *args: str) -> bytes:
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True).stdout


def front_matter(text: str) -> dict:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        raise SystemExit("a SKILL.md has no front matter")
    out: dict = {}
    for line in lines[1:]:
        if line.strip() == "---":
            return out
        m = re.match(r"^([a-z_-]+):\s*(.*)$", line)
        if m:
            value = m.group(2).strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            out[m.group(1)] = value
    raise SystemExit("a SKILL.md's front matter does not end")


def first_sentence(text: str) -> str:
    text = " ".join(text.split())
    m = re.match(r"^(.+?[.!?])(\s|$)", text)
    cut = m.group(1) if m else text
    if len(cut) > DESCRIPTION_MAX:
        cut = cut[: DESCRIPTION_MAX - 1].rsplit(" ", 1)[0].rstrip(",;:—-") + "…"
    return cut


def build(repo: Path, ref: str) -> str:
    commit = git(repo, "rev-parse", "--verify", f"{ref}^{{commit}}").decode().strip()
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise SystemExit("the ref is not a commit")
    names = git(repo, "ls-tree", "--name-only", f"{commit}:skills").decode().split()
    skills = []
    for slug in sorted(names):
        if not SLUG.match(slug):
            raise SystemExit("a skill folder is not a slug")
        raw = git(repo, "show", f"{commit}:skills/{slug}/SKILL.md")
        meta = front_matter(raw.decode("utf-8"))
        if meta.get("name") != slug:
            raise SystemExit(f"skills/{slug}/SKILL.md names another skill")
        if slug not in CATEGORY:
            raise SystemExit(f"skills/{slug} has no category here: add it to CATEGORY")
        description = first_sentence(meta.get("description", ""))
        if not description or PRIVATE.search(description):
            raise SystemExit(f"skills/{slug}'s description is empty or looks private")
        skills.append({
            "id": f"skill:{slug}", "kind": "skill", "slug": slug, "name": slug, "category": CATEGORY[slug],
            "description": description, "path": f"skills/{slug}/SKILL.md", "sha256": hashlib.sha256(raw).hexdigest(),
        })
    if set(CATEGORY) - {s["slug"] for s in skills}:
        raise SystemExit("CATEGORY names a skill the commit does not have")
    catalog = {
        "format": FORMAT,
        "source_repo": SOURCE_REPO,
        "pinned_ref": commit[:7],
        "pinned_commit": commit,
        "categories": [{"id": i, "label": label, "summary": summary} for i, label, summary in CATEGORIES],
        "skills": skills,
        "plugins": list(PLUGINS),
    }
    return json.dumps(catalog, indent=2, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--skills-repo", required=True, type=Path)
    ap.add_argument("--ref", required=True)
    ap.add_argument("--check", action="store_true", help="exit 1 when a copy differs, writing nothing")
    args = ap.parse_args(argv)
    text = build(args.skills_repo, args.ref)
    differs = [p for p in COPIES if not p.exists() or p.read_text(encoding="utf-8") != text]
    if args.check:
        for p in differs:
            print(f"differs: {p.relative_to(ROOT)}")
        return 1 if differs else 0
    for p in COPIES:
        p.write_text(text, encoding="utf-8")
    print(f"wrote {len(COPIES)} copies: {len(json.loads(text)['skills'])} skills @ {json.loads(text)['pinned_ref']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
