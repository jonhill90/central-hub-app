#!/usr/bin/env python3
"""The real-data visual and metrics harness (spec 0051): the app's default pages drawn from the notebook's real fact
graph, measured and photographed with no click, and bound to the dump's sha256 in a proof manifest.

    python3 -I scripts/realdata_visual_harness.py --facts-sql <facts-graph.sql> --out <folder> [--mode baseline|gate]

It makes a throwaway PostgreSQL 16 cluster under /tmp (initdb and pg_ctl from PATH or the usual PostgreSQL 16 folders,
as scripts/e2e_loop_mcp_facts.py finds them, on a free loopback port, every role signing in with a random password
from a libpq password file), or uses the superuser URI in REALDATA_PG_DSN (a throwaway server only, a container for
example). In one new database it applies facts-db's three tables (services/loop-engine/tests/facts_db_tables.sql) with
facts_loader's and facts_reader's grants and loop-engine's schema with `loop-engine migrate`, then loads --facts-sql
unchanged with psql as facts_loader in one transaction, the way the dump's header says it is loaded. Nothing else is
written: schema loop keeps zero rows, as on the live cluster's empty workbench.

Then it starts `loop-engine serve` on a free port with a random bearer token, and the web app's own production server
(`next build`, then .next/standalone/server.js, as the image runs it) with sign-in on (HUB_AUTH=oidc with made-up
provider settings that nothing calls) and a session cookie sealed the way the app seals one, so every page loads signed
in as an admin and no route is mocked. scripts/realdata_playwright.mjs drives headless Chromium over the default routes
in three viewports (1440x900 dark and light, 390x844 dark), with no click, no tab switch and no scroll, and writes a
first-screen PNG and a whole-page PNG per route and viewport and what each page showed.

It refuses a dump that is not a real export: one inside this repository, or whose path names a fixture or a seed, unless
--allow-fixture-self-test is passed (then mode is "fixture-self-test", and --mode gate is refused). A real export must
carry its `-- Rows:` header, the database must hold exactly those counts, and it must hold at least 100 entities and
300 facts, unless its sha256 matches --expect-sha256 (a mismatch always stops the run).

Spec 0062 widened it: every default page and the detail pages an empty workbench still serves (an agent sheet, /systems,
an area, a room, /connect's Systems and Guardrails tabs, /notebook and /profile), and its own assertions
(spec0062_checks): each page has one breadcrumb and one flex h1 (UI-LAYOUT, ui_layout_pass); /facts labels all its top
12 hubs and shows its activity chip on the first screen; / shows the night shift, the milestones and the default if no
reply on a desktop's first screen; /runs shows the 19 loop definition cards; /connect/systems shows the c1 egress badges
of Obsidian, a lab host and Paperclip. Spec 0063 (spec0063_checks): /facts and / are drawn by WebGL in 3D in every
viewport (data-renderer="webgl-3d", not the 2D or SVG fallback), and the graph's own pixels light the stage (a blank
canvas fails), with no NaN position on /facts. With --baseline (an earlier run's --out) it reports each first screen's change
against that run's PNG (first_screen_delta); that is a report, not an assertion.

Out come metrics.json (every route's numbers, /facts' canvas numbers from window.__HUB_GRAPH_METRICS__, and Wave 1's
/facts assertions) and proof-manifest.json (the git commit, the dump's sha256, the database's counts, the time, the
viewports, every PNG's sha256 and whether the assertions passed). Neither holds a path outside --out, a password, the
token or the DSN. Exit 0 when the run finished (in baseline mode, whatever the assertions said; in gate mode, only when
they passed), 1 when gate mode's assertions failed, 2 when it could not set up. Python standard library only.
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import datetime
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "services" / "web"
LOOP_ENGINE = ROOT / "services" / "loop-engine"
FACTS_TABLES = LOOP_ENGINE / "tests" / "facts_db_tables.sql"  # facts-db's init.sql tables, copied (spec 0021)
DRIVER = Path(__file__).resolve().parent / "realdata_playwright.mjs"

MODE = "realdata-empty-workbench"
FIXTURE_MODE = "fixture-self-test"
FIXTURE_WORDS = ("fixture", "seed")
# A real export's floor: the notebook's graph is far above it; a hand-made sample is far below.
REAL_FLOOR = {"entities": 100, "facts": 300}
ROUTES = ("/", "/facts", "/agents", "/runs", "/work", "/loops", "/connect", "/dictionary", "/harness",
          # Spec 0062: the pages G9 found never photographed, each one an empty workbench still serves with 200: an
          # agent sheet of the catalog, an area and a room of the catalog, and /connect's Systems and Guardrails tabs.
          "/agents/builder", "/systems", "/areas/home-lab", "/rooms/c1", "/connect/systems", "/connect/guardrails",
          "/notebook", "/profile")
# Spec 0062: the elements (data-testid) each page must show on the first screen, and in which viewports.
FIRST_SCREEN = {"/facts": (("facts-activity-chip",), ("desktop-dark", "desktop-light", "mobile-dark")),
                "/": (("home-night-shift", "home-milestones", "home-default-if-no-reply"), ("desktop-dark", "desktop-light"))}
TESTIDS = {route: list(ids) for route, (ids, _) in FIRST_SCREEN.items()}
LOOP_DEFINITIONS = 19  # the bundled loop graphs (services/loop-engine/graphs), each a card on /runs
TOP_HUBS = 12
LAB_HOSTS = ("proxmox", "opnsense", "grafana", "keycloak")
# Spec 0063: the 3D views, and the least share of the stage their own WebGL pixels must light (drawn alone on black).
WEBGL_ROUTES = {"/facts": 0.005, "/": 0.003}
VIEWPORTS = (
    {"name": "desktop-dark", "width": 1440, "height": 900, "color_scheme": "dark", "mobile": False},
    {"name": "desktop-light", "width": 1440, "height": 900, "color_scheme": "light", "mobile": False},
    {"name": "mobile-dark", "width": 390, "height": 844, "color_scheme": "dark", "mobile": True},
)
# Wave 1's /facts gate (the master plan's round 3): each viewport's first, fitted frame of the real dump. A viewport
# narrower than mobile_below_width needs fewer labels: a phone's stage holds about half a desktop's.
WAVE1 = {"min_entity_nodes": 150, "max_share_kind_other": 0.10, "max_literal_leaf_nodes": 0, "min_edges_per_entity": 0.8,
         "min_visible_labels_desktop": 12, "min_visible_labels_mobile": 6, "mobile_below_width": 1000,
         "max_label_overlap_ratio": 0.05}
# The loop tables serve fills itself from ontology.json at start (spec 0045): a projection, not workbench data.
PROJECTION = ("ontology_meta", "ontology_kinds", "ontology_predicates")
ROLES = ("loop_engine", "facts_loader", "facts_reader")
DB_NAME = "hub_facts"
PG_BIN_DIRS = ("/usr/lib/postgresql/16/bin", "/opt/homebrew/opt/postgresql@16/bin", "/usr/local/opt/postgresql@16/bin")
DSN_ENV = "REALDATA_PG_DSN"
WAIT = 90
HEADER_ROWS = re.compile(r"^-- Rows: (\d+) entities, (\d+) evidence, (\d+) facts\b", re.MULTILINE)


class SetupError(Exception):
    """The harness could not get as far as measuring; its text is ours, never a secret."""


def log(msg: str) -> None:
    print(f"harness: {msg}", file=sys.stderr, flush=True)


# --- pure parts (unit-tested in scripts/test_realdata_visual_harness.py) ---------------------------------------------


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def header_counts(sql_text: str) -> dict | None:
    """The row counts the dump's own header claims (`-- Rows: N entities, N evidence, N facts`), or None."""
    m = HEADER_ROWS.search(sql_text[:4096])
    return {"entities": int(m[1]), "evidence": int(m[2]), "facts": int(m[3])} if m else None


