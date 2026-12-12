"""Tests for scripts/realdata_visual_harness.py (spec 0051): its manifest, its sha256 binding, gate mode's refusal of the
current /facts drawing, the session cookie it seals and that none of its files names a home folder.

Run from the repository root: python3 -I -m unittest discover -s scripts -p 'test_realdata*.py'
(or python3 -I scripts/test_realdata_visual_harness.py). Standard library only. These tests start no server: the
harness's proof runs are the real dump's, by hand or in a pull request's notes (docs/runbooks/run-the-real-data-visual-harness.md).
"""
import base64
import hashlib
import hmac
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
_spec = importlib.util.spec_from_file_location("realdata_visual_harness", HERE / "realdata_visual_harness.py")
H = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(H)

FIXTURE = HERE / "fixtures" / "realdata-harness-sample.sql"
HOME_PREFIX = "/" + "Users/"  # built, so this file does not hold the text it looks for
HOME_PREFIXES = (HOME_PREFIX, "/" + "home/")

# The numbers spec 0051's baseline run read from /facts with the real dump (the "stick figures"): 26 entities of kind
# other, 49 value leaves, one edge between two entities and no label at the fitted zoom.
STICK_FIGURES = {"facts_loaded": 50, "drawn_facts": 50, "rendered_entity_nodes": 26, "literal_leaf_nodes": 49, "entity_edges": 1,
                 "entity_kinds": {"other": 26}, "share_kind_other": 1, "visible_labels": 0, "label_overlap_ratio": 0,
                 "zoom": 0.534, "stage_width": 1114, "stage_height": 556, "settled": True}
WAVE1_GOOD = {**STICK_FIGURES, "facts_loaded": 858, "rendered_entity_nodes": 220, "literal_leaf_nodes": 0, "entity_edges": 300,
              "entity_kinds": {"project": 38, "area": 42, "note": 24, "research_batch": 60, "handbook_page": 40, "repository": 16},
              "share_kind_other": 0, "visible_labels": 14, "label_overlap_ratio": 0.0,
              "top_hub_labels": [f"hub {i}" for i in range(12)], "top_hubs_labelled": 12}
HEALTHY = {"signed_in": True, "status": 200, "console_errors": 0, "page_errors": 0, "http_5xx": 0,
           "breadcrumbs": 1, "h1_count": 1, "h1_display": ["flex"], "pin_toggle": True}
ON = {"first_screen": True, "top": 80, "bottom": 300}
# Spec 0062: what each page shows when it passes.
# Spec 0063: the 3D views' state when WebGL drew them.
GL_FACTS = {"renderer": "webgl-3d", "settled": True, "lit_pixel_ratio": 0.09, "nan_positions": 0}
# Spec 0066: the Systems × Agents map, the studio and the notebook's vault in 3D when they pass.
MAP_OK = {"agents": 6, "systems": 8, "edges": 31, "pulse": "quiet"}
GL_NOTEBOOK = {"renderer": "webgl-3d", "ready": True, "settled": True, "nodes": 5400, "edges": 9000, "lit_pixel_ratio": 0.03, "nan_positions": 0}
# Spec 0070: what the first screens and the closed backlog items read when they pass.
HOVER_OK = {"x": 640, "y": 300, "source": "hover", "focused": True, "hovered": True, "spotlight_matches": True, "near": 9}
FACTS_FS_OK = {"stage": {"top": 220, "bottom": 660}, "dock": {"top": 300, "bottom": 900}, "toggle_visible": True, "pills_visible": False}
WORK_OK = {"work_backlog": {"top": 150, "bottom": 1900, "kpis": {"top": 210, "bottom": 300}, "connected": True, "view": "active",
                            "rows": 50, "first_bucket": "open", "rows_on_first_screen": 4},
           "work_deck": {"top": 1950, "bottom": 2000, "compact": True, "events": 0}}
# Spec 0071: / 's ask card, /agents' roster and /agents/builder's I1 sheet, sessions and fleet when they pass.
ASK_OK = {"top": 160, "bottom": 500, "first_screen": True, "starts_on_first_screen": True, "asks": 0, "state": "idle", "preview": True, "deadline_bars": 1}
ROSTER_OK = {"top": 190, "bottom": 900, "cards": 6, "ghosts": 4, "bot_heads": 6, "role_pictures": 6, "chips": 30, "links": 6,
             "cards_on_first_screen": 3, "clipped_labels": 0, "working": 0, "cursor": "parked", "awake_cards": 0, "sessions": 0}
SHEET_OK = {"top": 300, "bottom": 760, "starts_on_first_screen": True, "first_screen": True, "heading": True, "meaning": True, "rules": 3,
            "rows": 6, "rows_with_meaning": 6, "rows_filled": 4, "squares": 120, "squares_on": 40, "lit_rows": 0, "runs_known": False, "clipped_labels": 0}
SESSIONS_IDLE = {"top": 300, "bottom": 400, "sessions": 0, "has_seed": False, "links": 0, "verdict_badges": 0, "status_pills": 0, "idle": True}
FLEET_IDLE = {"cards": 2, "bot_heads": 2, "awake": 0, "cursor": "parked", "cursor_marks": 1}
# Spec 0073: / 's first screen (idle and with the paused ask), /facts' dock, /harness' hop pointer, /dictionary's sample
# audit and /runs' night-shift footer when they pass.
HOME_X_OK = {"first_screen": {k: True for k in H.HOME_FIRST_SCREEN}, "start_run_href": "/runs#start", "ask_items": 0, "questions": 0,
             "questions_known": 0, "questions_on_screen": 0, "question_above_bar": True, "deadline_bars": 1, "ask_state": "idle"}
HOME_RUN_X_OK = {**HOME_X_OK, "ask_items": 1, "questions": 1, "questions_known": 1, "questions_on_screen": 1, "ask_state": "waiting"}
DOCK_X_OK = {"stage": {"top": 300, "bottom": 520, "height": 220}, "spotlight": True, "waffle": True, "proof": True, "proof_rows": 4,
             "proof_rows_on_screen": 4, "proof_box": {"top": 600, "bottom": 760, "height": 160}, "headline": True, "blocks": 5, "tree": True,
             "tree_on_screen": True, "tree_nodes": 21, "tangle_nodes": 40, "tree_href": "#wiki", "legend": 4}
HOP_X_OK = {"tip_on_named": True, "tip_gap": 0, "stem": True}
DICT_AUDIT_OK = {"seed_used": True, "words_present": 1453, "words_extra": 0, "pdf_terms_present": 996, "cards_served": 2449, "cards_total": 2449,
                 "categories_total": 151, "categories_sampled": 32, "pages_visited": 32, "rendered_cards_checked": 520, "rendered_min_card_font_px": 11.5,
                 "rendered_static_fallback_cards": 0, "sampled_cards": 32, "animated_cards": 32, "sampled_static_fallback_cards": 0,
                 "sampled_min_card_font_px": 11.5, "page_size": 24}
# Spec 0074: what /facts' dock and its beats under the graph really draw, /runs' beats after the recorded run, the run
# page's box terminal line and settled /runs' READY footer, when they pass, and the phase's seeds.
DOCK74_OK = {"headline": True, "headline_cut": False, "headline_counted": True, "blocks": 5, "blocks_on_screen": 5, "blocks_cut": 0, "blocks_numbers": 5,
             "legend": 4, "legend_on_screen": 4, "legend_counts": 4, "verdict": "unverified", "refused": False, "unasked": True,
             "spotlight": True, "waffle": True, "proof": True, "tree": True}
FB74_OK = {"wiki": True, "wiki_tag": True, "wiki_sources": 224, "wiki_entries": 224, "wiki_tree_nodes": 21, "wiki_touched": 0, "wiki_open": "#wiki",
           "log": True, "log_lines": 0, "log_terminal": 0, "roles": 4, "roles_lit": 0, "cite": True, "cite_cells": 12, "ask": True, "ask_href": "/chat", "review": False}
FB74_RUN_OK = {**FB74_OK, "wiki_touched": 2, "log_lines": 6, "log_terminal": 1, "roles_lit": 2, "review": True}
RUNS74_OK = {"cost_bins": 2, "cost_priced": 0, "cost_labels": 2, "cost_total": True, "forks": 1, "fork_lines": 1, "fork_count": True,
             "route_label": True, "metrics": 6, "refine": 4, "refine_at": 3, "box_terminal": 1, "box_terminal_lines": 1}
SETTLED74_OK = {"night_foot": {"drawn": True, "ready": True, "ready_drawn": True, "job": 5, "hold": 0}}
SEEDS74_OK = {"fork_recorded": True, "box_terminal_recorded": True, "ask_answered": True, "task_done": True, "runs_settled": True}
# Spec 0079: /facts' dock local graph's ring and marker, the self-turn and (after the recorded run) the message line, when
# they pass, and the message seed.
B79_OK = {"local": {"ring": True, "active": True, "active_warn": True}, "log_messages": 0}
B79_RUN_OK = {**B79_OK, "log_messages": 1}
SPIN79_OK = {"reduced": False, "advance": 0.072}
SEEDS79_OK = {"message_recorded": True}
PAGE_OK = {
    "/facts": {"testids_first_screen": {"facts-activity-chip": ON}, "renderers": ["webgl-3d"], "gl_state": {**GL_FACTS, "drift": 2.4},
               "facts_first_screen": FACTS_FS_OK, "hover_probe": HOVER_OK, "spec0073": {"dock": DOCK_X_OK},
               "spec0074": {"dock": DOCK74_OK, "facts_beats": FB74_OK}, "beats79": B79_OK, "spin79": SPIN79_OK},
    "/": {"testids_first_screen": {i: ON for i in ("home-systems-map", "home-night-shift", "home-milestones",
                                                         "home-default-if-no-reply", "home-changed-overnight", "home-hero", "home-start-run")},
          "renderers": ["svg"], "systems_map": MAP_OK, "home_backlog": {"top": 700, "connected": True, "total": 268, "done": 120},
          "home_clipped": {"overnight": 0, "milestones": 0}, "sam_why_truncated": False, "home_ask": ASK_OK, "spec0073": {"home": HOME_X_OK}},
    "/work": WORK_OK,
    "/harness": {"topo_hop": {"hop": "agent:builder", "side": "above", "overlaps": 0, "labels": 30}, "spec0073": {"hop_tip": HOP_X_OK},
                 "testids_first_screen": {"harness-control-plane": {**ON, "first_screen": False, "bottom": 1400}}},
    "/dictionary": {"dictionary_cards": {"cards": 120, "min_card_font_px": 11.5, "static_fallback_cards": 0}, "dictionary_audit": DICT_AUDIT_OK},
    "/agents": {"agents_at_work": {"working": 0, "lanes": 0, "walking": 0, "bots": 6, "standing_by_dupes": 0}, "agents_roster": ROSTER_OK},
    "/agents/builder": {"agent_sheet": SHEET_OK, "agent_sessions": SESSIONS_IDLE, "agent_fleet": FLEET_IDLE, "agent_turn": False},
    "/studio": {"testids_first_screen": {"studio-palette": ON, "studio-grid": ON}, "studio": {"cards": 11, "preset": "command-overview"}},
    "/notebook": {"testids_first_screen": {"notebook-graph": ON}, "notebook_graph": {"state": "empty", "nodes": 0, "edges": 0}},
    "/runs": {"loop_definition_cards": 19, "runs_first_screen": {"deck": {"top": 160, "bottom": 640}, "idle": True, "sorter": {"top": 220, "bottom": 500}}},
    "/connect/systems": {"egress_badges": [{"status": "unreachable_from_c1", "kind": "obsidian"},
                                           {"status": "unreachable_from_c1", "kind": "proxmox"},
                                           {"status": "needs_egress_switch", "kind": "paperclip"}]},
}
COUNTS = {"entities": 2, "evidence": 1, "facts": 3, "entity_to_entity_edges": 1, "active_facts": 3, "loop_rows": 0}
# Spec 0064: the /facts#brain capture and the recorded run's page when they pass.
BRAIN_OK = {"graph_mode": "brain", "brain_pressed": True, "hologram": True, "stage_renderer": "canvas-2d", "lit_pixel_ratio": 0.04,
            "clusters": {"bubbles": 12, "orreries": 12, "orreries_lit": 0}}
SEED_OK = {**H.RUN_SEED, "started": True, "status": "DELIVERED", "receipt": True, "steps": 6, "events": 12}
RUN_PAGE_OK = {"stamps": ["VERIFIED"], "org_chart": {"nodes": 1, "edges": 0, "drawn_nodes": 1},
               "spec0074": {"runs": {**{k: 0 for k in RUNS74_OK}, "box_terminal": 1, "box_terminal_lines": 1}}}


def results(graph: dict | None, **route) -> list[dict]:
    out = []
    for v in H.VIEWPORTS:
        for r in H.ROUTES:
            name = f"{v['name']}{'-home' if r == '/' else r.replace('/', '-')}.png"
            row = {**HEALTHY, **PAGE_OK.get(r, {}), "route": r, "viewport": v["name"], "screenshot": name,
                   "screenshot_full": name.replace(".png", "-full.png")}
            if r == "/facts":
                row["graph"] = graph
            out.append({**row, **route})
        name = f"{v['name']}-{H.BRAIN['shot']}.png"
        out.append({**HEALTHY, "route": H.BRAIN["key"], "viewport": v["name"], "renderers": ["canvas-2d"],
                    "brain": BRAIN_OK, "screenshot": name, "screenshot_full": name.replace(".png", "-full.png")})
    return out


