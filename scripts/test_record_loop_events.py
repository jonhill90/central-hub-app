"""Spec 0062: scripts/record_loop_events.py's pure parts, the checked-in recording's shape, and (when an interpreter with
loop-engine's dependencies is named in REALDATA_LOOP_ENGINE_PYTHON) that loop-engine still emits the same recording."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import record_loop_events as rec  # noqa: E402

# Spelled in parts, so this file does not hold the text it looks for.
PRIVATE = re.compile("|".join(["/Us" + "ers/", "/home/", "/private/", "/tmp/", "agent" + "-notebook", r"\.gem" + "ini",
                               r"ts\.net", r"\b10\.\d+\.\d+\.\d+\b", r"\b100\.\d+\.\d+\.\d+\b"]))


class PureParts(unittest.TestCase):
    def test_iso_writes_a_time_as_the_web_reader_does(self):
        self.assertEqual(rec.iso("2026-12-07T03:53:54.430723+00:00"), "2026-12-07T03:53:54.430723Z")
        self.assertIsNone(rec.iso(None))

    def test_comparable_drops_only_what_a_new_run_makes_anew(self):
        a = {"graphs_sha256": {"g": "1"}, "loop_engine_commit": "x",
             "runs": [{"run_id": "b", "status": "DELIVERED", "created_at": "t1", "receipt_sha256": "r1"},
                      {"run_id": "a", "status": "RUNNING", "created_at": "t1"}],
             "details": {"a": {"steps": [], "events": [{"kind": "agent_message", "created_at": "t",
                                                        "body": {"message_id": "m1", "direction": "in"}}]}}}
        b = json.loads(json.dumps(a))
        b["loop_engine_commit"] = "y"
        b["runs"][0]["created_at"], b["runs"][0]["receipt_sha256"] = "t2", "r2"
        b["details"]["a"]["events"][0]["body"]["message_id"] = "m2"
        b["runs"].reverse()
        self.assertEqual(rec.comparable(a), rec.comparable(b))
        b["runs"][0]["status"] = "FAILED"
        self.assertNotEqual(rec.comparable(a), rec.comparable(b))


class TheRecording(unittest.TestCase):
    data = json.loads(rec.OUT.read_text(encoding="utf-8"))

    def test_is_loop_engines_output_for_the_bundled_graphs_it_names(self):
        self.assertEqual(self.data["schema"], rec.SCHEMA)
        self.assertEqual(self.data["graphs_sha256"], {g: rec.sha256_file(rec.GRAPHS / g) for g, _, _ in rec.DRY_RUNS})
        ids = {r["run_id"] for r in self.data["runs"]}
        self.assertEqual(ids, {r for _, r, _ in rec.DRY_RUNS} | {"rec-lead", "rec-helper"})
        self.assertEqual(set(self.data["details"]), ids)

    def test_holds_judges_an_ask_a_parent_and_a_message_between_running_runs(self):
        runs = {r["run_id"]: r for r in self.data["runs"]}
        self.assertEqual(runs["rec-plan-decompose"]["status"], "PAUSED_ASK")
        self.assertEqual(runs["rec-helper"]["parent_run_id"], "rec-lead")
        verdicts = [s["verdict"] for d in self.data["details"].values() for s in d["steps"] if s["verdict"]]
        self.assertGreaterEqual(len(verdicts), 10)
        helper = [e["body"]["direction"] for e in self.data["details"]["rec-helper"]["events"] if e["kind"] == "agent_message"]
        self.assertEqual(helper, ["in", "ack"])
        self.assertTrue(all(r["receipt_sha256"] for r in self.data["runs"] if r["status"] == "DELIVERED"))
        # The live pair's receipt facts, written by the Dispatcher into loop.runtime_facts when each run delivered.
        facts = self.data["runtime_facts"]
        self.assertEqual(len(facts), 6)
        self.assertTrue(all(f["source"] == "runtime" and f["evidence"]["source_kind"] == "run_receipt"
                            and f["evidence"]["notes"] == "runtime fact asserted by loop-engine" for f in facts))

    def test_names_no_private_path_or_host(self):
        self.assertIsNone(PRIVATE.search(rec.OUT.read_text(encoding="utf-8")))


@unittest.skipUnless(os.environ.get("REALDATA_LOOP_ENGINE_PYTHON"),
                     "set REALDATA_LOOP_ENGINE_PYTHON to an interpreter with loop-engine's dependencies")
class RecordedAgain(unittest.TestCase):
    def test_loop_engine_still_emits_the_checked_in_recording(self):
        proc = subprocess.run([sys.executable, "-I", str(Path(rec.__file__)), "--check",
                               "--loop-engine-python", os.environ["REALDATA_LOOP_ENGINE_PYTHON"]],
                              capture_output=True, text=True, timeout=600)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)


if __name__ == "__main__":
    unittest.main()