def source_mode(facts_sql: Path, *, allow_fixture: bool, run_mode: str) -> str:
    """The run's mode from where the dump lives: a real export, or (only when asked) a fixture self-test. A dump inside
    this repository, or whose path names a fixture or a seed, is never a real export."""
    path = facts_sql.resolve()
    inside = path == ROOT or ROOT in path.parents
    named = [w for w in FIXTURE_WORDS if w in str(path).lower()]
    if not (inside or named):
        return MODE
    why = "it is inside the repository" if inside else f"its path names {' and '.join(repr(w) for w in named)}"
    if not allow_fixture:
        raise SetupError(f"NOT_A_REAL_EXPORT: --facts-sql is not a real export ({why}); "
                         "pass --allow-fixture-self-test to run it as a fixture self-test")
    if run_mode == "gate":
        raise SetupError("--mode gate needs a real export, not a fixture self-test")
    return FIXTURE_MODE


def check_sha256(facts_sha256: str, expect: str) -> bool:
    """True when --expect-sha256 was given and matches; False when it was not given; stops the run on a mismatch."""
    if not expect:
        return False
    if facts_sha256 != expect.strip().lower():
        raise SetupError(f"SHA256_MISMATCH: the dump's sha256 is {facts_sha256}, not --expect-sha256 {expect.strip()}")
    return True


def check_provenance(header: dict | None, counts: dict | None, *, sha_matched: bool) -> None:
    """A real export's proof of origin: its own `-- Rows:` header, the database holding exactly those counts (when
    counts are given, after the load) and, unless its sha256 was matched, at least REAL_FLOOR rows."""
    if header is None:
        raise SetupError("NO_EXPORT_HEADER: --facts-sql has no `-- Rows: N entities, N evidence, N facts` header")
    if counts is not None and not counts_match(header, counts):
        raise SetupError(f"COUNTS_MISMATCH: the database holds {counts}, not the dump header's {header}")
    low = {k: header[k] for k, floor in REAL_FLOOR.items() if header[k] < floor}
    if low and not sha_matched:
        raise SetupError(f"BELOW_REAL_FLOOR: {low} is below a real export's floor {REAL_FLOOR}; "
                         "pass --expect-sha256 to bind a smaller real export by its sha256")


def counts_match(header: dict | None, db_counts: dict) -> bool:
    return header is not None and all(db_counts.get(k) == v for k, v in header.items())


def min_visible_labels(width: int) -> int:
    """Wave 1's label floor for a viewport this wide."""
    return WAVE1["min_visible_labels_mobile" if width < WAVE1["mobile_below_width"] else "min_visible_labels_desktop"]


def hkdf_sha256(ikm: bytes, salt: bytes, info: bytes, length: int) -> bytes:
    """RFC 5869 with SHA-256, as node:crypto's hkdfSync computes it."""
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    out, block, i = b"", b"", 1
    while len(out) < length:
        block = hmac.new(prk, block + info + bytes([i]), hashlib.sha256).digest()
        out, i = out + block, i + 1
    return out[:length]


def _b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def seal_session(client_secret: str, payload: dict) -> str:
    """A hub_session cookie as services/web/src/lib/auth/crypto.ts seals one: `<b64url JSON>.<b64url HMAC>` under the
    key derived for the session purpose (deriveKey(secret, 'session'))."""
    key = hkdf_sha256(client_secret.encode(), b"central-hub-app", b"session-cookie-v2", 32)
    body = _b64u(json.dumps(payload, separators=(",", ":")).encode())
    return f"{body}.{_b64u(hmac.new(key, body.encode(), hashlib.sha256).digest())}"