AGENTS_RUN_OK = {"agents_at_work": {"working": 1, "lanes": 1, "walking": 1, "bots": 6, "standing_by_dupes": 0},
                 "agents_roster": {**ROSTER_OK, "working": 2, "cursor": "landed", "awake_cards": 2, "sessions": 2}}
SHEET_RUN_OK = {"agent_sheet": {**SHEET_OK, "lit_rows": 2, "runs_known": True},
                "agent_sessions": {"top": 300, "bottom": 420, "sessions": 1, "has_seed": True, "links": 1, "verdict_badges": 1, "status_pills": 1, "idle": False},
                "agent_fleet": {**FLEET_IDLE, "awake": 2, "cursor": "landed"}, "agent_turn": True}


# Spec 0072: /runs, /facts and /facts#wiki after the recorded run when they pass, and the seeds' flags.
RUNS_BEATS_OK = {"sorter_verdicts": 18, "sorter_particles": 9, "handoffs": 1, "sankey_bands": 1, "handoff_particles": 1, "night_filled": 4, "threads": 4,
                 "sprite": True, "sprite_hops": 4, "sprite_tile": 0, "sprite_moved": True, "stamp": "VERIFIED", "stamp_checks": 5, "stamp_log": 9, "stamp_advisor": 4,
                 "tree_branches": 4, "escalation_bar": True, "escalations": 1, "fan_branches": 1, "fan_route": 2, "fan_front": True, "trace_points": 17}
GL_XR_OK = {"gloss": True, "lens": True, "tags": 6, "pulses": 1, "arcs": 1, "orbs": 2, "bubbles": 12, "orreries": 12, "orreries_lit": 2, "cursor": True}
DOCK_BEATS_OK = {"waffle_live": 3, "proof": True, "proof_verdict": "rejected", "local_links": 8, "local_lit": 8, "local_contra": 1, "agents_on_graph": 2, "dock_events": 12}
WIKI_OK = {"entities": 224, "hubs": 30, "tangle_nodes": 40, "tangle_links": 25, "tree_nodes": 21, "tree_touched": 2, "badges": 861, "cells": 861,
           "touched": 2, "open_touched": 2, "contradicted": 1}
BEATS_OK = {H.RUNS_RUN["key"]: {"runs_beats": RUNS_BEATS_OK, "spec0073": {"night_foot": {"job": 4, "hold": 1, "ready": False}},
                                 "spec0074": {"runs": RUNS74_OK, "night_foot": {"drawn": True, "ready": False, "ready_drawn": False, "job": 4, "hold": 1}}},
            H.FACTS_RUN["key"]: {"gl_state": {**GL_FACTS, "xr": GL_XR_OK}, "facts_dock_beats": DOCK_BEATS_OK, "spec0073": {"dock": DOCK_X_OK},
                                 "spec0074": {"dock": {**DOCK74_OK, "verdict": "rejected", "refused": True, "unasked": False}, "facts_beats": FB74_RUN_OK},
                                 "beats79": B79_RUN_OK, "spin79": SPIN79_OK},
            # Spec 0074 (XR-H27): /runs once every run settled.
            H.RUNS_SETTLED["key"]: {"loop_definition_cards": 19, "spec0074": SETTLED74_OK},
            H.WIKI_RUN["key"]: {"wiki": WIKI_OK},
            # Spec 0073 (XR-T09, XR-HI7): / while the ask run waits on its ask.
            H.HOME_RUN["key"]: {"home_ask": {**ASK_OK, "asks": 1, "state": "waiting", "preview": False}, "spec0073": {"home": HOME_RUN_X_OK}}}
SEEDS_OK = {"research_delivered": True, "ask_paused": True, "handoff_recorded": True, "contradiction_recorded": True}


def run_results(agents: dict | None = None, sheet: dict | None = None, beats: dict | None = None, **fields) -> list[dict]:
    """Spec 0064: the recorded-run phase's rows, /runs/<id> in every viewport (with `fields` changed); spec 0070: and
    /agents under its route key (with `agents` changed); spec 0071: and /agents/builder under its key (`sheet`); spec
    0072: and /runs, /facts and /facts#wiki under theirs (`beats`, by route key)."""
    return [{**HEALTHY, **RUN_PAGE_OK, "route": H.RUN_DETAIL_ROUTE, "viewport": v["name"], "phase": "recorded-run",
             "screenshot": f"{v['name']}-{H.RUN_DETAIL_SHOT}.png", "screenshot_full": f"{v['name']}-{H.RUN_DETAIL_SHOT}-full.png",
             **fields} for v in H.VIEWPORTS] + [
            {**HEALTHY, **AGENTS_RUN_OK, "route": H.AGENTS_RUN["key"], "viewport": v["name"], "phase": "recorded-run",
             "screenshot": f"{v['name']}-{H.AGENTS_RUN['shot']}.png", "screenshot_full": f"{v['name']}-{H.AGENTS_RUN['shot']}-full.png",
             **(agents or {})} for v in H.VIEWPORTS] + [
            {**HEALTHY, **SHEET_RUN_OK, "route": H.AGENT_SHEET_RUN["key"], "viewport": v["name"], "phase": "recorded-run",
             "screenshot": f"{v['name']}-{H.AGENT_SHEET_RUN['shot']}.png", "screenshot_full": f"{v['name']}-{H.AGENT_SHEET_RUN['shot']}-full.png",
             **(sheet or {})} for v in H.VIEWPORTS] + [
            {**HEALTHY, **BEATS_OK[b["key"]], "route": b["key"], "viewport": v["name"], "phase": "recorded-run",
             "screenshot": f"{v['name']}-{b['shot']}.png", "screenshot_full": f"{v['name']}-{b['shot']}-full.png",
             **((beats or {}).get(b["key"]) or {})} for b in (H.RUNS_RUN, H.FACTS_RUN, H.WIKI_RUN, H.HOME_RUN, H.RUNS_SETTLED) for v in H.VIEWPORTS]


def run_manifest(graph: dict | None, run_mode: str, res: list[dict] | None = None, run_res: list[dict] | None = None,
                 seed: dict | None = SEED_OK, counts: dict | None = None, notebook: bool = False, seeds: dict | None = SEEDS_OK,
                 seeds74: dict | None = SEEDS74_OK, seeds79: dict | None = SEEDS79_OK, **route):
    """A manifest from made-up results, with real PNG files on disk so their sha256 is read back."""
    tmp = tempfile.TemporaryDirectory()
    out = Path(tmp.name)
    res = res if res is not None else results(graph, **route)
    run_res = run_res if run_res is not None else run_results()
    counts = counts or COUNTS
    shots = []
    for r in res + run_res:
        for key in ("screenshot", "screenshot_full"):
            (out / r[key]).write_bytes(f"png {r[key]}".encode())
            shots.append({"file": r[key], "route": r["route"], "viewport": r["viewport"]})
    metrics = H.build_metrics(res, counts, run_results=run_res, seed=seed, notebook=notebook, seeds=seeds, seeds74=seeds74, seeds79=seeds79)
    (out / "metrics.json").write_text(json.dumps(metrics))
    manifest = H.build_manifest(out=out, metrics=metrics, facts_sql=FIXTURE, facts_sha256=H.sha256_file(FIXTURE),
                                db_counts=counts, header=H.header_counts(FIXTURE.read_text()), git={"sha": "abc", "dirty": False},
                                run_mode=run_mode, pg_version="16.16", shots=shots, timestamp="2026-12-06T00:00:00Z")
    return tmp, out, metrics, manifest


class Manifest(unittest.TestCase):
    def test_binds_the_dump_and_every_png_by_sha256(self):
        tmp, out, _, m = run_manifest(STICK_FIGURES, "baseline")
        with tmp:
            self.assertEqual(m["facts_sql_sha256"], hashlib.sha256(FIXTURE.read_bytes()).hexdigest())
            # Spec 0064: and the brain capture and the recorded run's page, in every viewport; spec 0070: and /agents
            # after the recorded run; spec 0071: and /agents/builder after it; spec 0072: and /runs, /facts and /facts#wiki.
            self.assertEqual(len(m["screenshots"]), 2 * (len(H.ROUTES) + 9) * len(H.VIEWPORTS))  # spec 0073: and /#recorded-run; spec 0074: /runs#settled
            for s in m["screenshots"]:
                self.assertEqual(s["sha256"], hashlib.sha256((out / s["file"]).read_bytes()).hexdigest())
            self.assertEqual(m["metrics_sha256"], hashlib.sha256((out / "metrics.json").read_bytes()).hexdigest())

    def test_records_counts_mode_viewports_and_the_header_check(self):
        tmp, _, _, m = run_manifest(STICK_FIGURES, "baseline")
        with tmp:
            self.assertEqual(m["mode"], "realdata-empty-workbench")
            self.assertEqual(m["facts_sql_header_counts"], {"entities": 2, "evidence": 1, "facts": 3})
            self.assertTrue(m["counts_match_header"])
            self.assertTrue(m["loop_workbench_empty"])
            self.assertEqual(m["db_counts"]["loop_rows"], 0)
            self.assertEqual([(v["width"], v["height"], v["color_scheme"]) for v in m["viewports"]],
                             [(1440, 900, "dark"), (1440, 900, "light"), (390, 844, "dark")])
            for key in ("git_sha", "timestamp_utc", "postgres_version", "facts_sql_name"):
                self.assertTrue(m[key])

    def test_names_no_path_outside_its_folder(self):
        tmp, _, _, m = run_manifest(STICK_FIGURES, "baseline")
        with tmp:
            text = json.dumps(m)
            self.assertNotIn(HOME_PREFIX, text)
            self.assertNotIn(tmp.name, text)
            self.assertEqual(m["facts_sql_name"], FIXTURE.name)
            self.assertTrue(all("/" not in s["file"] for s in m["screenshots"]))


def changed(base: dict, route: str, viewport: str | None, **fields) -> list[dict]:
    """The passing results with one route's fields changed (in one viewport, or all)."""
    return [{**r, **fields} if r["route"] == route and viewport in (None, r["viewport"]) else r for r in results(base)]


