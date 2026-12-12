#!/usr/bin/env python3
"""The real-data visual and metrics harness (spec 0051): the app's default pages drawn from the notebook's real fact
graph, measured and photographed with no click, and bound to the dump's sha256 in a proof manifest.

    python3 -I scripts/realdata_visual_harness.py --facts-sql <facts-graph.sql> --out <folder> [--mode baseline|gate]

It makes a throwaway PostgreSQL 16 cluster under /tmp (initdb and pg_ctl from PATH or the usual PostgreSQL 16 folders,
as scripts/e2e_loop_mcp_facts.py finds them, on a free loopback port, every role signing in with a random password
from a libpq password file), or uses the superuser URI in REALDATA_PG_DSN (a throwaway server on a loopback host only, a
container for example; any other host is refused). In one new database it applies facts-db's three tables
(services/loop-engine/tests/facts_db_tables.sql) with facts_loader's and facts_reader's grants and loop-engine's schema with `loop-engine migrate`, then loads --facts-sql
unchanged with psql as facts_loader in one transaction, the way the dump's header says it is loaded. Nothing else is
written: schema loop keeps zero rows, as on the live cluster's empty workbench (until spec 0064's recorded-run phase).

Then it starts `loop-engine serve` on a free port with a random bearer token, and the web app's own production server
(`next build`, then .next/standalone/server.js, as the image runs it) with sign-in on (HUB_AUTH=oidc with made-up
provider settings that nothing calls) and a session cookie sealed the way the app seals one, so every page loads signed
in as an admin and no route is mocked. scripts/realdata_playwright.mjs drives headless Chromium over the default routes
in three viewports (1440x900 dark and light, 390x844 dark), with no click (but spec 0064's one), no tab switch and no
scroll, and writes a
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

Spec 0064 widened it again. ROUTES adds /chat, /connect/identity, /connect/extensions and /notebook/search, each held to
UI-LAYOUT. /runs' cards are counted by [data-loop-graph] (loop_definition_cards_source says when an older build fell
back to `.gc-list > li`). XR-LIVING-BRAIN (brain_checks, assert_brain_pass): one extra /facts capture per viewport,
route key /facts#brain, `<viewport>-facts-brain.png`, clicks the toolbar's Fibonacci Brain switch (the view has no
address; the harness's only click) and needs data-graph-mode="brain", the switch pressed and the 2D stage lit. XR-T06
and XR-H39 (run_detail_checks, assert_run_detail_pass): once every empty-workbench page is driven and schema loop's rows
are counted (loop_rows and loop_workbench_empty are that count, never the seed's), one real dry run of
pr-review-loop.json is started through serve's own POST /runs and awaited until it settles; then a recorded-run phase
photographs /runs/gate-pr-review (`<viewport>-runs-detail.png`) and needs it healthy, UI-LAYOUT, the run DELIVERED with
a receipt, [data-stamp="VERIFIED"] and the org chart drawing its agent. loop_rows_after_seed records the rows after.
gate_pass needs both.

Spec 0066 (spec0066_checks, assert_spec0066_pass): ROUTES adds /studio. The Command Center's orbital hologram became the
Systems × Agents map, so / is no longer a WebGL route (WEBGL_ROUTES keeps /facts): its first screen must show
home-systems-map, and the map must draw the six agents, the eight systems and their flows. /studio must show its palette
and grid on a desktop's first screen with at least one card. Every page must carry the top bar's Pin toggle. /notebook
must show its graph card: with --notebook-dir (HUB_NOTEBOOK_DIR for the web app; its path is never written out) the
vault drawn by WebGL in 3D, lit, with no NaN position; without it, the honest empty state. notebook_connected says which.

Spec 0068 (UI-LAYOUT): with --notebook-dir it also drives one real folder and one real note of the notebook
(notebook_pages: the first folder by name holding a Markdown note, and that note), recorded under the route keys
/notebook#folder and /notebook#note (PNGs `<viewport>-notebook-folder.png` and `-notebook-note.png`, their paths and
titles never written out). Every page's layout check also needs no page-level breadcrumb trail of its own beside the
shell's (page_trails, a `Hub / ...` line in main) and no sideways scroll (overflow_x, the page's scrollWidth past its
clientWidth). A phone's first screen on / must show the overnight strip and the milestone track
(FIRST_SCREEN_PHONE).

Spec 0070 (spec0070_checks, assert_spec0070_pass): /work's Program Backlog starts on every first screen, opens on its
active view with no verified-done row first and, with --notebook-dir, its counts on the first screen; the idle live
coordination is one row. / has its Program Backlog card, no clipped item in the overnight or milestone card and an
uncut Systems × Agents line. /facts shows its stage and at least FACTS_DOCK_MIN_VISIBLE px of its dock on the first
screen, a phone folds the filter pills, and on a desktop its nodes drift and a pointer on the stage's probe hub hovers
it: the dock spotlights the node the stage says is hovered, with its neighbours (`<viewport>-facts-hover.png`). /runs'
idle deck ends on a desktop's first screen. /agents says "standing by" once per scene. /harness' hopping tag covers no
label. /dictionary's cards set no text under 11px and none falls back to a static picture. The recorded-run phase also
photographs /agents (route key /agents#recorded-run, `<viewport>-agents-recorded-run.png`), whose strip must show a
working agent and a walking bot (XR-AGENTS-AT-WORK).

Spec 0071 (spec0071_checks, assert_spec0071_pass): /'s Default-if-no-reply card is whole on the first screen in every
viewport (a phone's too), with its 24h deadline bar and, with no ask, its honest default preview. /agents opens on the
roster: at least ROSTER_MIN_CARDS ghost-node cards, each with a role picture, a bot head and the jump to its page, the
roster starting on the first screen with a card whole on it, and no clipped label. /agents/builder's I1 stat sheet
starts on the first screen with its heading, meaning, rules and I1_ROWS rows, each with its meaning and 20 squares, some
filled. The recorded-run phase also photographs /agents/builder (route key /agents/builder#recorded-run,
`<viewport>-agents-builder-recorded-run.png`): there a sheet row is lit by the run's events, the runs row is known, the
sessions list holds the seeded run (a flag, never its id) with its status and verdict badge, and the fleet's bot heads
are awake (evaluate_agent_sheet_run).

Spec 0072 (spec0072_checks, assert_spec0072_pass): the recorded-run phase also starts, through serve's own POST /runs,
one dry run of deep-research-verify-loop.json (its gather step a search branch, its judges' verdicts) and one of
contradiction-resolve.json (it pauses on its owner's ask), records one hand-off on the task board (a task claimed by
builder and handed to reviewer through /workbench/tasks) and asserts, through POST /workbench/facts, one real
contradicting pair: two runtime `status` facts with different values on one of the busiest real entities of the loaded
dump, after one on another, so a fact_contradicted event, a link pulse and the agent's orb come from real rows (the
entities are picked in the database and never written out). It then photographs /runs (route key /runs#recorded-run,
`<viewport>-runs-recorded-run.png`), /facts (/facts#recorded-run, `<viewport>-facts-recorded-run.png`) and the Compiled
Wiki at its own address (/facts#wiki, `<viewport>-facts-wiki.png`). evaluate_spec0072 needs, as counts and flags only:
on /runs the verdict sorter's verdicts and particles, the hand-off Sankey's bands and particles, the night shift's
filled slots, its brief-to-grid threads and the pick-up sprite (moving between two reads), the VERIFIED stamp with its
checks and session log, the terminal tree's branches, the escalation bar with the paused ask, the search fan's branches
and front and the entropy trace's points; on /facts the 3D stage's gloss and lens streak, a contradiction arc, verb tags,
link pulses, an orb, the agent cursor, the clusters' bubbles and orreries (one lit), the dock's live waffle, proof trail
and local graph (its contradiction ringed); on /facts#wiki the tangle and the tree, the evidence-grade badges and the
touched entities lit and open; on /facts#brain the bubbles and orreries. The seeds' outcome is kept as flags.

Spec 0073 (spec0073_checks, assert_spec0073_pass): / shows its hero, Start a run (to /runs#start), the ask card, the
overnight strip, the milestone track and the night shift whole on every first screen, a phone's included; the
recorded-run phase also photographs / while the ask run waits (route key /#recorded-run, `<viewport>-home-recorded-run.png`,
its error strings dropped), where the ask card fires with each ask's question above its 24h bar. /facts and
/facts#recorded-run show the dock's spotlight, waffle and proof trail with all four rows whole on every first screen, I5's
headline and five blocks, the trail's legend and the Tangle → tree chip, and a phone's stage is at most PHONE_STAGE_MAX px.
/harness' hopping tag has a stem whose tip is on the node it names. /dictionary, in DICT_AUDIT's viewports, is audited:
the API's 1:1 counts against the dictionary's manifest, a seeded sample of 32 cards from 32 categories each animating,
and every rendered card of each visited page at least 11px with no static fallback; the manifest's dictionary_reconcile
records those numbers. /runs#recorded-run shows the night shift's footer.

Spec 0074 (spec0074_checks, assert_spec0074_pass): the driver's read0074 counts a beat only when it is really drawn (it
and every ancestor displayed and visible, a box that is not empty and lies across the viewport's width, and for the first
screen within its height too), and read0073's headline, blocks, legend and panels the same way. The recorded-run phase
also forks the seeded run from its first step through serve's own POST /runs/<id>/fork (FORK_SEED) and launches one dry
run of an agent box for it (BOX_SEED: a workbench agent made for it, POST /workbench/boxes with dry_run, then one note
typed into its terminal through POST /workbench/boxes/<id>/exec, a real loop.box_events terminal line). After the
recorded captures a settle phase answers gate-contradiction's ask through POST /runs/<id>/answer and /resume, moves the
handed-off task to done through PATCH /workbench/tasks/<id>, waits for every run to settle and photographs /runs again
(route key /runs#settled, `<viewport>-runs-settled.png`). evaluate_spec0074 needs: on /facts and /facts#recorded-run in
every viewport, I5's headline whole and uncut, its five blocks with their numbers and no label cut, the trail's four
legend states with their counts, the refusal (a rejected trail) or the "returned unasked" marker (an unverified one) and
the tree chip, each on the first screen; under the graph the Compiled Wiki's preview (its tag, sources, entries and
tree, opening #wiki), the live log with its four roles, the citation matrix and the way to /chat; after the recorded run
the log's lines and a box's terminal line, a touched wiki entry and the contradictions' REVIEW REQUIRED. On
/runs#recorded-run: each filled verdict bin's cost label (its reported USD, or "unpriced") and the total, the fork
counted and its lineage line, the search fan's route label, its six metrics and four stepper stages, and the box's
terminal line; on /runs/gate-pr-review the box's terminal line; on /runs#settled the night shift's READY footer with
nothing on hold. The seeds' outcome is kept as flags (spec0074_seeds).

Spec 0079 (beats79_checks, assert_beats79_pass): once gate-contradiction pauses on its ask, it sends gate-deep-research
one typed message through serve's own POST /runs/<id>/messages (MESSAGE_SEED; spec 0057 records it as an agent_message
event on both runs). evaluate_beats79 needs, on /facts and /facts#recorded-run in every viewport, the dock local graph's
dotted ring line and its yellow active marker (stroked in --warn) drawn (XR-H02), and the 3D stage's camera yaw advanced
SPIN_WAIT_MS after the stage settled, by its self-turn, unless motion is reduced (XR-H12); after the recorded run, the
live log's agent message line drawn (XR-H47). The seed's outcome is kept as a flag (beats79_seeds).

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
import urllib.parse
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
# Spec 0076 (screen-fit): the most main may stop short of the window's right edge (a scrollbar's rounding, no more).
MAIN_RIGHT_GAP_MAX = 2
ROUTES = ("/", "/facts", "/agents", "/runs", "/work", "/loops", "/connect", "/dictionary", "/harness",
          # Spec 0062: the pages G9 found never photographed, each one an empty workbench still serves with 200: an
          # agent sheet of the catalog, an area and a room of the catalog, and /connect's Systems and Guardrails tabs.
          "/agents/builder", "/systems", "/areas/home-lab", "/rooms/c1", "/connect/systems", "/connect/guardrails",
          "/notebook", "/profile",
          # Spec 0064 (GATE-ROUTE-COVERAGE): the chat workspace, /connect's Identity and Extensions tabs and the
          # notebook's search, each served with 200 on an empty workbench.
          "/chat", "/connect/identity", "/connect/extensions", "/notebook/search",
          # Spec 0066: the drag-and-drop dashboard studio.
          "/studio")
# Spec 0062: the elements (data-testid) each page must show on the first screen, and in which viewports.
FIRST_SCREEN = {"/facts": (("facts-activity-chip",), ("desktop-dark", "desktop-light", "mobile-dark")),
                # Spec 0064 (XR-MILESTONE-OVERNIGHT): and the one-row overnight strip under the milestone track.
                # Spec 0066: and the Systems × Agents map in the hero's place.
                # Spec 0073 (ROUTE-HOME): and the hero with its Start a run.
                "/": (("home-systems-map", "home-night-shift", "home-milestones", "home-default-if-no-reply", "home-changed-overnight",
                       "home-hero", "home-start-run"), ("desktop-dark", "desktop-light")),
                # Spec 0066: the studio's palette and grid, and /notebook's graph card (its 3D stage or its empty state).
                "/studio": (("studio-palette", "studio-grid"), ("desktop-dark", "desktop-light")),
                "/notebook": (("notebook-graph",), ("desktop-dark", "desktop-light")),
                # Spec 0076: /harness opens on the control-plane map (in place of the flow atlas).
                "/harness": (("harness-control-plane",), ("desktop-dark", "desktop-light"))}
# Spec 0068 (XR-MILESTONE-OVERNIGHT): a phone's first screen on / shows the overnight strip and the milestone track (the
# map, night shift and asks follow them); a desktop's needs all five (FIRST_SCREEN).
# Spec 0073 (ROUTE-HOME, XR-T09): and the hero, its Start a run, the ask card and the night shift (the map follows them).
FIRST_SCREEN_PHONE = {"/": (("home-hero", "home-start-run", "home-default-if-no-reply", "home-changed-overnight", "home-milestones",
                             "home-night-shift"), ("mobile-dark",))}
# Scrollable containers on /studio start above the fold and extend past 900px as cards stack vertically.
# Spec 0076: and /harness' control-plane map, whose seam matrix runs on below the fold.
FIRST_SCREEN_START_ONLY = frozenset({"studio-palette", "studio-grid", "harness-control-plane"})
TESTIDS = {route: list(ids) for route, (ids, _) in FIRST_SCREEN.items()}
LOOP_DEFINITIONS = 19  # the bundled loop graphs (services/loop-engine/graphs), each a card on /runs
TOP_HUBS = 12
LAB_HOSTS = ("proxmox", "opnsense", "grafana", "keycloak")
# Spec 0063: the 3D views, and the least share of the stage their own WebGL pixels must light (drawn alone on black).
# Spec 0066: / is the Systems × Agents map (SVG) now; /notebook's vault in 3D is checked by spec0066_checks.
WEBGL_ROUTES = {"/facts": 0.005}
# Spec 0066: the map's agents and systems, and the least share of /notebook's stage its WebGL vault must light.
MAP_AGENTS, MAP_SYSTEMS = 6, 8
NOTEBOOK_MIN_LIT = 0.002
VIEWPORTS = (
    {"name": "desktop-dark", "width": 1440, "height": 900, "color_scheme": "dark", "mobile": False},
    {"name": "desktop-light", "width": 1440, "height": 900, "color_scheme": "light", "mobile": False},
    {"name": "mobile-dark", "width": 390, "height": 844, "color_scheme": "dark", "mobile": True},
)
# Spec 0068 (UI-LAYOUT): with --notebook-dir, one real folder and one real note of the notebook are driven too, under
# these route keys and PNG names, never their own paths (notebook_pages picks them; nothing names them in the output).
NOTEBOOK_PAGES = {"folder": {"key": "/notebook#folder", "shot": "notebook-folder"},
                  "note": {"key": "/notebook#note", "shot": "notebook-note"}}
# Spec 0064 (XR-LIVING-BRAIN): one extra /facts capture per viewport with the toolbar's Fibonacci Brain view on (the
# only click the harness makes: the switch has no address), its route key and PNG name, and the least share of the 2D
# stage its drawing must light.
BRAIN = {"route": "/facts", "key": "/facts#brain", "shot": "facts-brain", "click": ".lkg-brain-toggle", "mode": "brain",
         "renderer": "canvas-2d", "min_lit_pixel_ratio": 0.003}
# Spec 0064 (XR-T06, XR-H39): after the empty workbench is driven and its rows counted, one real dry run is started
# through serve's own POST /runs and awaited until it ends; /runs/<id> is then photographed in every viewport.
RUN_SEED = {"graph": "pr-review-loop.json", "run_id": "gate-pr-review", "dry_run": True}
RUN_DETAIL_ROUTE = f"/runs/{RUN_SEED['run_id']}"
RUN_DETAIL_SHOT = "runs-detail"
RUN_GOING = ("RUNNING", "WAITING_CHILDREN")  # a run in either is not settled yet
# Wave 1's /facts gate (the master plan's round 3): each viewport's first, fitted frame of the real dump. A viewport
# narrower than mobile_below_width needs fewer labels: a phone's stage holds about half a desktop's.
WAVE1 = {"min_entity_nodes": 150, "max_share_kind_other": 0.10, "max_literal_leaf_nodes": 0, "min_edges_per_entity": 0.8,
         "min_visible_labels_desktop": 12, "min_visible_labels_mobile": 6, "mobile_below_width": 1000,
         "max_label_overlap_ratio": 0.05}
# The loop tables serve fills itself from ontology.json at start (spec 0045): a projection, not workbench data.
PROJECTION = ("ontology_meta", "ontology_kinds", "ontology_predicates")
# Spec 0070: the least of /facts' dock a first screen shows (px), /dictionary's smallest card text (px), and the
# recorded-run phase's /agents capture (its route key and PNG name).
FACTS_DOCK_MIN_VISIBLE = 120
DICT_MIN_FONT_PX = 11
AGENTS_RUN = {"route": "/agents", "key": "/agents#recorded-run", "shot": "agents-recorded-run"}
# Spec 0071: the recorded-run phase's /agents/builder capture, the least roster cards /agents opens on, and I1's rows.
AGENT_SHEET_RUN = {"route": "/agents/builder", "key": "/agents/builder#recorded-run", "shot": "agents-builder-recorded-run"}
ROSTER_MIN_CARDS = 2
I1_ROWS = 6
# Spec 0072: the recorded-run phase's other seeds (a research run with a search step and judges, a run that pauses on its
# owner's ask, a hand-off on the task board, a contradicting pair of runtime facts by FACT_ACTOR) and its captures.
RESEARCH_SEED = {"graph": "deep-research-verify-loop.json", "run_id": "gate-deep-research", "dry_run": True}
ASK_SEED = {"graph": "contradiction-resolve.json", "run_id": "gate-contradiction", "dry_run": True}
HANDOFF = {"id": "gate-handoff", "title": "Review the recorded gate run", "from": "builder", "to": "reviewer"}
FACT_ACTOR = "researcher"
FACT_SUBJECT = "db:facts-db"  # the database the gate loads, as the ontology names one
RUNS_RUN = {"route": "/runs", "key": "/runs#recorded-run", "shot": "runs-recorded-run"}
FACTS_RUN = {"route": "/facts", "key": "/facts#recorded-run", "shot": "facts-recorded-run"}
WIKI_RUN = {"route": "/facts#wiki", "key": "/facts#wiki", "shot": "facts-wiki"}
# Spec 0073: the recorded-run phase's / capture (the ask card firing on gate-contradiction's paused ask), the dictionary's
# seeded random-sample audit (DICT-RECONCILE), the dictionary's own counts, and the tallest a phone's /facts stage may be.
HOME_RUN = {"route": "/", "key": "/#recorded-run", "shot": "home-recorded-run"}
DICT_DATA = WEB / "src" / "lib" / "dictionary-data" / "manifest-meta.json"
DICT_AUDIT = {"seed": "spec0073-dict-reconcile", "cards": 32, "viewports": ["desktop-dark"], "page_size": 24}
PHONE_STAGE_MAX = 230
HOME_FIRST_SCREEN = ("hero", "start_run", "ask", "overnight", "milestones", "night_shift")
# The driver's raw error strings, kept out of metrics.json and the manifest for the captures that could quote a notebook
# path, an entity id or a secret (the notebook's pages, /facts#recorded-run, /facts#wiki and spec 0073's /#recorded-run):
# only their counts stay.
# Spec 0074: the recorded-run phase's fork of the seeded run and its agent box's dry run (a workbench agent made for it and
# one note typed into its terminal), and the settle phase's /runs capture once the ask is answered and the task is done.
FORK_SEED = {"source": RUN_SEED["run_id"], "run_id": f"{RUN_SEED['run_id']}-fork", "step": 0}
BOX_SEED = {"agent_id": FACT_ACTOR, "display_name": "Researcher", "owner": "realdata-harness", "role": "reads and checks the fact graph",
            "run_id": RUN_SEED["run_id"], "note": "read the recorded gate run's receipt and steps"}
RUNS_SETTLED = {"route": "/runs", "key": "/runs#settled", "shot": "runs-settled"}
ASK_ANSWER = "YES"
# Spec 0079 (XR-H47): the recorded-run phase's agent message, from the run paused on its ask (so /facts reads it) to the
# research run; and how long the driver waits between its two reads of the 3D stage's yaw (XR-H12).
MESSAGE_SEED = {"from": ASK_SEED["run_id"], "to": RESEARCH_SEED["run_id"], "channel": "gate", "message_type": "note",
                "from_agent": "reviewer", "to_agent": FACT_ACTOR, "key": "realdata-harness-message",
                "summary": "the contradiction waits on its owner's answer"}
SPIN_WAIT_MS = 1200
ERROR_TEXTS = ("console_error_texts", "page_error_texts", "bad_responses")
REDACTED_RUN_ROUTES = (FACTS_RUN["key"], WIKI_RUN["key"], HOME_RUN["key"], RUNS_SETTLED["key"])
ROLES = ("loop_engine", "facts_loader", "facts_reader")
DB_NAME = "hub_facts"
PG_BIN_DIRS = ("/usr/lib/postgresql/16/bin", "/opt/homebrew/opt/postgresql@16/bin", "/usr/local/opt/postgresql@16/bin")
DSN_ENV = "REALDATA_PG_DSN"
LOOPBACK_HOSTS = ("127.0.0.1", "::1", "localhost")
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


def redact_error_texts(r: dict, drop: tuple[str, ...] = ()) -> dict:
    """A capture without the driver's raw error strings (ERROR_TEXTS, which can quote an entity id or a secret) and the
    `drop` keys: the counts stay, `bad_response_count` for the dropped answers."""
    out = {k: v for k, v in r.items() if k not in ERROR_TEXTS + drop}
    out["bad_response_count"] = r.get("http_4xx", 0) + r.get("http_5xx", 0)
    return out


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
    # Spec 0068: no page-level "Hub / Notebook / ..." trail beside the shell's breadcrumb, and no sideways scroll.
    if r.get("page_trails", 0):
        fails.append(f"page_trails {r.get('page_trails')} != 0: a page-level breadcrumb trail beside the shell's")
    if r.get("overflow_x", 0) > 0:
        fails.append(f"overflow_x {r.get('overflow_x')}: the page scrolls sideways")
    # Spec 0076 (screen-fit): main reaches the window's right edge, so a wide screen has no blank band beside the page.
    fit = r.get("main_fit")
    if isinstance(fit, dict) and isinstance(fit.get("right_gap"), (int, float)) and fit["right_gap"] > MAIN_RIGHT_GAP_MAX:
        fails.append(f"main stops {fit['right_gap']}px short of the right edge: the column is capped")
    return fails


def evaluate_spec0062(r: dict) -> list[str]:
    """Spec 0062's per-page assertions beyond the layout: first-screen elements, /facts' top hubs, /runs' loop
    definition cards and /connect/systems' c1 egress badges."""
    fails = []
    route, viewport = r["route"], r["viewport"]
    ids, viewports = FIRST_SCREEN.get(route, ((), ()))
    if viewport not in viewports:
        ids, viewports = FIRST_SCREEN_PHONE.get(route, ((), ()))
    if viewport in viewports:
        seen = r.get("testids_first_screen") or {}
        for i in ids:
            place = seen.get(i)
            if not place:
                fails.append(f"{i} is not on the page")
            elif i in FIRST_SCREEN_START_ONLY:
                top, bottom = place.get("top"), place.get("bottom")
                vh = next((v["height"] for v in VIEWPORTS if v["name"] == viewport), 900)
                if not (isinstance(top, (int, float)) and isinstance(bottom, (int, float)) and 0 <= top < vh and bottom > top):
                    fails.append(f"{i} does not start on the first screen (top {top}, bottom {bottom})")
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
    state = r.get("gl_state")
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


