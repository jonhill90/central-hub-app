"""Tests for the pure-stdlib platform central-hub D-0070 ontology.json -> RDF/Turtle exporter and offline CLI gate."""

from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import SERVICE

SCRIPT = SERVICE / "scripts" / "export_ontology_ttl.py"
ONTOLOGY_JSON = SERVICE / "schemas" / "ontology.json"

PRIVATE_LEAK_RE = re.compile(
    r"(BEGIN [A-Z ]*PRIVATE KEY|ts\.net|\b100\.[0-9]+\.[0-9]+\.[0-9]+\b|\b10\.[0-9]+\.[0-9]+\.[0-9]+\b|/Users/|/home/[a-z])",
    re.IGNORECASE,
)
ALLOWED_IRI_PREFIXES = (
    "https://example.com/central-hub/ontology#",
    "http://www.w3.org/2002/07/owl#",
    "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
    "http://www.w3.org/2000/01/rdf-schema#",
    "http://www.w3.org/2001/XMLSchema#",
)


def _load_exporter():
    spec = importlib.util.spec_from_file_location("export_ontology_ttl", SCRIPT)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


EXPORTER = _load_exporter()


def _real_ontology() -> dict:
    return json.loads(ONTOLOGY_JSON.read_text(encoding="utf-8"))


def _run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-I", str(SCRIPT), *args],
        capture_output=True,
        text=True,
        check=False,
    )


# --- Determinism and CLI modes -----------------------------------------------------------------------------------------


def test_deterministic_byte_identical_output_on_real_ontology(tmp_path: Path):
    out_a = tmp_path / "a.ttl"
    out_b = tmp_path / "b.ttl"

    res_a = _run_cli("--in", str(ONTOLOGY_JSON), "--out", str(out_a))
    res_b = _run_cli("--in", str(ONTOLOGY_JSON), "--out", str(out_b))
    res_stdout = _run_cli("--in", str(ONTOLOGY_JSON))

    assert res_a.returncode == 0, res_a.stderr
    assert res_b.returncode == 0, res_b.stderr
    assert res_stdout.returncode == 0, res_stdout.stderr

    bytes_a = out_a.read_bytes()
    bytes_b = out_b.read_bytes()
    assert bytes_a == bytes_b
    assert bytes_a == res_stdout.stdout.encode("utf-8")
    assert hashlib.sha256(bytes_a).hexdigest() == hashlib.sha256(bytes_b).hexdigest()

    # --check exits 0 when byte-identical, 1 when modified or missing.
    assert _run_cli("--in", str(ONTOLOGY_JSON), "--check", str(out_a)).returncode == 0
    out_a.write_text(out_a.read_text(encoding="utf-8") + "# drift\n", encoding="utf-8")
    assert _run_cli("--in", str(ONTOLOGY_JSON), "--check", str(out_a)).returncode == 1
    assert _run_cli("--in", str(ONTOLOGY_JSON), "--check", str(tmp_path / "missing.ttl")).returncode == 1


def test_check_mode_rejects_crlf_line_endings(tmp_path: Path):
    out_path = tmp_path / "ontology.ttl"
    assert _run_cli("--in", str(ONTOLOGY_JSON), "--out", str(out_path)).returncode == 0
    crlf_bytes = out_path.read_bytes().replace(b"\n", b"\r\n")
    out_path.write_bytes(crlf_bytes)
    res = _run_cli("--in", str(ONTOLOGY_JSON), "--check", str(out_path))
    assert res.returncode == 1, f"expected exit 1 on CRLF mismatch, got {res.returncode}"


def test_input_order_independence():
    data = _real_ontology()
    shuffled = copy.deepcopy(data)
    shuffled["entity_kinds"].reverse()
    shuffled["predicates"].reverse()
    shuffled["evidence_kinds"].reverse()
    shuffled["trust_grades"].reverse()
    shuffled["rules"].reverse()
    for pred in shuffled["predicates"]:
        if isinstance(pred["domain"], list):
            pred["domain"].reverse()
        if isinstance(pred["range"]["entity_kinds"], list):
            pred["range"]["entity_kinds"].reverse()

    assert EXPORTER.export_ontology_ttl(data) == EXPORTER.export_ontology_ttl(shuffled)


