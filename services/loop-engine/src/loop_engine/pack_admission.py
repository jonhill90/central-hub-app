"""6-layer fail-closed admission gate for Central Hub Integration Packs (RB-0315).

Pure Python stdlib only (zero extra dependencies).

Layers:
  1. Schema & structural integrity (slug, semver, skill_path traversal jail,
     closed connector properties, D-0013 private host/IP/user-path leak guard).
  2. STD-0006 strict-FOSS SPDX allowlist + 4 Core Slots capability bounds
     (reject infra_claim with gitops_pr_only != True).
  3. Static security, secret & AST scanner (literal secrets, shell=True / eval /
     exec / os.system / __import__, curl|sh / wget|bash in SKILL.md, SSRF guard).
  4. Deterministic SHA-256 manifest digest (compute_pack_digest) and optional
     pinned digest_sha256 verification.
  5. Tiered runtime isolation classification (tier1-declarative,
     tier2-wasm-wasi, tier3-isolated-box).
  6. Quarantine status (admitted vs quarantined_draft) with structured violations.
"""

from __future__ import annotations

import ast
import hashlib
import ipaddress
import json
import re
import urllib.parse
from pathlib import Path
from typing import Any

STRICT_FOSS_LICENSES: frozenset[str] = frozenset({
    "MIT",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "GPL-2.0",
    "GPL-3.0",
    "LGPL-2.1",
    "LGPL-3.0",
    "MPL-2.0",
    "ISC",
    "Unlicense",
    "CC0-1.0",
    "AGPL-3.0",
    "AGPL-3.0-only",
    "AGPL-3.0-or-later",
})

ALLOWED_CONNECTOR_KEYS: frozenset[str] = frozenset({
    "mode",
    "read_only",
    "probe",
    "auth",
    "actions",
})

ALLOWED_CAPABILITY_KEYS: frozenset[str] = frozenset({
    "read_probe",
    "widget_render",
    "mcp_read_tool",
    "infra_claim_pr",
})

ALLOWED_INFRA_TARGETS: frozenset[str] = frozenset({
    "c1-helm",
    "proxmox-vm",
    "vps-compose",
})

ALLOWED_CORE_SLOTS: frozenset[str] = frozenset({
    "compute-provider",
    "screen-provider",
    "browser-zone",
    "identity-zone",
})

_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
_SEMVER_RE = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
    r"(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)
_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")

_PRIVATE_HOST_RE = re.compile(r"\b[A-Za-z0-9-]+\.ts\.net\b", re.I)
_PRIVATE_IP_RE = re.compile(
    r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b"
)
_USER_PATH_RE = re.compile(r"(?:/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+)")

_SECRET_LITERAL_RE = re.compile(
    r"(?:BEGIN [A-Z ]*PRIVATE KEY|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,})"
)
_PIPE_SHELL_RE = re.compile(
    r"\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:sh|bash|zsh)\b",
    re.I,
)

_METADATA_HOSTS: frozenset[str] = frozenset({
    "169.254.169.254",
    "fd00:ec2::254",
    "metadata.google.internal",
    "metadata.goog",
})


_METADATA_IPS = frozenset({
    ipaddress.ip_address("169.254.169.254"),
    ipaddress.ip_address("fd00:ec2::254"),
})
_NUMERIC_LABEL_RE = re.compile(r"^(?:0x[0-9a-f]+|0[0-7]+|[0-9]+)$")


def is_safe_probe_url(url: str) -> bool:
    """Reject cloud metadata endpoints, obfuscated numeric/octal/hex IPs, and link-local addresses (SSRF guard)."""
    parsed = urllib.parse.urlsplit(url)
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        return False
    if host in _METADATA_HOSTS:
        return False
    # Reject single-integer/hex or dotted-octal/hex obfuscated IPv4 hostnames.
    labels = host.split(".")
    if all(_NUMERIC_LABEL_RE.match(lbl) for lbl in labels):
        try:
            ip = ipaddress.ip_address(host)
        except ValueError:
            return False
        if ip in _METADATA_IPS or ip.is_link_local or ip.is_unspecified:
            return False
        return True
    try:
        ip = ipaddress.ip_address(host)
        if ip in _METADATA_IPS or ip.is_link_local or ip.is_unspecified:
            return False
    except ValueError:
        pass
    return True


_DIGEST_SKIP_DIRS: frozenset[str] = frozenset({"__pycache__", ".git"})
_DIGEST_SKIP_SUFFIXES: frozenset[str] = frozenset({".pyc", ".pyo"})