def evaluate_spec0066(r: dict, notebook: bool = False) -> list[str]:
    """Spec 0066: the top bar's Pin toggle on every page; / draws the Systems × Agents map; /studio has a card; /notebook
    draws its vault in 3D when a notebook is connected (`notebook`), and its honest empty state when not."""
    fails = []
    route = r["route"]
    if not r.get("pin_toggle"):
        fails.append("no Pin toggle in the top bar")
    if route == "/":
        m = r.get("systems_map") or {}
        if m.get("agents") != MAP_AGENTS or m.get("systems") != MAP_SYSTEMS:
            fails.append(f"the Systems × Agents map draws {m.get('agents')} agents and {m.get('systems')} systems, not {MAP_AGENTS} and {MAP_SYSTEMS}")
        if not m.get("edges"):
            fails.append("the Systems × Agents map draws no flow")
        if m.get("pulse") not in ("live", "read", "quiet"):
            fails.append(f"the map's pulse state is {m.get('pulse')}")
    if route == "/studio":
        st = r.get("studio") or {}
        if not st.get("cards"):
            fails.append(f"the studio shows {st.get('cards')} cards")
    if route == "/notebook":
        nb = r.get("notebook_graph") or {}
        want = "graph" if notebook else "empty"
        if nb.get("state") != want:
            fails.append(f"the notebook graph card is {nb.get('state')}, not {want}")
        elif notebook:
            gl = r.get("notebook_gl") or {}
            if gl.get("renderer") != "webgl-3d":
                fails.append(f"the notebook graph is drawn by {gl.get('renderer')}, not webgl-3d")
            else:
                lit = gl.get("lit_pixel_ratio")
                if not isinstance(lit, (int, float)) or lit < NOTEBOOK_MIN_LIT:
                    fails.append(f"notebook lit_pixel_ratio {lit} < {NOTEBOOK_MIN_LIT}: the WebGL canvas is blank")
                if gl.get("nan_positions", 1) != 0:
                    fails.append(f"notebook nan_positions {gl.get('nan_positions')} != 0")
                if not gl.get("nodes"):
                    fails.append("the notebook graph draws no note")
    return fails


