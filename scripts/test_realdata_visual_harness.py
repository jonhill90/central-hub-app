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
              "share_kind_other": 0, "visible_labels": 14, "label_overlap_ratio": 0.0}
HEALTHY = {"signed_in": True, "status": 200, "console_errors": 0, "page_errors": 0, "http_5xx": 0}
COUNTS = {"entities": 2, "evidence": 1, "facts": 3, "entity_to_entity_edges": 1, "active_facts": 3, "loop_rows": 0}


def results(graph: dict | None, **route) -> list[dict]:
    out = []
    for v in H.VIEWPORTS:
        for r in H.ROUTES:
            name = f"{v['name']}{'-home' if r == '/' else r.replace('/', '-')}.png"
            row = {**HEALTHY, "route": r, "viewport": v["name"], "screenshot": name, "screenshot_full": name.replace(".png", "-full.png")}
            if r == "/facts":
                row["graph"] = graph
            out.append({**row, **route})
    return out


def run_manifest(graph: dict | None, run_mode: str, **route):
    """A manifest from made-up results, with real PNG files on disk so their sha256 is read back."""
    tmp = tempfile.TemporaryDirectory()
    out = Path(tmp.name)
    res = results(graph, **route)
    shots = []
    for r in res:
        for key in ("screenshot", "screenshot_full"):
            (out / r[key]).write_bytes(f"png {r[key]}".encode())
            shots.append({"file": r[key], "route": r["route"], "viewport": r["viewport"]})
    metrics = H.build_metrics(res, COUNTS)
    (out / "metrics.json").write_text(json.dumps(metrics))
    manifest = H.build_manifest(out=out, metrics=metrics, facts_sql=FIXTURE, facts_sha256=H.sha256_file(FIXTURE),
                                db_counts=COUNTS, header=H.header_counts(FIXTURE.read_text()), git={"sha": "abc", "dirty": False},
                                run_mode=run_mode, pg_version="16.16", shots=shots, timestamp="2026-12-06T00:00:00Z")
    return tmp, out, metrics, manifest


class Manifest(unittest.TestCase):
    def test_binds_the_dump_and_every_png_by_sha256(self):
        tmp, out, _, m = run_manifest(STICK_FIGURES, "baseline")
        with tmp:
            self.assertEqual(m["facts_sql_sha256"], hashlib.sha256(FIXTURE.read_bytes()).hexdigest())
            self.assertEqual(len(m["screenshots"]), 2 * len(H.ROUTES) * len(H.VIEWPORTS))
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