def evaluate_facts(graph: dict | None, width: int) -> list[str]:
    """Wave 1's /facts assertions over one viewport's canvas numbers (the viewport `width` px wide); every failure,
    each with its numbers."""
    if not graph:
        return ["no canvas metrics: window.__HUB_GRAPH_METRICS__ was never published"]
    fails = []
    n, edges = graph.get("rendered_entity_nodes", 0), graph.get("entity_edges", 0)
    if n < WAVE1["min_entity_nodes"]:
        fails.append(f"rendered_entity_nodes {n} < {WAVE1['min_entity_nodes']}")
    other = graph.get("share_kind_other", 1.0)
    if other > WAVE1["max_share_kind_other"]:
        fails.append(f"share_kind_other {other} > {WAVE1['max_share_kind_other']}")
    lit = graph.get("literal_leaf_nodes", 0)
    if lit > WAVE1["max_literal_leaf_nodes"]:
        fails.append(f"literal_leaf_nodes {lit} > {WAVE1['max_literal_leaf_nodes']}")
    if edges < WAVE1["min_edges_per_entity"] * n or n == 0:
        fails.append(f"entity_edges {edges} < {WAVE1['min_edges_per_entity']} * rendered_entity_nodes {n}")
    labels, floor = graph.get("visible_labels", 0), min_visible_labels(width)
    if labels < floor:
        fails.append(f"visible_labels {labels} < {floor}")
    overlap = graph.get("label_overlap_ratio", 1.0)
    if overlap > WAVE1["max_label_overlap_ratio"]:
        fails.append(f"label_overlap_ratio {overlap} > {WAVE1['max_label_overlap_ratio']}")
    if not graph.get("settled", False):
        fails.append("the layout had not settled when measured")
    return fails


def evaluate_route(r: dict) -> list[str]:
    """One page's health: signed in, answered 200, no console error, page error or 5xx answer."""
    fails = []
    if not r.get("signed_in"):
        fails.append("not signed in (sent to /auth/login)")
    if r.get("status") != 200:
        fails.append(f"document status {r.get('status')}")
    for key in ("console_errors", "page_errors", "http_5xx"):
        if r.get(key, 0):
            fails.append(f"{key} {r[key]}")
    return fails


def evaluate_layout(r: dict) -> list[str]:
    """Spec 0062 (UI-LAYOUT): the shell's one breadcrumb and the page's one h1, laid out as flex."""
    fails = []
    if r.get("breadcrumbs") != 1:
        fails.append(f"breadcrumbs {r.get('breadcrumbs')} != 1")
    if r.get("h1_count") != 1:
        fails.append(f"h1_count {r.get('h1_count')} != 1")
    elif (r.get("h1_display") or [None])[0] not in ("flex", "inline-flex"):
        fails.append(f"h1 display {(r.get('h1_display') or [None])[0]} is not flex")
    return fails


def evaluate_spec0062(r: dict) -> list[str]:
    """Spec 0062's per-page assertions beyond the layout: first-screen elements, /facts' top hubs, /runs' loop
    definition cards and /connect/systems' c1 egress badges."""
    fails = []
    route, viewport = r["route"], r["viewport"]
    ids, viewports = FIRST_SCREEN.get(route, ((), ()))
    if viewport in viewports:
        seen = r.get("testids_first_screen") or {}
        for i in ids:
            place = seen.get(i)
            if not place:
                fails.append(f"{i} is not on the page")
            elif not place.get("first_screen"):
                fails.append(f"{i} is not on the first screen (top {place.get('top')}, bottom {place.get('bottom')})")
    if route == "/facts":
        g = r.get("graph") or {}
        hubs = g.get("top_hub_labels")
        want = min(TOP_HUBS, g.get("rendered_entity_nodes", 0))
        if not isinstance(hubs, list) or len(hubs) < want:
            fails.append(f"top_hub_labels names {len(hubs) if isinstance(hubs, list) else 'no'} hubs, not {want}")
        elif g.get("top_hubs_labelled", 0) < want:
            fails.append(f"top_hubs_labelled {g.get('top_hubs_labelled', 0)} < {want}")
    if route == "/runs" and r.get("loop_definition_cards") != LOOP_DEFINITIONS:
        fails.append(f"loop_definition_cards {r.get('loop_definition_cards')} != {LOOP_DEFINITIONS}")
    if route == "/connect/systems":
        badges = r.get("egress_badges") or []
        unreachable = {b.get("kind") for b in badges if b.get("status") == "unreachable_from_c1"}
        if "obsidian" not in unreachable:
            fails.append("no Unreachable from c1 badge on Obsidian")
        if not unreachable & set(LAB_HOSTS):
            fails.append("no Unreachable from c1 badge on a lab host")
        if not any(b.get("kind") == "paperclip" for b in badges):
            fails.append("no c1 egress badge on Paperclip")
    return fails


def evaluate_spec0063(r: dict) -> list[str]:
    """Spec 0063: /facts' graph and the home hero's orbital brain drawn by WebGL in 3D, lighting real pixels."""
    route = r["route"]
    if route not in WEBGL_ROUTES:
        return []
    fails = []
    state = r.get("gl_state") if route == "/facts" else r.get("home_gl")
    if "webgl-3d" not in (r.get("renderers") or []):
        fails.append(f"no stage drawn by webgl-3d (renderers {r.get('renderers')})")
    if not state or state.get("renderer") != "webgl-3d":
        fails.append(f"the 3D view's state says renderer {(state or {}).get('renderer')}, not webgl-3d")
        return fails
    lit = state.get("lit_pixel_ratio")
    if not isinstance(lit, (int, float)) or lit < WEBGL_ROUTES[route]:
        fails.append(f"lit_pixel_ratio {lit} < {WEBGL_ROUTES[route]}: the WebGL canvas is blank")
    if route == "/facts" and state.get("nan_positions", 1) != 0:
        fails.append(f"nan_positions {state.get('nan_positions')} != 0")
    return fails