def compute_pack_digest(pack_dir: Path) -> str:
    """Compute a deterministic SHA-256 hex digest covering all regular pack files (including .py and .wasm)."""
    hasher = hashlib.sha256()
    if not pack_dir.is_dir():
        return hasher.hexdigest()
    entries: list[tuple[str, Path]] = []
    for fp in pack_dir.rglob("*"):
        if fp.is_symlink() or not fp.is_file():
            continue
        rel_parts = fp.relative_to(pack_dir).parts
        if any(part in _DIGEST_SKIP_DIRS for part in rel_parts):
            continue
        if fp.suffix.lower() in _DIGEST_SKIP_SUFFIXES:
            continue
        entries.append((fp.relative_to(pack_dir).as_posix(), fp))
    for rel, fp in sorted(entries, key=lambda item: item[0]):
        hasher.update(rel.encode("utf-8"))
        hasher.update(b"\x00")
        hasher.update(fp.read_bytes())
        hasher.update(b"\x00")
    return hasher.hexdigest()


def _scan_python_ast(py_path: Path) -> list[str]:
    violations: list[str] = []
    try:
        source = py_path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(py_path))
    except (OSError, SyntaxError) as exc:
        return [f"ast_parse_error:{py_path.name}:{exc.__class__.__name__}"]

    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            for kw in node.keywords:
                if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
                    violations.append(f"ast_shell_true:{py_path.name}:{node.lineno}")
            func = node.func
            if isinstance(func, ast.Name) and func.id in {"eval", "exec", "__import__"}:
                violations.append(f"ast_forbidden_call:{func.id}:{py_path.name}:{node.lineno}")
            elif (
                isinstance(func, ast.Attribute)
                and isinstance(func.value, ast.Name)
                and func.value.id == "os"
                and func.attr == "system"
            ):
                violations.append(f"ast_os_system:{py_path.name}:{node.lineno}")
    return violations


def _classify_isolation_tier(pack_dir: Path, data: dict[str, Any]) -> str:
    if data.get("core_slot") in {"screen-provider", "browser-zone", "compute-provider"}:
        return "tier3-isolated-box"
    if any(pack_dir.glob("*.wasm")):
        return "tier2-wasm-wasi"
    if any(pack_dir.glob("*.py")):
        return "tier3-isolated-box"
    return "tier1-declarative"


