#!/usr/bin/env python3
"""Deterministic pure-stdlib converter from Central Hub's ontology.json (platform central-hub D-0070) to RDF/Turtle.

    python3 -I services/loop-engine/scripts/export_ontology_ttl.py
    python3 -I services/loop-engine/scripts/export_ontology_ttl.py --out /tmp/ontology.ttl
    python3 -I services/loop-engine/scripts/export_ontology_ttl.py --check /tmp/ontology.ttl

Reads services/loop-engine/schemas/ontology.json (by default), validates internal ontology
invariants (unique IDs, valid domain/range/dependency/evidence endpoints, non-empty labels and
descriptions), and emits deterministic sorted RDF/Turtle using named IRIs only (zero anonymous
blank nodes, zero private domains per D-0013). Standard library only.

Exit codes:
  0  Success (or --check matched byte-for-byte)
  1  --check target file is missing or differs from generated Turtle
  2  Malformed input JSON, ontology invariant violation, or CLI usage error
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any

DEFAULT_INPUT = Path(__file__).resolve().parents[1] / "schemas" / "ontology.json"
NAMESPACE = "https://example.com/central-hub/ontology#"

KIND_RE = re.compile(r"^[a-z][a-z-]{0,15}$")
IDENT_RE = re.compile(r"^[a-z][a-z_]{0,31}$")
RULE_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,31}$")


class OntologyError(ValueError):
    """Raised when ontology.json violates structural or semantic invariants."""


def _pascal_case(raw: str) -> str:
    parts = [p for p in re.split(r"[-_]+", raw) if p]
    if not parts:
        raise OntologyError(f"cannot convert identifier to PascalCase: {raw!r}")
    return "".join(p[:1].upper() + p[1:] for p in parts)


def _kind_iri(kind: str) -> str:
    return f"ch:{_pascal_case(kind)}"


def _predicate_iri(name: str) -> str:
    return f"ch:{name}"


def _domain_class_iri(predicate_name: str) -> str:
    return f"ch:{_pascal_case(predicate_name)}Domain"


def _range_class_iri(predicate_name: str) -> str:
    return f"ch:{_pascal_case(predicate_name)}Range"


def _grade_iri(grade: str) -> str:
    return f"ch:TrustGrade{_pascal_case(grade)}"


def _evidence_iri(kind: str) -> str:
    return f"ch:EvidenceKind{_pascal_case(kind)}"


def _rule_iri(rule_id: str) -> str:
    return f"ch:Rule{rule_id}"


def _ttl_string(value: str) -> str:
    escaped = (
        value.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
    )
    return f'"{escaped}"'


def _require_non_empty_text(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise OntologyError(f"{label} must be a non-empty string")
    if any(unicodedata.category(ch) in ("Cc", "Cs") for ch in value):
        raise OntologyError(f"{label} contains control or surrogate characters")
    return value


def _require_unique_list_of_strings(
    value: Any,
    label: str,
    allowed: set[str],
    *,
    allow_empty: bool = False,
) -> list[str]:
    if not isinstance(value, list):
        raise OntologyError(f"{label} must be a list of strings")
    if not allow_empty and not value:
        raise OntologyError(f"{label} must not be empty")
    seen: set[str] = set()
    out: list[str] = []
    for idx, item in enumerate(value):
        if not isinstance(item, str) or not item.strip():
            raise OntologyError(f"{label}[{idx}] must be a non-empty string")
        if item in seen:
            raise OntologyError(f"{label} contains duplicate entry {item!r}")
        if item not in allowed:
            raise OntologyError(f"{label} references unknown target {item!r}")
        seen.add(item)
        out.append(item)
    return out


def validate_ontology_data(data: Any) -> dict[str, Any]:
    """Validate ontology.json structure and cross-references. Raises OntologyError on any defect."""
    if not isinstance(data, dict):
        raise OntologyError("ontology root must be a JSON object")

    fmt = _require_non_empty_text(data.get("format"), "format")
    version = _require_non_empty_text(data.get("version"), "version")

    raw_kinds = data.get("entity_kinds")
    if not isinstance(raw_kinds, list) or not raw_kinds:
        raise OntologyError("entity_kinds must be a non-empty list")
    entity_kinds: list[dict[str, str]] = []
    seen_kinds: set[str] = set()
    seen_kind_iris: set[str] = set()
    for idx, entry in enumerate(raw_kinds):
        if not isinstance(entry, dict):
            raise OntologyError(f"entity_kinds[{idx}] must be an object")
        kind = _require_non_empty_text(entry.get("kind"), f"entity_kinds[{idx}].kind")
        if not KIND_RE.fullmatch(kind):
            raise OntologyError(f"entity_kinds[{idx}].kind {kind!r} does not match {KIND_RE.pattern}")
        if kind in seen_kinds:
            raise OntologyError(f"duplicate entity kind {kind!r}")
        iri = _kind_iri(kind)
        if iri in seen_kind_iris:
            raise OntologyError(f"entity kind IRI collision for {kind!r} ({iri})")
        desc = _require_non_empty_text(entry.get("description"), f"entity_kinds[{idx}].description")
        seen_kinds.add(kind)
        seen_kind_iris.add(iri)
        entity_kinds.append({"kind": kind, "description": desc})

    raw_predicates = data.get("predicates")
    if not isinstance(raw_predicates, list) or not raw_predicates:
        raise OntologyError("predicates must be a non-empty list")
    predicates: list[dict[str, Any]] = []
    seen_preds: set[str] = set()
    for idx, entry in enumerate(raw_predicates):
        if not isinstance(entry, dict):
            raise OntologyError(f"predicates[{idx}] must be an object")
        pred = _require_non_empty_text(entry.get("predicate"), f"predicates[{idx}].predicate")
        if not IDENT_RE.fullmatch(pred):
            raise OntologyError(f"predicates[{idx}].predicate {pred!r} does not match {IDENT_RE.pattern}")
        if pred in seen_preds:
            raise OntologyError(f"duplicate predicate {pred!r}")
        desc = _require_non_empty_text(entry.get("description"), f"predicates[{idx}].description")
        single_valued = entry.get("single_valued")
        if not isinstance(single_valued, bool):
            raise OntologyError(f"predicates[{idx}].single_valued must be a boolean")

        domain = entry.get("domain")
        if domain == "*":
            norm_domain: str | list[str] = "*"
        else:
            norm_domain = _require_unique_list_of_strings(
                domain, f"predicates[{idx}].domain", seen_kinds, allow_empty=False
            )

        rng = entry.get("range")
        if not isinstance(rng, dict):
            raise OntologyError(f"predicates[{idx}].range must be an object")
        scalar = rng.get("scalar")
        if not isinstance(scalar, bool):
            raise OntologyError(f"predicates[{idx}].range.scalar must be a boolean")
        rng_kinds = rng.get("entity_kinds")
        if rng_kinds == "*":
            norm_rng_kinds: str | list[str] = "*"
        else:
            norm_rng_kinds = _require_unique_list_of_strings(
                rng_kinds, f"predicates[{idx}].range.entity_kinds", seen_kinds, allow_empty=True
            )
        if not scalar and norm_rng_kinds != "*" and len(norm_rng_kinds) == 0:
            raise OntologyError(
                f"predicates[{idx}].range must allow scalar values or at least one entity kind"
            )

        seen_preds.add(pred)
        predicates.append(
            {
                "predicate": pred,
                "description": desc,
                "domain": norm_domain,
                "range": {"entity_kinds": norm_rng_kinds, "scalar": scalar},
                "single_valued": single_valued,
            }
        )

    dep_preds = _require_unique_list_of_strings(
        data.get("dependency_predicates", []),
        "dependency_predicates",
        seen_preds,
        allow_empty=True,
    )

    raw_evidence = data.get("evidence_kinds")
    if not isinstance(raw_evidence, list) or not raw_evidence:
        raise OntologyError("evidence_kinds must be a non-empty list")
    evidence_kinds: list[dict[str, str]] = []
    seen_evidence: set[str] = set()
    for idx, entry in enumerate(raw_evidence):
        if not isinstance(entry, dict):
            raise OntologyError(f"evidence_kinds[{idx}] must be an object")
        ekind = _require_non_empty_text(entry.get("kind"), f"evidence_kinds[{idx}].kind")
        if not IDENT_RE.fullmatch(ekind):
            raise OntologyError(f"evidence_kinds[{idx}].kind {ekind!r} does not match {IDENT_RE.pattern}")
        if ekind in seen_evidence:
            raise OntologyError(f"duplicate evidence kind {ekind!r}")
        desc = _require_non_empty_text(entry.get("description"), f"evidence_kinds[{idx}].description")
        seen_evidence.add(ekind)
        evidence_kinds.append({"kind": ekind, "description": desc})

    raw_grades = data.get("trust_grades")
    if not isinstance(raw_grades, list) or not raw_grades:
        raise OntologyError("trust_grades must be a non-empty list")
    trust_grades: list[dict[str, Any]] = []
    seen_grades: set[str] = set()
    seen_ranks: set[int] = set()
    for idx, entry in enumerate(raw_grades):
        if not isinstance(entry, dict):
            raise OntologyError(f"trust_grades[{idx}] must be an object")
        grade = _require_non_empty_text(entry.get("grade"), f"trust_grades[{idx}].grade")
        if not IDENT_RE.fullmatch(grade):
            raise OntologyError(f"trust_grades[{idx}].grade {grade!r} does not match {IDENT_RE.pattern}")
        if grade in seen_grades:
            raise OntologyError(f"duplicate trust grade {grade!r}")
        rank = entry.get("rank")
        if isinstance(rank, bool) or not isinstance(rank, int) or rank < 0:
            raise OntologyError(f"trust_grades[{idx}].rank must be a non-negative integer")
        if rank in seen_ranks:
            raise OntologyError(f"duplicate trust grade rank {rank}")
        desc = _require_non_empty_text(entry.get("description"), f"trust_grades[{idx}].description")
        allowed_ev = _require_unique_list_of_strings(
            entry.get("evidence_kinds"),
            f"trust_grades[{idx}].evidence_kinds",
            seen_evidence,
            allow_empty=False,
        )
        seen_grades.add(grade)
        seen_ranks.add(rank)
        trust_grades.append(
            {"grade": grade, "rank": rank, "description": desc, "evidence_kinds": allowed_ev}
        )

    raw_rules = data.get("rules", [])
    if not isinstance(raw_rules, list):
        raise OntologyError("rules must be a list")
    rules: list[dict[str, str]] = []
    seen_rules: set[str] = set()
    for idx, entry in enumerate(raw_rules):
        if not isinstance(entry, dict):
            raise OntologyError(f"rules[{idx}] must be an object")
        rid = _require_non_empty_text(entry.get("id"), f"rules[{idx}].id")
        if not RULE_ID_RE.fullmatch(rid):
            raise OntologyError(f"rules[{idx}].id {rid!r} does not match {RULE_ID_RE.pattern}")
        if rid in seen_rules:
            raise OntologyError(f"duplicate rule id {rid!r}")
        text = _require_non_empty_text(entry.get("rule"), f"rules[{idx}].rule")
        seen_rules.add(rid)
        rules.append({"id": rid, "rule": text})

    return {
        "format": fmt,
        "version": version,
        "entity_kinds": entity_kinds,
        "predicates": predicates,
        "dependency_predicates": dep_preds,
        "evidence_kinds": evidence_kinds,
        "trust_grades": trust_grades,
        "rules": rules,
    }


def export_ontology_ttl(data: Any) -> str:
    """Validate ontology data and render deterministic sorted RDF/Turtle with named IRIs only."""
    ont = validate_ontology_data(data)

    entity_kinds = sorted(ont["entity_kinds"], key=lambda x: x["kind"])
    predicates = sorted(ont["predicates"], key=lambda x: x["predicate"])
    dep_pred_set = set(ont["dependency_predicates"])
    evidence_kinds = sorted(ont["evidence_kinds"], key=lambda x: x["kind"])
    trust_grades = sorted(ont["trust_grades"], key=lambda x: (x["rank"], x["grade"]))
    rules = sorted(ont["rules"], key=lambda x: x["id"])

    # Build named superclass memberships for multi-kind domains/ranges (avoids anonymous owl:unionOf blank nodes).
    named_union_classes: list[tuple[str, str, str]] = []  # (iri, label, comment)
    kind_extra_parents: dict[str, set[str]] = {k["kind"]: set() for k in entity_kinds}
    pred_domain_iri: dict[str, str] = {}
    pred_range_iri: dict[str, str] = {}
    pred_is_datatype: dict[str, bool] = {}

    for p in predicates:
        pname = p["predicate"]
        dom = p["domain"]
        if dom == "*":
            pred_domain_iri[pname] = "ch:Entity"
        elif len(dom) == 1:
            pred_domain_iri[pname] = _kind_iri(dom[0])
        else:
            d_iri = _domain_class_iri(pname)
            pred_domain_iri[pname] = d_iri
            members = ", ".join(sorted(dom))
            named_union_classes.append(
                (d_iri, f"{pname} domain", f"Named domain superclass for predicate {pname}: {members}.")
            )
            for k in dom:
                kind_extra_parents[k].add(d_iri)

        rng_kinds = p["range"]["entity_kinds"]
        if rng_kinds == "*":
            pred_is_datatype[pname] = False
            pred_range_iri[pname] = "ch:Entity"
        elif len(rng_kinds) == 0:
            pred_is_datatype[pname] = True
            pred_range_iri[pname] = "xsd:string"
        elif len(rng_kinds) == 1:
            pred_is_datatype[pname] = False
            pred_range_iri[pname] = _kind_iri(rng_kinds[0])
        else:
            pred_is_datatype[pname] = False
            r_iri = _range_class_iri(pname)
            pred_range_iri[pname] = r_iri
            members = ", ".join(sorted(rng_kinds))
            named_union_classes.append(
                (r_iri, f"{pname} range", f"Named range superclass for predicate {pname}: {members}.")
            )
            for k in rng_kinds:
                kind_extra_parents[k].add(r_iri)

    named_union_classes.sort(key=lambda item: item[0])

    lines: list[str] = [
        f"@prefix ch: <{NAMESPACE}> .",
        "@prefix owl: <http://www.w3.org/2002/07/owl#> .",
        "@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .",
        "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .",
        "@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .",
        "",
        "ch:CentralHubOntology a owl:Ontology ;",
        '    rdfs:label "Central Hub Runtime Fact Ontology" ;',
        f"    rdfs:comment {_ttl_string('Deterministic RDF/Turtle projection of Central Hub ontology.json (' + ont['format'] + ').')} ;",
        f"    owl:versionInfo {_ttl_string(ont['version'])} .",
        "",
        "# --- Base classes ---",
        "",
        "ch:Entity a owl:Class ;",
        '    rdfs:label "Entity" ;',
        '    rdfs:comment "Base class for every Central Hub entity kind (<kind>:<slug>)." .',
        "",
        "ch:EvidenceKind a owl:Class ;",
        '    rdfs:label "Evidence Kind" ;',
        '    rdfs:comment "Kind of provenance evidence backing a runtime fact." .',
        "",
        "ch:OntologyRule a owl:Class ;",
        '    rdfs:label "Ontology Rule" ;',
        '    rdfs:comment "Normative rule enforced on Central Hub runtime facts." .',
        "",
        "ch:TrustGrade a owl:Class ;",
        '    rdfs:label "Trust Grade" ;',
        '    rdfs:comment "Epistemic trust grade carried by a runtime fact." .',
        "",
        "# --- Metadata properties ---",
        "",
        "ch:allowsScalarObject a owl:AnnotationProperty ;",
        '    rdfs:label "allows scalar object" ;',
        '    rdfs:comment "True when a predicate accepts a scalar string literal as its object." .',
        "",
        "ch:carriedByEvidenceKind a owl:ObjectProperty ;",
        '    rdfs:label "carried by evidence kind" ;',
        '    rdfs:comment "Links a trust grade to an evidence kind allowed to carry it." ;',
        "    rdfs:domain ch:TrustGrade ;",
        "    rdfs:range ch:EvidenceKind .",
        "",
        "ch:gradeRank a owl:AnnotationProperty ;",
        '    rdfs:label "grade rank" ;',
        '    rdfs:comment "Integer trust grade rank (0 is highest trust)." .',
        "",
        "ch:isDependencyPredicate a owl:AnnotationProperty ;",
        '    rdfs:label "is dependency predicate" ;',
        '    rdfs:comment "True when a predicate is traversed during blast-radius dependency analysis." .',
        "",
        "# --- Named domain and range superclasses (zero anonymous blank nodes) ---",
        "",
    ]

    for iri, label, comment in named_union_classes:
        lines.extend(
            [
                f"{iri} a owl:Class ;",
                "    rdfs:subClassOf ch:Entity ;",
                f"    rdfs:label {_ttl_string(label)} ;",
                f"    rdfs:comment {_ttl_string(comment)} .",
                "",
            ]
        )

    lines.extend(["# --- Entity kinds ---", ""])
    for item in entity_kinds:
        kind = item["kind"]
        iri = _kind_iri(kind)
        parents = ["ch:Entity", *sorted(kind_extra_parents[kind])]
        lines.append(f"{iri} a owl:Class ;")
        lines.append(f"    rdfs:subClassOf {', '.join(parents)} ;")
        lines.append(f"    rdfs:label {_ttl_string(kind)} ;")
        lines.append(f"    rdfs:comment {_ttl_string(item['description'])} .")
        lines.append("")

    lines.extend(["# --- Predicates ---", ""])
    for item in predicates:
        pname = item["predicate"]
        iri = _predicate_iri(pname)
        prop_types = ["owl:DatatypeProperty" if pred_is_datatype[pname] else "owl:ObjectProperty"]
        if item["single_valued"]:
            prop_types.append("owl:FunctionalProperty")
        stmts = [
            f"{iri} a {', '.join(prop_types)}",
            f"    rdfs:label {_ttl_string(pname)}",
            f"    rdfs:comment {_ttl_string(item['description'])}",
            f"    rdfs:domain {pred_domain_iri[pname]}",
            f"    rdfs:range {pred_range_iri[pname]}",
        ]
        if item["range"]["scalar"]:
            stmts.append('    ch:allowsScalarObject "true"^^xsd:boolean')
        if pname in dep_pred_set:
            stmts.append('    ch:isDependencyPredicate "true"^^xsd:boolean')
        for idx, stmt in enumerate(stmts):
            suffix = " ." if idx == len(stmts) - 1 else " ;"
            lines.append(stmt + suffix)
        lines.append("")

    lines.extend(["# --- Evidence kinds ---", ""])
    for item in evidence_kinds:
        ekind = item["kind"]
        lines.extend(
            [
                f"{_evidence_iri(ekind)} a owl:NamedIndividual, ch:EvidenceKind ;",
                f"    rdfs:label {_ttl_string(ekind)} ;",
                f"    rdfs:comment {_ttl_string(item['description'])} .",
                "",
            ]
        )

    lines.extend(["# --- Trust grades ---", ""])
    for item in trust_grades:
        grade = item["grade"]
        ev_iris = ", ".join(_evidence_iri(ev) for ev in sorted(item["evidence_kinds"]))
        lines.extend(
            [
                f"{_grade_iri(grade)} a owl:NamedIndividual, ch:TrustGrade ;",
                f"    rdfs:label {_ttl_string(grade)} ;",
                f"    rdfs:comment {_ttl_string(item['description'])} ;",
                f'    ch:gradeRank "{item["rank"]}"^^xsd:integer ;',
                f"    ch:carriedByEvidenceKind {ev_iris} .",
                "",
            ]
        )

    if rules:
        lines.extend(["# --- Ontology rules ---", ""])
        for item in rules:
            rid = item["id"]
            lines.extend(
                [
                    f"{_rule_iri(rid)} a owl:NamedIndividual, ch:OntologyRule ;",
                    f"    rdfs:label {_ttl_string(rid)} ;",
                    f"    rdfs:comment {_ttl_string(item['rule'])} .",
                    "",
                ]
            )

    return "\n".join(lines).rstrip("\n") + "\n"


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in pairs:
        if key in out:
            raise OntologyError(f"duplicate JSON key {key!r}")
        out[key] = value
    return out


def load_and_export(input_path: Path) -> str:
    try:
        raw = input_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise OntologyError(f"cannot read {input_path}: {exc}") from exc
    try:
        parsed = json.loads(raw, object_pairs_hook=_reject_duplicate_keys)
    except json.JSONDecodeError as exc:
        raise OntologyError(f"invalid JSON in {input_path}: {exc}") from exc
    return export_ontology_ttl(parsed)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Export Central Hub ontology.json to deterministic RDF/Turtle (named IRIs only)."
    )
    parser.add_argument(
        "--in",
        dest="input_path",
        type=Path,
        default=DEFAULT_INPUT,
        help="Path to ontology.json (default: services/loop-engine/schemas/ontology.json).",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--out",
        dest="out_path",
        type=Path,
        help="Write generated RDF/Turtle to FILE.",
    )
    mode.add_argument(
        "--check",
        dest="check_path",
        type=Path,
        help="Verify FILE matches generated RDF/Turtle byte-for-byte (exit 1 on mismatch).",
    )
    args = parser.parse_args(argv)

    try:
        ttl = load_and_export(args.input_path)
    except OntologyError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    if args.check_path is not None:
        if not args.check_path.is_file():
            print(f"mismatch: {args.check_path} does not exist", file=sys.stderr)
            return 1
        try:
            existing = args.check_path.read_bytes()
        except OSError as exc:
            print(f"error: cannot read {args.check_path}: {exc}", file=sys.stderr)
            return 2
        if existing != ttl.encode("utf-8"):
            print(f"mismatch: {args.check_path} differs from generated Turtle", file=sys.stderr)
            return 1
        return 0

    if args.out_path is not None:
        try:
            args.out_path.parent.mkdir(parents=True, exist_ok=True)
            args.out_path.write_text(ttl, encoding="utf-8")
        except OSError as exc:
            print(f"error: cannot write {args.out_path}: {exc}", file=sys.stderr)
            return 2
        return 0

    sys.stdout.write(ttl)
    return 0


if __name__ == "__main__":
    sys.exit(main())