def first_screen_delta(results: list[dict], baseline_sha: str | None) -> dict:
    """Spec 0062 (VH-0C-FIRSTSCREEN): each route's first-screen change against --baseline's PNG of the same route and
    viewport (changed_ratio: the share of pixels changed by more than 16 of 255), and the mean per route."""
    by: dict = {}
    for r in results:
        d = r.get("first_screen_delta")
        if d is not None:
            by.setdefault(r["route"], {})[r["viewport"]] = d
    if not by:
        return {"baseline": None, "routes": {}}
    means = {}
    for route, views in by.items():
        ratios = [v["changed_ratio"] for v in views.values() if "changed_ratio" in v]
        means[route] = round(sum(ratios) / len(ratios), 4) if ratios else None
    return {"baseline": {"git_sha": baseline_sha}, "routes": by, "mean_changed_ratio": means}


def build_metrics(results: list[dict], db_counts: dict, mode: str = MODE, baseline_sha: str | None = None) -> dict:
    """metrics.json: every route by viewport, /facts' canvas numbers, Wave 1's assertions by viewport, and spec 0062's
    layout and page assertions and first-screen change."""
    routes: dict = {}
    widths = {v["name"]: v["width"] for v in VIEWPORTS}
    facts, assertions, route_checks, layout, checks, webgl = {}, {}, {}, {}, {}, {}
    for r in results:
        routes.setdefault(r["route"], {})[r["viewport"]] = {k: v for k, v in r.items() if k not in ("route", "viewport")}
        fails = evaluate_route(r)
        route_checks.setdefault(r["route"], {})[r["viewport"]] = {"pass": not fails, "failures": fails}
        lay = evaluate_layout(r)
        layout.setdefault(r["route"], {})[r["viewport"]] = {"pass": not lay, "failures": lay}
        more = evaluate_spec0062(r)
        checks.setdefault(r["route"], {})[r["viewport"]] = {"pass": not more, "failures": more}
        if r["route"] in WEBGL_ROUTES:
            gl = evaluate_spec0063(r)
            webgl.setdefault(r["route"], {})[r["viewport"]] = {"pass": not gl, "failures": gl}
        if r["route"] == "/facts":
            g = dict(r.get("graph") or {})
            if g:
                g["facts_total_in_db"] = db_counts.get("facts")
            facts[r["viewport"]] = g or None
            f = evaluate_facts(r.get("graph"), widths[r["viewport"]])
            assertions[r["viewport"]] = {"pass": not f, "failures": f}
    ui_layout_pass = bool(layout) and all(c["pass"] for by in layout.values() for c in by.values())
    return {"schema": "hub-realdata-metrics/1", "mode": mode, "wave1_thresholds": WAVE1, "db_counts": db_counts,
            "facts": facts, "facts_assertions": assertions, "route_checks": route_checks, "routes": routes,
            "ui_layout": layout, "ui_layout_pass": ui_layout_pass, "spec0062_checks": checks,
            "spec0062_pass": bool(checks) and all(c["pass"] for by in checks.values() for c in by.values()),
            "spec0063_checks": webgl,
            "spec0063_pass": bool(webgl) and all(c["pass"] for by in webgl.values() for c in by.values()),
            "first_screen_delta": first_screen_delta(results, baseline_sha)}


def build_manifest(*, out: Path, metrics: dict, facts_sql: Path, facts_sha256: str, db_counts: dict, header: dict | None,
                   git: dict, run_mode: str, pg_version: str, shots: list[dict], timestamp: str, mode: str = MODE,
                   sha256_expected: bool = False) -> dict:
    """proof-manifest.json: what was measured, from which dump and commit, and each PNG's sha256 (read from disk)."""
    facts_fail = {v: a["failures"] for v, a in metrics["facts_assertions"].items() if not a["pass"]}
    route_fail = {f"{route} {v}": c["failures"] for route, by in metrics["route_checks"].items()
                  for v, c in by.items() if not c["pass"]}
    files = [{**s, "sha256": sha256_file(out / s["file"])} for s in shots]
    layout_fail = {f"{route} {v}": c["failures"] for route, by in metrics["ui_layout"].items()
                   for v, c in by.items() if not c["pass"]}
    s62_fail = {f"{route} {v}": c["failures"] for route, by in metrics["spec0062_checks"].items()
                for v, c in by.items() if not c["pass"]}
    s63_fail = {f"{route} {v}": c["failures"] for route, by in metrics["spec0063_checks"].items()
                for v, c in by.items() if not c["pass"]}
    assert_facts = bool(metrics["facts_assertions"]) and not facts_fail
    match = counts_match(header, db_counts)
    return {
        "schema": "hub-realdata-proof/1",
        "mode": mode,
        "run_mode": run_mode,
        "timestamp_utc": timestamp,
        "git_sha": git["sha"],
        "git_dirty": git["dirty"],
        "facts_sql_name": facts_sql.name,
        "facts_sql_bytes": facts_sql.stat().st_size,
        "facts_sql_sha256": facts_sha256,
        "facts_sql_sha256_expected": sha256_expected,
        "facts_sql_header_counts": header,
        "db_counts": db_counts,
        "counts_match_header": match,
        "loop_workbench_empty": db_counts.get("loop_rows") == 0,
        "postgres_version": pg_version,
        "routes": list(ROUTES),
        "viewports": [dict(v) for v in VIEWPORTS],
        "screenshots": files,
        "metrics_file": "metrics.json",
        "metrics_sha256": sha256_file(out / "metrics.json"),
        "assert_facts_pass": assert_facts,
        "facts_failures": facts_fail,
        "assert_routes_pass": not route_fail,
        "route_failures": route_fail,
        "ui_layout_pass": metrics["ui_layout_pass"],
        "ui_layout_failures": layout_fail,
        "assert_spec0062_pass": metrics["spec0062_pass"],
        "spec0062_failures": s62_fail,
        "assert_spec0063_pass": metrics["spec0063_pass"],
        "spec0063_failures": s63_fail,
        # Only a real export whose header the database matches can pass: a fixture self-test never does.
        "gate_pass": (mode == MODE and match and assert_facts and not route_fail and db_counts.get("loop_rows") == 0
                      and metrics["ui_layout_pass"] and metrics["spec0062_pass"] and metrics["spec0063_pass"]),
    }