def evaluate_pack_admission(pack_dir: Path) -> dict[str, Any]:
    """Run all 6 fail-closed admission layers on a single pack directory."""
    violations: list[dict[str, str]] = []
    manifest_path = pack_dir / "pack.json"

    def add(layer: int, code: str, message: str) -> None:
        violations.append({"layer": f"L{layer}", "code": code, "message": message})

    if not manifest_path.is_file():
        add(1, "missing_manifest", f"Missing pack.json in {pack_dir.name}")
        return {
            "pack_id": pack_dir.name,
            "status": "quarantined_draft",
            "isolation_tier": "tier1-declarative",
            "digest_sha256": compute_pack_digest(pack_dir),
            "violations": violations,
        }

    try:
        raw_manifest = manifest_path.read_text(encoding="utf-8")
        data = json.loads(raw_manifest)
    except (OSError, ValueError) as exc:
        add(1, "invalid_json", f"Failed to parse pack.json: {exc}")
        return {
            "pack_id": pack_dir.name,
            "status": "quarantined_draft",
            "isolation_tier": "tier1-declarative",
            "digest_sha256": compute_pack_digest(pack_dir),
            "violations": violations,
        }

    if not isinstance(data, dict):
        add(1, "manifest_not_object", "pack.json root must be an object")
        return {
            "pack_id": pack_dir.name,
            "status": "quarantined_draft",
            "isolation_tier": "tier1-declarative",
            "digest_sha256": compute_pack_digest(pack_dir),
            "violations": violations,
        }

    pack_id = str(data.get("id") or pack_dir.name)

    # Layer 1: Schema & structural integrity + D-0013 hygiene
    if not _SLUG_RE.match(pack_id) or pack_id != pack_dir.name:
        add(1, "invalid_id", f"id '{pack_id}' must match slug regex and directory name '{pack_dir.name}'")
    version = str(data.get("version") or "")
    if not _SEMVER_RE.match(version):
        add(1, "invalid_version", f"version '{version}' is not valid semver")
    if data.get("schema_version") != "1":
        add(1, "invalid_schema_version", "schema_version must be '1'")
    connector = data.get("connector")
    if not isinstance(connector, dict):
        add(1, "missing_connector", "connector object is required")
    else:
        extra_conn = sorted(set(connector.keys()) - ALLOWED_CONNECTOR_KEYS)
        if extra_conn:
            add(1, "connector_additional_properties", f"unexpected connector keys: {extra_conn}")
    skill_path_raw = data.get("skill_path")
    if isinstance(skill_path_raw, str) and skill_path_raw:
        if skill_path_raw.startswith("/") or ".." in Path(skill_path_raw).parts:
            add(1, "skill_path_traversal", f"skill_path '{skill_path_raw}' must be a safe relative path")
    core_slot = data.get("core_slot")
    if core_slot is not None and core_slot not in ALLOWED_CORE_SLOTS:
        add(1, "invalid_core_slot", f"core_slot '{core_slot}' is not in {sorted(ALLOWED_CORE_SLOTS)}")

    # D-0013 check across manifest and SKILL.md
    text_blobs: list[tuple[str, str]] = [("pack.json", raw_manifest)]
    skill_file = pack_dir / "SKILL.md"
    if skill_file.is_file():
        text_blobs.append(("SKILL.md", skill_file.read_text(encoding="utf-8", errors="replace")))

    for fname, content in text_blobs:
        if _PRIVATE_HOST_RE.search(content):
            add(1, "d0013_private_host", f"{fname} contains a private tailnet hostname")
        if _PRIVATE_IP_RE.search(content):
            add(1, "d0013_private_ip", f"{fname} contains a private RFC1918/Tailscale IP")
        if _USER_PATH_RE.search(content):
            add(1, "d0013_user_path", f"{fname} contains a local user directory path")

    # Layer 2: STD-0006 strict-FOSS SPDX allowlist + 4 Core Slots capability bounds
    lic = str(data.get("license") or "")
    if lic not in STRICT_FOSS_LICENSES:
        add(2, "non_foss_license", f"license '{lic}' is not in STD-0006 strict-FOSS allowlist")

    caps = data.get("capabilities")
    if caps is not None:
        if not isinstance(caps, dict):
            add(2, "invalid_capabilities", "capabilities must be an object")
        else:
            extra_caps = sorted(set(caps.keys()) - ALLOWED_CAPABILITY_KEYS)
            if extra_caps:
                add(2, "capability_additional_properties", f"unexpected capability keys: {extra_caps}")

    infra_claim = data.get("infra_claim")
    if infra_claim is not None:
        if not isinstance(infra_claim, dict):
            add(2, "invalid_infra_claim", "infra_claim must be an object")
        else:
            if infra_claim.get("gitops_pr_only") is not True:
                add(2, "infra_claim_direct_mutation", "infra_claim.gitops_pr_only must be true")
            target = infra_claim.get("target")
            if target not in ALLOWED_INFRA_TARGETS:
                add(2, "invalid_infra_target", f"infra_claim.target '{target}' not in {sorted(ALLOWED_INFRA_TARGETS)}")

    # Layer 3: Static security, secret & AST scanner + SSRF guard
    for fname, content in text_blobs:
        if _SECRET_LITERAL_RE.search(content):
            add(3, "secret_literal", f"{fname} contains a literal secret or private key pattern")
        if fname == "SKILL.md" and _PIPE_SHELL_RE.search(content):
            add(3, "pipe_to_shell", f"{fname} contains curl/wget piped to shell")

    if isinstance(connector, dict):
        probe = connector.get("probe")
        if isinstance(probe, dict):
            probe_url = probe.get("url")
            if isinstance(probe_url, str) and probe_url and not probe_url.startswith("${"):
                if not is_safe_probe_url(probe_url):
                    add(3, "ssrf_unsafe_url", f"connector.probe.url '{probe_url}' failed SSRF guard")

    for py_path in sorted(pack_dir.glob("*.py")):
        for item in _scan_python_ast(py_path):
            add(3, "ast_violation", item)

    # Layer 4: Deterministic SHA-256 manifest digest
    computed_digest = compute_pack_digest(pack_dir)
    pinned_digest = data.get("digest_sha256")
    if pinned_digest is not None:
        if not isinstance(pinned_digest, str) or not _SHA256_RE.match(pinned_digest):
            add(4, "invalid_digest_format", "digest_sha256 must be a 64-char lowercase hex string")
        elif pinned_digest != computed_digest:
            add(4, "digest_mismatch", f"expected {pinned_digest}, computed {computed_digest}")

    # Layer 5: Tiered runtime isolation classification
    isolation_tier = _classify_isolation_tier(pack_dir, data)

    # Layer 6: Quarantine status
    status = "admitted" if not violations else "quarantined_draft"
    return {
        "pack_id": pack_id,
        "status": status,
        "isolation_tier": isolation_tier,
        "digest_sha256": computed_digest,
        "violations": violations,
    }


def evaluate_all_packs(packs_root: Path) -> list[dict[str, Any]]:
    """Evaluate every pack directory under packs_root (skipping schema/)."""
    results: list[dict[str, Any]] = []
    if not packs_root.is_dir():
        return results
    for entry in sorted(packs_root.iterdir()):
        if not entry.is_dir() or entry.name == "schema" or entry.name.startswith("."):
            continue
        results.append(evaluate_pack_admission(entry))
    return results