def evaluate_brain(r: dict) -> list[str]:
    """Spec 0064 (XR-LIVING-BRAIN): /facts with the toolbar's Fibonacci Brain view on: the switch took, the view says
    brain, the 2D stage draws it, and its own pixels light the stage."""
    fails = []
    if r.get("brain_click_error"):
        fails.append(f"the Fibonacci Brain switch was not clicked: {r['brain_click_error']}")
    b = r.get("brain") or {}
    if b.get("graph_mode") != BRAIN["mode"]:
        fails.append(f"data-graph-mode is {b.get('graph_mode')}, not {BRAIN['mode']}")
    if not b.get("brain_pressed"):
        fails.append("the Fibonacci Brain switch is not pressed")
    if b.get("stage_renderer") != BRAIN["renderer"] or BRAIN["renderer"] not in (r.get("renderers") or []):
        fails.append(f"the stage is drawn by {b.get('stage_renderer')} (renderers {r.get('renderers')}), not {BRAIN['renderer']}")
    lit = b.get("lit_pixel_ratio")
    if not isinstance(lit, (int, float)) or lit < BRAIN["min_lit_pixel_ratio"]:
        fails.append(f"lit_pixel_ratio {lit} < {BRAIN['min_lit_pixel_ratio']}: the brain's canvas is blank")
    return fails


def evaluate_run_detail(r: dict, seed: dict | None) -> list[str]:
    """Spec 0064 (XR-T06, XR-H39): the recorded run's page: healthy, UI-LAYOUT, loop-engine's run delivered with a
    receipt and stamped VERIFIED, and the org chart drawing its agent."""
    fails = evaluate_route(r) + evaluate_layout(r)
    if not seed or seed.get("status") != "DELIVERED" or not seed.get("receipt"):
        fails.append(f"the seeded run is {(seed or {}).get('status')} (receipt {(seed or {}).get('receipt')}), "
                     f"not DELIVERED with a receipt{': ' + seed['error'] if seed and seed.get('error') else ''}")
    if "VERIFIED" not in (r.get("stamps") or []):
        fails.append(f"no [data-stamp=\"VERIFIED\"] (stamps {r.get('stamps')})")
    org = r.get("org_chart")
    if not org:
        fails.append("no org chart ([data-org-nodes])")
    elif not org.get("nodes") or not org.get("drawn_nodes"):
        fails.append(f"the org chart draws {org.get('drawn_nodes')} of {org.get('nodes')} nodes")
    return fails


def _vh(viewport: str) -> int:
    return next((v["height"] for v in VIEWPORTS if v["name"] == viewport), 900)


def evaluate_spec0070(r: dict, notebook: bool = False) -> list[str]:
    """Spec 0070: the first screens (/work's backlog, /'s backlog card and uncut cards, /facts' stage and dock, /runs'
    idle deck), the neighbour hover and idle drift on /facts, one "standing by" per scene on /agents, the hopping tag
    clear of every label on /harness and the dictionary cards' smallest text."""
    route, viewport = r["route"], r["viewport"]
    vh, phone = _vh(viewport), viewport.startswith("mobile")
    fails: list[str] = []
    if route == "/work":
        b = r.get("work_backlog")
        if not b:
            fails.append("no Program Backlog panel on /work")
        else:
            if not 0 <= b.get("top", vh) < vh:
                fails.append(f"the Program Backlog starts at {b.get('top')}, not on the first screen")
            if notebook and not b.get("connected"):
                fails.append("the Program Backlog is not connected though a notebook is")
            if b.get("connected"):
                if (b.get("kpis") or {}).get("bottom", vh + 1) > vh:
                    fails.append(f"the backlog's counts end at {(b.get('kpis') or {}).get('bottom')}, below the first screen")
                if b.get("view") != "active":
                    fails.append(f"the backlog opens on view {b.get('view')}, not active")
                if b.get("first_bucket") == "done":
                    fails.append("the backlog's first row is verified done")
                if not phone and b.get("rows") and not b.get("rows_on_first_screen"):
                    fails.append("no backlog row on a desktop's first screen")
        d = r.get("work_deck")
        if d and not d.get("events") and not d.get("compact"):
            fails.append("the idle live coordination is not one row")
    if route == "/":
        hb = r.get("home_backlog")
        if not hb:
            fails.append("no Program Backlog card on /")
        elif notebook and not hb.get("connected"):
            fails.append("the Program Backlog card is not connected though a notebook is")
        for card, n in (r.get("home_clipped") or {}).items():
            if n:
                fails.append(f"{n} clipped items in the {card} card")
        if r.get("sam_why_truncated"):
            fails.append("the Systems × Agents line is cut")
    if route == "/facts":
        f = r.get("facts_first_screen")
        if not f:
            fails.append("no facts dock")
        else:
            st, dk = f.get("stage") or {}, f.get("dock") or {}
            if not 0 <= st.get("top", vh) < vh:
                fails.append(f"the graph stage starts at {st.get('top')}, not on the first screen")
            if dk.get("top", vh) > vh - FACTS_DOCK_MIN_VISIBLE:
                fails.append(f"the dock starts at {dk.get('top')}: less than {FACTS_DOCK_MIN_VISIBLE}px of it on the first screen")
            if phone and f.get("pills_visible"):
                fails.append("the filter pills are not folded on a phone")
        if not phone:
            h = r.get("hover_probe")
            if not h:
                fails.append("no neighbour-hover probe (the stage gave no probe hub)")
            else:
                if h.get("source") != "hover" or not h.get("hovered") or not h.get("spotlight_matches"):
                    fails.append(f"hovering the probe hub: dock source {h.get('source')}, stage hovered {h.get('hovered')}, "
                                 f"spotlight on the hovered node {h.get('spotlight_matches')}")
                if not h.get("near"):
                    fails.append("the hovered node's spotlight lists no neighbour")
            if not (r.get("gl_state") or {}).get("drift"):
                fails.append("the 3D nodes do not drift")
    if route == "/runs":
        x = r.get("runs_first_screen") or {}
        if not x.get("sorter"):
            fails.append("no verdict sorter on /runs")
        if x.get("idle") and not phone and (x.get("deck") or {}).get("bottom", vh + 1) > vh:
            fails.append(f"the idle runs deck ends at {(x.get('deck') or {}).get('bottom')}, below the first screen")
    if route in ("/agents", AGENTS_RUN["key"]) and (r.get("agents_at_work") or {}).get("standing_by_dupes"):
        fails.append(f"{r['agents_at_work']['standing_by_dupes']} scenes say standing by twice")
    if route == "/harness":
        hop = r.get("topo_hop")
        if not hop or not hop.get("hop"):
            fails.append("no hopping tag on the topology")
        elif hop.get("overlaps") != 0:
            fails.append(f"the hopping tag on {hop.get('hop')} covers {hop.get('overlaps')} labels")
    if route == "/dictionary":
        d = r.get("dictionary_cards")
        if not d or not d.get("cards"):
            fails.append("no dictionary card drawn")
        else:
            if not isinstance(d.get("min_card_font_px"), (int, float)) or d["min_card_font_px"] < DICT_MIN_FONT_PX:
                fails.append(f"min_card_font_px {d.get('min_card_font_px')} < {DICT_MIN_FONT_PX}")
            if d.get("static_fallback_cards"):
                fails.append(f"{d['static_fallback_cards']} cards fell back to a static picture")
    return fails


def evaluate_agents_run(r: dict) -> list[str]:
    """Spec 0070 (XR-AGENTS-AT-WORK): /agents after the recorded run: healthy, UI-LAYOUT, an agent working and a bot
    walking on the strip, and "standing by" said once per scene."""
    fails = evaluate_route(r) + evaluate_layout(r) + evaluate_spec0070(r)
    aw = r.get("agents_at_work")
    if not aw:
        fails.append("no Agents at work strip")
    else:
        if not aw.get("working"):
            fails.append(f"data-working {aw.get('working')}: no agent working after the recorded run")
        if not aw.get("walking"):
            fails.append("no walking bot after the recorded run")
    return fails


def evaluate_spec0071(r: dict) -> list[str]:
    """Spec 0071: /'s ask card whole on every first screen; /agents' roster of ghost-node cards on the first screen with
    no clipped label; /agents/builder's I1 stat sheet (heading, meaning, rules, six rows filled) starting on it."""
    route = r["route"]
    fails: list[str] = []
    if route == "/":
        a = r.get("home_ask")
        if not a:
            fails.append("no Default-if-no-reply card on /")
        else:
            if not a.get("first_screen"):
                fails.append(f"the Default-if-no-reply card spans {a.get('top')} to {a.get('bottom')}, not whole on the first screen")
            if not a.get("deadline_bars"):
                fails.append("the Default-if-no-reply card has no 24h deadline bar")
            if not a.get("asks") and a.get("state") == "idle" and not a.get("preview"):
                fails.append("the idle Default-if-no-reply card shows no default preview")
    if route in ("/agents", AGENTS_RUN["key"]):
        ro = r.get("agents_roster")
        if not ro:
            fails.append("no agent roster on /agents")
        else:
            if (ro.get("cards") or 0) < ROSTER_MIN_CARDS:
                fails.append(f"{ro.get('cards')} roster cards, fewer than {ROSTER_MIN_CARDS}")
            for k, what in (("bot_heads", "a bot head"), ("role_pictures", "a role picture"), ("links", "a link to its page")):
                if ro.get(k) != ro.get("cards"):
                    fails.append(f"{ro.get(k)} of {ro.get('cards')} roster cards have {what}")
            if not 0 <= (ro.get("top") if isinstance(ro.get("top"), (int, float)) else -1) < _vh(r["viewport"]):
                fails.append(f"the roster starts at {ro.get('top')}, not on the first screen")
            if not ro.get("cards_on_first_screen"):
                fails.append("no roster card whole on the first screen")
            if ro.get("clipped_labels"):
                fails.append(f"{ro['clipped_labels']} clipped labels on the roster")
    if route in (AGENT_SHEET_RUN["route"], AGENT_SHEET_RUN["key"]):
        st = r.get("agent_sheet")
        if not st:
            fails.append("no I1 stat sheet on /agents/builder")
        else:
            if not st.get("starts_on_first_screen"):
                fails.append(f"the stat sheet starts at {st.get('top')}, not on the first screen")
            for k, what in (("heading", "heading"), ("meaning", "one-line meaning"), ("rules", "rules")):
                if not st.get(k):
                    fails.append(f"the stat sheet has no {what}")
            if st.get("rows") != I1_ROWS or st.get("rows_with_meaning") != I1_ROWS:
                fails.append(f"the stat sheet has {st.get('rows')} rows ({st.get('rows_with_meaning')} with a meaning), not {I1_ROWS}")
            if st.get("squares") != I1_ROWS * 20:
                fails.append(f"the stat sheet draws {st.get('squares')} squares, not {I1_ROWS * 20}")
            if not st.get("rows_filled"):
                fails.append("no stat sheet row is filled")
            if st.get("clipped_labels"):
                fails.append(f"{st['clipped_labels']} clipped labels on the stat sheet")
        if not r.get("agent_sessions"):
            fails.append("no sessions list on /agents/builder")
    return fails