def exit_code(run_mode: str, manifest: dict) -> int:
    """baseline: 0 whatever was measured; gate: 0 only when every assertion held."""
    return 0 if run_mode == "baseline" or manifest["gate_pass"] else 1


# --- the PostgreSQL 16 server ----------------------------------------------------------------------------------------


def _tool(name: str) -> str:
    found = shutil.which(name)
    for d in PG_BIN_DIRS:
        if not found and os.access(os.path.join(d, name), os.X_OK):
            found = os.path.join(d, name)
    if not found:
        raise SetupError(f"no PostgreSQL 16 {name} on PATH or in {', '.join(PG_BIN_DIRS)}")
    return found


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@contextlib.contextmanager
def pg_server(locale: str):
    """The superuser's {host, port, user, password}: REALDATA_PG_DSN's server, or a throwaway cluster on a free
    loopback port, stopped and removed afterwards."""
    dsn = os.environ.get(DSN_ENV, "").strip()
    if dsn:
        m = re.match(r"^postgres(?:ql)?://([^:@/]+)(?::([^@/]*))?@([^:/]+)(?::(\d+))?/?", dsn)
        if not m:
            raise SetupError(f"{DSN_ENV} must be postgresql://user:password@host:port/")
        yield {"user": m[1], "password": urllib.request.unquote(m[2] or ""), "host": m[3], "port": m[4] or "5432"}
        return
    initdb, pg_ctl = _tool("initdb"), _tool("pg_ctl")
    base = Path(tempfile.mkdtemp(prefix="rdh-pg-", dir="/tmp"))  # short: a socket path has a length limit
    password, port = secrets.token_hex(16), str(free_port())
    env = {**os.environ, "LC_ALL": locale}  # macOS: a cluster without it can stop on "postmaster became multithreaded"
    try:
        (base / "pw").write_text(password + "\n")
        subprocess.run([initdb, "-D", str(base / "data"), "-U", "postgres", "-A", "scram-sha-256",
                        f"--pwfile={base / 'pw'}", "-E", "UTF8", f"--locale={locale}"],
                       check=True, capture_output=True, env=env)
        subprocess.run([pg_ctl, "-D", str(base / "data"), "-l", str(base / "log"), "-w", "-o",
                        f"-k {base} -c listen_addresses=127.0.0.1 -p {port}", "start"],
                       check=True, capture_output=True, env=env)
        try:
            yield {"user": "postgres", "password": password, "host": "127.0.0.1", "port": port}
        finally:
            subprocess.run([pg_ctl, "-D", str(base / "data"), "-m", "immediate", "stop"], capture_output=True, env=env)
    finally:
        shutil.rmtree(base, ignore_errors=True)


