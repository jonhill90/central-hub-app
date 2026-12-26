#!/usr/bin/env python3
"""Starter Hub self-migration CLI (standard library only).

Implements export -> sha256 manifest -> verify -> import for a Starter Hub
local SQLite database and pack configuration directory.

Usage:
  python3 scripts/starter_hub_migrate.py export --db starter.db --packs-dir packs --out bundle/
  python3 scripts/starter_hub_migrate.py verify --bundle bundle/
  python3 scripts/starter_hub_migrate.py import --bundle bundle/ --target-db new.db --target-packs-dir new_packs/ [--dry-run]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

MANIFEST_SCHEMA_VERSION = "1"
MANIFEST_FILENAME = "manifest.json"
BUNDLE_DB_RELPATH = "starter.db"
BUNDLE_PACKS_DIRNAME = "packs"
CHUNK_SIZE = 65536


class MigrationError(Exception):
    """Raised when export, verification, or import fails closed."""


def _sha256_file(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as handle:
        while chunk := handle.read(CHUNK_SIZE):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def _safe_relpath(raw: str) -> PurePosixPath:
    if not raw or "\\" in raw:
        raise MigrationError(f"invalid relative path in manifest: {raw!r}")
    rel = PurePosixPath(raw)
    if rel.is_absolute() or ".." in rel.parts or any(part in ("", ".") for part in rel.parts):
        raise MigrationError(f"path traversal detected in manifest: {raw!r}")
    return rel


def _check_no_symlink_components(path: Path, label: str = "path") -> None:
    """Reject symlinks on the target path or any of its existing parent components."""
    candidate = path if path.is_absolute() else Path.cwd() / path
    cur = Path(candidate.anchor) if candidate.anchor else Path(".")
    for part in candidate.parts[1:] if candidate.anchor else candidate.parts:
        cur = cur / part
        if cur.is_symlink():
            raise MigrationError(f"symlink not allowed in {label}: {part!r}")


def _check_ancestors_are_dirs(path: Path, label: str) -> None:
    """Reject if any existing ancestor directory component is not a directory."""
    candidate = path if path.is_absolute() else Path.cwd() / path
    for anc in (candidate, *candidate.parents):
        if anc.exists() and not anc.is_dir():
            raise MigrationError(f"ancestor of {label} is not a directory: {anc.name!r}")


def _resolve_inside(root: Path, rel: PurePosixPath) -> Path:
    _check_no_symlink_components(root, "root directory")
    cur = root
    for part in rel.parts:
        cur = cur / part
        if cur.is_symlink():
            raise MigrationError(f"symlink not allowed in bundle/target path: {rel.as_posix()!r}")
    root_resolved = root.resolve()
    candidate = (root_resolved / Path(*rel.parts)).resolve()
    try:
        candidate.relative_to(root_resolved)
    except ValueError as exc:
        raise MigrationError(f"path escapes directory: {rel.as_posix()!r}") from exc
    return candidate


def _sqlite_table_counts(db_path: Path) -> dict[str, int]:
    uri = f"file:{db_path.resolve()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    try:
        rows = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).fetchall()
        counts: dict[str, int] = {}
        for (name,) in rows:
            quoted = '"' + name.replace('"', '""') + '"'
            counts[name] = int(conn.execute(f"SELECT COUNT(*) FROM {quoted}").fetchone()[0])
        return counts
    finally:
        conn.close()


def _sqlite_integrity_check(db_path: Path) -> None:
    uri = f"file:{db_path.resolve()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    try:
        row = conn.execute("PRAGMA integrity_check").fetchone()
    finally:
        conn.close()
    if not row or row[0] != "ok":
        raise MigrationError(f"sqlite integrity_check failed: {row[0] if row else 'empty'}")


def _backup_sqlite(src: Path, dst: Path) -> None:
    src_uri = f"file:{src.resolve()}?mode=ro"
    dst.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".migrate-", suffix=".db", dir=str(dst.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        with sqlite3.connect(src_uri, uri=True) as src_conn, sqlite3.connect(str(tmp_path)) as dst_conn:
            src_conn.backup(dst_conn)
        _sqlite_integrity_check(tmp_path)
        os.replace(tmp_path, dst)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def _collect_pack_files(packs_dir: Path) -> list[tuple[PurePosixPath, Path]]:
    if not packs_dir.exists():
        return []
    _check_no_symlink_components(packs_dir, "packs_dir")
    if not packs_dir.is_dir():
        raise MigrationError(f"packs_dir is not a directory: {packs_dir}")
    root = packs_dir.resolve()
    items: list[tuple[PurePosixPath, Path]] = []
    for entry in sorted(root.rglob("*")):
        if entry.is_symlink():
            raise MigrationError(f"refusing to export symlink in packs_dir: {entry.name}")
        if not entry.is_file():
            continue
        if entry.suffix not in {".json", ".yaml", ".yml", ".md"}:
            continue
        rel = PurePosixPath(entry.relative_to(root).as_posix())
        items.append((rel, entry))
    return items


def export_bundle(db_path: Path, packs_dir: Path | None, out_dir: Path) -> dict[str, Any]:
    """Export a Starter Hub SQLite DB and optional pack config into a checksummed bundle."""
    _check_no_symlink_components(db_path, "source database")
    if not db_path.is_file():
        raise MigrationError(f"source database not found: {db_path}")
    _sqlite_integrity_check(db_path)

    collected_pack_files: list[tuple[PurePosixPath, Path]] = []
    if packs_dir is not None:
        _check_no_symlink_components(packs_dir, "packs_dir")
        if packs_dir.is_symlink():
            raise MigrationError(f"symlink not allowed in packs_dir: {packs_dir.name!r}")
        collected_pack_files = _collect_pack_files(packs_dir)

    _check_no_symlink_components(out_dir, "output bundle directory")
    out_dir.mkdir(parents=True, exist_ok=True)
    bundle_db = out_dir / BUNDLE_DB_RELPATH
    _backup_sqlite(db_path, bundle_db)

    files_meta: dict[str, dict[str, Any]] = {}
    db_hash, db_size = _sha256_file(bundle_db)
    files_meta[BUNDLE_DB_RELPATH] = {"sha256": db_hash, "size": db_size}

    pack_files: list[str] = []
    for rel, src_file in collected_pack_files:
        bundle_rel = PurePosixPath(BUNDLE_PACKS_DIRNAME) / rel
        dst_file = _resolve_inside(out_dir, bundle_rel)
        dst_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_file, dst_file)
        digest, size = _sha256_file(dst_file)
        files_meta[bundle_rel.as_posix()] = {"sha256": digest, "size": size}
        pack_files.append(rel.as_posix())

    table_counts = _sqlite_table_counts(bundle_db)
    manifest: dict[str, Any] = {
        "schema_version": MANIFEST_SCHEMA_VERSION,
        "created_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "source_db_name": db_path.name,
        "table_counts": table_counts,
        "pack_file_count": len(pack_files),
        "files": files_meta,
    }
    manifest_path = out_dir / MANIFEST_FILENAME
    _check_no_symlink_components(manifest_path, "manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return {
        "action": "export",
        "status": "ok",
        "bundle_files": len(files_meta),
        "pack_file_count": len(pack_files),
        "table_counts": table_counts,
    }


def verify_bundle(bundle_dir: Path) -> dict[str, Any]:
    """Verify manifest integrity, SHA-256 checksums, path safety, and SQLite health."""
    if bundle_dir.is_symlink() or not bundle_dir.is_dir():
        raise MigrationError(f"bundle directory not found: {bundle_dir}")
    _check_no_symlink_components(bundle_dir, "bundle directory")
    manifest_path = bundle_dir / MANIFEST_FILENAME
    if manifest_path.is_symlink() or not manifest_path.is_file():
        raise MigrationError(f"manifest not found or symlink: {MANIFEST_FILENAME}")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise MigrationError(f"invalid manifest JSON: {exc}") from exc

    if not isinstance(manifest, dict):
        raise MigrationError("manifest must be a JSON object")
    if manifest.get("schema_version") != MANIFEST_SCHEMA_VERSION:
        raise MigrationError(f"unsupported manifest schema_version: {manifest.get('schema_version')!r}")

    files = manifest.get("files")
    if not isinstance(files, dict) or BUNDLE_DB_RELPATH not in files:
        raise MigrationError(f"manifest files must include {BUNDLE_DB_RELPATH!r}")

    for raw_rel, meta in sorted(files.items()):
        rel = _safe_relpath(raw_rel)
        if not isinstance(meta, dict) or not isinstance(meta.get("sha256"), str) or not isinstance(meta.get("size"), int):
            raise MigrationError(f"invalid manifest entry for {raw_rel!r}")
        target = _resolve_inside(bundle_dir, rel)
        if target.is_symlink() or not target.is_file():
            raise MigrationError(f"bundle file missing or symlink: {raw_rel!r}")
        actual_hash, actual_size = _sha256_file(target)
        if actual_size != meta["size"]:
            raise MigrationError(f"size mismatch for {raw_rel!r}: expected {meta['size']}, got {actual_size}")
        if actual_hash != meta["sha256"]:
            raise MigrationError(f"sha256 mismatch for {raw_rel!r}")

    bundle_db = _resolve_inside(bundle_dir, PurePosixPath(BUNDLE_DB_RELPATH))
    _sqlite_integrity_check(bundle_db)
    actual_counts = _sqlite_table_counts(bundle_db)
    expected_counts = manifest.get("table_counts")
    if isinstance(expected_counts, dict) and actual_counts != expected_counts:
        raise MigrationError(f"table count mismatch: expected {expected_counts}, got {actual_counts}")

    return {
        "action": "verify",
        "status": "ok",
        "verified_files": len(files),
        "table_counts": actual_counts,
        "manifest": manifest,
    }


def import_bundle(
    bundle_dir: Path,
    target_db: Path,
    target_packs_dir: Path | None,
    *,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Verify and import a Starter Hub bundle into target DB and pack config directory."""
    verification = verify_bundle(bundle_dir)
    manifest = verification["manifest"]
    files: dict[str, Any] = manifest["files"]

    pack_entries: list[tuple[PurePosixPath, PurePosixPath]] = []
    prefix = f"{BUNDLE_PACKS_DIRNAME}/"
    for raw_rel in sorted(files.keys()):
        if raw_rel.startswith(prefix):
            bundle_rel = _safe_relpath(raw_rel)
            pack_rel = _safe_relpath(raw_rel[len(prefix):])
            pack_entries.append((bundle_rel, pack_rel))

    # Pre-flight validation of ALL destination paths BEFORE any write (including during --dry-run).
    _check_no_symlink_components(target_db, "target_db")
    _check_ancestors_are_dirs(target_db.parent, "target_db")
    if target_db.exists() and target_db.is_dir():
        raise MigrationError(f"target_db is a directory: {target_db}")

    validated_pack_copies: list[tuple[Path, Path]] = []
    if target_packs_dir is not None:
        _check_no_symlink_components(target_packs_dir, "target_packs_dir")
        _check_ancestors_are_dirs(target_packs_dir, "target_packs_dir")
        if target_packs_dir.exists() and not target_packs_dir.is_dir():
            raise MigrationError(f"target_packs_dir is not a directory: {target_packs_dir}")
        for bundle_rel, pack_rel in pack_entries:
            src_file = _resolve_inside(bundle_dir, bundle_rel)
            dst_file = _resolve_inside(target_packs_dir, pack_rel)
            if dst_file.exists() and dst_file.is_dir():
                raise MigrationError(f"pack destination is a directory: {pack_rel.as_posix()!r}")
            parent = dst_file.parent
            while parent != target_packs_dir and parent != parent.parent:
                if parent.exists() and not parent.is_dir():
                    raise MigrationError(f"pack destination parent is not a directory: {pack_rel.as_posix()!r}")
                parent = parent.parent
            validated_pack_copies.append((src_file, dst_file))

    if dry_run:
        return {
            "action": "import",
            "status": "dry_run",
            "dry_run": True,
            "would_import_tables": verification["table_counts"],
            "would_import_pack_files": len(pack_entries),
        }

    copied_packs = 0
    if validated_pack_copies:
        assert target_packs_dir is not None
        target_packs_dir.mkdir(parents=True, exist_ok=True)
        for src_file, dst_file in validated_pack_copies:
            dst_file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_file, dst_file)
            copied_packs += 1

    bundle_db = _resolve_inside(bundle_dir, PurePosixPath(BUNDLE_DB_RELPATH))
    _backup_sqlite(bundle_db, target_db)
    imported_counts = _sqlite_table_counts(target_db)
    if imported_counts != verification["table_counts"]:
        raise MigrationError(
            f"post-import table count mismatch: expected {verification['table_counts']}, got {imported_counts}"
        )

    return {
        "action": "import",
        "status": "ok",
        "dry_run": False,
        "imported_tables": imported_counts,
        "imported_pack_files": copied_packs,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Starter Hub self-migration CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_export = sub.add_parser("export", help="Export Starter Hub SQLite DB and pack config into a bundle")
    p_export.add_argument("--db", required=True, type=Path, help="Source SQLite database path")
    p_export.add_argument("--packs-dir", type=Path, default=None, help="Optional packs configuration directory")
    p_export.add_argument("--out", required=True, type=Path, help="Output bundle directory")

    p_verify = sub.add_parser("verify", help="Verify a migration bundle manifest and checksums")
    p_verify.add_argument("--bundle", required=True, type=Path, help="Bundle directory to verify")

    p_import = sub.add_parser("import", help="Verify and import a migration bundle")
    p_import.add_argument("--bundle", required=True, type=Path, help="Bundle directory to import")
    p_import.add_argument("--target-db", required=True, type=Path, help="Destination SQLite database path")
    p_import.add_argument("--target-packs-dir", type=Path, default=None, help="Optional destination packs directory")
    p_import.add_argument("--dry-run", action="store_true", help="Validate and report plan without writing target")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    try:
        if args.command == "export":
            result = export_bundle(args.db, args.packs_dir, args.out)
        elif args.command == "verify":
            out = verify_bundle(args.bundle)
            result = {k: v for k, v in out.items() if k != "manifest"}
        elif args.command == "import":
            result = import_bundle(
                args.bundle,
                args.target_db,
                args.target_packs_dir,
                dry_run=bool(args.dry_run),
            )
        else:
            raise MigrationError(f"unknown command: {args.command}")
    except MigrationError as exc:
        print(json.dumps({"status": "error", "error": str(exc)}, sort_keys=True))
        return 1
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