def evaluate_agent_sheet_run(r: dict) -> list[str]:
    """Spec 0071 (XR-T10, XR-HI1, XR-M24, XR-H26): /agents/builder after the recorded run: healthy, UI-LAYOUT, the
    sheet's checks, a row lit by the run's events with the runs row known, the seeded run in the sessions list with its
    status pill, verdict badge and link, and an awake bot head in the fleet."""
    fails = evaluate_route(r) + evaluate_layout(r) + evaluate_spec0071(r)
    st = r.get("agent_sheet") or {}
    if not st.get("lit_rows"):
        fails.append("no stat sheet row lit by the recorded run")
    if not st.get("runs_known"):
        fails.append("the stat sheet's runs row is not known after the recorded run")
    ss = r.get("agent_sessions") or {}
    if not ss.get("has_seed"):
        fails.append("the sessions list does not hold the seeded run")
    if not ss.get("sessions") or ss.get("status_pills") != ss.get("sessions") or ss.get("verdict_badges") != ss.get("sessions") or ss.get("links") != ss.get("sessions"):
        fails.append(f"sessions {ss.get('sessions')}: status pills {ss.get('status_pills')}, verdict badges {ss.get('verdict_badges')}, links {ss.get('links')}")
    fl = r.get("agent_fleet") or {}
    if not fl.get("awake"):
        fails.append("no awake bot head in the fleet after the recorded run")
    if not fl.get("cursor_marks"):
        fails.append("no agent cursor in the fleet")
    if not r.get("agent_turn"):
        fails.append("no turn card after the recorded run")
    return fails


def evaluate_spec0072(r: dict) -> list[str]:
    """Spec 0072: the recorded beats, as counts and flags: /runs' sorter, Sankey, night shift, stamp, tree, escalation bar,
    search fan and trace; /facts' 3D overlays and dock; the Compiled Wiki; the brain's bubbles and orreries."""
    route = r["route"]
    fails: list[str] = []

    def need(ok: bool, what: str) -> None:
        if not ok:
            fails.append(what)

    if route == RUNS_RUN["key"]:
        b = r.get("runs_beats") or {}
        need(b.get("sorter_verdicts", 0) > 0 and b.get("sorter_particles", 0) > 0,
             f"verdict sorter: {b.get('sorter_verdicts')} verdicts, {b.get('sorter_particles')} particles")
        need(b.get("handoffs", 0) > 0 and b.get("sankey_bands", 0) > 0 and b.get("handoff_particles", 0) > 0,
             f"hand-off Sankey: {b.get('handoffs')} hand-offs, {b.get('sankey_bands')} bands, {b.get('handoff_particles')} particles")
        need(b.get("night_filled", 0) > 0 and b.get("threads") == b.get("night_filled"),
             f"night shift: {b.get('night_filled')} filled slots, {b.get('threads')} brief-to-grid threads")
        need(bool(b.get("sprite")) and b.get("sprite_hops", 0) > 0, f"no task pick-up sprite ({b.get('sprite_hops')} hops)")
        need(b.get("sprite_hops", 0) < 2 or bool(b.get("sprite_moved")), "the task pick-up sprite did not hop to another tile")
        need(b.get("stamp") == "VERIFIED" and b.get("stamp_checks", 0) > 0 and b.get("stamp_log", 0) > 0,
             f"stamp {b.get('stamp')}: {b.get('stamp_checks')} checks, {b.get('stamp_log')} log lines")
        need(b.get("tree_branches", 0) > 0, f"terminal agent tree: {b.get('tree_branches')} branches")
        need(bool(b.get("escalation_bar")) and b.get("escalations", 0) > 0, f"escalation bar: {b.get('escalations')} escalations")
        need(b.get("fan_branches", 0) > 0 and bool(b.get("fan_front")), f"search fan: {b.get('fan_branches')} branches, front {b.get('fan_front')}")
        need(b.get("trace_points", 0) > 0, f"entropy trace: {b.get('trace_points')} points")
    if route == FACTS_RUN["key"]:
        x = (r.get("gl_state") or {}).get("xr") or {}
        need(bool(x.get("gloss")) and bool(x.get("lens")), f"3D gloss {x.get('gloss')}, lens streak {x.get('lens')}")
        for k in ("arcs", "tags", "pulses", "orbs", "bubbles", "orreries", "orreries_lit"):
            need(x.get(k, 0) > 0, f"3D stage drew {x.get(k)} {k}")
        need(bool(x.get("cursor")), "no agent cursor on the 3D stage")
        d = r.get("facts_dock_beats") or {}
        need(d.get("waffle_live", 0) > 0, f"dock waffle: {d.get('waffle_live')} squares live")
        need(bool(d.get("proof")), "no proof trail in the dock")
        need(d.get("local_links", 0) > 0 and d.get("local_contra", 0) > 0,
             f"dock local graph: {d.get('local_links')} links, {d.get('local_contra')} contradicted")
        need(d.get("agents_on_graph", 0) > 0, "no agent cursor over the graph")
    if route == WIKI_RUN["key"]:
        w = r.get("wiki") or {}
        need(w.get("tree_nodes", 0) > 1 and w.get("tangle_nodes", 0) > 0, f"tangle → tree: {w.get('tangle_nodes')} tangle nodes, {w.get('tree_nodes')} tree nodes")
        need(w.get("badges", 0) > 0, f"{w.get('badges')} evidence-grade badges")
        need(w.get("touched", 0) > 0 and w.get("open_touched", 0) > 0, f"{w.get('touched')} entities touched, {w.get('open_touched')} touched hubs open")
    if route == BRAIN["key"]:
        bs = (r.get("brain") or {}).get("clusters") or {}
        need(bs.get("bubbles", 0) > 0 and bs.get("orreries", 0) > 0, f"brain: {bs.get('bubbles')} bubbles, {bs.get('orreries')} orreries")
    return fails


def dictionary_expected() -> dict:
    """Spec 0073 (DICT-RECONCILE): the dictionary's own counts (manifest-meta.json): its words, paper terms and cards."""
    m = json.loads(DICT_DATA.read_text(encoding="utf-8"))
    return {"words": m["words"], "pdf_terms": m["pdf_terms"], "total_cards": m["total_cards"]}


def evaluate_spec0073(r: dict, expect: dict | None = None) -> list[str]:
    """Spec 0073, as boxes, counts and flags: / 's six first-screen parts whole on every first screen and Start a run
    going to /runs' start form; /#recorded-run's ask card firing with its real question above its 24h bar; /facts'
    three dock panels and the proof trail's every row whole on the first screen (a phone's stage at most
    PHONE_STAGE_MAX px), with I5's headline and blocks, the trail's legend and the Tangle → tree chip; /harness' hopping
    tag pointing at the node it names; /dictionary's seeded random-sample audit and 1:1 counts (`expect`); /runs'
    night-shift footer after the recorded run."""
    route, viewport = r["route"], r["viewport"]
    vh, phone = _vh(viewport), viewport.startswith("mobile")
    x = r.get("spec0073") or {}
    fails: list[str] = []

    def need(ok: bool, what: str) -> None:
        if not ok:
            fails.append(what)

    if route in ("/", HOME_RUN["key"]):
        h = x.get("home")
        if not h:
            return ["no Command Center hero on /"]
        off = [k for k in HOME_FIRST_SCREEN if not (h.get("first_screen") or {}).get(k)]
        need(not off, f"not whole on the first screen: {', '.join(off)}")
        need(h.get("start_run_href") == "/runs#start", f"Start a run goes to {h.get('start_run_href')}, not /runs#start")
        need(h.get("deadline_bars", 0) > 0, "the ask card has no 24h deadline bar")
        if route == HOME_RUN["key"]:
            need(h.get("ask_state") in ("waiting", "overdue") and h.get("ask_items", 0) > 0,
                 f"the ask card does not fire on the paused ask (state {h.get('ask_state')}, {h.get('ask_items')} asks)")
            need(h.get("questions", 0) == h.get("ask_items", 0) and h.get("questions_known", 0) == h.get("ask_items", 0),
                 f"{h.get('questions_known')} of {h.get('ask_items')} asks draw their question line")
            need(h.get("questions_on_screen", 0) > 0 and bool(h.get("question_above_bar")), "the question line is not above the deadline bar on the first screen")
    if route in ("/facts", FACTS_RUN["key"]):
        d = x.get("dock")
        if not d:
            return fails + ["no facts dock"]
        for k in ("spotlight", "waffle", "proof"):
            need(bool(d.get(k)), f"the dock's {k} is not whole on the first screen")
        need(d.get("proof_rows", 0) == 4 and d.get("proof_rows_on_screen") == d.get("proof_rows"),
             f"{d.get('proof_rows_on_screen')} of {d.get('proof_rows')} proof-trail rows on the first screen, not 4 of 4")
        need(bool(d.get("headline")) and d.get("blocks") == 5, f"the waffle's headline {d.get('headline')} and {d.get('blocks')} number blocks, not 5")
        need(d.get("legend") == 4, f"the proof trail's legend has {d.get('legend')} states, not 4")
        need(bool(d.get("tree")) and d.get("tangle_nodes", 0) > 0 and d.get("tree_nodes", 0) > 1 and d.get("tree_href") == "#wiki",
             f"Tangle → tree chip: {d.get('tangle_nodes')} tangle nodes, {d.get('tree_nodes')} tree nodes, to {d.get('tree_href')}")
        need(bool(d.get("tree_on_screen")), "the Tangle → tree chip is not on the first screen")
        st = d.get("stage") or {}
        need(isinstance(st.get("top"), (int, float)) and 0 <= st["top"] < vh, f"the stage starts at {st.get('top')}, not on the first screen")
        if phone:
            need((st.get("height") or 0) <= PHONE_STAGE_MAX, f"a phone's stage is {st.get('height')}px tall, over {PHONE_STAGE_MAX}")
    if route == "/harness":
        t = x.get("hop_tip")
        if not t:
            fails.append("no hopping tag pointer on /harness")
        else:
            need(bool(t.get("stem")), "the hopping tag has no stem to its node")
            need(bool(t.get("tip_on_named")) and isinstance(t.get("tip_gap"), (int, float)) and t["tip_gap"] <= 0.5,
                 f"the hopping tag's tip is not on the node it names (on it {t.get('tip_on_named')}, {t.get('tip_gap')} from the dot)")
    if route == "/dictionary" and viewport in DICT_AUDIT["viewports"]:
        a = r.get("dictionary_audit")
        if not a:
            fails.append("no dictionary sample audit")
        elif a.get("error"):
            fails.append("dictionary sample audit failed")
        else:
            e = expect or {}
            need(a.get("sampled_cards", 0) >= DICT_AUDIT["cards"] and a.get("categories_sampled") == a.get("sampled_cards"),
                 f"{a.get('sampled_cards')} cards sampled from {a.get('categories_sampled')} categories, not {DICT_AUDIT['cards']} from as many")
            need(a.get("animated_cards") == a.get("sampled_cards"), f"{a.get('animated_cards')} of {a.get('sampled_cards')} sampled cards animate")
            need(a.get("rendered_static_fallback_cards") == 0 and a.get("sampled_static_fallback_cards") == 0,
                 f"static fallbacks: {a.get('rendered_static_fallback_cards')} rendered, {a.get('sampled_static_fallback_cards')} sampled")
            for k in ("rendered_min_card_font_px", "sampled_min_card_font_px"):
                need(isinstance(a.get(k), (int, float)) and a[k] >= DICT_MIN_FONT_PX, f"{k} {a.get(k)} < {DICT_MIN_FONT_PX}")
            need(a.get("rendered_cards_checked", 0) >= a.get("sampled_cards", 0), f"{a.get('rendered_cards_checked')} rendered cards checked")
            if e:
                need(a.get("words_present") == e["words"] and not a.get("words_extra"), f"words {a.get('words_present')} of {e['words']} ({a.get('words_extra')} extra)")
                need(a.get("pdf_terms_present") == e["pdf_terms"], f"paper terms {a.get('pdf_terms_present')} of {e['pdf_terms']}")
                need(a.get("cards_served") == e["total_cards"] == a.get("cards_total"), f"{a.get('cards_served')} cards served of {e['total_cards']}")
    if route == RUNS_RUN["key"]:
        f = x.get("night_foot")
        need(bool(f) and f.get("job", 0) > 0, f"no night-shift footer naming its newest job ({f})")
    return fails