class Spec0070(unittest.TestCase):
    def check(self, route: str, viewport: str = "desktop-dark", notebook: bool = False, **fields) -> list[str]:
        return H.evaluate_spec0070({**HEALTHY, **PAGE_OK.get(route, {}), "route": route, "viewport": viewport, **fields}, notebook)

    def test_a_passing_run_records_spec0070_and_gates_on_it(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(metrics["spec0070_pass"] and m["assert_spec0070_pass"] and m["gate_pass"], m["spec0070_failures"])
            self.assertEqual(set(metrics["agents_run_checks"]), {v["name"] for v in H.VIEWPORTS})
            self.assertEqual(metrics["dictionary_cards"]["desktop-dark"]["min_card_font_px"], 11.5)

    def test_every_page_passes_with_its_good_numbers(self):
        for route in ("/", "/work", "/facts", "/runs", "/agents", "/harness", "/dictionary"):
            for v in H.VIEWPORTS:
                if route == "/facts" and v["mobile"]:
                    continue
                self.assertEqual(self.check(route, v["name"], notebook=True), [], f"{route} {v['name']}")

    def test_work_needs_the_backlog_on_the_first_screen_on_its_active_view(self):
        bad = {"top": 1700, "kpis": {"bottom": 1800}, "connected": True, "view": "all", "rows": 50, "first_bucket": "done", "rows_on_first_screen": 0}
        f = self.check("/work", work_backlog=bad)
        self.assertEqual(len(f), 5, f)
        self.assertIn("no Program Backlog panel on /work", self.check("/work", work_backlog=None))
        self.assertIn("the Program Backlog is not connected though a notebook is",
                      self.check("/work", notebook=True, work_backlog={"top": 100, "connected": False}))
        self.assertEqual(self.check("/work", work_backlog={"top": 100, "connected": False}), [])
        self.assertIn("the idle live coordination is not one row", self.check("/work", work_deck={"events": 0, "compact": False}))

    def test_home_needs_its_backlog_card_and_no_clipped_or_cut_text(self):
        self.assertIn("no Program Backlog card on /", self.check("/", home_backlog=None))
        self.assertIn("2 clipped items in the milestones card", self.check("/", "mobile-dark", home_clipped={"overnight": 0, "milestones": 2}))
        self.assertIn("the Systems × Agents line is cut", self.check("/", sam_why_truncated=True))

    def test_facts_needs_its_stage_and_dock_and_a_hover_that_spotlights(self):
        phone = self.check("/facts", "mobile-dark", facts_first_screen={**FACTS_FS_OK, "dock": {"top": 800}, "pills_visible": True})
        self.assertEqual(len(phone), 2, phone)
        self.assertEqual(self.check("/facts", "mobile-dark", hover_probe=None), [])  # a phone is not hovered
        self.assertIn("no neighbour-hover probe (the stage gave no probe hub)", self.check("/facts", hover_probe=None))
        self.assertTrue(any(x.startswith("hovering the probe hub") for x in self.check("/facts", hover_probe={**HOVER_OK, "source": "hub"})))
        self.assertIn("the hovered node's spotlight lists no neighbour", self.check("/facts", hover_probe={**HOVER_OK, "near": 0}))
        self.assertTrue(any(x.startswith("hovering the probe hub") for x in self.check("/facts", hover_probe={**HOVER_OK, "spotlight_matches": False})))
        self.assertTrue(any(x.startswith("hovering the probe hub") for x in self.check("/facts", hover_probe={**HOVER_OK, "hovered": False})))
        self.assertIn("the 3D nodes do not drift", self.check("/facts", gl_state={**GL_FACTS, "drift": 0}))

    def test_runs_harness_dictionary_and_agents(self):
        self.assertIn("the idle runs deck ends at 1300, below the first screen",
                      self.check("/runs", runs_first_screen={"deck": {"bottom": 1300}, "idle": True, "sorter": {"top": 1}}))
        self.assertEqual(self.check("/runs", "mobile-dark", runs_first_screen={"deck": {"bottom": 1300}, "idle": True, "sorter": {"top": 1}}), [])
        self.assertEqual(self.check("/harness", topo_hop={"hop": "agent:researcher", "overlaps": 1}), ["the hopping tag on agent:researcher covers 1 labels"])
        self.assertIn("min_card_font_px 9 < 11", self.check("/dictionary", dictionary_cards={"cards": 3, "min_card_font_px": 9, "static_fallback_cards": 0}))
        self.assertIn("1 cards fell back to a static picture", self.check("/dictionary", dictionary_cards={"cards": 3, "min_card_font_px": 12, "static_fallback_cards": 1}))
        self.assertIn("2 scenes say standing by twice", self.check("/agents", agents_at_work={"standing_by_dupes": 2}))

    def test_the_recorded_run_needs_a_working_agent_and_a_walking_bot(self):
        for agents, want in (({"agents_at_work": {"working": 0, "walking": 1}}, "data-working 0"),
                             ({"agents_at_work": {"working": 1, "walking": 0}}, "no walking bot"),
                             ({"agents_at_work": None}, "no Agents at work strip")):
            tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", run_res=run_results(agents=agents))
            with tmp:
                self.assertFalse(m["assert_spec0070_pass"] or m["gate_pass"])
                self.assertTrue(any(x.startswith(want) for f in metrics["agents_run_checks"].values() for x in f["failures"]), want)


class Spec0071(unittest.TestCase):
    """Spec 0071: / 's ask card on every first screen, /agents' roster of ghost-node cards with no clipped label, and
    /agents/builder's I1 stat sheet, sessions list and fleet, lit and filled by the recorded run."""
    def check(self, route: str, viewport: str = "desktop-dark", **fields) -> list[str]:
        return H.evaluate_spec0071({**HEALTHY, **PAGE_OK.get(route, {}), "route": route, "viewport": viewport, **fields})

    def test_a_passing_run_records_spec0071_and_gates_on_it(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(metrics["spec0071_pass"] and m["assert_spec0071_pass"] and m["gate_pass"], m["spec0071_failures"])
            self.assertEqual(set(metrics["spec0071_checks"]), {"/", "/agents", "/agents/builder", H.AGENTS_RUN["key"]})
            self.assertEqual(set(metrics["agent_sheet_run_checks"]), {v["name"] for v in H.VIEWPORTS})
            self.assertIn("/agents/builder#recorded-run", m["extra_captures"])
            self.assertIn("desktop-dark-agents-builder-recorded-run.png", {s["file"] for s in m["screenshots"]})

    def test_every_page_passes_in_every_viewport(self):
        for route in ("/", "/agents", "/agents/builder"):
            for v in H.VIEWPORTS:
                self.assertEqual(self.check(route, v["name"]), [], f"{route} {v['name']}")

    def test_home_needs_the_whole_ask_card_on_every_first_screen(self):
        for v in H.VIEWPORTS:
            f = self.check("/", v["name"], home_ask={**ASK_OK, "top": 700, "bottom": 1100, "first_screen": False})
            self.assertTrue(any(x.startswith("the Default-if-no-reply card spans 700 to 1100") for x in f), (v["name"], f))
        self.assertIn("no Default-if-no-reply card on /", self.check("/", home_ask=None))
        self.assertIn("the Default-if-no-reply card has no 24h deadline bar", self.check("/", home_ask={**ASK_OK, "deadline_bars": 0}))
        self.assertIn("the idle Default-if-no-reply card shows no default preview", self.check("/", home_ask={**ASK_OK, "preview": False}))
        self.assertEqual(self.check("/", home_ask={**ASK_OK, "asks": 1, "state": "waiting", "preview": False}), [])

    def test_agents_needs_the_roster_first_with_no_clipped_label(self):
        self.assertIn("no agent roster on /agents", self.check("/agents", agents_roster=None))
        self.assertIn("3 clipped labels on the roster", self.check("/agents", "mobile-dark", agents_roster={**ROSTER_OK, "clipped_labels": 3}))
        self.assertIn("1 roster cards, fewer than 2", self.check("/agents", agents_roster={**ROSTER_OK, "cards": 1, "bot_heads": 1, "role_pictures": 1, "links": 1}))
        self.assertIn("5 of 6 roster cards have a bot head", self.check("/agents", agents_roster={**ROSTER_OK, "bot_heads": 5}))
        self.assertIn("the roster starts at 1200, not on the first screen", self.check("/agents", agents_roster={**ROSTER_OK, "top": 1200}))
        self.assertIn("no roster card whole on the first screen", self.check("/agents", agents_roster={**ROSTER_OK, "cards_on_first_screen": 0}))

    def test_the_agent_sheet_needs_i1s_parts(self):
        f = self.check("/agents/builder", agent_sheet={**SHEET_OK, "heading": False, "meaning": False, "rules": 0})
        self.assertEqual(len(f), 3, f)
        self.assertIn("the stat sheet has 5 rows (5 with a meaning), not 6", self.check("/agents/builder", agent_sheet={**SHEET_OK, "rows": 5, "rows_with_meaning": 5}))
        self.assertIn("the stat sheet draws 100 squares, not 120", self.check("/agents/builder", agent_sheet={**SHEET_OK, "squares": 100}))
        self.assertIn("no stat sheet row is filled", self.check("/agents/builder", agent_sheet={**SHEET_OK, "rows_filled": 0}))
        self.assertIn("the stat sheet starts at 1000, not on the first screen", self.check("/agents/builder", "mobile-dark", agent_sheet={**SHEET_OK, "top": 1000, "starts_on_first_screen": False}))
        self.assertIn("no sessions list on /agents/builder", self.check("/agents/builder", agent_sessions=None))

    def test_the_recorded_run_lights_the_sheet_and_lists_the_seeded_run(self):
        for sheet, want in (({"agent_sheet": {**SHEET_OK, "lit_rows": 0, "runs_known": True}}, "no stat sheet row lit"),
                            ({"agent_sheet": {**SHEET_OK, "lit_rows": 1, "runs_known": False}}, "the stat sheet's runs row is not known"),
                            ({"agent_sessions": {**SHEET_RUN_OK["agent_sessions"], "has_seed": False}}, "the sessions list does not hold the seeded run"),
                            ({"agent_sessions": {**SHEET_RUN_OK["agent_sessions"], "verdict_badges": 0}}, "sessions 1: status pills 1, verdict badges 0"),
                            ({"agent_fleet": {**FLEET_IDLE, "awake": 0}}, "no awake bot head in the fleet"),
                            ({"agent_fleet": {**FLEET_IDLE, "awake": 1, "cursor_marks": 0}}, "no agent cursor in the fleet"),
                            ({"agent_turn": False}, "no turn card after the recorded run"),
                            ({"overflow_x": 40}, "")):
            tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", run_res=run_results(sheet=sheet))
            with tmp:
                self.assertFalse(m["assert_spec0071_pass"] or m["gate_pass"], want)
                self.assertTrue(any(x.startswith(want) for f in metrics["agent_sheet_run_checks"].values() for x in f["failures"]), want)

    def test_the_roster_after_the_recorded_run_is_checked_too(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", run_res=run_results(agents={"agents_roster": {**ROSTER_OK, "clipped_labels": 2}}))
        with tmp:
            self.assertFalse(m["assert_spec0071_pass"] or m["gate_pass"])
            self.assertIn(f"{H.AGENTS_RUN['key']} desktop-dark", m["spec0071_failures"])

    def test_the_manifest_names_no_agent_run_or_node(self):
        tmp, out, _, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            text = json.dumps(m)
            for word in ("data-session", "data-roster", "pr-review-loop", "builder at", "reviewer at"):
                self.assertNotIn(word, text)


class Spec0072(unittest.TestCase):
    """Spec 0072: /runs, /facts and /facts#wiki after the recorded run (a research run, a paused ask, a hand-off and a
    contradicting pair), and the brain's bubbles and orreries, held to counts and flags only."""
    def check(self, key: str, viewport: str = "desktop-dark", **fields) -> list[str]:
        return H.evaluate_beats_run({**HEALTHY, **BEATS_OK[key], "route": key, "viewport": viewport, **fields})

    def test_a_passing_run_records_spec0072_and_gates_on_it(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(metrics["spec0072_pass"] and m["assert_spec0072_pass"] and m["gate_pass"], m["spec0072_failures"])
            self.assertEqual(set(metrics["spec0072_checks"]), {H.RUNS_RUN["key"], H.FACTS_RUN["key"], H.WIKI_RUN["key"], H.BRAIN["key"]})
            for key in (H.RUNS_RUN["key"], H.FACTS_RUN["key"], H.WIKI_RUN["key"]):
                self.assertIn(key, m["extra_captures"])
            self.assertNotIn(H.RUNS_RUN["key"], metrics["run_detail_checks"])
            files = {s["file"] for s in m["screenshots"]}
            for v in H.VIEWPORTS:
                for shot in ("runs-recorded-run", "facts-recorded-run", "facts-wiki"):
                    self.assertIn(f"{v['name']}-{shot}.png", files)
            self.assertEqual(m["spec0072_seeds"], SEEDS_OK)

    def test_every_capture_passes_in_every_viewport(self):
        for key in (H.RUNS_RUN["key"], H.FACTS_RUN["key"], H.WIKI_RUN["key"]):
            for v in H.VIEWPORTS:
                self.assertEqual(self.check(key, v["name"]), [], f"{key} {v['name']}")

    def test_runs_needs_every_beat(self):
        k = H.RUNS_RUN["key"]
        for change, want in (({"sorter_particles": 0}, "verdict sorter: 18 verdicts, 0 particles"),
                             ({"handoff_particles": 0}, "hand-off Sankey: 1 hand-offs, 1 bands, 0 particles"),
                             ({"threads": 2}, "night shift: 4 filled slots, 2 brief-to-grid threads"),
                             ({"sprite": False}, "no task pick-up sprite"),
                             ({"sprite_moved": False}, "the task pick-up sprite did not hop to another tile"),
                             ({"stamp": "PENDING"}, "stamp PENDING"),
                             ({"tree_branches": 0}, "terminal agent tree: 0 branches"),
                             ({"escalations": 0}, "escalation bar: 0 escalations"),
                             ({"fan_branches": 0}, "search fan: 0 branches"),
                             ({"trace_points": 0}, "entropy trace: 0 points")):
            f = self.check(k, runs_beats={**RUNS_BEATS_OK, **change})
            self.assertTrue(any(x.startswith(want) for x in f), (change, f))
        self.assertEqual(self.check(k, runs_beats={**RUNS_BEATS_OK, "sprite_hops": 1, "sprite_moved": False}), [])
        self.assertTrue(self.check(k, runs_beats=None))

    def test_facts_needs_the_3d_overlays_and_the_dock(self):
        k = H.FACTS_RUN["key"]
        for change, want in (({"gloss": False}, "3D gloss False"), ({"lens": False}, "3D gloss True, lens streak False"),
                             ({"arcs": 0}, "3D stage drew 0 arcs"), ({"pulses": 0}, "3D stage drew 0 pulses"), ({"tags": 0}, "3D stage drew 0 tags"),
                             ({"orbs": 0}, "3D stage drew 0 orbs"), ({"orreries_lit": 0}, "3D stage drew 0 orreries_lit"),
                             ({"cursor": False}, "no agent cursor on the 3D stage")):
            f = self.check(k, gl_state={**GL_FACTS, "xr": {**GL_XR_OK, **change}})
            self.assertTrue(any(x.startswith(want) for x in f), (change, f))
        for change, want in (({"waffle_live": 0}, "dock waffle: 0 squares live"), ({"proof": False}, "no proof trail in the dock"),
                             ({"local_contra": 0}, "dock local graph: 8 links, 0 contradicted"), ({"agents_on_graph": 0}, "no agent cursor over the graph")):
            f = self.check(k, facts_dock_beats={**DOCK_BEATS_OK, **change})
            self.assertTrue(any(x.startswith(want) for x in f), (change, f))

    def test_the_wiki_needs_the_tree_the_badges_and_the_touched_entities(self):
        k = H.WIKI_RUN["key"]
        for change, want in (({"tree_nodes": 1}, "tangle → tree: 40 tangle nodes, 1 tree nodes"), ({"badges": 0}, "0 evidence-grade badges"),
                             ({"open_touched": 0}, "2 entities touched, 0 touched hubs open")):
            f = self.check(k, wiki={**WIKI_OK, **change})
            self.assertTrue(any(x.startswith(want) for x in f), (change, f))

    def test_the_brain_needs_its_bubbles_and_orreries(self):
        f = H.evaluate_spec0072({"route": H.BRAIN["key"], "viewport": "desktop-dark", "brain": {**BRAIN_OK, "clusters": None}})
        self.assertEqual(f, ["brain: None bubbles, None orreries"])

    def test_gate_fails_on_a_failed_capture_a_failed_seed_or_layout(self):
        for kw in ({"run_res": run_results(beats={H.FACTS_RUN["key"]: {"facts_dock_beats": {**DOCK_BEATS_OK, "waffle_live": 0}}})},
                   {"run_res": run_results(beats={H.RUNS_RUN["key"]: {"overflow_x": 12}})},
                   {"seeds": {**SEEDS_OK, "contradiction_recorded": False}},
                   {"run_res": [r for r in run_results() if r["route"] != H.WIKI_RUN["key"]]}):
            tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", **kw)
            with tmp:
                self.assertFalse(m["assert_spec0072_pass"] or m["gate_pass"], kw)
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", seeds={**SEEDS_OK, "ask_paused": False})
        with tmp:
            self.assertEqual(m["spec0072_failures"]["seeds"], ["the ask run did not pause on its ask"])

    def test_the_manifest_holds_flags_and_counts_only(self):
        tmp, out, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            text = json.dumps(m)
            for word in (H.FACT_ACTOR, H.HANDOFF["id"], H.HANDOFF["title"], H.RESEARCH_SEED["run_id"], H.ASK_SEED["run_id"], H.FACT_SUBJECT, "gather", "svc:"):
                self.assertNotIn(word, text)
            self.assertTrue(all(isinstance(v, bool) for v in m["spec0072_seeds"].values()))

    def test_facts_captures_keep_error_counts_and_drop_error_texts(self):
        leak = "project:secret-entity token=sk-live-0000"
        texts = {"console_errors": 1, "console_error_texts": [leak], "page_errors": 1, "page_error_texts": [leak],
                 "http_4xx": 1, "http_5xx": 1, "bad_responses": [f"404 /facts/{leak}", "500"]}
        keyed = {H.FACTS_RUN["key"]: texts, H.WIKI_RUN["key"]: texts}
        tmp, out, metrics, m = run_manifest(WAVE1_GOOD, "gate", run_res=run_results(beats=keyed))
        with tmp:
            for doc in (json.dumps(metrics), json.dumps(m), (out / "metrics.json").read_text()):
                self.assertNotIn(leak, doc)
            for key in (H.FACTS_RUN["key"], H.WIKI_RUN["key"]):
                for row in metrics["run_detail_routes"][key].values():
                    self.assertFalse(set(H.ERROR_TEXTS) & set(row))
                    self.assertEqual((row["console_errors"], row["page_errors"], row["bad_response_count"]), (1, 1, 2))
            self.assertFalse(m["assert_spec0072_pass"])  # the errors still fail the page, by their counts

    def test_a_pg_dsn_off_loopback_is_refused(self):
        for dsn in ("postgresql://postgres:pw@db.example.com:5432/", "postgresql://postgres:pw@203.0.113.5/",
                    "postgres://postgres@127.0.0.2:5432/", "postgresql://postgres:pw@[2001:db8::1]:5432/",
                    "postgresql://postgres:pw@localhost.example.com/", "mysql://postgres:pw@127.0.0.1/", "not a uri"):
            with self.assertRaises(H.SetupError, msg=dsn):
                H.dsn_server(dsn)
        self.assertEqual(H.dsn_server("postgresql://postgres:p%40ss@127.0.0.1:55432/"),
                         {"user": "postgres", "password": "p@ss", "host": "127.0.0.1", "port": "55432"})
        self.assertEqual(H.dsn_server("postgres://postgres@[::1]/")["host"], "::1")
        self.assertEqual(H.dsn_server("postgresql://postgres:pw@LOCALHOST:5433")["port"], "5433")


class Spec0073(unittest.TestCase):
    """Spec 0073: / 's first screen and its ask card firing at /#recorded-run, /facts' dock above the fold, /harness'
    hopping tag pointing at its own node, /dictionary's seeded random-sample audit and /runs' night-shift footer."""
    def check(self, route: str, viewport: str = "desktop-dark", **fields) -> list[str]:
        base = {**HEALTHY, **PAGE_OK.get(route, {}), **BEATS_OK.get(route, {})}
        return H.evaluate_spec0073({**base, "route": route, "viewport": viewport, **fields}, H.dictionary_expected())

    def test_a_passing_run_records_spec0073_and_gates_on_it(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(metrics["spec0073_pass"] and m["assert_spec0073_pass"] and m["gate_pass"], m["spec0073_failures"])
            self.assertEqual(set(metrics["spec0073_checks"]), {"/", H.HOME_RUN["key"], "/facts", H.FACTS_RUN["key"], "/harness", "/dictionary", H.RUNS_RUN["key"]})
            self.assertIn(H.HOME_RUN["key"], m["extra_captures"])
            self.assertIn("desktop-dark-home-recorded-run.png", {s["file"] for s in m["screenshots"]})
            self.assertNotIn(H.HOME_RUN["key"], metrics["run_detail_checks"])
            # DICT-RECONCILE: the reconciliation the backlog names, from the gate's own audit.
            r = m["dictionary_reconcile"]
            self.assertEqual((r["words_present"], r["words_expected"], r["pdf_terms_present"], r["pdf_terms_expected"]), (1453, 1453, 996, 996))
            self.assertEqual((r["static_fallback_cards"], r["sampled_cards"], r["animated_cards"]), (0, 32, 32))
            self.assertGreaterEqual(r["min_card_text_px"], H.DICT_MIN_FONT_PX)

    def test_every_page_passes_in_every_viewport(self):
        for route in ("/", "/facts", "/harness", "/dictionary", H.HOME_RUN["key"], H.FACTS_RUN["key"], H.RUNS_RUN["key"]):
            for v in H.VIEWPORTS:
                self.assertEqual(self.check(route, v["name"]), [], f"{route} {v['name']}")

    def test_home_needs_its_six_parts_and_start_a_run_on_every_first_screen(self):
        for part in H.HOME_FIRST_SCREEN:
            for v in ("desktop-dark", "mobile-dark"):
                f = self.check("/", v, spec0073={"home": {**HOME_X_OK, "first_screen": {**HOME_X_OK["first_screen"], part: False}}})
                self.assertEqual(f, [f"not whole on the first screen: {part}"], (part, v))
        f = self.check("/", spec0073={"home": {**HOME_X_OK, "start_run_href": "/runs"}})
        self.assertEqual(f, ["Start a run goes to /runs, not /runs#start"])
        self.assertEqual(self.check("/", spec0073={}), ["no Command Center hero on /"])

    def test_the_recorded_ask_must_fire_with_its_question_above_its_bar(self):
        k = H.HOME_RUN["key"]
        for change, want in (({"ask_state": "idle", "ask_items": 0}, "the ask card does not fire on the paused ask"),
                             ({"questions_known": 0}, "0 of 1 asks draw their question line"),
                             ({"question_above_bar": False}, "the question line is not above the deadline bar"),
                             ({"deadline_bars": 0}, "the ask card has no 24h deadline bar")):
            f = self.check(k, spec0073={"home": {**HOME_RUN_X_OK, **change}})
            self.assertTrue(any(x.startswith(want) for x in f), (change, f))
        # The idle / passes without an ask; the recorded one does not.
        self.assertTrue(self.check(k, spec0073={"home": HOME_X_OK}))

    def test_facts_needs_all_three_panels_and_every_proof_row_above_the_fold(self):
        for k in ("/facts", H.FACTS_RUN["key"]):
            for change, want in (({"proof": False}, "the dock's proof is not whole on the first screen"),
                                 ({"spotlight": False}, "the dock's spotlight is not whole"), ({"waffle": False}, "the dock's waffle is not whole"),
                                 ({"proof_rows_on_screen": 1}, "1 of 4 proof-trail rows on the first screen"),
                                 ({"blocks": 4}, "the waffle's headline True and 4 number blocks"), ({"legend": 0}, "the proof trail's legend has 0 states"),
                                 ({"tree": False}, "Tangle → tree chip"), ({"tree_on_screen": False}, "the Tangle → tree chip is not on the first screen"),
                                 ({"stage": {"top": 900, "bottom": 1120, "height": 220}}, "the stage starts at 900")):
                f = self.check(k, spec0073={"dock": {**DOCK_X_OK, **change}})
                self.assertTrue(any(x.startswith(want) for x in f), (k, change, f))
        f = self.check("/facts", "mobile-dark", spec0073={"dock": {**DOCK_X_OK, "stage": {"top": 300, "bottom": 556, "height": 256}}})
        self.assertEqual(f, [f"a phone's stage is 256px tall, over {H.PHONE_STAGE_MAX}"])
        self.assertEqual(self.check("/facts", "desktop-dark", spec0073={"dock": {**DOCK_X_OK, "stage": {"top": 300, "bottom": 900, "height": 600}}}), [])

    def test_harness_needs_the_tag_to_point_at_its_own_node(self):
        self.assertTrue(any(x.startswith("the hopping tag's tip is not on the node it names") for x in self.check("/harness", spec0073={"hop_tip": {**HOP_X_OK, "tip_on_named": False}})))
        self.assertTrue(any(x.startswith("the hopping tag's tip is not on the node it names") for x in self.check("/harness", spec0073={"hop_tip": {**HOP_X_OK, "tip_gap": 9}})))
        self.assertEqual(self.check("/harness", spec0073={"hop_tip": {**HOP_X_OK, "stem": False}}), ["the hopping tag has no stem to its node"])
        self.assertEqual(self.check("/harness", spec0073={}), ["no hopping tag pointer on /harness"])

    def test_dictionary_needs_a_seeded_sample_every_card_animated_and_the_1_to_1_counts(self):
        for change, want in (({"sampled_cards": 24, "animated_cards": 24, "categories_sampled": 24}, "24 cards sampled from 24 categories"),
                             ({"categories_sampled": 1}, "32 cards sampled from 1 categories"),
                             ({"animated_cards": 31}, "31 of 32 sampled cards animate"),
                             ({"rendered_static_fallback_cards": 1}, "static fallbacks: 1 rendered"),
                             ({"rendered_min_card_font_px": 10}, "rendered_min_card_font_px 10 < 11"),
                             ({"words_present": 1452}, "words 1452 of 1453"), ({"pdf_terms_present": 995}, "paper terms 995 of 996"),
                             ({"cards_served": 2448}, "2448 cards served of 2449")):
            f = self.check("/dictionary", dictionary_audit={**DICT_AUDIT_OK, **change})
            self.assertTrue(any(x.startswith(want) for x in f), (change, f))
        self.assertEqual(self.check("/dictionary", dictionary_audit=None), ["no dictionary sample audit"])
        self.assertEqual(self.check("/dictionary", dictionary_audit={"error": "goto http://127.0.0.1:3000/dictionary?category=SecretCat failed"}), ["dictionary sample audit failed"])
        # Only the audit's viewports run it; the others keep spec 0070's page check.
        self.assertEqual(self.check("/dictionary", "mobile-dark", dictionary_audit=None), [])
        self.assertEqual(H.DICT_AUDIT["cards"], 32)

    def test_runs_needs_the_night_shift_footer(self):
        self.assertTrue(self.check(H.RUNS_RUN["key"], spec0073={}))
        self.assertTrue(self.check(H.RUNS_RUN["key"], spec0073={"night_foot": {"job": 0, "hold": 0, "ready": False}}))

    def test_gate_fails_on_any_spec0073_failure_or_a_missing_capture(self):
        bad_home = [{**r, "spec0073": {"home": {**HOME_X_OK, "first_screen": {**HOME_X_OK["first_screen"], "night_shift": False}}}}
                    if r["route"] == "/" and r["viewport"] == "mobile-dark" else r for r in results(WAVE1_GOOD)]
        no_audit = [{k: v for k, v in r.items() if k != "dictionary_audit"} for r in results(WAVE1_GOOD)]
        for kw in ({"res": bad_home}, {"res": no_audit},
                   {"run_res": [r for r in run_results() if r["route"] != H.HOME_RUN["key"]]},
                   {"run_res": run_results(beats={H.HOME_RUN["key"]: {"spec0073": {"home": HOME_X_OK}}})}):
            tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", **kw)
            with tmp:
                self.assertFalse(m["assert_spec0073_pass"] or m["gate_pass"], kw.keys())

    def test_home_recorded_run_drops_error_texts_and_the_manifest_names_nothing(self):
        leak = "gate-contradiction token=sk-live-0000"
        texts = {"console_errors": 1, "console_error_texts": [leak], "page_errors": 0, "page_error_texts": [], "http_4xx": 0, "http_5xx": 0, "bad_responses": [leak]}
        tmp, out, metrics, m = run_manifest(WAVE1_GOOD, "gate", run_res=run_results(beats={H.HOME_RUN["key"]: texts}))
        with tmp:
            for doc in (json.dumps(metrics), json.dumps(m)):
                self.assertNotIn(leak, doc)
            self.assertIn(H.HOME_RUN["key"], H.REDACTED_RUN_ROUTES)
            self.assertFalse(m["assert_spec0073_pass"])  # the error still fails the page, by its count
        tmp, out, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            text = json.dumps(m)
            for word in (H.ASK_SEED["run_id"], "contradiction-resolve", "owner_approval", "researcher", "vocabulary", "agent:"):
                self.assertNotIn(word, text)
            self.assertTrue(all(isinstance(v, (int, float, str)) or v is None for v in m["dictionary_reconcile"].values()))


class Spec0074(unittest.TestCase):
    """Spec 0074: each beat counted only as really drawn: /facts' dock beats on every first screen (a phone's included) and
    its beats under the graph, /runs' sorter costs, fork lineage, search route, metrics and stepper and the box terminal
    line, the run page's box terminal line, and settled /runs' READY footer; the fork, box and settle seeds as flags."""
    def check(self, route: str, viewport: str = "desktop-dark", **fields) -> list[str]:
        base = {**HEALTHY, **PAGE_OK.get(route, {}), **BEATS_OK.get(route, {}), **(RUN_PAGE_OK if route == H.RUN_DETAIL_ROUTE else {})}
        return H.evaluate_spec0074({**base, "route": route, "viewport": viewport, **fields})

    def test_a_passing_run_records_spec0074_and_gates_on_it(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(metrics["spec0074_pass"] and m["assert_spec0074_pass"] and m["gate_pass"], m["spec0074_failures"])
            self.assertTrue({"/facts", H.FACTS_RUN["key"], H.RUNS_RUN["key"], H.RUN_DETAIL_ROUTE, H.RUNS_SETTLED["key"]} <= set(metrics["spec0074_checks"]))
            self.assertIn(H.RUNS_SETTLED["key"], m["extra_captures"])
            self.assertIn("mobile-dark-runs-settled.png", {s["file"] for s in m["screenshots"]})
            self.assertEqual(m["spec0074_seeds"], SEEDS74_OK)

    def test_every_capture_passes_in_every_viewport(self):
        for route in ("/facts", H.FACTS_RUN["key"], H.RUNS_RUN["key"], H.RUN_DETAIL_ROUTE, H.RUNS_SETTLED["key"]):
            for v in H.VIEWPORTS:
                self.assertEqual(self.check(route, v["name"]), [], f"{route} {v['name']}")

    def test_the_dock_beats_must_be_drawn_on_every_first_screen_not_only_present(self):
        k = H.FACTS_RUN["key"]
        run_dock = BEATS_OK[k]["spec0074"]["dock"]
        for route, dock in (("/facts", DOCK74_OK), (k, run_dock)):
            for v in ("desktop-dark", "mobile-dark"):
                for change, want in (({"headline": False}, "I5's headline drawn False"), ({"headline_cut": True}, "I5's headline drawn True, cut True"),
                                     ({"blocks_on_screen": 0}, "I5's blocks: 0 of 5 on the first screen"), ({"blocks_cut": 1}, "I5's blocks: 5 of 5 on the first screen, 5 numbers, 1 labels cut"),
                                     ({"blocks_numbers": 0}, "I5's blocks: 5 of 5 on the first screen, 0 numbers"),
                                     ({"legend_on_screen": 0}, "the trail's legend: 0 of 4"), ({"legend_counts": 0}, "the trail's legend: 4 of 4 states on the first screen, 0 counts"),
                                     ({"tree": False}, "the dock's tree is not drawn"), ({"waffle": False}, "the dock's waffle is not drawn")):
                    f = self.check(route, v, spec0074={"dock": {**dock, **change}, "facts_beats": PAGE_OK["/facts"]["spec0074"]["facts_beats"] if route == "/facts" else FB74_RUN_OK})
                    self.assertTrue(any(x.startswith(want) for x in f), (route, v, change, f))
        # The cue follows the trail's verdict: a rejected trail needs its refusal, an unverified one its unasked marker.
        self.assertTrue(any(x.startswith("a rejected trail's refusal") for x in self.check(k, spec0074={"dock": {**run_dock, "refused": False}, "facts_beats": FB74_RUN_OK})))
        self.assertTrue(any(x.startswith("an unverified trail's 'returned unasked'") for x in self.check("/facts", "mobile-dark", spec0074={"dock": {**DOCK74_OK, "unasked": False}, "facts_beats": FB74_OK})))
        self.assertEqual(self.check("/facts", spec0074={}), ["no facts dock"])

    def test_the_beats_under_the_graph_and_after_the_recorded_run(self):
        for change, want in (({"wiki_tag": False}, "Compiled Wiki preview"), ({"wiki_open": "/facts"}, "Compiled Wiki preview"), ({"roles": 3}, "live log drawn True with 3 roles"),
                             ({"cite_cells": 0}, "citation matrix drawn True with 0 cells"), ({"ask_href": "/chat?x"}, "ask your brain drawn True, href_ok False")):
            f = self.check("/facts", spec0074={"dock": DOCK74_OK, "facts_beats": {**FB74_OK, **change}})
            self.assertTrue(any(x.startswith(want) for x in f), (change, f))
        k = H.FACTS_RUN["key"]
        run_dock = BEATS_OK[k]["spec0074"]["dock"]
        for change, want in (({"log_terminal": 0}, "live log: 0 box terminal lines"), ({"log_lines": 0}, "live log: 0 lines"),
                             ({"wiki_touched": 0}, "Compiled Wiki preview: 0 entries touched"), ({"review": False}, "the contradictions' REVIEW REQUIRED")):
            f = self.check(k, spec0074={"dock": run_dock, "facts_beats": {**FB74_RUN_OK, **change}})
            self.assertTrue(any(x.startswith(want) for x in f), (change, f))
        # Before any event the log may be empty and nothing touched.
        self.assertEqual(self.check("/facts", spec0074={"dock": DOCK74_OK, "facts_beats": FB74_OK}), [])

    def test_runs_needs_costs_forks_the_search_beats_and_a_terminal_line(self):
        k = H.RUNS_RUN["key"]
        for change, want in (({"cost_labels": 1}, "verdict sorter cost: 1 of 2"), ({"cost_total": False}, "verdict sorter cost"),
                             ({"forks": 0}, "fork lineage: 0 forks"), ({"fork_lines": 0}, "fork lineage: 1 forks, 0 lines"),
                             ({"route_label": False}, "search fan: route label False"), ({"metrics": 5}, "search fan: route label True, 5 metrics"),
                             ({"refine": 3}, "search fan: route label True, 6 metrics, 3 stepper"), ({"box_terminal_lines": 0}, "agent box: 0 terminal lines")):
            f = self.check(k, spec0074={"runs": {**RUNS74_OK, **change}})
            self.assertTrue(any(x.startswith(want) for x in f), (change, f))
        # A reported cost is drawn too; an unpriced bin's label counts the same.
        self.assertEqual(self.check(k, spec0074={"runs": {**RUNS74_OK, "cost_priced": 2}}), [])
        self.assertEqual(self.check(H.RUN_DETAIL_ROUTE, spec0074={"runs": {**RUNS74_OK, "box_terminal_lines": 0}}), ["the run's agent box: 0 terminal lines drawn"])

    def test_settled_runs_needs_the_ready_footer_with_nothing_on_hold(self):
        k = H.RUNS_SETTLED["key"]
        for change in ({"ready": False}, {"ready_drawn": False}, {"hold": 1}, {"drawn": False}, {"job": 0}):
            f = self.check(k, spec0074={"night_foot": {**SETTLED74_OK["night_foot"], **change}})
            self.assertTrue(f and f[0].startswith("night shift footer"), (change, f))

    def test_gate_fails_on_a_failed_beat_seed_capture_or_settled_page(self):
        bad_phone = [{**r, "spec0074": {"dock": {**DOCK74_OK, "blocks_on_screen": 0}, "facts_beats": FB74_OK}}
                     if r["route"] == "/facts" and r["viewport"] == "mobile-dark" else r for r in results(WAVE1_GOOD)]
        for kw in ({"res": bad_phone}, {"seeds74": {**SEEDS74_OK, "fork_recorded": False}}, {"seeds74": {**SEEDS74_OK, "runs_settled": False}}, {"seeds74": None},
                   {"run_res": [r for r in run_results() if r["route"] != H.RUNS_SETTLED["key"]]},
                   {"run_res": run_results(beats={H.RUNS_SETTLED["key"]: {"console_errors": 1}})}):
            tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", **kw)
            with tmp:
                self.assertFalse(m["assert_spec0074_pass"] or m["gate_pass"], list(kw))

    def test_the_driver_reads_rendered_visibility_not_presence(self):
        src = (HERE / "realdata_playwright.mjs").read_text()
        for needle in ("function read0074()", "getComputedStyle(e)", "c.display === 'none'", "c.visibility === 'hidden'", "r.width > 0 && r.height > 0",
                       "r.top >= -1 && r.bottom <= vh + 1", "r.spec0074 = await page.evaluate(read0074)"):
            self.assertIn(needle, src)
        # read0073's headline, blocks and legend are read as drawn whole, never by presence or an attribute.
        self.assertIn("headline: whole(q('[data-testid=\"facts-xr-headline\"]'))", src)
        self.assertNotIn("headline: !!q('[data-testid=\"facts-xr-headline\"]')", src)
        self.assertNotIn("getAttribute('data-proof-legend')", src)

    def test_the_seeds_go_through_serves_own_routes_and_the_manifest_names_nothing(self):
        src = (HERE / "realdata_visual_harness.py").read_text()
        for route in ('/runs/{FORK_SEED[\'source\']}/fork', "/workbench/boxes", "/exec", "/answer", "/resume", '"PATCH"'):
            self.assertIn(route, src)
        self.assertTrue(H.BOX_SEED["run_id"] == H.RUN_SEED["run_id"] and H.FORK_SEED["source"] == H.RUN_SEED["run_id"])
        tmp, out, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            text = json.dumps(m)
            for word in (H.FORK_SEED["run_id"], H.BOX_SEED["note"], H.BOX_SEED["agent_id"], H.HANDOFF["id"], "bx-"):
                self.assertNotIn(word, text)
            self.assertTrue(all(isinstance(v, bool) for v in m["spec0074_seeds"].values()))
            self.assertTrue(all(isinstance(v, list) for v in m["spec0074_failures"].values()))


class Beats79(unittest.TestCase):
    """Spec 0079 (XR-H02, XR-H12, XR-H47): /facts' dock local graph's dotted ring line and yellow active marker, the 3D
    stage's self-turn advancing its yaw, and after the recorded run the live log's agent message line; the message seed."""
    def check(self, route: str, viewport: str = "desktop-dark", **fields) -> list[str]:
        base = {**HEALTHY, **PAGE_OK.get(route, {}), **BEATS_OK.get(route, {})}
        return H.evaluate_beats79({**base, "route": route, "viewport": viewport, **fields})

    def test_a_passing_run_records_beats79_and_gates_on_it(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(metrics["beats79_pass"] and m["assert_beats79_pass"] and m["gate_pass"], m["beats79_failures"])
            self.assertEqual(set(metrics["beats79_checks"]), {"/facts", H.FACTS_RUN["key"]})
            self.assertEqual(m["beats79_seeds"], SEEDS79_OK)
        for route in ("/facts", H.FACTS_RUN["key"]):
            for v in H.VIEWPORTS:
                self.assertEqual(self.check(route, v["name"]), [], f"{route} {v['name']}")

    def test_xr_h02_the_local_graph_needs_its_dotted_ring_and_yellow_active_marker_drawn(self):
        for route in ("/facts", H.FACTS_RUN["key"]):
            for change, want in (({"ring": False}, "the local graph's dotted ring line is not drawn"),
                                 ({"active": False}, "the local graph's yellow active marker: drawn False"),
                                 ({"active_warn": False}, "the local graph's yellow active marker: drawn True, yellow False")):
                f = self.check(route, "mobile-dark", beats79={**B79_RUN_OK, "local": {**B79_OK["local"], **change}})
                self.assertTrue(any(x.startswith(want) for x in f), (route, change, f))
            self.assertIn("no local graph in the dock", self.check(route, beats79={"log_messages": 1}))

    def test_xr_h12_the_3d_stage_yaw_must_advance_by_its_self_turn(self):
        for adv in (0, -0.01, None):
            f = self.check("/facts", spin79={"reduced": False, "advance": adv})
            self.assertTrue(any(x.startswith("the 3D stage's yaw advanced") for x in f), (adv, f))
        self.assertTrue(self.check(H.FACTS_RUN["key"], spin79=None))
        # Motion reduced, or a 2D stage: the stage holds still and nothing is asked of it.
        self.assertEqual(self.check("/facts", gl_state={**GL_FACTS, "reduced": True}, spin79={"advance": 0}), [])
        self.assertEqual(self.check("/facts", gl_state={**GL_FACTS, "renderer": "canvas-2d"}, spin79=None), [])

    def test_xr_h47_the_recorded_runs_facts_needs_an_agent_message_line(self):
        self.assertEqual(self.check(H.FACTS_RUN["key"], beats79={**B79_RUN_OK, "log_messages": 0}), ["live log: 0 agent message lines drawn"])
        # Before any run, /facts may have none.
        self.assertEqual(self.check("/facts", beats79=B79_OK), [])

    def test_gate_fails_on_a_failed_beat_or_the_message_seed(self):
        bad_phone = [{**r, "spin79": {"reduced": False, "advance": 0}} if r["route"] == "/facts" and r["viewport"] == "mobile-dark" else r
                     for r in results(WAVE1_GOOD)]
        for kw in ({"res": bad_phone}, {"seeds79": {"message_recorded": False}}, {"seeds79": None},
                   {"run_res": run_results(beats={H.FACTS_RUN["key"]: {"beats79": {**B79_RUN_OK, "log_messages": 0}}})}):
            tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", **kw)
            with tmp:
                self.assertFalse(m["assert_beats79_pass"] or m["gate_pass"], list(kw))

    def test_the_driver_reads_the_beats_as_drawn_and_the_seed_goes_through_serve(self):
        src = (HERE / "realdata_playwright.mjs").read_text()
        for needle in ("function readBeats79()", "probe.style.color = 'var(--warn)'", "getComputedStyle(active).stroke === warn",
                       "[data-log-line=\"message\"]", "r.beats79 = await page.evaluate(readBeats79)", "cfg.spin_wait_ms",
                       "window.__FACTS_GRAPH_STATE__?.camera?.yaw"):
            self.assertIn(needle, src)
        harness = (HERE / "realdata_visual_harness.py").read_text()
        self.assertIn("/runs/{m['from']}/messages", harness)
        # The message goes from the run /facts reads (paused on its ask) to another seeded run.
        self.assertEqual((H.MESSAGE_SEED["from"], H.MESSAGE_SEED["to"]), (H.ASK_SEED["run_id"], H.RESEARCH_SEED["run_id"]))
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            text = json.dumps({k: m[k] for k in ("beats79_failures", "beats79_seeds", "assert_beats79_pass")})
            for word in (H.MESSAGE_SEED["summary"], H.MESSAGE_SEED["key"], H.MESSAGE_SEED["from_agent"], H.ASK_SEED["run_id"]):
                self.assertNotIn(word, text)


class Spec0068(unittest.TestCase):
    """Spec 0068 (UI-LAYOUT): a page-level breadcrumb trail or a sideways scroll fails the layout check, and with a
    notebook one real folder and one real note are driven under route keys that never name their paths."""

    def test_a_page_level_trail_or_a_sideways_scroll_fails_the_gate(self):
        for route, viewport, fields, want in (
            ("/notebook", None, {"page_trails": 1}, "page_trails 1 != 0"),
            ("/agents", "mobile-dark", {"overflow_x": 12}, "overflow_x 12: the page scrolls sideways"),
        ):
            with self.subTest(route=route, fields=fields):
                tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=changed(WAVE1_GOOD, route, viewport, **fields))
                with tmp:
                    self.assertFalse(m["gate_pass"])
                    self.assertIn(want, " | ".join(f for fs in m["ui_layout_failures"].values() for f in fs))
        res = changed(WAVE1_GOOD, "/agents", None, page_trails=0, overflow_x=0)
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertTrue(m["gate_pass"])

    def test_the_run_detail_page_must_not_scroll_sideways_on_a_phone(self):
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", run_res=[{**r, "overflow_x": 12} if r["viewport"] == "mobile-dark" else r for r in run_results()])
        with tmp:
            self.assertFalse(m["gate_pass"])
            self.assertIn("the page scrolls sideways", json.dumps(m["run_detail_failures"]))

    def test_notebook_pages_picks_the_first_folder_with_a_note_and_that_note(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            self.assertEqual(H.notebook_pages(root), {})
            (root / ".hidden").mkdir()
            (root / ".hidden" / "a.md").write_text("x")
            (root / "00 empty").mkdir()
            (root / "01 notes" / "deep").mkdir(parents=True)
            (root / "01 notes" / "deep" / "inner.md").write_text("x")
            (root / "01 notes" / "z top.md").write_text("x")
            (root / "01 notes" / ".draft.md").write_text("x")
            (root / "02 more").mkdir()
            (root / "02 more" / "b.md").write_text("x")
            self.assertEqual(H.notebook_pages(root), {"folder": "/notebook/01%20notes", "note": "/notebook/01%20notes/z%20top.md"})

    def test_the_notebook_pages_are_keyed_and_their_paths_never_written(self):
        src = (HERE / "realdata_visual_harness.py").read_text()
        self.assertIn('"route_keys": keys', src)
        self.assertEqual({p["key"] for p in H.NOTEBOOK_PAGES.values()}, {"/notebook#folder", "/notebook#note"})
        driver = (HERE / "realdata_playwright.mjs").read_text()
        self.assertIn("(cfg.route_keys ?? {})[route]", driver)
        self.assertIn("if (keyed) r.final_path = r.signed_in ? r.route : '/auth/'", driver)
        self.assertIn("page_trails:", driver)
        self.assertIn("overflow_x:", driver)
        res = results(WAVE1_GOOD) + [{**HEALTHY, "route": p["key"], "viewport": v["name"], "screenshot": f"{v['name']}-{p['shot']}.png",
                                      "screenshot_full": f"{v['name']}-{p['shot']}-full.png", "page_trails": 0, "overflow_x": 0}
                                     for p in H.NOTEBOOK_PAGES.values() for v in H.VIEWPORTS]
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertTrue(m["gate_pass"])
            self.assertIn("/notebook#note", m["extra_captures"])
            self.assertIn("/notebook#folder", metrics["ui_layout"])
        bad = [{**r, "page_trails": 1} if r["route"] == "/notebook#note" else r for r in res]
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=bad)
        with tmp:
            self.assertFalse(m["gate_pass"])
            self.assertIn("/notebook#note desktop-dark", m["ui_layout_failures"])


class Spec0064(unittest.TestCase):
    def test_covers_chat_identity_extensions_and_notebook_search(self):
        for route in ("/chat", "/connect/identity", "/connect/extensions", "/notebook/search", "/systems"):
            self.assertIn(route, H.ROUTES)
        self.assertEqual(len(set(H.ROUTES)), len(H.ROUTES))

    def test_harness_needs_the_control_plane_on_its_first_screen(self):
        # Spec 0076: the map starts on a desktop's first screen; its matrix may run on below.
        res = changed(WAVE1_GOOD, "/harness", "desktop-dark", testids_first_screen={})
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertFalse(m["gate_pass"])

    def test_a_capped_main_column_fails_the_layout(self):
        # Spec 0076 (screen-fit): main must reach the window's right edge; a 1180px cap leaves a band on a wide screen.
        self.assertEqual(H.evaluate_layout({**HEALTHY, "main_fit": {"right_gap": 0, "width": 1208}}), [])
        self.assertEqual(H.evaluate_layout({**HEALTHY, "main_fit": None}), [])
        self.assertEqual(H.evaluate_layout({**HEALTHY, "main_fit": {"right_gap": 740, "width": 1180}}),
                         ["main stops 740px short of the right edge: the column is capped"])

    def test_a_new_route_breaking_ui_layout_fails_the_gate(self):
        res = changed(WAVE1_GOOD, "/connect/identity", "desktop-dark", h1_count=2)
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertFalse(m["ui_layout_pass"] or m["gate_pass"])
            self.assertIn("h1_count 2 != 1", m["ui_layout_failures"]["/connect/identity desktop-dark"])

    def test_a_passing_run_records_the_brain_and_the_run_detail(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(m["assert_brain_pass"] and m["assert_run_detail_pass"] and m["gate_pass"])
            self.assertEqual(set(metrics["brain_checks"]), {v["name"] for v in H.VIEWPORTS})
            self.assertEqual(set(metrics["run_detail_checks"]), {"/runs/gate-pr-review"})
            self.assertEqual(m["extra_captures"], ["/facts#brain", "/agents#recorded-run", "/agents/builder#recorded-run",
                                                   "/runs#recorded-run", "/facts#recorded-run", "/facts#wiki", "/#recorded-run", "/runs#settled"])
            self.assertEqual(m["run_detail_routes"], ["/runs/gate-pr-review"])
            files = {s["file"] for s in m["screenshots"]}
            self.assertIn("desktop-dark-facts-brain.png", files)
            self.assertIn("mobile-dark-runs-detail-full.png", files)

    def test_brain_evaluation(self):
        row = {**HEALTHY, "route": H.BRAIN["key"], "viewport": "desktop-dark", "renderers": ["canvas-2d"], "brain": BRAIN_OK}
        self.assertEqual(H.evaluate_brain(row), [])
        cases = (
            ({"brain": {**BRAIN_OK, "graph_mode": "3d"}}, "data-graph-mode is 3d, not brain"),
            ({"brain": {**BRAIN_OK, "brain_pressed": False}}, "switch is not pressed"),
            ({"brain": {**BRAIN_OK, "lit_pixel_ratio": 0}}, "the brain's canvas is blank"),
            ({"renderers": ["webgl-3d"], "brain": {**BRAIN_OK, "stage_renderer": "webgl-3d"}}, "not canvas-2d"),
            ({"brain_click_error": "Timeout"}, "was not clicked: Timeout"),
            ({"brain": None}, "data-graph-mode is None"),
        )
        for fields, want in cases:
            with self.subTest(fields=fields):
                self.assertIn(want, " | ".join(H.evaluate_brain({**row, **fields})))
                res = changed(WAVE1_GOOD, H.BRAIN["key"], "mobile-dark", **fields)
                tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=res)
                with tmp:
                    self.assertFalse(m["assert_brain_pass"] or m["gate_pass"])
                    self.assertEqual(set(m["brain_failures"]), {"mobile-dark"})

    def test_run_detail_evaluation(self):
        row = run_results()[0]
        self.assertEqual(H.evaluate_run_detail(row, SEED_OK), [])
        cases = (
            ({"stamps": ["PASS"]}, SEED_OK, 'no [data-stamp="VERIFIED"]'),
            ({"org_chart": None}, SEED_OK, "no org chart"),
            ({"org_chart": {"nodes": 1, "edges": 0, "drawn_nodes": 0}}, SEED_OK, "draws 0 of 1 nodes"),
            ({"status": 404}, SEED_OK, "document status 404"),
            ({"h1_count": 2}, SEED_OK, "h1_count 2 != 1"),
            ({"signed_in": False}, SEED_OK, "not signed in"),
            ({}, {**SEED_OK, "status": "PAUSED_ASK"}, "the seeded run is PAUSED_ASK"),
            ({}, {**SEED_OK, "receipt": False}, "not DELIVERED with a receipt"),
            ({}, {**SEED_OK, "started": False, "status": None, "error": "POST /runs answered 403: off"}, "POST /runs answered 403"),
            ({}, None, "the seeded run is None"),
        )
        for fields, seed, want in cases:
            with self.subTest(fields=fields, seed=seed):
                self.assertIn(want, " | ".join(H.evaluate_run_detail({**row, **fields}, seed)))
                tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", run_res=run_results(**fields), seed=seed)
                with tmp:
                    self.assertFalse(m["assert_run_detail_pass"] or m["gate_pass"])
                    self.assertIn(want, " | ".join(f for fs in m["run_detail_failures"].values() for f in fs))

    def test_gate_pass_needs_the_run_detail_phase(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", run_res=[])
        with tmp:
            self.assertEqual(metrics["run_detail_checks"], {})
            self.assertFalse(m["assert_run_detail_pass"])
            self.assertFalse(m["gate_pass"])
            self.assertTrue(m["assert_facts_pass"] and m["ui_layout_pass"] and m["assert_brain_pass"])
            self.assertEqual(H.exit_code("gate", m), 1)

    def test_gate_pass_needs_the_brain_capture(self):
        res = [r for r in results(WAVE1_GOOD) if r["route"] != H.BRAIN["key"]]
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertFalse(m["assert_brain_pass"] or m["gate_pass"])

    def test_loop_rows_are_the_pre_seed_count(self):
        # The seed's rows never make the workbench non-empty, and never hide a non-empty one.
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", counts={**COUNTS, "loop_rows": 0, "loop_rows_after_seed": 41})
        with tmp:
            self.assertTrue(m["loop_workbench_empty"] and m["gate_pass"])
            self.assertEqual(m["db_counts"]["loop_rows"], 0)
            self.assertEqual(m["loop_rows_after_seed"], 41)
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", counts={**COUNTS, "loop_rows": 2, "loop_rows_after_seed": 43})
        with tmp:
            self.assertFalse(m["loop_workbench_empty"] or m["gate_pass"])
        # In the run itself, the rows are counted before the seed is started.
        src = (HERE / "realdata_visual_harness.py").read_text()
        run = src[src.index("def harness("):]
        self.assertLess(run.index("after = db.loop_rows()"), run.index("seed = seed_run("))
        self.assertLess(run.index("seed = seed_run("), run.index("after_seed = db.loop_rows()"))
        self.assertIn('"loop_rows": sum(workbench_rows.values())', run)
        self.assertIn("workbench_rows = {t: n for t, n in after.items()", run)

    def test_the_seed_is_a_dry_run_of_loop_engines_own(self):
        self.assertEqual(H.RUN_SEED, {"graph": "pr-review-loop.json", "run_id": "gate-pr-review", "dry_run": True})
        self.assertTrue((H.LOOP_ENGINE / "graphs" / H.RUN_SEED["graph"]).is_file())
        self.assertEqual(H.RUN_DETAIL_ROUTE, "/runs/gate-pr-review")

    def test_the_driver_counts_loop_cards_semantically_and_clicks_only_the_brain(self):
        src = (HERE / "realdata_playwright.mjs").read_text()
        for s in ("'[data-loop-graph]'", "loop_definition_cards_source", "[data-stamp]", "[data-org-nodes]",
                  "[data-org-node]", "data-graph-mode", "cfg.brain.click", "cfg.shot_names"):
            self.assertIn(s, src)
        self.assertEqual(src.count(".click("), 1)
        self.assertIn('data-loop-graph={g.id ?? g.name}', (REPO / "services/web/src/components/GraphCatalog.tsx").read_text())


class Spec0063(unittest.TestCase):
    def test_a_passing_run_records_webgl_on_facts(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(metrics["spec0063_pass"] and m["assert_spec0063_pass"] and m["gate_pass"])
            # Spec 0066: / is the Systems × Agents map now, checked by spec0066_checks.
            self.assertEqual(set(metrics["spec0063_checks"]), {"/facts"})
            self.assertEqual(len(metrics["spec0063_checks"]["/facts"]), len(H.VIEWPORTS))

    def test_a_2d_fallback_a_blank_canvas_or_a_nan_each_fails_the_gate(self):
        cases = (
            ("/facts", "desktop-dark", {"renderers": ["canvas-2d"], "gl_state": {**GL_FACTS, "renderer": "canvas-2d"}}, "no stage drawn by webgl-3d"),
            ("/facts", "mobile-dark", {"gl_state": {**GL_FACTS, "lit_pixel_ratio": 0}}, "the WebGL canvas is blank"),
            ("/facts", None, {"gl_state": {**GL_FACTS, "nan_positions": 3}}, "nan_positions 3 != 0"),
            ("/facts", None, {"gl_state": None}, "renderer None, not webgl-3d"),
        )
        for route, viewport, fields, want in cases:
            with self.subTest(route=route, fields=fields):
                tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=changed(WAVE1_GOOD, route, viewport, **fields))
                with tmp:
                    self.assertFalse(m["gate_pass"])
                    self.assertFalse(m["assert_spec0063_pass"])
                    self.assertIn(want, " | ".join(f for fs in m["spec0063_failures"].values() for f in fs))

    def test_the_driver_reads_the_renderer_and_both_3d_states(self):
        src = (HERE / "realdata_playwright.mjs").read_text()
        for s in ("renderers: all('[data-renderer]')", "window.__FACTS_GRAPH_STATE__", "window.__NOTEBOOK_GRAPH_STATE__"):
            self.assertIn(s, src)
        self.assertNotIn("__HOME_BRAIN_STATE__", src)


class Spec0066(unittest.TestCase):
    def test_covers_the_studio_and_drops_home_from_the_webgl_routes(self):
        self.assertIn("/studio", H.ROUTES)
        self.assertEqual(H.WEBGL_ROUTES, {"/facts": 0.005})
        self.assertIn("home-systems-map", H.FIRST_SCREEN["/"][0])
        self.assertEqual(H.FIRST_SCREEN["/studio"][0], ("studio-palette", "studio-grid"))

    def test_a_passing_run_records_spec0066_and_whether_a_notebook_was_connected(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(metrics["spec0066_pass"] and m["assert_spec0066_pass"] and m["gate_pass"])
            self.assertFalse(m["notebook_connected"])
            self.assertEqual(set(metrics["spec0066_checks"]), set(H.ROUTES))
            files = {s["file"] for s in m["screenshots"]}
            for v in ("desktop-dark", "desktop-light"):
                self.assertIn(f"{v}-studio.png", files)
                self.assertIn(f"{v}-notebook.png", files)

    def test_with_a_notebook_the_vault_must_be_drawn_in_3d(self):
        nb = {"notebook_graph": {"state": "graph", "nodes": 5400, "edges": 9000}, "notebook_gl": GL_NOTEBOOK, "renderers": ["webgl-3d"]}
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=changed(WAVE1_GOOD, "/notebook", None, **nb), notebook=True)
        with tmp:
            self.assertTrue(m["assert_spec0066_pass"] and m["gate_pass"] and m["notebook_connected"])
        cases = (
            ({}, "the notebook graph card is empty, not graph"),
            ({**nb, "notebook_gl": {**GL_NOTEBOOK, "renderer": "none"}}, "drawn by none, not webgl-3d"),
            ({**nb, "notebook_gl": {**GL_NOTEBOOK, "lit_pixel_ratio": 0}}, "the WebGL canvas is blank"),
            ({**nb, "notebook_gl": {**GL_NOTEBOOK, "nan_positions": 2}}, "notebook nan_positions 2 != 0"),
            ({**nb, "notebook_gl": None}, "drawn by None"),
        )
        for fields, want in cases:
            with self.subTest(fields=fields):
                tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=changed(WAVE1_GOOD, "/notebook", "desktop-dark", **fields), notebook=True)
                with tmp:
                    self.assertFalse(m["assert_spec0066_pass"] or m["gate_pass"])
                    self.assertIn(want, " | ".join(f for fs in m["spec0066_failures"].values() for f in fs))

    def test_each_spec0066_assertion_alone_fails_the_gate(self):
        cases = (
            ("/work", "mobile-dark", {"pin_toggle": False}, "no Pin toggle in the top bar"),
            ("/", None, {"systems_map": {**MAP_OK, "agents": 5}}, "draws 5 agents and 8 systems"),
            ("/", "desktop-dark", {"systems_map": {**MAP_OK, "edges": 0}}, "draws no flow"),
            ("/", None, {"systems_map": None}, "draws None agents"),
            ("/studio", None, {"studio": {"cards": 0}}, "the studio shows 0 cards"),
            ("/notebook", "desktop-light", {"notebook_graph": {"state": "graph"}}, "is graph, not empty"),
            ("/notebook", None, {"notebook_graph": None}, "is None, not empty"),
        )
        for route, viewport, fields, want in cases:
            with self.subTest(route=route, fields=fields):
                tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=changed(WAVE1_GOOD, route, viewport, **fields))
                with tmp:
                    self.assertFalse(m["assert_spec0066_pass"] or m["gate_pass"])
                    self.assertIn(want, " | ".join(f for fs in m["spec0066_failures"].values() for f in fs))

    def test_the_studio_must_be_on_the_desktop_first_screen(self):
        res = changed(WAVE1_GOOD, "/studio", "desktop-dark", testids_first_screen={"studio-palette": ON})
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertFalse(m["gate_pass"])
            self.assertIn("studio-grid is not on the page", " | ".join(f for fs in m["spec0062_failures"].values() for f in fs))

    def test_the_notebook_dir_is_passed_to_the_web_app_and_never_written_out(self):
        src = (HERE / "realdata_visual_harness.py").read_text()
        self.assertIn('"--notebook-dir"', src)
        self.assertIn('{"HUB_NOTEBOOK_DIR": notebook_dir}', src)
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertNotIn("HUB_NOTEBOOK_DIR", json.dumps(m) + json.dumps(metrics))


class Spec0062(unittest.TestCase):
    def test_covers_the_pages_g9_found_never_photographed(self):
        for route in ("/agents/builder", "/systems", "/areas/home-lab", "/rooms/c1", "/connect/systems",
                      "/connect/guardrails", "/notebook", "/profile"):
            self.assertIn(route, H.ROUTES)

    def test_a_passing_run_records_ui_layout_pass(self):
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertTrue(metrics["ui_layout_pass"] and m["ui_layout_pass"] and m["assert_spec0062_pass"])
            self.assertTrue(m["gate_pass"])

    def test_each_page_assertion_alone_fails_the_gate(self):
        cases = (
            ("/work", None, {"breadcrumbs": 2}, "ui_layout_failures", "breadcrumbs 2 != 1"),
            ("/systems", "mobile-dark", {"h1_count": 0}, "ui_layout_failures", "h1_count 0 != 1"),
            ("/notebook", None, {"h1_display": ["block"]}, "ui_layout_failures", "h1 display block is not flex"),
            ("/facts", "mobile-dark", {"testids_first_screen": {"facts-activity-chip": {**ON, "first_screen": False, "top": 900}}},
             "spec0062_failures", "facts-activity-chip is not on the first screen"),
            ("/", "desktop-dark", {"testids_first_screen": {"home-night-shift": ON}}, "spec0062_failures",
             "home-milestones is not on the page"),
            ("/runs", None, {"loop_definition_cards": 0}, "spec0062_failures", "loop_definition_cards 0 != 19"),
            ("/connect/systems", None, {"egress_badges": []}, "spec0062_failures", "no Unreachable from c1 badge on Obsidian"),
            ("/facts", None, {"graph": {**WAVE1_GOOD, "top_hubs_labelled": 10}}, "spec0062_failures", "top_hubs_labelled 10 < 12"),
        )
        for route, viewport, fields, key, want in cases:
            with self.subTest(route=route, fields=fields):
                tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=changed(WAVE1_GOOD, route, viewport, **fields))
                with tmp:
                    self.assertFalse(m["gate_pass"])
                    self.assertIn(want, " | ".join(f for fs in m[key].values() for f in fs))

    def test_a_phone_need_not_show_the_home_cards_on_its_first_screen(self):
        # Spec 0068: but it must show the overnight strip and the milestone track; spec 0073: and the hero, its Start a
        # run, the ask card and the night shift (the map may follow them).
        ids = {i: ON for i in ("home-changed-overnight", "home-milestones", "home-hero", "home-start-run", "home-default-if-no-reply", "home-night-shift")}
        res = changed(WAVE1_GOOD, "/", "mobile-dark", testids_first_screen=ids)
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertTrue(m["gate_pass"])
        res = changed(WAVE1_GOOD, "/", "mobile-dark", testids_first_screen={**ids, "home-milestones": {**ON, "first_screen": False, "top": 900}})
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertFalse(m["gate_pass"])
            self.assertIn("home-milestones is not on the first screen", " | ".join(f for fs in m["spec0062_failures"].values() for f in fs))

    def test_first_screen_delta_is_reported_against_the_baseline(self):
        res = results(WAVE1_GOOD)
        for r in res:
            r["first_screen_delta"] = ({"baseline": True, "changed_ratio": 0.2 if r["viewport"] == "mobile-dark" else 0.1,
                                        "mean_abs_diff": 3.0} if r["route"] == "/" else {"baseline": False})
        d = H.build_metrics(res, COUNTS, baseline_sha="374f43c")["first_screen_delta"]
        self.assertEqual(d["baseline"], {"git_sha": "374f43c"})
        self.assertAlmostEqual(d["mean_changed_ratio"]["/"], 0.1333, places=4)
        self.assertIsNone(d["mean_changed_ratio"]["/profile"])
        self.assertEqual(H.build_metrics(results(WAVE1_GOOD), COUNTS)["first_screen_delta"], {"baseline": None, "routes": {}})

    def test_baseline_is_an_earlier_runs_folder_never_out(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            (folder / "proof-manifest.json").write_text(json.dumps({"git_sha": "abc"}))
            self.assertEqual(H.baseline_run(str(folder), folder / "new"), (folder.resolve(), "abc"))
            self.assertEqual(H.baseline_run("", folder), (None, None))
            with self.assertRaises(H.SetupError):
                H.baseline_run(str(folder), folder.resolve())
            with self.assertRaises(H.SetupError):
                H.baseline_run(str(folder / "missing"), folder / "new")


class Gate(unittest.TestCase):
    def test_gate_rejects_the_stick_figures_with_every_reason(self):
        tmp, _, metrics, m = run_manifest(STICK_FIGURES, "gate")
        with tmp:
            self.assertFalse(m["assert_facts_pass"])
            self.assertFalse(m["gate_pass"])
            self.assertEqual(H.exit_code("gate", m), 1)
            fails = " | ".join(m["facts_failures"]["desktop-dark"])
            for want in ("rendered_entity_nodes 26 < 150", "share_kind_other 1 > 0.1", "literal_leaf_nodes 49 > 0",
                         "entity_edges 1 < 0.8", "visible_labels 0 < 12"):
                self.assertIn(want, fails)
            self.assertEqual(set(m["facts_failures"]), {v["name"] for v in H.VIEWPORTS})
            self.assertFalse(metrics["facts_assertions"]["mobile-dark"]["pass"])

    def test_baseline_reports_the_same_failures_and_exits_0(self):
        tmp, _, _, m = run_manifest(STICK_FIGURES, "baseline")
        with tmp:
            self.assertFalse(m["assert_facts_pass"])
            self.assertEqual(H.exit_code("baseline", m), 0)

    def test_gate_passes_wave_1s_numbers(self):
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            self.assertEqual(m["facts_failures"], {})
            self.assertTrue(m["gate_pass"])
            self.assertEqual(H.exit_code("gate", m), 0)

    def test_each_threshold_alone_fails(self):
        for key, bad in (("rendered_entity_nodes", 149), ("share_kind_other", 0.11), ("literal_leaf_nodes", 1),
                         ("entity_edges", 100), ("visible_labels", 11), ("label_overlap_ratio", 0.06), ("settled", False)):
            with self.subTest(key=key):
                self.assertEqual(len(H.evaluate_facts({**WAVE1_GOOD, key: bad}, 1440)), 1)

    def test_mobile_needs_6_labels_and_desktop_12(self):
        eight = {**WAVE1_GOOD, "visible_labels": 8}
        self.assertEqual(H.evaluate_facts(eight, 390), [])
        self.assertEqual(H.evaluate_facts(eight, 999), [])
        self.assertEqual(H.evaluate_facts(eight, 1000), ["visible_labels 8 < 12"])
        self.assertEqual(H.evaluate_facts(eight, 1440), ["visible_labels 8 < 12"])
        self.assertEqual(H.evaluate_facts({**WAVE1_GOOD, "visible_labels": 5}, 390), ["visible_labels 5 < 6"])
        self.assertEqual(H.evaluate_facts({**WAVE1_GOOD, "visible_labels": 6}, 390), [])
        tmp, _, metrics, _ = run_manifest(eight, "gate")
        with tmp:
            self.assertTrue(metrics["facts_assertions"]["mobile-dark"]["pass"])
            self.assertFalse(metrics["facts_assertions"]["desktop-dark"]["pass"])
            self.assertFalse(metrics["facts_assertions"]["desktop-light"]["pass"])

    def test_a_fixture_self_test_never_passes_the_gate(self):
        tmp, out, metrics, _ = run_manifest(WAVE1_GOOD, "baseline")
        with tmp:
            m = H.build_manifest(out=out, metrics=metrics, facts_sql=FIXTURE, facts_sha256="x", db_counts=COUNTS,
                                 header=H.header_counts(FIXTURE.read_text()), git={"sha": "abc", "dirty": False},
                                 run_mode="baseline", pg_version="16", shots=[], timestamp="t", mode=H.FIXTURE_MODE)
            self.assertEqual(m["mode"], "fixture-self-test")
            self.assertFalse(m["gate_pass"])

    def test_a_header_the_database_does_not_match_fails_the_gate(self):
        tmp, out, metrics, _ = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            m = H.build_manifest(out=out, metrics=metrics, facts_sql=FIXTURE, facts_sha256="x", db_counts={**COUNTS, "facts": 4},
                                 header=H.header_counts(FIXTURE.read_text()), git={"sha": "abc", "dirty": False},
                                 run_mode="gate", pg_version="16", shots=[], timestamp="t")
            self.assertFalse(m["counts_match_header"])
            self.assertFalse(m["gate_pass"])

    def test_no_canvas_metrics_fail(self):
        self.assertEqual(len(H.evaluate_facts(None, 1440)), 1)
        tmp, _, _, m = run_manifest(None, "gate")
        with tmp:
            self.assertEqual(H.exit_code("gate", m), 1)

    def test_a_broken_page_fails_the_gate_with_good_facts(self):
        tmp, _, _, m = run_manifest(WAVE1_GOOD, "gate", page_errors=1)
        with tmp:
            self.assertTrue(m["assert_facts_pass"])
            self.assertFalse(m["assert_routes_pass"])
            self.assertIn("page_errors 1", m["route_failures"]["/work desktop-dark"])
            self.assertEqual(H.exit_code("gate", m), 1)

    def test_rows_in_schema_loop_fail_the_gate(self):
        tmp, out, metrics, _ = run_manifest(WAVE1_GOOD, "gate")
        with tmp:
            m = H.build_manifest(out=out, metrics=metrics, facts_sql=FIXTURE, facts_sha256="x", db_counts={**COUNTS, "loop_rows": 3},
                                 header=None, git={"sha": "abc", "dirty": False}, run_mode="gate", pg_version="16",
                                 shots=[], timestamp="t")
            self.assertFalse(m["gate_pass"])

    def test_route_health(self):
        self.assertEqual(H.evaluate_route(HEALTHY), [])
        self.assertEqual(len(H.evaluate_route({**HEALTHY, "signed_in": False, "status": 307, "http_5xx": 2, "console_errors": 1})), 4)


class Parts(unittest.TestCase):
    def test_header_counts(self):
        self.assertEqual(H.header_counts(FIXTURE.read_text()), {"entities": 2, "evidence": 1, "facts": 3})
        self.assertIsNone(H.header_counts("SELECT 1;"))

    def test_hkdf_matches_rfc_5869_case_1(self):
        okm = H.hkdf_sha256(bytes.fromhex("0b" * 22), bytes.fromhex("000102030405060708090a0b0c"),
                            bytes.fromhex("f0f1f2f3f4f5f6f7f8f9"), 42)
        self.assertEqual(okm.hex(), "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865")

    def test_seals_a_session_the_app_can_open(self):
        cookie = H.seal_session("s3cret", {"sub": "x", "name": "x", "groups": ["lab-admins"], "exp": 1})
        body, mac = cookie.split(".")
        key = H.hkdf_sha256(b"s3cret", b"central-hub-app", b"session-cookie-v2", 32)
        want = base64.urlsafe_b64encode(hmac.new(key, body.encode(), hashlib.sha256).digest()).rstrip(b"=").decode()
        self.assertEqual(mac, want)
        self.assertEqual(json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))["groups"], ["lab-admins"])
        self.assertNotIn("=", cookie)

    def test_facts_sql_is_required_and_has_no_default(self):
        with self.assertRaises(SystemExit):
            H.parse_args(["--out", "x"])
        self.assertEqual(H.parse_args(["--facts-sql", "a.sql", "--out", "x"]).mode, "baseline")

    def test_refuses_an_output_folder_inside_the_repository(self):
        args = H.parse_args(["--facts-sql", str(FIXTURE), "--out", str(REPO / "shots-here")])
        with self.assertRaises(H.SetupError):
            H.harness(args)
        self.assertFalse((REPO / "shots-here").exists())

    def test_a_missing_dump_is_missing_source(self):
        args = H.parse_args(["--facts-sql", str(REPO / "no-such.sql"), "--out", tempfile.gettempdir()])
        with self.assertRaisesRegex(H.SetupError, "MISSING_SOURCE"):
            H.harness(args)


REAL_HEADER = {"entities": 224, "evidence": 224, "facts": 858}


class Provenance(unittest.TestCase):
    """Only a real export, from outside the repository, is a real-data run (spec 0051, "The source")."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def dump(self, name: str, header: dict = REAL_HEADER) -> Path:
        path = self.dir / name
        path.write_text(f"-- Rows: {header['entities']} entities, {header['evidence']} evidence, {header['facts']} facts\nSELECT 1;\n")
        return path

    def harness(self, *argv: str) -> None:
        H.harness(H.parse_args([*argv, "--out", str(self.dir / "out")]))

    def test_the_repositorys_fixture_is_rejected_in_real_data_mode(self):
        for mode in ("baseline", "gate"):
            with self.subTest(mode=mode), self.assertRaisesRegex(H.SetupError, "NOT_A_REAL_EXPORT"):
                self.harness("--facts-sql", str(FIXTURE), "--mode", mode)
        self.assertFalse((self.dir / "out").exists())

    def test_a_dump_inside_the_repository_or_named_fixture_or_seed_is_rejected(self):
        outside = self.dump("facts-graph.sql")
        self.assertEqual(H.source_mode(outside, allow_fixture=False, run_mode="gate"), H.MODE)
        for path in (REPO / "facts-graph.sql", self.dump("my-Fixture.sql"), self.dump("SEED-facts.sql"),
                     self.dir / "seeds" / "facts-graph.sql"):
            with self.subTest(path=path.name), self.assertRaisesRegex(H.SetupError, "NOT_A_REAL_EXPORT"):
                H.source_mode(path, allow_fixture=False, run_mode="baseline")

    def test_allow_fixture_self_test_records_its_mode_and_refuses_gate(self):
        self.assertEqual(H.source_mode(FIXTURE, allow_fixture=True, run_mode="baseline"), "fixture-self-test")
        self.assertNotEqual(H.FIXTURE_MODE, H.MODE)
        with self.assertRaisesRegex(H.SetupError, "--mode gate"):
            self.harness("--facts-sql", str(FIXTURE), "--mode", "gate", "--allow-fixture-self-test")
        self.assertTrue(H.parse_args(["--facts-sql", "a", "--out", "b", "--allow-fixture-self-test"]).allow_fixture_self_test)

    def test_an_expect_sha256_mismatch_fails(self):
        path = self.dump("facts-graph.sql")
        with self.assertRaisesRegex(H.SetupError, "SHA256_MISMATCH"):
            self.harness("--facts-sql", str(path), "--expect-sha256", "0" * 64)
        self.assertFalse((self.dir / "out").exists())
        self.assertFalse(H.check_sha256(H.sha256_file(path), ""))
        self.assertTrue(H.check_sha256(H.sha256_file(path), H.sha256_file(path).upper()))

    def test_a_real_export_needs_its_header(self):
        path = self.dir / "facts-graph.sql"
        path.write_text("SELECT 1;\n")
        with self.assertRaisesRegex(H.SetupError, "NO_EXPORT_HEADER"):
            self.harness("--facts-sql", str(path))
        with self.assertRaisesRegex(H.SetupError, "NO_EXPORT_HEADER"):
            H.check_provenance(None, None, sha_matched=True)

    def test_the_database_must_match_the_header(self):
        H.check_provenance(REAL_HEADER, {**REAL_HEADER, "active_facts": 800}, sha_matched=False)
        with self.assertRaisesRegex(H.SetupError, "COUNTS_MISMATCH"):
            H.check_provenance(REAL_HEADER, {**REAL_HEADER, "facts": 857}, sha_matched=False)
        with self.assertRaisesRegex(H.SetupError, "COUNTS_MISMATCH"):
            H.check_provenance(REAL_HEADER, {**REAL_HEADER, "facts": 857}, sha_matched=True)

    def test_a_small_export_needs_its_sha256(self):
        small = {"entities": 99, "evidence": 10, "facts": 300}
        with self.assertRaisesRegex(H.SetupError, "BELOW_REAL_FLOOR"):
            H.check_provenance(small, None, sha_matched=False)
        with self.assertRaisesRegex(H.SetupError, "BELOW_REAL_FLOOR"):
            H.check_provenance({**small, "entities": 100, "facts": 299}, None, sha_matched=False)
        H.check_provenance({**small, "entities": 100}, None, sha_matched=False)
        H.check_provenance(small, small, sha_matched=True)
        path = self.dump("facts-graph.sql", small)
        with self.assertRaisesRegex(H.SetupError, "BELOW_REAL_FLOOR"):
            self.harness("--facts-sql", str(path))


class UxGateManifest(unittest.TestCase):
    def test_failed_ux_check_fails_gate_and_surfaces_ux_failures(self):
        res = changed(WAVE1_GOOD, "/work", "desktop-dark", ux={"ok": False, "failures": ["UX-01: prose block 52 words > 45"]})
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertFalse(metrics["ux_pass"])
            self.assertFalse(m["assert_ux_pass"])
            self.assertFalse(m["gate_pass"])
            self.assertEqual(m["ux_failures"], {"/work desktop-dark": ["UX-01: prose block 52 words > 45"]})
            self.assertEqual(H.exit_code("gate", m), 1)

    def test_passing_ux_check_keeps_gate_green(self):
        res = changed(WAVE1_GOOD, "/work", "desktop-dark", ux={"ok": True, "failures": []})
        tmp, _, metrics, m = run_manifest(WAVE1_GOOD, "gate", res=res)
        with tmp:
            self.assertTrue(metrics["ux_pass"] and m["assert_ux_pass"] and m["gate_pass"])
            self.assertEqual(m["ux_failures"], {})


class NoHomePaths(unittest.TestCase):
    FILES = ("scripts/realdata_visual_harness.py", "scripts/realdata_playwright.mjs", "scripts/test_realdata_visual_harness.py",
             "scripts/fixtures/realdata-harness-sample.sql", "docs/specs/0051-real-data-visual-verification-harness.md",
             "docs/runbooks/run-the-real-data-visual-harness.md", "services/web/src/components/LivingKnowledgeGraph.tsx",
             "services/web/src/lib/living-graph.ts", "services/web/tests/spec0051.test.ts")

    def test_no_file_of_the_harness_names_a_home_folder(self):
        for rel in self.FILES:
            with self.subTest(file=rel):
                text = (REPO / rel).read_text(encoding="utf-8")
                for prefix in HOME_PREFIXES:
                    self.assertFalse(prefix in text, f"{rel} names {prefix}")


if __name__ == "__main__":
    unittest.main()