class Database:
    """The fact graph's database and its three roles, each signing in from one password file."""

    def __init__(self, admin: dict, work: Path) -> None:
        self.admin, self.psql = admin, _tool("psql")
        self.passwords = {r: secrets.token_hex(16) for r in ROLES}
        self.pgpass = work / "pgpass"
        lines = [f"*:*:*:{admin['user']}:{admin['password']}"] + [f"*:*:{DB_NAME}:{r}:{p}" for r, p in self.passwords.items()]
        self.pgpass.write_text("".join(line + "\n" for line in lines))
        self.pgpass.chmod(0o600)

    def env(self) -> dict:
        return {**os.environ, "PGPASSFILE": str(self.pgpass), "PGCONNECT_TIMEOUT": "10"}

    def kv_dsn(self, role: str) -> str:
        return f"host={self.admin['host']} port={self.admin['port']} dbname={DB_NAME} user={role} sslmode=disable"

    def uri(self, role: str) -> str:
        return f"postgresql://{role}@{self.admin['host']}:{self.admin['port']}/{DB_NAME}?sslmode=disable"

    def run(self, sql: str | None = None, *, role: str | None = None, db: str = DB_NAME, file: Path | None = None,
            single: bool = False) -> str:
        user = role or self.admin["user"]
        argv = [self.psql, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-h", self.admin["host"], "-p", self.admin["port"],
                "-U", user, "-d", db]
        if single:
            argv.append("--single-transaction")
        argv += ["-f", str(file) if file else "-"]  # SQL on stdin: a role's password never shows in a process list
        proc = subprocess.run(argv, env=self.env(), input=None if file else sql, capture_output=True, text=True,
                              timeout=WAIT)
        if proc.returncode != 0:
            raise SetupError(f"psql as {user} exited {proc.returncode}: {proc.stderr.strip()[-300:]}")
        return proc.stdout.strip()

    def create(self) -> str:
        version = self.run("SHOW server_version_num", db="postgres")
        if not 160000 <= int(version) < 170000:
            raise SetupError(f"the server is PostgreSQL {version}, not 16")
        for role in ROLES:
            self.run(f"CREATE ROLE {role} LOGIN PASSWORD '{self.passwords[role]}'", db="postgres")
        # facts-db's reader starts every session read-only (spec 0015), as the web app's own connection does.
        self.run("ALTER ROLE facts_reader SET default_transaction_read_only = on", db="postgres")
        self.run(f"CREATE DATABASE {DB_NAME}", db="postgres")
        self.run(f"REVOKE ALL ON DATABASE {DB_NAME} FROM PUBLIC", db="postgres")
        self.run(f"GRANT CONNECT ON DATABASE {DB_NAME} TO {', '.join(ROLES)}", db="postgres")
        self.run(f"GRANT CREATE ON DATABASE {DB_NAME} TO loop_engine", db="postgres")  # migrate makes schema loop
        self.run(file=FACTS_TABLES)
        self.run("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
        self.run("GRANT USAGE ON SCHEMA public TO facts_loader, facts_reader")
        # The dump starts with TRUNCATE (its header: loaded by psql as facts_loader in one transaction).
        self.run("GRANT SELECT, INSERT, TRUNCATE ON public.entities, public.evidence, public.facts TO facts_loader")
        self.run("GRANT SELECT ON public.entities, public.evidence, public.facts TO facts_reader")
        return self.run("SHOW server_version", db="postgres")

    def grant_loop_reads(self) -> None:
        """The runs view's grant (docs/reference/web-app.md): USAGE on schema loop and SELECT on runs, steps and events.
        loop-engine's schema grants facts_reader the board, runtime facts and the rest itself."""
        self.run("GRANT USAGE ON SCHEMA loop TO facts_reader")
        self.run("GRANT SELECT ON loop.runs, loop.steps, loop.events TO facts_reader")

    def load(self, facts_sql: Path) -> None:
        """The dump, unchanged, as its header says: psql -X --single-transaction -v ON_ERROR_STOP=1 as facts_loader."""
        self.run(role="facts_loader", file=facts_sql, single=True)

    def counts(self) -> dict:
        row = self.run(
            "SELECT (SELECT count(*) FROM public.entities), (SELECT count(*) FROM public.evidence), "
            "(SELECT count(*) FROM public.facts), "
            "(SELECT count(*) FROM public.facts f WHERE EXISTS (SELECT 1 FROM public.entities e WHERE e.entity_id = f.object_value)), "
            "(SELECT count(*) FROM public.facts WHERE superseded_at IS NULL)")
        e, v, f, edges, active = (int(x) for x in row.split("|"))
        return {"entities": e, "evidence": v, "facts": f, "entity_to_entity_edges": edges, "active_facts": active}

    def loop_rows(self) -> dict:
        """Every table of schema loop with its row count."""
        tables = self.run("SELECT table_name FROM information_schema.tables WHERE table_schema = 'loop' "
                          "AND table_type = 'BASE TABLE' ORDER BY table_name").split()
        if not tables:
            return {}
        sql = " UNION ALL ".join(f"SELECT '{t}', count(*) FROM loop.{t}" for t in tables)
        return {t: int(n) for t, n in (line.split("|") for line in self.run(sql).splitlines())}


# --- loop-engine and the web app, as processes -----------------------------------------------------------------------


def http_status(url: str) -> int:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(url, timeout=5) as resp:
            return resp.status
    except urllib.error.HTTPError as exc:
        exc.close()
        return exc.code
    except (urllib.error.URLError, OSError):
        return 0


@contextlib.contextmanager
def process(argv: list[str], *, cwd: Path, env: dict, logfile: Path):
    with logfile.open("w") as out:
        proc = subprocess.Popen(argv, cwd=cwd, env=env, stdout=out, stderr=subprocess.STDOUT)
        try:
            yield proc
        finally:
            proc.terminate()
            try:
                proc.wait(10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(10)


def loop_engine_env(python: str, db: Database, token: str) -> dict:
    return {"PATH": os.environ.get("PATH", ""), "PYTHONPATH": str(LOOP_ENGINE / "src"), "PGPASSFILE": str(db.pgpass),
            "LOOP_ENGINE_PG_DSN": db.kv_dsn("loop_engine"), "LOOP_ENGINE_API_TOKEN": token, "LC_ALL": "C.UTF-8"}


def migrate(python: str, env: dict) -> None:
    proc = subprocess.run([python, "-B", "-m", "loop_engine", "migrate", "--pg-dsn-env", "LOOP_ENGINE_PG_DSN"],
                          cwd=LOOP_ENGINE, env=env, capture_output=True, text=True, timeout=WAIT)
    if proc.returncode != 0 or "schema loop ready" not in proc.stdout:
        raise SetupError(f"loop-engine migrate exited {proc.returncode}: {proc.stderr.strip()[-300:]}")


def wait_line(logfile: Path, proc: subprocess.Popen, needle: str, what: str) -> str:
    deadline = time.monotonic() + WAIT
    while time.monotonic() < deadline:
        text = logfile.read_text(errors="replace") if logfile.exists() else ""
        for line in text.splitlines():
            if needle in line:
                return line
        if proc.poll() is not None:
            break
        time.sleep(0.2)
    raise SetupError(f"{what} did not start; see its log")


def build_web(skip: bool) -> None:
    if not (WEB / "node_modules").is_dir():
        log("npm ci (services/web)")
        subprocess.run(["npm", "ci", "--no-audit", "--no-fund"], cwd=WEB, check=True, capture_output=True)
    if not skip or not (WEB / ".next" / "standalone" / "server.js").exists():
        log("next build (services/web)")
        proc = subprocess.run(["npm", "run", "build"], cwd=WEB, capture_output=True, text=True)
        if proc.returncode != 0:
            raise SetupError(f"next build exited {proc.returncode}: {proc.stdout.strip()[-400:]}")
    # As the image does (services/web/Dockerfile): the standalone server serves .next/static and reads catalog/.
    standalone = WEB / ".next" / "standalone"
    shutil.copytree(WEB / ".next" / "static", standalone / ".next" / "static", dirs_exist_ok=True)
    shutil.copytree(WEB / "catalog", standalone / "catalog", dirs_exist_ok=True)


def web_env(*, port: int, oidc_dir: Path, db: Database, serve_url: str, token_file: Path) -> dict:
    return {
        "PATH": os.environ.get("PATH", ""), "HOME": os.environ.get("HOME", ""), "NODE_ENV": "production",
        "PORT": str(port), "HOSTNAME": "127.0.0.1", "NEXT_TELEMETRY_DISABLED": "1",
        "HUB_AUTH": "oidc", "HUB_OIDC_DIR": str(oidc_dir),
        "HUB_FACTS_DSN": db.uri("facts_reader"), "PGPASSFILE": str(db.pgpass),
        "LOOP_ENGINE_API_URL": serve_url, "LOOP_ENGINE_API_TOKEN_FILE": str(token_file),
    }


def baseline_run(folder: str, out: Path) -> tuple[Path | None, str | None]:
    """--baseline: an earlier run's --out folder (its first-screen PNGs, and its proof manifest's commit); never --out."""
    if not folder:
        return None, None
    path = Path(folder).expanduser().resolve()
    if not path.is_dir() or path == out:
        raise SetupError("--baseline names no earlier run's folder (and is not --out)")
    try:
        sha = json.loads((path / "proof-manifest.json").read_text(encoding="utf-8")).get("git_sha")
    except (OSError, ValueError):
        sha = None
    return path, sha if isinstance(sha, str) else None


def git_info() -> dict:
    def run(*args: str) -> str:
        proc = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)
        return proc.stdout.strip() if proc.returncode == 0 else ""
    return {"sha": run("rev-parse", "HEAD") or "unknown", "dirty": bool(run("status", "--porcelain"))}


def run_driver(config: dict, work: Path) -> list[dict]:
    cfg = work / "driver.json"
    cfg.write_text(json.dumps(config))
    proc = subprocess.run(["node", str(DRIVER), str(cfg)], capture_output=True, text=True, timeout=1800)
    if proc.stderr.strip():
        for line in proc.stderr.strip().splitlines()[-40:]:
            log(f"driver: {line}")
    if proc.returncode != 0:
        raise SetupError(f"the Playwright driver exited {proc.returncode}")
    return json.loads((work / "results.json").read_text())


# --- the run ---------------------------------------------------------------------------------------------------------


def harness(args: argparse.Namespace) -> int:
    facts_sql = Path(args.facts_sql).expanduser().resolve()
    if not facts_sql.is_file():
        raise SetupError("MISSING_SOURCE: --facts-sql names no file")
    out = Path(args.out).expanduser().resolve()
    if out == ROOT or ROOT in out.parents:
        raise SetupError("--out must be outside the repository: screenshots are not committed")
    mode = source_mode(facts_sql, allow_fixture=args.allow_fixture_self_test, run_mode=args.mode)
    baseline, baseline_sha = baseline_run(args.baseline, out)
    facts_sha = sha256_file(facts_sql)
    sha_matched = check_sha256(facts_sha, args.expect_sha256)
    header = header_counts(facts_sql.read_text(encoding="utf-8", errors="replace"))
    if mode == MODE:
        check_provenance(header, None, sha_matched=sha_matched)
    out.mkdir(parents=True, exist_ok=True)
    log(f"facts dump {facts_sql.name}: mode {mode}, sha256 {facts_sha}, header {header}")
    build_web(args.skip_build)
    with tempfile.TemporaryDirectory(prefix="rdh-work-") as tmp, pg_server(args.pg_locale) as admin:
        work = Path(tmp)
        db = Database(admin, work)
        pg_version = db.create()
        token = secrets.token_urlsafe(32)
        le_env = loop_engine_env(args.loop_engine_python, db, token)
        migrate(args.loop_engine_python, le_env)
        db.grant_loop_reads()
        db.load(facts_sql)
        counts = db.counts()
        if mode == MODE:
            check_provenance(header, counts, sha_matched=sha_matched)
        before = db.loop_rows()
        log(f"database: {counts}; loop tables {len(before)}, rows {sum(before.values())}")
        if args.expect_counts:
            want = dict(zip(("entities", "evidence", "facts"), (int(x) for x in args.expect_counts.split(","))))
            if any(counts[k] != v for k, v in want.items()):
                raise SetupError(f"the database holds {counts}, not --expect-counts {want}")
        token_file = work / "loop-api-token"
        token_file.write_text(token)
        token_file.chmod(0o600)
        oidc = work / "oidc"
        oidc.mkdir()
        client_secret = secrets.token_urlsafe(32)
        (oidc / "issuer").write_text("https://sso.example.com/realms/lab")
        (oidc / "client-secret").write_text(client_secret)
        (oidc / "public-urls").write_text("https://hub.example.com\n")
        serve_argv = [args.loop_engine_python, "-B", "-m", "loop_engine", "serve", "--pg-dsn-env", "LOOP_ENGINE_PG_DSN",
                      "--host", "127.0.0.1", "--port", "0", "--bearer-token-env", "LOOP_ENGINE_API_TOKEN",
                      "--graphs-dir", str(LOOP_ENGINE / "graphs")]
        with process(serve_argv, cwd=LOOP_ENGINE, env=le_env, logfile=work / "serve.log") as serve:
            line = wait_line(work / "serve.log", serve, "listening on http://127.0.0.1:", "loop-engine serve")
            serve_url = line.split("listening on ", 1)[1].split(" ", 1)[0]
            port = free_port()
            env = web_env(port=port, oidc_dir=oidc, db=db, serve_url=serve_url, token_file=token_file)
            standalone = WEB / ".next" / "standalone"
            with process(["node", "server.js"], cwd=standalone, env=env, logfile=work / "web.log") as web:
                base = f"http://127.0.0.1:{port}"
                deadline = time.monotonic() + WAIT
                while http_status(base + "/api/v1/health") != 200:
                    if web.poll() is not None or time.monotonic() > deadline:
                        raise SetupError("the web app did not start; see its log")
                    time.sleep(0.3)
                cookie = seal_session(client_secret, {"sub": "realdata-harness", "name": "harness",
                                                      "groups": ["lab-admins"], "exp": int(time.time()) + 3600})
                log(f"web app and serve up; driving Chromium over {len(ROUTES)} routes x {len(VIEWPORTS)} viewports")
                results = run_driver({
                    "base_url": base, "cookie": {"name": "hub_session", "value": cookie}, "routes": list(ROUTES),
                    "viewports": list(VIEWPORTS), "out_dir": str(out), "results": str(work / "results.json"),
                    "playwright_module": args.playwright_module, "chromium": args.chromium,
                    "testids": TESTIDS, "baseline_dir": str(baseline) if baseline else "",
                }, work)
        after = db.loop_rows()
    workbench_rows = {t: n for t, n in after.items() if t not in PROJECTION}
    db_counts = {**counts, "loop_rows": sum(workbench_rows.values()), "loop_rows_before_serve": sum(before.values()),
                 "loop_tables": len(after), "loop_ontology_projection_rows": sum(after.get(t, 0) for t in PROJECTION),
                 "loop_nonempty_tables": sorted(t for t, n in workbench_rows.items() if n)}
    metrics = build_metrics(results, db_counts, mode, baseline_sha)
    (out / "metrics.json").write_text(json.dumps(metrics, indent=2, sort_keys=True) + "\n")
    shots = [{"file": r[key], "route": r["route"], "viewport": r["viewport"], "capture": cap}
             for r in results for key, cap in (("screenshot", "first-screen"), ("screenshot_full", "full-page"))]
    manifest = build_manifest(out=out, metrics=metrics, facts_sql=facts_sql, facts_sha256=facts_sha, db_counts=db_counts,
                              header=header, git=git_info(), run_mode=args.mode, pg_version=pg_version, shots=shots,
                              timestamp=datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                              mode=mode, sha256_expected=sha_matched)
    (out / "proof-manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    print(json.dumps({"mode": mode, "assert_facts_pass": manifest["assert_facts_pass"], "assert_routes_pass": manifest["assert_routes_pass"],
                      "ui_layout_pass": manifest["ui_layout_pass"], "assert_spec0062_pass": manifest["assert_spec0062_pass"],
                      "ui_layout_failures": manifest["ui_layout_failures"], "spec0062_failures": manifest["spec0062_failures"],
                      "assert_spec0063_pass": manifest["assert_spec0063_pass"], "spec0063_failures": manifest["spec0063_failures"],
                      "webgl": {route: {v: (r.get("gl_state") if route == "/facts" else r.get("home_gl")) for r in results for v in [r["viewport"]] if r["route"] == route}
                                for route in WEBGL_ROUTES},
                      "first_screen_delta": metrics["first_screen_delta"].get("mean_changed_ratio"),
                      "gate_pass": manifest["gate_pass"], "db_counts": {k: db_counts[k] for k in ("entities", "evidence", "facts", "entity_to_entity_edges", "loop_rows")},
                      "facts": metrics["facts"], "facts_failures": manifest["facts_failures"],
                      "route_failures": manifest["route_failures"]}, indent=2, sort_keys=True))
    return exit_code(args.mode, manifest)