def evaluate_spec0074(r: dict) -> list[str]:
    """Spec 0074, as counts and flags of what is really drawn (read0074): /facts' dock beats on every first screen, a
    phone's included, and its beats under the graph; after the recorded run the live log's lines and a box's terminal
    line; /runs' sorter costs, fork lineage, search route, metrics and stepper and the box's terminal line; the run
    page's box terminal line; the settled night shift's READY footer."""
    route = r["route"]
    x = r.get("spec0074") or {}
    fails: list[str] = []

    def need(ok: bool, what: str) -> None:
        if not ok:
            fails.append(what)

    if route in ("/facts", FACTS_RUN["key"]):
        d = x.get("dock")
        if not d:
            return ["no facts dock"]
        need(bool(d.get("headline")) and not d.get("headline_cut") and bool(d.get("headline_counted")),
             f"I5's headline drawn {d.get('headline')}, cut {d.get('headline_cut')}")
        need(d.get("blocks") == 5 and d.get("blocks_on_screen") == 5 and d.get("blocks_numbers") == 5 and d.get("blocks_cut") == 0,
             f"I5's blocks: {d.get('blocks_on_screen')} of {d.get('blocks')} on the first screen, {d.get('blocks_numbers')} numbers, {d.get('blocks_cut')} labels cut")
        need(d.get("legend") == 4 and d.get("legend_on_screen") == 4 and d.get("legend_counts") == 4,
             f"the trail's legend: {d.get('legend_on_screen')} of {d.get('legend')} states on the first screen, {d.get('legend_counts')} counts")
        if d.get("verdict") == "rejected":
            need(bool(d.get("refused")), "a rejected trail's refusal is not on the first screen")
        elif d.get("verdict") == "unverified":
            need(bool(d.get("unasked")), "an unverified trail's 'returned unasked' is not on the first screen")
        else:
            need(d.get("verdict") == "certified", f"no proof trail verdict ({d.get('verdict')})")
        for k in ("spotlight", "waffle", "proof", "tree"):
            need(bool(d.get(k)), f"the dock's {k} is not drawn on the first screen")
        b = x.get("facts_beats")
        if not b:
            return fails + ["no beats under the graph"]
        need(bool(b.get("wiki")) and bool(b.get("wiki_tag")) and b.get("wiki_sources", 0) > 0 and b.get("wiki_entries", 0) > 0
             and b.get("wiki_tree_nodes", 0) > 1 and b.get("wiki_open") == "#wiki",
             f"Compiled Wiki preview: drawn {b.get('wiki')}, {b.get('wiki_sources')} sources, {b.get('wiki_entries')} entries, {b.get('wiki_tree_nodes')} tree nodes, open_ok {b.get('wiki_open') == '#wiki'}")
        need(bool(b.get("log")) and b.get("roles") == 4, f"live log drawn {b.get('log')} with {b.get('roles')} roles")
        need(bool(b.get("cite")) and b.get("cite_cells", 0) > 0, f"citation matrix drawn {b.get('cite')} with {b.get('cite_cells')} cells")
        need(bool(b.get("ask")) and b.get("ask_href") == "/chat", f"ask your brain drawn {b.get('ask')}, href_ok {b.get('ask_href') == '/chat'}")
        if route == FACTS_RUN["key"]:
            need(b.get("log_lines", 0) > 0 and b.get("roles_lit", 0) > 0, f"live log: {b.get('log_lines')} lines, {b.get('roles_lit')} roles lit")
            need(b.get("log_terminal", 0) > 0, f"live log: {b.get('log_terminal')} box terminal lines")
            need(b.get("wiki_touched", 0) > 0, f"Compiled Wiki preview: {b.get('wiki_touched')} entries touched")
            need(bool(b.get("review")), "the contradictions' REVIEW REQUIRED is not drawn")
    if route == RUNS_RUN["key"]:
        u = x.get("runs") or {}
        need(u.get("cost_bins", 0) > 0 and u.get("cost_labels") == u.get("cost_bins") and bool(u.get("cost_total")),
             f"verdict sorter cost: {u.get('cost_labels')} of {u.get('cost_bins')} filled bins labelled, total drawn {u.get('cost_total')}")
        need(u.get("forks", 0) > 0 and u.get("fork_lines", 0) > 0 and bool(u.get("fork_count")),
             f"fork lineage: {u.get('forks')} forks, {u.get('fork_lines')} lines drawn")
        need(bool(u.get("route_label")) and u.get("metrics") == 6 and u.get("refine") == 4 and u.get("refine_at", -1) >= 0,
             f"search fan: route label {u.get('route_label')}, {u.get('metrics')} metrics, {u.get('refine')} stepper stages at {u.get('refine_at')}")
        need(u.get("box_terminal", 0) > 0 and u.get("box_terminal_lines", 0) > 0, f"agent box: {u.get('box_terminal_lines')} terminal lines drawn")
    if route == RUN_DETAIL_ROUTE:
        u = x.get("runs") or {}
        need(u.get("box_terminal", 0) > 0 and u.get("box_terminal_lines", 0) > 0, f"the run's agent box: {u.get('box_terminal_lines')} terminal lines drawn")
    if route == RUNS_SETTLED["key"]:
        f = x.get("night_foot") or {}
        need(bool(f.get("drawn")) and bool(f.get("ready")) and bool(f.get("ready_drawn")) and f.get("hold") == 0 and f.get("job", 0) > 0,
             f"night shift footer: drawn {f.get('drawn')}, READY {f.get('ready')} (drawn {f.get('ready_drawn')}), {f.get('hold')} on hold, job {f.get('job')}")
    return fails


def evaluate_beats79(r: dict) -> list[str]:
    """Spec 0079 (XR-H02, XR-H12, XR-H47), as counts and flags of what is really drawn (readBeats79): on /facts and
    /facts#recorded-run the dock local graph's dotted ring line and yellow active marker, and the 3D stage's yaw advanced
    by its self-turn (unless motion is reduced); after the recorded run the live log's agent message line."""
    route = r["route"]
    fails: list[str] = []

    def need(ok: bool, what: str) -> None:
        if not ok:
            fails.append(what)

    if route not in ("/facts", FACTS_RUN["key"]):
        return fails
    b = r.get("beats79") or {}
    loc = b.get("local")
    if not loc:
        fails.append("no local graph in the dock")
    else:
        need(bool(loc.get("ring")), "the local graph's dotted ring line is not drawn")
        need(bool(loc.get("active")) and bool(loc.get("active_warn")),
             f"the local graph's yellow active marker: drawn {loc.get('active')}, yellow {loc.get('active_warn')}")
    gl = r.get("gl_state") or {}
    if gl.get("renderer") == "webgl-3d" and not gl.get("reduced"):
        spin = r.get("spin79") or {}
        adv = spin.get("advance")
        need(isinstance(adv, (int, float)) and adv > 0, f"the 3D stage's yaw advanced {adv} in {SPIN_WAIT_MS} ms, not by its self-turn")
    if route == FACTS_RUN["key"]:
        need(b.get("log_messages", 0) > 0, f"live log: {b.get('log_messages')} agent message lines drawn")
    return fails


def evaluate_seeds79(seeds: dict | None) -> list[str]:
    """Spec 0079: the agent message, as a flag."""
    return [] if (seeds or {}).get("message_recorded") else ["no agent message was recorded"]


def evaluate_seeds74(seeds: dict | None) -> list[str]:
    """Spec 0074: the fork, the box's terminal line and the settle phase, as flags."""
    s = seeds or {}
    return [what for key, what in (("fork_recorded", "the seeded run was not forked"),
                                   ("box_terminal_recorded", "no agent box terminal line was recorded"),
                                   ("ask_answered", "the ask was not answered"), ("task_done", "the handed-off task was not moved to done"),
                                   ("runs_settled", "the runs did not all settle")) if not s.get(key)]


def dictionary_reconcile(results: list[dict], expect: dict) -> dict | None:
    """Spec 0073 (DICT-RECONCILE): the reconciliation the backlog item names, from the gate's own audit: words and paper
    terms present against expected, the static fallbacks and smallest card text over every card read, and the sample."""
    a = next((r.get("dictionary_audit") for r in results if r["route"] == "/dictionary" and r.get("dictionary_audit")
              and not r["dictionary_audit"].get("error")), None)
    if not a:
        return None
    page = [r.get("dictionary_cards") or {} for r in results if r["route"] == "/dictionary"]
    fonts = [v for v in [a.get("rendered_min_card_font_px"), a.get("sampled_min_card_font_px")] + [p.get("min_card_font_px") for p in page]
             if isinstance(v, (int, float))]
    return {"words_present": a.get("words_present"), "words_expected": expect["words"], "pdf_terms_present": a.get("pdf_terms_present"),
            "pdf_terms_expected": expect["pdf_terms"], "cards_served": a.get("cards_served"), "cards_expected": expect["total_cards"],
            "static_fallback_cards": (a.get("rendered_static_fallback_cards") or 0) + sum(p.get("static_fallback_cards") or 0 for p in page),
            "min_card_text_px": min(fonts) if fonts else None, "sampled_cards": a.get("sampled_cards"), "animated_cards": a.get("animated_cards"),
            "categories_sampled": a.get("categories_sampled"), "categories_total": a.get("categories_total"),
            "rendered_cards_checked": (a.get("rendered_cards_checked") or 0) + sum(p.get("cards") or 0 for p in page), "seed": DICT_AUDIT["seed"]}


def evaluate_beats_run(r: dict) -> list[str]:
    """Spec 0072: a recorded-run capture: healthy, UI-LAYOUT and its beats."""
    return evaluate_route(r) + evaluate_layout(r) + evaluate_spec0072(r)


def evaluate_seeds(seeds: dict | None) -> list[str]:
    """Spec 0072: the recorded-run phase's seeds, as flags."""
    s = seeds or {}
    fails = []
    if not s.get("research_delivered"):
        fails.append("the research run did not deliver")
    if not s.get("ask_paused"):
        fails.append("the ask run did not pause on its ask")
    if not s.get("handoff_recorded"):
        fails.append("no hand-off was recorded on the task board")
    if not s.get("contradiction_recorded"):
        fails.append("no contradicting pair of runtime facts was asserted")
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


