"""Unit and integration tests for scripts/starter_hub_migrate.py."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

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


def test_export_verify_dry_run_and_import_roundtrip(tmp_path: Path) -> None:
    src_db = tmp_path / "src.db"
    src_packs = tmp_path / "src_packs"
    bundle = tmp_path / "bundle"
    dst_db = tmp_path / "dst.db"
    dst_packs = tmp_path / "dst_packs"

    _create_sample_db(src_db)
    _create_sample_packs(src_packs)

    res = _run_cli("export", "--db", str(src_db), "--packs-dir", str(src_packs), "--out", str(bundle))
    assert res.returncode == 0, res.stdout + res.stderr
    exported = json.loads(res.stdout)
    assert exported["status"] == "ok"
    assert exported["table_counts"] == {"memories": 3, "settings": 1}
    assert exported["pack_file_count"] == 1

    res = _run_cli("verify", "--bundle", str(bundle))
    assert res.returncode == 0, res.stdout + res.stderr
    verified = json.loads(res.stdout)
    assert verified["status"] == "ok"
    assert verified["verified_files"] == 2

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
    assert res.returncode == 0, res.stdout + res.stderr
    dry = json.loads(res.stdout)
    assert dry["status"] == "dry_run"
    assert dry["dry_run"] is True
    assert not dst_db.exists()
    assert not dst_packs.exists()

    res = _run_cli(
        "import",
        "--bundle",
        str(bundle),
        "--target-db",
        str(dst_db),
        "--target-packs-dir",
        str(dst_packs),
    )
    assert res.returncode == 0, res.stdout + res.stderr
    imported = json.loads(res.stdout)
    assert imported["status"] == "ok"
    assert imported["imported_tables"] == {"memories": 3, "settings": 1}
    assert imported["imported_pack_files"] == 1

    conn = sqlite3.connect(str(dst_db))
    try:
        rows = conn.execute("SELECT content FROM memories ORDER BY id").fetchall()
    finally:
        conn.close()
    assert [r[0] for r in rows] == ["alpha-note", "beta-note", "gamma-note"]
    assert (dst_packs / "docker" / "pack.json").is_file()


def test_verify_rejects_sha256_tamper(tmp_path: Path) -> None:
    src_db = tmp_path / "src.db"
    bundle = tmp_path / "bundle"
    dst_db = tmp_path / "dst.db"

    _create_sample_db(src_db)
    res = _run_cli("export", "--db", str(src_db), "--out", str(bundle))
    assert res.returncode == 0

    # Tamper with exported manifest checksum
    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["files"]["starter.db"]["sha256"] = "0" * 64
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    res = _run_cli("verify", "--bundle", str(bundle))
    assert res.returncode == 1
    assert "sha256 mismatch" in json.loads(res.stdout)["error"]

    res = _run_cli("import", "--bundle", str(bundle), "--target-db", str(dst_db))
    assert res.returncode == 1
    assert not dst_db.exists()


@pytest.mark.parametrize("bad_path", ["../escape.txt", "/etc/passwd", "packs/../../evil.json"])
def test_verify_rejects_path_traversal(tmp_path: Path, bad_path: str) -> None:
    src_db = tmp_path / "src.db"
    bundle = tmp_path / "bundle"
    _create_sample_db(src_db)
    assert _run_cli("export", "--db", str(src_db), "--out", str(bundle)).returncode == 0

    manifest_path = bundle / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["files"][bad_path] = {"sha256": "0" * 64, "size": 0}
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    res = _run_cli("verify", "--bundle", str(bundle))
    assert res.returncode == 1
    err = json.loads(res.stdout)["error"]
    assert "traversal" in err or "invalid relative path" in err


def test_import_rejects_symlink_manifest_and_destinations_even_on_dry_run(tmp_path: Path) -> None:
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
    assert _run_cli("export", "--db", str(src_db), "--packs-dir", str(src_packs), "--out", str(bundle)).returncode == 0

    # Dry-run must catch symlink target_db
    res = _run_cli("import", "--bundle", str(bundle), "--target-db", str(link_db), "--dry-run")
    assert res.returncode == 1
    assert "symlink" in json.loads(res.stdout)["error"]

    # Dry-run must catch symlink target_packs_dir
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
    assert res.returncode == 1
    assert "symlink" in json.loads(res.stdout)["error"]
    assert not dst_db.exists()

    # Symlink manifest.json must be rejected by verify
    manifest_copy = tmp_path / "manifest_real.json"
    manifest_path = bundle / "manifest.json"
    manifest_copy.write_text(manifest_path.read_text(encoding="utf-8"), encoding="utf-8")
    manifest_path.unlink()
    manifest_path.symlink_to(manifest_copy)
    res = _run_cli("verify", "--bundle", str(bundle))
    assert res.returncode == 1
    assert "symlink" in json.loads(res.stdout)["error"]