def default_loop_engine_python() -> str:
    venv = LOOP_ENGINE / ".venv" / "bin" / "python"
    return str(venv) if venv.exists() else sys.executable


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n", 1)[0])
    p.add_argument("--facts-sql", required=True, help="the fact graph's SQL dump (facts-graph.sql), loaded unchanged")
    p.add_argument("--out", required=True, help="where the PNGs, metrics.json and proof-manifest.json go (outside the repository)")
    p.add_argument("--mode", choices=("baseline", "gate"), default="baseline",
                   help="baseline: report and exit 0; gate: exit 1 unless Wave 1's assertions hold")
    p.add_argument("--loop-engine-python", default=os.environ.get("REALDATA_LOOP_ENGINE_PYTHON") or default_loop_engine_python(),
                   help="an interpreter with loop-engine's `pg` extra (default: services/loop-engine/.venv, else this one)")
    p.add_argument("--playwright-module", default=os.environ.get("REALDATA_PLAYWRIGHT_MODULE", ""),
                   help="the folder of a playwright-core (or playwright) package; default: found from Node's global root")
    p.add_argument("--chromium", default=os.environ.get("REALDATA_CHROMIUM", ""),
                   help="a Chromium or chrome-headless-shell to launch; default: Playwright's own, else its browser cache")
    p.add_argument("--expect-counts", default="", help="ENTITIES,EVIDENCE,FACTS the database must hold, or stop (exit 2)")
    p.add_argument("--expect-sha256", default="",
                   help="the dump's sha256; a mismatch stops the run (exit 2), a match lifts the real-data row floor")
    p.add_argument("--allow-fixture-self-test", action="store_true",
                   help="let a dump inside the repository or named fixture/seed run, as mode fixture-self-test (never --mode gate)")
    p.add_argument("--pg-locale", default="en_US.UTF-8", help="the throwaway cluster's locale (default en_US.UTF-8)")
    p.add_argument("--skip-build", action="store_true", help="reuse services/web/.next when it has a standalone server")
    p.add_argument("--baseline", default="", help="an earlier run's --out: report each first screen's change against it")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        return harness(args)
    except SetupError as exc:
        print(f"harness: could not set up: {exc}", file=sys.stderr)
        return 2
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError, ValueError) as exc:
        print(f"harness: could not set up ({type(exc).__name__})", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