# --- Turtle syntax, coverage, zero blank nodes, and D-0013 public hygiene ---------------------------------------------


def test_turtle_syntax_invariants_and_coverage():
    data = _real_ontology()
    ttl = EXPORTER.export_ontology_ttl(data)

    # Required prefixes including public-repo-safe ch: namespace.
    assert "@prefix ch: <https://example.com/central-hub/ontology#> ." in ttl
    for prefix in ("owl", "rdf", "rdfs", "xsd"):
        assert f"@prefix {prefix}: <" in ttl

    # Zero private domains, IPs, host paths, or private keys (D-0013), and every IRI is in the public allowlist.
    assert PRIVATE_LEAK_RE.search(ttl) is None
    for iri in re.findall(r"<(https?://[^>]+)>", ttl):
        assert iri.startswith(ALLOWED_IRI_PREFIXES), f"unexpected IRI namespace: {iri}"

    # Zero anonymous blank nodes (no _: labels, no owl:unionOf, no [...] or (...) blank-node syntax).
    non_comment_lines = [line for line in ttl.splitlines() if line.strip() and not line.lstrip().startswith("#")]
    for line in non_comment_lines:
        assert "_:" not in line, f"anonymous blank node found: {line}"
        assert "owl:unionOf" not in line, f"owl:unionOf blank-node trap found: {line}"
        # Strip quoted literals before checking structural brackets/parens.
        stripped = re.sub(r'"(?:\\.|[^"\\])*"', '""', line)
        assert "[" not in stripped and "]" not in stripped, f"blank-node bracket found: {line}"
        assert "(" not in stripped and ")" not in stripped, f"RDF list paren found: {line}"

    # Every non-prefix statement block has balanced ';' continuations ending in '.'.
    blocks = [
        block.strip()
        for block in ttl.split("\n\n")
        if any(line.strip() and not line.lstrip().startswith("#") for line in block.splitlines())
    ]
    assert len(blocks) >= 10
    for block in blocks:
        active = [line.rstrip() for line in block.splitlines() if line.strip() and not line.lstrip().startswith("#")]
        if all(line.startswith("@prefix ") for line in active):
            for line in active:
                assert line.endswith(" ."), f"malformed @prefix line: {line}"
            continue
        for line in active[:-1]:
            assert line.endswith(" ;"), f"expected ';' continuation in block line: {line}"
        assert active[-1].endswith(" ."), f"expected '.' terminator in block line: {active[-1]}"

    # Coverage of real ontology.json v2.0 entities, predicates, functional properties, grades, evidence, rules.
    for kind in data["entity_kinds"]:
        assert f'rdfs:label "{kind["kind"]}"' in ttl
    for pred in data["predicates"]:
        assert f"ch:{pred['predicate']} a " in ttl
        if pred["single_valued"]:
            assert re.search(rf"^ch:{re.escape(pred['predicate'])} a [^;]*owl:FunctionalProperty", ttl, re.M)
    for grade in data["trust_grades"]:
        assert f'rdfs:label "{grade["grade"]}"' in ttl
    for ev in data["evidence_kinds"]:
        assert f'rdfs:label "{ev["kind"]}"' in ttl
    for rule in data["rules"]:
        assert f"ch:Rule{rule['id']} a owl:NamedIndividual, ch:OntologyRule" in ttl


# --- Negative cases fail closed (exit 2) ------------------------------------------------------------------------------


def _write_and_expect_exit_2(tmp_path: Path, name: str, payload: str | dict, match: str) -> None:
    path = tmp_path / name
    if isinstance(payload, str):
        path.write_text(payload, encoding="utf-8")
    else:
        path.write_text(json.dumps(payload), encoding="utf-8")
    res = _run_cli("--in", str(path))
    assert res.returncode == 2, f"expected exit 2, got {res.returncode}; stdout={res.stdout!r} stderr={res.stderr!r}"
    assert res.stdout == ""
    assert match.lower() in res.stderr.lower(), f"expected {match!r} in stderr: {res.stderr!r}"