def build_metrics(results: list[dict], db_counts: dict, mode: str = MODE, baseline_sha: str | None = None,
                  run_results: list[dict] | None = None, seed: dict | None = None, notebook: bool = False,
                  seeds: dict | None = None, dict_expect: dict | None = None, seeds74: dict | None = None,
                  seeds79: dict | None = None) -> dict:
    """metrics.json: every route by viewport, /facts' canvas numbers, Wave 1's assertions by viewport, spec 0062's
    layout and page assertions and first-screen change, and spec 0064's brain capture (/facts#brain, among `results`)
    and recorded-run phase (`run_results`, /runs/<id> after `seed`)."""
    routes: dict = {}
    brain = {r["viewport"]: {"pass": not f, "failures": f}
             for r in results if r["route"] == BRAIN["key"] for f in [evaluate_brain(r)]}
    run_detail: dict = {}
    agents_run: dict = {}
    s71: dict = {}
    sheet_run: dict = {}
    s72: dict = {}
    s73: dict = {}
    s74: dict = {}
    expect = dict_expect if dict_expect is not None else dictionary_expected()
    for r in results:
        if r["route"] in ("/", "/facts", "/harness", "/dictionary"):
            f = evaluate_spec0073(r, expect)
            s73.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f, "failures": f}
    for r in run_results or []:
        if r["route"] in (FACTS_RUN["key"], RUNS_RUN["key"]):
            f = evaluate_spec0073(r, expect)
            s73.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f, "failures": f}
    # Spec 0074: the beats as really drawn, on /facts, the recorded run's /facts, /runs and run page, and settled /runs.
    for r in [*results, *(run_results or [])]:
        if r["route"] in ("/facts", FACTS_RUN["key"], RUNS_RUN["key"], RUN_DETAIL_ROUTE, RUNS_SETTLED["key"]):
            f = evaluate_spec0074(r)
            s74.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f, "failures": f}
    # Spec 0079: the local graph's ring and marker, the self-turn and the message line, on /facts and its recorded run.
    s79: dict = {}
    for r in [*results, *(run_results or [])]:
        if r["route"] in ("/facts", FACTS_RUN["key"]):
            f = evaluate_beats79(r)
            s79.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f, "failures": f}
    for r in results:
        if r["route"] == BRAIN["key"]:
            f = evaluate_spec0072(r)
            s72.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f, "failures": f}
    for r in run_results or []:
        if r["route"] in (RUNS_RUN["key"], FACTS_RUN["key"], WIKI_RUN["key"]):
            f = evaluate_beats_run(r)
            s72.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f, "failures": f}
            continue
        if r["route"] == AGENTS_RUN["key"]:
            f = evaluate_agents_run(r)
            agents_run[r["viewport"]] = {"pass": not f, "failures": f}
            f71 = evaluate_spec0071(r)
            s71.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f71, "failures": f71}
            continue
        if r["route"] == AGENT_SHEET_RUN["key"]:
            f = evaluate_agent_sheet_run(r)
            sheet_run[r["viewport"]] = {"pass": not f, "failures": f}
            continue
        if r["route"] == RUNS_SETTLED["key"]:
            # Spec 0074 (XR-H27): /runs once every run settled: healthy and UI-LAYOUT (its footer is spec0074's).
            f = evaluate_route(r) + evaluate_layout(r)
            s74.setdefault(r["route"] + " health", {})[r["viewport"]] = {"pass": not f, "failures": f}
            continue
        if r["route"] == HOME_RUN["key"]:
            # Spec 0073 (XR-T09, XR-HI7): / after the ask run paused: healthy, UI-LAYOUT and the ask card firing.
            f = evaluate_route(r) + evaluate_layout(r) + evaluate_spec0073(r, expect)
            s73.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f, "failures": f}
            continue
        f = evaluate_run_detail(r, seed)
        run_detail.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f, "failures": f}
    run_routes: dict = {}
    for r in run_results or []:
        kept = redact_error_texts(r) if r["route"] in REDACTED_RUN_ROUTES else r
        run_routes.setdefault(r["route"], {})[r["viewport"]] = {k: v for k, v in kept.items() if k not in ("route", "viewport")}
    widths = {v["name"]: v["width"] for v in VIEWPORTS}
    facts, assertions, route_checks, layout, checks, webgl, s66, s70 = {}, {}, {}, {}, {}, {}, {}, {}
    for r in results:
        routes.setdefault(r["route"], {})[r["viewport"]] = {k: v for k, v in r.items() if k not in ("route", "viewport")}
        fails = evaluate_route(r)
        route_checks.setdefault(r["route"], {})[r["viewport"]] = {"pass": not fails, "failures": fails}
        lay = evaluate_layout(r)
        layout.setdefault(r["route"], {})[r["viewport"]] = {"pass": not lay, "failures": lay}
        more = evaluate_spec0062(r)
        checks.setdefault(r["route"], {})[r["viewport"]] = {"pass": not more, "failures": more}
        if r["route"] in ROUTES:
            f66 = evaluate_spec0066(r, notebook)
            s66.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f66, "failures": f66}
            f70 = evaluate_spec0070(r, notebook)
            s70.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f70, "failures": f70}
            if r["route"] in ("/", "/agents", AGENT_SHEET_RUN["route"]):
                f71 = evaluate_spec0071(r)
                s71.setdefault(r["route"], {})[r["viewport"]] = {"pass": not f71, "failures": f71}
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
    ux_checks: dict = {}
    for r in [*results, *(run_results or [])]:
        ux = r.get("ux")
        if isinstance(ux, dict):
            ux_checks.setdefault(r["route"], {})[r["viewport"]] = {
                "pass": bool(ux.get("ok")),
                "failures": list(ux.get("failures") or []),
            }
    ux_pass = all(c["pass"] for by in ux_checks.values() for c in by.values())
    return {"schema": "hub-realdata-metrics/1", "mode": mode, "wave1_thresholds": WAVE1, "db_counts": db_counts,
            "facts": facts, "facts_assertions": assertions, "route_checks": route_checks, "routes": routes,
            "ui_layout": layout, "ui_layout_pass": ui_layout_pass, "ux_checks": ux_checks, "ux_pass": ux_pass,
            "spec0062_checks": checks,
            "spec0062_pass": bool(checks) and all(c["pass"] for by in checks.values() for c in by.values()),
            "spec0063_checks": webgl,
            "spec0063_pass": bool(webgl) and all(c["pass"] for by in webgl.values() for c in by.values()),
            "notebook_connected": notebook, "spec0066_checks": s66,
            "spec0066_pass": bool(s66) and all(c["pass"] for by in s66.values() for c in by.values()),
            "first_screen_delta": first_screen_delta(results, baseline_sha),
            "brain_checks": brain, "brain_pass": bool(brain) and all(c["pass"] for c in brain.values()),
            "run_detail_seed": seed, "run_detail_routes": run_routes, "run_detail_checks": run_detail,
            "run_detail_pass": bool(run_detail) and all(c["pass"] for by in run_detail.values() for c in by.values()),
            "spec0070_checks": s70, "agents_run_checks": agents_run,
            "dictionary_cards": {r["viewport"]: r.get("dictionary_cards") for r in results if r["route"] == "/dictionary"},
            "spec0070_pass": bool(s70) and all(c["pass"] for by in s70.values() for c in by.values())
            and bool(agents_run) and all(c["pass"] for c in agents_run.values()),
            "spec0072_checks": s72, "spec0072_seeds": seeds, "spec0072_seed_failures": evaluate_seeds(seeds),
            "spec0072_pass": all(k in s72 for k in (RUNS_RUN["key"], FACTS_RUN["key"], WIKI_RUN["key"], BRAIN["key"]))
            and all(c["pass"] for by in s72.values() for c in by.values()) and not evaluate_seeds(seeds),
            "spec0073_checks": s73, "dictionary_reconcile": dictionary_reconcile(results, expect),
            "spec0073_pass": all(k in s73 for k in ("/", HOME_RUN["key"], "/facts", FACTS_RUN["key"], "/harness", "/dictionary", RUNS_RUN["key"]))
            and all(c["pass"] for by in s73.values() for c in by.values())
            and any(r["route"] == "/dictionary" and r.get("dictionary_audit") for r in results),
            "spec0074_checks": s74, "spec0074_seeds": seeds74, "spec0074_seed_failures": evaluate_seeds74(seeds74),
            "spec0074_pass": all(k in s74 for k in ("/facts", FACTS_RUN["key"], RUNS_RUN["key"], RUN_DETAIL_ROUTE, RUNS_SETTLED["key"]))
            and all(c["pass"] for by in s74.values() for c in by.values()) and not evaluate_seeds74(seeds74),
            "beats79_checks": s79, "beats79_seeds": seeds79, "beats79_seed_failures": evaluate_seeds79(seeds79),
            "beats79_pass": all(k in s79 for k in ("/facts", FACTS_RUN["key"]))
            and all(c["pass"] for by in s79.values() for c in by.values()) and not evaluate_seeds79(seeds79),
            "spec0071_checks": s71, "agent_sheet_run_checks": sheet_run,
            "spec0071_pass": all(route in s71 for route in ("/", "/agents", AGENT_SHEET_RUN["route"]))
            and all(c["pass"] for by in s71.values() for c in by.values())
            and bool(sheet_run) and all(c["pass"] for c in sheet_run.values())}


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
    s66_fail = {f"{route} {v}": c["failures"] for route, by in metrics["spec0066_checks"].items()
                for v, c in by.items() if not c["pass"]}
    brain_fail = {v: c["failures"] for v, c in metrics["brain_checks"].items() if not c["pass"]}
    run_fail = {f"{route} {v}": c["failures"] for route, by in metrics["run_detail_checks"].items()
                for v, c in by.items() if not c["pass"]}
    s70_fail = {f"{route} {v}": c["failures"] for route, by in metrics["spec0070_checks"].items()
                for v, c in by.items() if not c["pass"]}
    s70_fail.update({f"{AGENTS_RUN['key']} {v}": c["failures"] for v, c in metrics["agents_run_checks"].items() if not c["pass"]})
    s71_fail = {f"{route} {v}": c["failures"] for route, by in metrics["spec0071_checks"].items()
                for v, c in by.items() if not c["pass"]}
    s71_fail.update({f"{AGENT_SHEET_RUN['key']} {v}": c["failures"] for v, c in metrics["agent_sheet_run_checks"].items() if not c["pass"]})
    s72_fail = {f"{route} {v}": c["failures"] for route, by in metrics["spec0072_checks"].items()
                for v, c in by.items() if not c["pass"]}
    if metrics["spec0072_seed_failures"]:
        s72_fail["seeds"] = metrics["spec0072_seed_failures"]
    s73_fail = {f"{route} {v}": c["failures"] for route, by in metrics["spec0073_checks"].items()
                for v, c in by.items() if not c["pass"]}
    s74_fail = {f"{route} {v}": c["failures"] for route, by in metrics["spec0074_checks"].items()
                for v, c in by.items() if not c["pass"]}
    if metrics["spec0074_seed_failures"]:
        s74_fail["seeds"] = metrics["spec0074_seed_failures"]
    b79_fail = {f"{route} {v}": c["failures"] for route, by in metrics["beats79_checks"].items()
                for v, c in by.items() if not c["pass"]}
    if metrics["beats79_seed_failures"]:
        b79_fail["seeds"] = metrics["beats79_seed_failures"]
    ux_fail = {f"{route} {v}": c["failures"] for route, by in (metrics.get("ux_checks") or {}).items()
               for v, c in by.items() if not c["pass"]}
    ux_pass = metrics.get("ux_pass", True)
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
        # Spec 0064: counted before the recorded run is seeded; loop_rows_after_seed is that phase's, for the record.
        "loop_workbench_empty": db_counts.get("loop_rows") == 0,
        "loop_rows_after_seed": db_counts.get("loop_rows_after_seed"),
        "postgres_version": pg_version,
        "routes": list(ROUTES),
        "extra_captures": [BRAIN["key"]] + [p["key"] for p in NOTEBOOK_PAGES.values() if p["key"] in metrics["routes"]]
        + ([AGENTS_RUN["key"]] if metrics["agents_run_checks"] else [])
        + ([AGENT_SHEET_RUN["key"]] if metrics["agent_sheet_run_checks"] else [])
        + [k for k in (RUNS_RUN["key"], FACTS_RUN["key"], WIKI_RUN["key"]) if k in metrics["spec0072_checks"]]
        + ([HOME_RUN["key"]] if HOME_RUN["key"] in metrics["spec0073_checks"] else [])
        + ([RUNS_SETTLED["key"]] if RUNS_SETTLED["key"] in metrics["spec0074_checks"] else []),
        "run_detail_routes": sorted(metrics["run_detail_checks"]),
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
        "assert_spec0066_pass": metrics["spec0066_pass"],
        "spec0066_failures": s66_fail,
        "notebook_connected": metrics["notebook_connected"],
        "assert_brain_pass": metrics["brain_pass"],
        "brain_failures": brain_fail,
        "assert_run_detail_pass": metrics["run_detail_pass"],
        "run_detail_failures": run_fail,
        "assert_spec0070_pass": metrics["spec0070_pass"],
        "spec0070_failures": s70_fail,
        "assert_spec0071_pass": metrics["spec0071_pass"],
        "spec0071_failures": s71_fail,
        # Spec 0072: flags only; no run, node, entity or label.
        "assert_spec0072_pass": metrics["spec0072_pass"],
        "spec0072_failures": s72_fail,
        "spec0072_seeds": {k: v for k, v in (metrics.get("spec0072_seeds") or {}).items() if isinstance(v, bool)},
        # Spec 0073: flags and counts only; the dictionary's reconciliation names no term or category.
        "assert_spec0073_pass": metrics["spec0073_pass"],
        "spec0073_failures": s73_fail,
        "dictionary_reconcile": metrics["dictionary_reconcile"],
        # Spec 0074: flags and counts only; no run, node, entity, agent or line.
        "assert_spec0074_pass": metrics["spec0074_pass"],
        "spec0074_failures": s74_fail,
        "spec0074_seeds": {k: v for k, v in (metrics.get("spec0074_seeds") or {}).items() if isinstance(v, bool)},
        # Spec 0079: flags and counts only; no run, agent or message.
        "assert_beats79_pass": metrics["beats79_pass"],
        "beats79_failures": b79_fail,
        "beats79_seeds": {k: v for k, v in (metrics.get("beats79_seeds") or {}).items() if isinstance(v, bool)},
        # IA v3: visual density gate (UX-01..UX-05).
        "assert_ux_pass": ux_pass,
        "ux_failures": ux_fail,
        # Only a real export whose header the database matches can pass: a fixture self-test never does.
        "gate_pass": (mode == MODE and match and assert_facts and not route_fail and db_counts.get("loop_rows") == 0
                      and metrics["ui_layout_pass"] and ux_pass and metrics["spec0062_pass"] and metrics["spec0063_pass"]
                      and metrics["spec0066_pass"] and metrics["brain_pass"] and metrics["run_detail_pass"]
                      and metrics["spec0070_pass"] and metrics["spec0071_pass"] and metrics["spec0072_pass"]
                      and metrics["spec0074_pass"] and metrics["beats79_pass"] and metrics["spec0073_pass"]),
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


