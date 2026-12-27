"""Structural parity tests for policies/pack_admission.rego (RB-0315 Layer 2)."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

from loop_engine.pack_admission import (
    ALLOWED_CAPABILITY_KEYS,
    ALLOWED_CONNECTOR_KEYS,
    ALLOWED_CORE_SLOTS,
    ALLOWED_INFRA_TARGETS,
    STRICT_FOSS_LICENSES,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
REGO_PATH = REPO_ROOT / "policies" / "pack_admission.rego"

_PRIVATE_HOST_RE = re.compile(r"\b[A-Za-z0-9-]+\.ts\.net\b", re.I)
_PRIVATE_IP_RE = re.compile(
    r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b"
)
_USER_PATH_RE = re.compile(r"(?:/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+)")


def _load_rego() -> str:
    assert REGO_PATH.is_file(), f"Missing OPA policy at {REGO_PATH}"
    return REGO_PATH.read_text(encoding="utf-8")


def test_rego_header_and_core_rules() -> None:
    text = _load_rego()
    assert text.startswith("package central_hub.pack_admission\n")
    assert "import rego.v1" in text
    assert "default allow := false" in text
    assert "allow if {" in text
    assert "deny contains msg if {" in text
    assert 'status := "admitted" if {' in text
    assert 'else := "quarantined_draft"' in text
    assert "isolation_tier :=" in text


@pytest.mark.parametrize(
    "name,values",
    [
        ("STRICT_FOSS_LICENSES", STRICT_FOSS_LICENSES),
        ("ALLOWED_CONNECTOR_KEYS", ALLOWED_CONNECTOR_KEYS),
        ("ALLOWED_CAPABILITY_KEYS", ALLOWED_CAPABILITY_KEYS),
        ("ALLOWED_INFRA_TARGETS", ALLOWED_INFRA_TARGETS),
        ("ALLOWED_CORE_SLOTS", ALLOWED_CORE_SLOTS),
    ],
)
def test_rego_allowlist_parity(name: str, values: frozenset[str]) -> None:
    text = _load_rego()
    missing = sorted(v for v in values if f'"{v}"' not in text)
    assert not missing, f"pack_admission.rego missing {name} entries: {missing}"


def test_rego_balanced_braces() -> None:
    text = _load_rego()
    # Strip # comments and string literals ("..." and `...`) before counting braces.
    stripped = re.sub(r'#[^\n]*|"(?:\\.|[^"\\])*"|`[^`]*`', "", text)
    depth = 0
    for ch in stripped:
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            assert depth >= 0, "Unmatched closing brace in pack_admission.rego"
    assert depth == 0, f"Unbalanced braces in pack_admission.rego (depth={depth})"


def test_rego_no_d0013_leaks() -> None:
    text = _load_rego()
    assert not _PRIVATE_HOST_RE.search(text), "Private tailnet hostname leaked in pack_admission.rego"
    assert not _PRIVATE_IP_RE.search(text), "Private RFC1918/Tailscale IP leaked in pack_admission.rego"
    assert not _USER_PATH_RE.search(text), "Local user path leaked in pack_admission.rego"


def test_opa_check_if_installed() -> None:
    opa_bin = shutil.which("opa")
    if opa_bin is None:
        pytest.skip("opa binary not installed")
    proc = subprocess.run(
        [opa_bin, "check", "--strict", str(REGO_PATH)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"opa check failed:\n{proc.stdout}\n{proc.stderr}"