def test_negative_duplicate_entity_kind_fails_closed(tmp_path: Path):
    bad = _real_ontology()
    bad["entity_kinds"].append(copy.deepcopy(bad["entity_kinds"][0]))
    _write_and_expect_exit_2(tmp_path, "dup_kind.json", bad, "duplicate entity kind")


def test_negative_duplicate_predicate_fails_closed(tmp_path: Path):
    bad = _real_ontology()
    bad["predicates"].append(copy.deepcopy(bad["predicates"][0]))
    _write_and_expect_exit_2(tmp_path, "dup_pred.json", bad, "duplicate predicate")


def test_negative_broken_domain_endpoint_fails_closed(tmp_path: Path):
    bad = _real_ontology()
    bad["predicates"][0]["domain"].append("ghost-kind")
    _write_and_expect_exit_2(tmp_path, "bad_domain.json", bad, "unknown target 'ghost-kind'")


def test_negative_broken_range_endpoint_fails_closed(tmp_path: Path):
    bad = _real_ontology()
    bad["predicates"][0]["range"]["entity_kinds"].append("phantom-kind")
    _write_and_expect_exit_2(tmp_path, "bad_range.json", bad, "unknown target 'phantom-kind'")


def test_negative_broken_dependency_predicate_fails_closed(tmp_path: Path):
    bad = _real_ontology()
    bad["dependency_predicates"].append("not_a_predicate")
    _write_and_expect_exit_2(tmp_path, "bad_dep.json", bad, "unknown target 'not_a_predicate'")


def test_negative_broken_trust_grade_evidence_fails_closed(tmp_path: Path):
    bad = _real_ontology()
    bad["trust_grades"][0]["evidence_kinds"].append("rumor")
    _write_and_expect_exit_2(tmp_path, "bad_ev.json", bad, "unknown target 'rumor'")


def test_negative_empty_description_fails_closed(tmp_path: Path):
    bad = _real_ontology()
    bad["entity_kinds"][0]["description"] = "   "
    _write_and_expect_exit_2(tmp_path, "empty_desc.json", bad, "non-empty string")


def test_negative_empty_range_fails_closed(tmp_path: Path):
    bad = _real_ontology()
    bad["predicates"][0]["range"] = {"entity_kinds": [], "scalar": False}
    _write_and_expect_exit_2(tmp_path, "empty_range.json", bad, "must allow scalar values or at least one entity kind")


def test_negative_duplicate_json_key_fails_closed(tmp_path: Path):
    raw = ONTOLOGY_JSON.read_text(encoding="utf-8")
    # Inject a duplicate top-level "version" key in raw JSON text.
    mutated = raw.replace('"version": "2.0"', '"version": "2.0", "version": "2.0"', 1)
    assert mutated != raw
    _write_and_expect_exit_2(tmp_path, "dup_json_key.json", mutated, "duplicate json key")


def test_negative_trailing_newline_in_id_fails_closed(tmp_path: Path):
    bad = _real_ontology()
    bad["entity_kinds"][0]["kind"] = "system\n"
    _write_and_expect_exit_2(tmp_path, "newline_kind.json", bad, "control or surrogate")


def test_negative_invalid_json_and_missing_file_fail_closed(tmp_path: Path):
    _write_and_expect_exit_2(tmp_path, "broken.json", "{not valid json", "invalid json")
    _write_and_expect_exit_2(tmp_path, "array.json", "[]", "json object")
    res = _run_cli("--in", str(tmp_path / "does_not_exist.json"))
    assert res.returncode == 2
    assert "cannot read" in res.stderr.lower()


# --- Optional live CLI integration (runs when open-ontologies / oo-cert are on PATH, e.g. Linux CI) -------------------