def dsn_server(dsn: str) -> dict:
    """REALDATA_PG_DSN as the superuser's {host, port, user, password}. Its host must be loopback (LOOPBACK_HOSTS): the
    harness creates roles and writes runs and facts, so it never points at a server off this machine."""
    try:
        u = urllib.parse.urlsplit(dsn)
        port = u.port
    except ValueError:
        u, port = None, None
    if u is None or u.scheme not in ("postgres", "postgresql") or not u.username or not u.hostname:
        raise SetupError(f"{DSN_ENV} must be postgresql://user:password@host:port/")
    if u.hostname.lower() not in LOOPBACK_HOSTS:
        raise SetupError(f"{DSN_ENV} must name a loopback host ({', '.join(LOOPBACK_HOSTS)}): the harness writes to it")
    return {"user": urllib.parse.unquote(u.username), "password": urllib.parse.unquote(u.password or ""),
            "host": u.hostname, "port": str(port or 5432)}


@contextlib.contextmanager
def pg_server(locale: str):
    """The superuser's {host, port, user, password}: REALDATA_PG_DSN's server (loopback only), or a throwaway cluster
    on a free loopback port, stopped and removed afterwards."""
    dsn = os.environ.get(DSN_ENV, "").strip()
    if dsn:
        yield dsn_server(dsn)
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
        host = f"[{self.admin['host']}]" if ":" in self.admin["host"] else self.admin["host"]  # an IPv6 literal
        return f"postgresql://{role}@{host}:{self.admin['port']}/{DB_NAME}?sslmode=disable"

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


def http_json(method: str, url: str, token: str, body: dict | None = None) -> tuple[int, dict]:
    """One call to serve's API with the bearer token: (status, JSON body); 0 and {} when nothing answered."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": f"Bearer {token}", **({"Content-Type": "application/json"} if data else {})})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read() or b"{}")
        except ValueError:
            return exc.code, {}
        finally:
            exc.close()
    except (urllib.error.URLError, OSError, ValueError):
        return 0, {}


def seed_run(serve_url: str, token: str, spec: dict = RUN_SEED) -> dict:
    """Spec 0064: RUN_SEED (spec 0072: or another `spec`) started through serve's own POST /runs (its dispatcher, stub
    executors in a dry run) and awaited until it settles (a pause on an ask is settled); what GET /runs/<id> then says.
    Never raises: a refusal is the seed's `error`."""
    status, body = http_json("POST", f"{serve_url}/runs", token, spec)
    seed = {**spec, "started": status == 202, "status": None, "receipt": False, "steps": 0, "events": 0}
    if status != 202:
        return {**seed, "error": f"POST /runs answered {status}: {str(body.get('error', ''))[:200]}"}
    deadline = time.monotonic() + WAIT
    while time.monotonic() < deadline:
        status, body = http_json("GET", f"{serve_url}/runs/{spec['run_id']}", token)
        run = body.get("run") or {}
        if status == 200 and run.get("status") not in (None, *RUN_GOING):
            return {**seed, "status": run.get("status"), "receipt": bool(run.get("receipt_sha256")),
                    "final_node": run.get("final_node"), "steps": len(body.get("steps") or []),
                    "events": len(body.get("events") or [])}
        time.sleep(0.3)
    return {**seed, "status": (body.get("run") or {}).get("status"), "error": f"the run did not settle in {WAIT}s"}


def seed_handoff(serve_url: str, token: str) -> bool:
    """Spec 0072: one hand-off on the task board through serve's own /workbench/tasks: a task made and claimed by
    HANDOFF["from"], then handed to HANDOFF["to"]. True when all three answered as they should."""
    base = f"{serve_url}/workbench/tasks"
    made, _ = http_json("POST", base, token, {"id": HANDOFF["id"], "title": HANDOFF["title"], "actor": HANDOFF["from"]})
    claimed, _ = http_json("POST", f"{base}/{HANDOFF['id']}/claim", token, {"actor": HANDOFF["from"]})
    handed, _ = http_json("POST", f"{base}/{HANDOFF['id']}/handoff", token,
                          {"actor": HANDOFF["from"], "to_agent": HANDOFF["to"], "note": "The recorded gate run is ready for review."})
    return (made, claimed, handed) == (201, 200, 200)


def seed_contradiction(serve_url: str, token: str, db: Database) -> bool:
    """Spec 0072: a real contradicting pair through serve's own POST /workbench/facts, by FACT_ACTOR, on FACT_SUBJECT.
    The ontology takes no dump entity as a subject (their kinds are the notebook's), so FACT_SUBJECT is first tied to the
    dump's busiest entity (the hub of its biggest cluster) by `backup`, whose range takes any value; then, a second later
    so the pair is the newest event, two different `status` values. The hub is picked in the database, never written out."""
    hub = db.run("SELECT e.entity_id FROM public.entities e JOIN public.facts f ON f.object_value = e.entity_id OR "
                 "(f.subject_id = e.entity_id AND EXISTS (SELECT 1 FROM public.entities o WHERE o.entity_id = f.object_value)) "
                 "WHERE f.superseded_at IS NULL GROUP BY e.entity_id ORDER BY count(*) DESC, e.entity_id LIMIT 1")

    def fact(predicate: str, value: str, grade: str, kind: str) -> bool:
        code, _ = http_json("POST", f"{serve_url}/workbench/facts", token, {
            "subject": FACT_SUBJECT, "predicate": predicate, "object": value, "trust_grade": grade, "evidence_kind": kind,
            "evidence_ref": f"realdata-harness:{kind}", "evidence_text": f"The real-data harness's recorded run ({kind}).", "actor": FACT_ACTOR})
        return code == 201

    if not hub or not fact("backup", hub, "sourced", "doc"):
        return False
    time.sleep(1.1)
    return fact("status", "healthy", "measured_live", "probe") and fact("status", "degraded", "sourced", "doc")


def wait_settled(serve_url: str, token: str, run_id: str) -> str | None:
    """Spec 0074: GET /runs/<id> until the run is no longer RUNNING or WAITING_CHILDREN (a pause on an ask is settled);
    its status then, or None when it did not settle in WAIT seconds."""
    deadline = time.monotonic() + WAIT
    while time.monotonic() < deadline:
        status, body = http_json("GET", f"{serve_url}/runs/{run_id}", token)
        st = (body.get("run") or {}).get("status")
        if status == 200 and st not in (None, *RUN_GOING):
            return st
        time.sleep(0.3)
    return None


def seed_fork(serve_url: str, token: str) -> bool:
    """Spec 0074 (XR-H39): FORK_SEED through serve's own POST /runs/<id>/fork (spec 0056): a new run holding the seeded
    run's first settled step, resumed from the next, its fork inputs recorded; True when it was made, started and
    delivered."""
    code, body = http_json("POST", f"{serve_url}/runs/{FORK_SEED['source']}/fork", token, {"step": FORK_SEED["step"], "run_id": FORK_SEED["run_id"]})
    if code not in (200, 201, 202) or body.get("forked_from_run_id") != FORK_SEED["source"]:
        return False
    return wait_settled(serve_url, token, FORK_SEED["run_id"]) == "DELIVERED"


def seed_box(serve_url: str, token: str) -> bool:
    """Spec 0074 (XR-H45, XR-H47): BOX_SEED: a workbench agent made for it (POST /workbench/agents), one dry run of its
    box for the seeded run (POST /workbench/boxes, dry_run: the manifests built, nothing applied) and one note typed into
    its terminal (POST /workbench/boxes/<id>/exec), which loop-engine keeps as a loop.box_events terminal line. True when
    that line was recorded."""
    agent = {k: BOX_SEED[k] for k in ("agent_id", "display_name", "owner", "role")}
    made, _ = http_json("POST", f"{serve_url}/workbench/agents", token, agent)
    if made not in (201, 409):
        return False
    code, body = http_json("POST", f"{serve_url}/workbench/boxes", token, {"agent_id": BOX_SEED["agent_id"], "run_id": BOX_SEED["run_id"], "dry_run": True})
    box_id = ((body.get("box") or {}).get("box_id")) if code == 201 else None
    if not box_id:
        return False
    code, body = http_json("POST", f"{serve_url}/workbench/boxes/{box_id}/exec", token, {"note": BOX_SEED["note"]})
    return code == 200 and any(e.get("kind") == "terminal" for e in body.get("events") or [])


def seed_message(serve_url: str, token: str) -> bool:
    """Spec 0079 (XR-H47): MESSAGE_SEED through serve's own POST /runs/<id>/messages (spec 0057): one typed message from
    the run paused on its ask to the research run, which loop-engine records as an agent_message event on both. True when
    it was recorded (201, or 200 when sent before)."""
    m = MESSAGE_SEED
    code, body = http_json("POST", f"{serve_url}/runs/{m['from']}/messages", token, {
        "to_run_id": m["to"], "payload": {"summary": m["summary"]}, "channel": m["channel"], "message_type": m["message_type"],
        "from_agent": m["from_agent"], "to_agent": m["to_agent"], "key": m["key"]})
    return code in (200, 201) and body.get("to_run_id") == m["to"]


def settle_runs(serve_url: str, token: str) -> dict:
    """Spec 0074 (XR-H27): the settle phase. gate-contradiction's ask answered (POST /runs/<id>/answer) and the run
    resumed (POST /runs/<id>/resume), the handed-off task moved to done (PATCH /workbench/tasks/<id>, by the agent it was
    handed to), then every run awaited until none is going or paused. Flags only."""
    answered, _ = http_json("POST", f"{serve_url}/runs/{ASK_SEED['run_id']}/answer", token, {"answer": ASK_ANSWER})
    resumed, _ = http_json("POST", f"{serve_url}/runs/{ASK_SEED['run_id']}/resume", token, {})
    code, body = http_json("GET", f"{serve_url}/workbench/tasks/{HANDOFF['id']}", token)
    version = (body.get("task") or {}).get("version") if code == 200 else None
    done, _ = http_json("PATCH", f"{serve_url}/workbench/tasks/{HANDOFF['id']}", token,
                        {"expected_version": version, "status": "done", "actor": HANDOFF["to"]}) if version is not None else (0, {})
    ids = [RUN_SEED["run_id"], FORK_SEED["run_id"], RESEARCH_SEED["run_id"], ASK_SEED["run_id"]]
    final = {i: wait_settled(serve_url, token, i) for i in ids}
    return {"ask_answered": answered in (200, 202) and resumed in (200, 202), "task_done": done == 200,
            "runs_settled": all(st in ("DELIVERED", "ABORTED", "FAILED") for st in final.values())}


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


