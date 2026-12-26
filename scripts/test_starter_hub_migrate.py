"""Unit and integration tests for scripts/starter_hub_migrate.py (stdlib unittest)."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "starter_hub_migrate.py"


def _create_sample_db(db_path: Path) -> None:
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute("CREATE TABLE memories (id INTEGER PRIMARY KEY, content TEXT NOT NULL)")
        conn.executemany(
            "INSERT INTO memories (content) VALUES (?)",
            [("alpha-note",), ("beta-note",), ("gamma-note",)],
        )
        conn.execute("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        conn.execute("INSERT INTO settings (key, value) VALUES (?, ?)", ("profile", "starter"))
        conn.commit()
    finally:
        conn.close()


def _create_sample_packs(packs_dir: Path) -> None:
    pack_a = packs_dir / "docker"
    pack_a.mkdir(parents=True)
    (pack_a / "pack.json").write_text(json.dumps({"id": "docker", "version": "1.0.0"}), encoding="utf-8")


def _run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True,
        text=True,
        check=False,
    )


class TestStarterHubMigrate(unittest.TestCase):
    def test_export_verify_dry_run_and_import_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td).resolve()
            src_db = tmp_path / "src.db"
            src_packs = tmp_path / "src_packs"
            bundle = tmp_path / "bundle"
            dst_db = tmp_path / "dst.db"
            dst_packs = tmp_path / "dst_packs"

            _create_sample_db(src_db)
            _create_sample_packs(src_packs)

            res = _run_cli("export", "--db", str(src_db), "--packs-dir", str(src_packs), "--out", str(bundle))
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            exported = json.loads(res.stdout)
            self.assertEqual(exported["status"], "ok")
            self.assertEqual(exported["table_counts"], {"memories": 3, "settings": 1})
            self.assertEqual(exported["pack_file_count"], 1)

            res = _run_cli("verify", "--bundle", str(bundle))
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            verified = json.loads(res.stdout)
            self.assertEqual(verified["status"], "ok")
            self.assertEqual(verified["verified_files"], 2)

            res = _run_cli(
                "import",
                "--bundle",
                str(bundle),
                "--target-db",
                str(dst_db),
                "--target-packs-dir",
                str(dst_packs),
                "--dry-run",
            )
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            dry = json.loads(res.stdout)
            self.assertEqual(dry["status"], "dry_run")
            self.assertTrue(dry["dry_run"])
            self.assertFalse(dst_db.exists())
            self.assertFalse(dst_packs.exists())

            res = _run_cli(
                "import",
                "--bundle",
                str(bundle),
                "--target-db",
                str(dst_db),
                "--target-packs-dir",
                str(dst_packs),
            )
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            imported = json.loads(res.stdout)
            self.assertEqual(imported["status"], "ok")
            self.assertEqual(imported["imported_tables"], {"memories": 3, "settings": 1})
            self.assertEqual(imported["imported_pack_files"], 1)

            conn = sqlite3.connect(str(dst_db))
            try:
                rows = conn.execute("SELECT content FROM memories ORDER BY id").fetchall()
            finally:
                conn.close()
            self.assertEqual([r[0] for r in rows], ["alpha-note", "beta-note", "gamma-note"])
            self.assertTrue((dst_packs / "docker" / "pack.json").is_file())

    def test_verify_rejects_sha256_tamper(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td).resolve()
            src_db = tmp_path / "src.db"
            bundle = tmp_path / "bundle"
            dst_db = tmp_path / "dst.db"

            _create_sample_db(src_db)
            res = _run_cli("export", "--db", str(src_db), "--out", str(bundle))
            self.assertEqual(res.returncode, 0)

            manifest_path = bundle / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["files"]["starter.db"]["sha256"] = "0" * 64
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            res = _run_cli("verify", "--bundle", str(bundle))
            self.assertEqual(res.returncode, 1)
            self.assertIn("sha256 mismatch", json.loads(res.stdout)["error"])

            res = _run_cli("import", "--bundle", str(bundle), "--target-db", str(dst_db))
            self.assertEqual(res.returncode, 1)
            self.assertFalse(dst_db.exists())

    def test_verify_rejects_path_traversal(self) -> None:
        for bad_path in ("../escape.txt", "/etc/passwd", "packs/../../evil.json"):
            with self.subTest(bad_path=bad_path), tempfile.TemporaryDirectory() as td:
                tmp_path = Path(td).resolve()
                src_db = tmp_path / "src.db"
                bundle = tmp_path / "bundle"
                _create_sample_db(src_db)
                self.assertEqual(_run_cli("export", "--db", str(src_db), "--out", str(bundle)).returncode, 0)

                manifest_path = bundle / "manifest.json"
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                manifest["files"][bad_path] = {"sha256": "0" * 64, "size": 0}
                manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

                res = _run_cli("verify", "--bundle", str(bundle))
                self.assertEqual(res.returncode, 1)
                err = json.loads(res.stdout)["error"]
                self.assertTrue("traversal" in err or "invalid relative path" in err, err)

    def test_import_rejects_symlink_manifest_and_destinations_even_on_dry_run(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td).resolve()
            src_db = tmp_path / "src.db"
            src_packs = tmp_path / "src_packs"
            bundle = tmp_path / "bundle"
            real_dst = tmp_path / "real_dst"
            real_dst.mkdir()
            link_db = tmp_path / "link.db"
            link_db.symlink_to(real_dst / "target.db")
            link_packs = tmp_path / "link_packs"
            link_packs.symlink_to(real_dst)

            _create_sample_db(src_db)
            _create_sample_packs(src_packs)
            self.assertEqual(
                _run_cli("export", "--db", str(src_db), "--packs-dir", str(src_packs), "--out", str(bundle)).returncode,
                0,
            )

            res = _run_cli("import", "--bundle", str(bundle), "--target-db", str(link_db), "--dry-run")
            self.assertEqual(res.returncode, 1)
            self.assertIn("symlink", json.loads(res.stdout)["error"])

            dst_db = tmp_path / "dst.db"
            res = _run_cli(
                "import",
                "--bundle",
                str(bundle),
                "--target-db",
                str(dst_db),
                "--target-packs-dir",
                str(link_packs),
                "--dry-run",
            )
            self.assertEqual(res.returncode, 1)
            self.assertIn("symlink", json.loads(res.stdout)["error"])
            self.assertFalse(dst_db.exists())

            manifest_copy = tmp_path / "manifest_real.json"
            manifest_path = bundle / "manifest.json"
            manifest_copy.write_text(manifest_path.read_text(encoding="utf-8"), encoding="utf-8")
            manifest_path.unlink()
            manifest_path.symlink_to(manifest_copy)
            res = _run_cli("verify", "--bundle", str(bundle))
            self.assertEqual(res.returncode, 1)
            self.assertIn("symlink", json.loads(res.stdout)["error"])

    def test_export_rejects_dangling_packs_symlink_and_import_rejects_file_ancestor(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td).resolve()
            src_db = tmp_path / "src.db"
            bundle = tmp_path / "bundle"
            dangling = tmp_path / "dangling_packs"
            dangling.symlink_to(tmp_path / "does_not_exist")
            _create_sample_db(src_db)

            res = _run_cli("export", "--db", str(src_db), "--packs-dir", str(dangling), "--out", str(bundle))
            self.assertEqual(res.returncode, 1)
            self.assertIn("symlink", json.loads(res.stdout)["error"])
            self.assertFalse((bundle / "starter.db").exists())

            self.assertEqual(_run_cli("export", "--db", str(src_db), "--out", str(bundle)).returncode, 0)
            blocking_file = tmp_path / "not_a_dir"
            blocking_file.write_text("x", encoding="utf-8")
            bad_db = blocking_file / "sub" / "dst.db"
            res = _run_cli("import", "--bundle", str(bundle), "--target-db", str(bad_db), "--dry-run")
            self.assertEqual(res.returncode, 1)
            self.assertIn("not a directory", json.loads(res.stdout)["error"])


if __name__ == "__main__":
    unittest.main()