def test_open_ontologies_cli_integration(tmp_path: Path):
    oo_bin = shutil.which("open-ontologies")
    if oo_bin is None:
        if os.environ.get("OO_REQUIRE_CLI") == "1":
            pytest.fail("OO_REQUIRE_CLI=1 but open-ontologies binary is not on PATH")
        pytest.skip("open-ontologies CLI not installed on PATH (offline Linux CI runs this gate)")

    ttl_path = tmp_path / "ontology.ttl"
    assert _run_cli("--in", str(ONTOLOGY_JSON), "--out", str(ttl_path)).returncode == 0

    store_dir = tmp_path / "store"
    cert_dir = tmp_path / "cert"
    env = {**os.environ, "OPEN_ONTOLOGIES_STORAGE_MODE": "persistent"}

    # 1. Valid Turtle passes validate, lint (0 issues), defects (0 defects), load, and owl-rl reasoning.
    val = subprocess.run(
        [oo_bin, "--no-connect", "--data-dir", str(store_dir), "validate", str(ttl_path)],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert val.returncode == 0, val.stdout + val.stderr
    val_json = json.loads(val.stdout)
    assert val_json.get("ok") is True and val_json.get("triples", 0) > 0

    defects = subprocess.run(
        [oo_bin, "--no-connect", "--data-dir", str(tmp_path / "defects-store"), "defects", str(ttl_path)],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert defects.returncode == 0, defects.stdout + defects.stderr
    assert json.loads(defects.stdout).get("defect_count") == 0

    lint = subprocess.run(
        [oo_bin, "--no-connect", "--data-dir", str(tmp_path / "lint-store"), "lint", str(ttl_path)],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert lint.returncode == 0, lint.stdout + lint.stderr
    assert json.loads(lint.stdout).get("issue_count") == 0

    load = subprocess.run(
        [oo_bin, "--no-connect", "--data-dir", str(store_dir), "load", str(ttl_path)],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert load.returncode == 0, load.stdout + load.stderr

    reason = subprocess.run(
        [
            oo_bin,
            "--no-connect",
            "--data-dir",
            str(store_dir),
            "reason",
            "--profile",
            "owl-rl",
            "--certificate",
            str(cert_dir),
        ],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert reason.returncode == 0, reason.stdout + reason.stderr
    reason_json = json.loads(reason.stdout)
    assert reason_json.get("fixpoint_reached") is True
    assert reason_json["certificate"]["derivations"] > 0

    # 2. If oo-cert Lean checker is present on PATH (Linux x86_64 CI), verify the emitted certificate
    #    AND prove a forged derivation (mutated conclusion IRI on a real TSV row) fails soundness (exit 1).
    oo_cert_bin = shutil.which("oo-cert")
    if oo_cert_bin is not None:
        cert = subprocess.run(
            [oo_cert_bin, str(cert_dir / "asserted.tsv"), str(cert_dir / "derivations.tsv")],
            capture_output=True,
            text=True,
            check=False,
        )
        assert cert.returncode == 0, cert.stdout + cert.stderr
        cert_json = json.loads(cert.stdout)
        assert cert_json.get("ok") is True
        assert cert_json.get("theorem") == "OOCert.certificate_sound"

        deriv_lines = (cert_dir / "derivations.tsv").read_text(encoding="utf-8").splitlines()
        cols = deriv_lines[0].split("\t")
        assert len(cols) >= 4
        cols[1] = "<https://example.com/central-hub/ontology#ForgedConclusionSubject>"
        forged_path = tmp_path / "forged-derivations.tsv"
        forged_path.write_text("\n".join(["\t".join(cols), *deriv_lines[1:]]) + "\n", encoding="utf-8")
        forged = subprocess.run(
            [oo_cert_bin, str(cert_dir / "asserted.tsv"), str(forged_path)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert forged.returncode == 1, f"expected oo-cert soundness rejection (rc=1), got rc={forged.returncode}"
        assert json.loads(forged.stdout).get("ok") is False
    elif os.environ.get("OO_REQUIRE_CERT") == "1":
        pytest.fail("OO_REQUIRE_CERT=1 but oo-cert binary is not on PATH")

    # 3. Negative broken-Turtle fixture (valid prefixes, malformed ';;;' syntax) MUST fail non-zero.
    broken = tmp_path / "broken.ttl"
    broken.write_text(
        "@prefix ch: <https://example.com/central-hub/ontology#> .\n"
        "@prefix owl: <http://www.w3.org/2002/07/owl#> .\n"
        "ch:Broken a owl:Class ;;;\n",
        encoding="utf-8",
    )
    bad_val = subprocess.run(
        [oo_bin, "--no-connect", "--data-dir", str(store_dir), "validate", str(broken)],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert bad_val.returncode != 0, "broken Turtle fixture unexpectedly passed validate"