def web_env(*, port: int, oidc_dir: Path, db: Database, serve_url: str, token_file: Path, notebook_dir: str = "") -> dict:
    # Spec 0066: --notebook-dir, a checkout of the notebook the web app reads (read-only) for /notebook's 3D vault graph.
    return {**({"HUB_NOTEBOOK_DIR": notebook_dir} if notebook_dir else {}),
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
    return json.loads(Path(config["results"]).read_text())  # each phase's own file (spec 0064: results-run.json)


# --- the run ---------------------------------------------------------------------------------------------------------


def notebook_pages(root: Path) -> dict:
    """Spec 0068: the address of one real folder and one real note of the notebook at `root`, as the web app serves
    them (/notebook/<path>): the first folder, by name, that holds a Markdown note, and that note. Hidden entries and
    symlinks are skipped (the app refuses them); an empty notebook gives none."""
    from urllib.parse import quote

    root_real = root.resolve()

    def visible(p: Path) -> bool:
        return not any(part.startswith(".") for part in p.relative_to(root).parts)

    def safe_inside(p: Path) -> bool:
        if p.is_symlink():
            return False
        try:
            r = p.resolve(strict=True)
            return r == root_real or root_real in r.parents
        except OSError:
            return False

    def address(p: Path) -> str:
        return "/notebook/" + "/".join(quote(part) for part in p.relative_to(root).parts)

    folders = sorted(d for d in root.iterdir() if not d.is_symlink() and d.is_dir() and visible(d) and safe_inside(d))
    for folder in folders:
        found = []
        for dirpath, dirnames, filenames in os.walk(folder, followlinks=False):
            dp = Path(dirpath)
            dirnames[:] = sorted(
                d for d in dirnames
                if not d.startswith(".") and not (dp / d).is_symlink() and safe_inside(dp / d)
            )
            for fn in sorted(filenames):
                if fn.startswith(".") or not fn.endswith(".md"):
                    continue
                np = dp / fn
                if not np.is_symlink() and np.is_file() and visible(np) and safe_inside(np):
                    found.append(np)
        found.sort(key=lambda n: (len(n.relative_to(folder).parts), str(n)))
        if found:
            return {"folder": address(folder), "note": address(found[0])}
    return {}


def harness(args: argparse.Namespace) -> int:
    facts_sql = Path(args.facts_sql).expanduser().resolve()
    if not facts_sql.is_file():
        raise SetupError("MISSING_SOURCE: --facts-sql names no file")
    out = Path(args.out).expanduser().resolve()
    if out == ROOT or ROOT in out.parents:
        raise SetupError("--out must be outside the repository: screenshots are not committed")
    mode = source_mode(facts_sql, allow_fixture=args.allow_fixture_self_test, run_mode=args.mode)
    baseline, baseline_sha = baseline_run(args.baseline, out)
    notebook_dir = ""
    if args.notebook_dir:
        nb = Path(args.notebook_dir).expanduser().resolve()
        if not nb.is_dir():
            raise SetupError("--notebook-dir names no folder")
        notebook_dir = str(nb)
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
            env = web_env(port=port, oidc_dir=oidc, db=db, serve_url=serve_url, token_file=token_file, notebook_dir=notebook_dir)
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
                driver = {"base_url": base, "cookie": {"name": "hub_session", "value": cookie},
                          "viewports": list(VIEWPORTS), "out_dir": str(out), "playwright_module": args.playwright_module,
                          "chromium": args.chromium, "baseline_dir": str(baseline) if baseline else "",
                          # Spec 0079 (XR-H12): the wait between the driver's two reads of /facts' 3D yaw.
                          "spin_wait_ms": SPIN_WAIT_MS}
                dict_expect = dictionary_expected()
                results = run_driver({**driver, "phase": "empty-workbench", "routes": list(ROUTES), "testids": TESTIDS,
                                      "results": str(work / "results.json"),
                                      # Spec 0073 (DICT-RECONCILE): /dictionary's seeded random-sample audit.
                                      "dictionary_audit": {**DICT_AUDIT, "words_expected": dict_expect["words"]},
                                      "brain": {**BRAIN, "viewports": [v["name"] for v in VIEWPORTS]}}, work)
                # Spec 0068: one real notebook folder and note, under their route keys (their paths are not written).
                pages = notebook_pages(Path(notebook_dir)) if notebook_dir else {}
                if pages:
                    keys = {url: NOTEBOOK_PAGES[kind]["key"] for kind, url in pages.items()}
                    nb_results = run_driver({**driver, "phase": "empty-workbench", "routes": list(pages.values()), "testids": {},
                                             "results": str(work / "results-notebook.json"),
                                             "shot_names": {url: NOTEBOOK_PAGES[kind]["shot"] for kind, url in pages.items()},
                                             "route_keys": keys}, work)
                    results += [redact_error_texts(r, ("h1", "title")) for r in nb_results]
                # The empty workbench's rows, counted before anything is seeded: the gate's 0-row assertion is these.
                after = db.loop_rows()
                # Spec 0064: the recorded-run phase, one real dry run of loop-engine's own, then its page.
                seed = seed_run(serve_url, token)
                log(f"seeded run {seed['run_id']}: {seed['status']}, receipt {seed['receipt']}, {seed['steps']} steps"
                    + (f" ({seed['error']})" if seed.get("error") else ""))
                # Spec 0074 (XR-H39, XR-H45, XR-H47): a fork of that run and its agent box's terminal line (flags only).
                seeds74 = {"fork_recorded": seed_fork(serve_url, token), "box_terminal_recorded": seed_box(serve_url, token)}
                # Spec 0072: a research run, a hand-off, a contradicting pair and a run paused on its ask (flags only). The
                # pair comes first: contradiction-resolve pulls the live contradictions, and with none it delivers at once.
                research = seed_run(serve_url, token, RESEARCH_SEED)
                handoff = seed_handoff(serve_url, token)
                contradiction = seed_contradiction(serve_url, token, db)
                ask = seed_run(serve_url, token, ASK_SEED)
                # Spec 0079 (XR-H47): the paused run sends the research run a message (a flag only).
                seeds79 = {"message_recorded": seed_message(serve_url, token)}
                seeds = {"research_delivered": research.get("status") == "DELIVERED", "ask_paused": ask.get("status") == "PAUSED_ASK",
                         "handoff_recorded": handoff, "contradiction_recorded": contradiction}
                log(f"spec 0072 seeds: {seeds}")
                # Spec 0070 (XR-AGENTS-AT-WORK): and /agents with that run read, under its own route key.
                # Spec 0071 (XR-T10, XR-HI1, XR-M24): and /agents/builder, whose node ran in it, under its own key; the
                # driver gets the seeded run's id only to say whether the sessions list holds it.
                # Spec 0072: and /runs, /facts and /facts#wiki, each under its own route key.
                # Spec 0073 (XR-T09, XR-HI7): and / while gate-contradiction waits on its ask, under its own route key.
                beats = (RUNS_RUN, FACTS_RUN, WIKI_RUN, HOME_RUN)
                run_results = run_driver({**driver, "phase": "recorded-run", "routes": [RUN_DETAIL_ROUTE, AGENTS_RUN["route"], AGENT_SHEET_RUN["route"], *(b["route"] for b in beats)],
                                          "testids": {}, "results": str(work / "results-run.json"), "seed_run_id": RUN_SEED["run_id"],
                                          "shot_names": {RUN_DETAIL_ROUTE: RUN_DETAIL_SHOT, AGENTS_RUN["route"]: AGENTS_RUN["shot"],
                                                         AGENT_SHEET_RUN["route"]: AGENT_SHEET_RUN["shot"], **{b["route"]: b["shot"] for b in beats}},
                                          "route_keys": {AGENTS_RUN["route"]: AGENTS_RUN["key"], AGENT_SHEET_RUN["route"]: AGENT_SHEET_RUN["key"],
                                                         **{b["route"]: b["key"] for b in beats}}}, work)
                # Spec 0074 (XR-H27): the settle phase: the ask answered, the task done, every run settled; /runs again.
                seeds74.update(settle_runs(serve_url, token))
                log(f"spec 0074 seeds: {seeds74}")
                run_results += run_driver({**driver, "phase": "settled", "routes": [RUNS_SETTLED["route"]], "testids": {},
                                           "results": str(work / "results-settled.json"),
                                           "shot_names": {RUNS_SETTLED["route"]: RUNS_SETTLED["shot"]},
                                           "route_keys": {RUNS_SETTLED["route"]: RUNS_SETTLED["key"]}}, work)
        after_seed = db.loop_rows()
    workbench_rows = {t: n for t, n in after.items() if t not in PROJECTION}
    db_counts = {**counts, "loop_rows": sum(workbench_rows.values()), "loop_rows_before_serve": sum(before.values()),
                 "loop_tables": len(after), "loop_ontology_projection_rows": sum(after.get(t, 0) for t in PROJECTION),
                 "loop_nonempty_tables": sorted(t for t, n in workbench_rows.items() if n),
                 "loop_rows_after_seed": sum(n for t, n in after_seed.items() if t not in PROJECTION)}
    metrics = build_metrics(results, db_counts, mode, baseline_sha, run_results=run_results, seed=seed, notebook=bool(notebook_dir), seeds=seeds,
                            dict_expect=dict_expect, seeds74=seeds74, seeds79=seeds79)
    (out / "metrics.json").write_text(json.dumps(metrics, indent=2, sort_keys=True) + "\n")
    shots = [{"file": r[key], "route": r["route"], "viewport": r["viewport"], "capture": cap,
              "phase": r.get("phase", "empty-workbench")}
             for r in results + run_results
             for key, cap in (("screenshot", "first-screen"), ("screenshot_full", "full-page"), ("screenshot_hover", "hover"))
             if r.get(key)]
    manifest = build_manifest(out=out, metrics=metrics, facts_sql=facts_sql, facts_sha256=facts_sha, db_counts=db_counts,
                              header=header, git=git_info(), run_mode=args.mode, pg_version=pg_version, shots=shots,
                              timestamp=datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                              mode=mode, sha256_expected=sha_matched)
    (out / "proof-manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    print(json.dumps({"mode": mode, "assert_facts_pass": manifest["assert_facts_pass"], "assert_routes_pass": manifest["assert_routes_pass"],
                      "ui_layout_pass": manifest["ui_layout_pass"], "assert_spec0062_pass": manifest["assert_spec0062_pass"],
                      "ui_layout_failures": manifest["ui_layout_failures"], "spec0062_failures": manifest["spec0062_failures"],
                      "assert_spec0063_pass": manifest["assert_spec0063_pass"], "spec0063_failures": manifest["spec0063_failures"],
                      "webgl": {route: {v: r.get("gl_state") for r in results for v in [r["viewport"]] if r["route"] == route}
                                for route in WEBGL_ROUTES},
                      "assert_spec0066_pass": manifest["assert_spec0066_pass"], "spec0066_failures": manifest["spec0066_failures"],
                      "notebook_connected": manifest["notebook_connected"],
                      "notebook_gl": {r["viewport"]: r.get("notebook_gl") for r in results if r["route"] == "/notebook"},
                      "first_screen_delta": metrics["first_screen_delta"].get("mean_changed_ratio"),
                      "assert_brain_pass": manifest["assert_brain_pass"], "brain_failures": manifest["brain_failures"],
                      "brain": {r["viewport"]: r.get("brain") for r in results if r["route"] == BRAIN["key"]},
                      "assert_run_detail_pass": manifest["assert_run_detail_pass"],
                      "run_detail_failures": manifest["run_detail_failures"], "run_detail_seed": seed,
                      "assert_spec0070_pass": manifest["assert_spec0070_pass"], "spec0070_failures": manifest["spec0070_failures"],
                      "spec0070": {f"{r['route']} {r['viewport']}": {k: r.get(k) for k in (
                          "work_backlog", "home_backlog", "home_clipped", "sam_why_truncated", "facts_first_screen", "hover_probe",
                          "runs_first_screen", "agents_at_work", "topo_hop", "dictionary_cards") if r.get(k) is not None}
                          for r in results + run_results if r["route"] in ("/", "/work", "/facts", "/runs", "/agents", "/harness", "/dictionary", AGENTS_RUN["key"])},
                      "assert_spec0071_pass": manifest["assert_spec0071_pass"], "spec0071_failures": manifest["spec0071_failures"],
                      "spec0071": {f"{r['route']} {r['viewport']}": {k: r.get(k) for k in (
                          "home_ask", "agents_roster", "agent_sheet", "agent_sessions", "agent_fleet", "agent_turn") if r.get(k) is not None}
                          for r in results + run_results if r["route"] in ("/", "/agents", AGENT_SHEET_RUN["route"], AGENTS_RUN["key"], AGENT_SHEET_RUN["key"])},
                      "run_detail": {r["viewport"]: {"stamps": r.get("stamps"), "org_chart": r.get("org_chart")} for r in run_results if r["route"] == RUN_DETAIL_ROUTE},
                      "assert_spec0072_pass": manifest["assert_spec0072_pass"], "spec0072_failures": manifest["spec0072_failures"],
                      "spec0072_seeds": manifest["spec0072_seeds"],
                      "assert_spec0073_pass": manifest["assert_spec0073_pass"], "spec0073_failures": manifest["spec0073_failures"],
                      "dictionary_reconcile": manifest["dictionary_reconcile"],
                      "assert_spec0074_pass": manifest["assert_spec0074_pass"], "spec0074_failures": manifest["spec0074_failures"],
                      "spec0074_seeds": manifest["spec0074_seeds"],
                      "assert_beats79_pass": manifest["assert_beats79_pass"], "beats79_failures": manifest["beats79_failures"],
                      "beats79_seeds": manifest["beats79_seeds"],
                      "spec0074": {f"{r['route']} {r['viewport']}": r.get("spec0074") for r in results + run_results
                                   if r["route"] in ("/facts", FACTS_RUN["key"], RUNS_RUN["key"], RUN_DETAIL_ROUTE, RUNS_SETTLED["key"])},
                      "spec0073": {f"{r['route']} {r['viewport']}": r.get("spec0073") for r in results + run_results
                                   if r["route"] in ("/", "/facts", "/harness", HOME_RUN["key"], FACTS_RUN["key"], RUNS_RUN["key"])},
                      "spec0072": {f"{r['route']} {r['viewport']}": {k: r.get(k) for k in ("runs_beats", "facts_dock_beats", "wiki") if r.get(k) is not None}
                                   | ({"gl_xr": (r.get("gl_state") or {}).get("xr")} if r["route"] == FACTS_RUN["key"] else {})
                                   | ({"brain_clusters": (r.get("brain") or {}).get("clusters")} if r["route"] == BRAIN["key"] else {})
                                   for r in results + run_results if r["route"] in (RUNS_RUN["key"], FACTS_RUN["key"], WIKI_RUN["key"], BRAIN["key"])},
                      "loop_definition_cards_source": sorted({r.get("loop_definition_cards_source") for r in results if r["route"] == "/runs"} - {None}),
                      "loop_rows_after_seed": db_counts["loop_rows_after_seed"],
                      "assert_ux_pass": manifest["assert_ux_pass"], "ux_failures": manifest["ux_failures"],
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
    p.add_argument("--notebook-dir", default=os.environ.get("REALDATA_NOTEBOOK_DIR", ""),
                   help="a checkout of the notebook for /notebook's 3D graph (read-only; its path is never written out)")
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
