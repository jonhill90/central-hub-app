"""The fact graph's ontology, version 2.0 (spec 0041, RFC 2). Standard library only.

    validate_fact("svc:loop-engine", "runs_on", "host:c1-node", "measured_live", "probe", "probe:kubectl", sha)
    # [] when the fact fits; else a list of {"field", "code", "message"}, naming the field, never its value

The ontology is data, `ONTOLOGY`, and the same data is published as JSON (`ontology_json()`, the text of
`schemas/ontology.json`, which hub-mcp and the web app each keep a byte-for-byte copy of; CI compares them). It names:

- **entity kinds**: an entity is a key `<kind>:<slug>`, the kind one of these prefixes (`svc:loop-engine`,
  `loop-run:pr-42`); a slug is 1 to 128 letters, digits, '.', '_', ':', '/', '@', '+' or '-', starting with a letter or
  digit, so a run id is a slug;
- **predicates**: each with the kinds its subject may be (`domain`, or `*` for any), what its object may be (`range`:
  entity kinds, `*` for any entity, and/or a scalar value), and `single_valued`: a predicate such as `status` that holds
  one value at a time, so two active facts with different objects for one subject contradict each other;
- **trust grades**, highest first, each with the evidence kinds that can carry it (`measured_live` needs a probe, a
  run's receipt or a test's output: something measured, never an opinion);
- **evidence kinds**.

`validate_fact` checks one fact against it, and refuses text that looks like a credential in any field (a key's prefix,
`Bearer `, a private key block): a fact names where a secret is kept, never the secret. A long hex run is allowed, since
a commit SHA or a sha256 is one.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from typing import Any

VERSION = "2.0"
FORMAT = "central-hub-ontology/v2"
SLUG = r"[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}"
ENTITY_KEY = re.compile(r"^([a-z][a-z-]{0,15}):(" + SLUG + r")$")
PREDICATE_NAME = re.compile(r"^[a-z][a-z_]{0,31}$")
SHA256_HEX = re.compile(r"^[0-9a-f]{64}$")
OBJECT_MAX = 500
EVIDENCE_REF_MAX = 500
EVIDENCE_TEXT_MAX = 16_000
# A credential's look: work_store.py's rule (a key's prefix at the start or after a separator, `Bearer `, a private key
# block) and workbench.py's prefixes. Not the long hex or token runs: a commit SHA and a long entity slug are those.
_CREDENTIAL = re.compile(
    r"(?:^|[\s:/=\"'(])(?:sk-[A-Za-z0-9_-]{8,}|sk_(?:live|test)_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|"
    r"bearer\s+[A-Za-z0-9._~+/=-]{8,})|-----BEGIN [A-Z ]*PRIVATE KEY-----",
    re.IGNORECASE,
)

ENTITY_KINDS = (
    {"kind": "system", "description": "A whole system or platform, the sum of its services", "examples": ["system:central-hub"]},
    {"kind": "svc", "description": "A running service or app", "examples": ["svc:loop-engine", "svc:hub-mcp"]},
    {"kind": "host", "description": "A machine, VM or cluster node a service runs on", "examples": ["host:c1-node"]},
    {"kind": "db", "description": "A database or a data store", "examples": ["db:facts"]},
    {"kind": "agent", "description": "An AI agent or a person acting in the loop", "examples": ["agent:builder-core"]},
    {"kind": "loop-run", "description": "One run of a loop graph, keyed by its run id", "examples": ["loop-run:pr-42"]},
    {"kind": "task", "description": "A task of the shared board", "examples": ["task:spec0041"]},
    {"kind": "repo", "description": "A source repository", "examples": ["repo:central-hub-app"]},
    {"kind": "skill", "description": "A skill an agent can load", "examples": ["skill:doc-standards"]},
    {"kind": "provider", "description": "A model provider", "examples": ["provider:anthropic"]},
    {"kind": "model", "description": "A model a provider serves", "examples": ["model:claude-opus-5-5"]},
    {"kind": "connector", "description": "A connector or MCP server an agent calls", "examples": ["connector:hub-mcp"]},
    {"kind": "spec", "description": "A numbered spec of this repository", "examples": ["spec:0041"]},
    {"kind": "decision", "description": "A numbered decision record", "examples": ["decision:d-0009"]},
)
KIND_NAMES = tuple(k["kind"] for k in ENTITY_KINDS)


def _p(name: str, description: str, domain: Any, kinds: Any, scalar: bool, single: bool) -> dict:
    return {"predicate": name, "description": description, "domain": domain,
            "range": {"entity_kinds": kinds, "scalar": scalar}, "single_valued": single}


ANY = "*"
PREDICATES = (
    _p("runs_on", "The subject runs on the object", ["svc", "agent", "db", "system", "connector"],
       ["host", "system", "svc"], False, False),
    _p("reads", "The subject reads from the object", ["svc", "agent", "loop-run", "connector", "skill", "system"],
       ["db", "repo", "svc", "spec", "connector", "system"], False, False),
    _p("writes", "The subject writes to the object", ["svc", "agent", "loop-run", "connector", "skill", "system"],
       ["db", "repo", "svc", "spec", "connector", "system"], False, False),
    _p("depends_on", "The subject needs the object to work", ANY, ANY, False, False),
    _p("includes", "The object is a part of the subject", ["system", "svc", "repo", "spec", "task"], ANY, False, False),
    _p("status", "The subject's current state, one value at a time", ANY, [], True, True),
    _p("version", "The subject's current version or commit", ["svc", "system", "model", "repo", "skill", "provider",
                                                             "connector", "db", "host", "spec"], [], True, True),
    _p("verdict", "The outcome a run, task or record reached", ["loop-run", "task", "spec", "decision"], [], True, True),
    _p("ran_by", "The agent that ran the subject", ["loop-run", "task"], ["agent"], False, False),
    _p("owns", "The subject is responsible for the object", ["agent", "system", "svc"], ANY, False, False),
    _p("uses", "The subject calls or loads the object", ["agent", "svc", "loop-run", "skill", "system"],
       ["model", "provider", "skill", "connector", "svc", "db", "repo"], False, False),
    _p("model", "The model the subject runs as, one at a time", ["agent", "loop-run"], ["model"], True, True),
    _p("backup", "Where the subject is backed up, or how", ["db", "host", "svc", "system"],
       ["db", "host", "svc", "repo", "system"], True, False),
    _p("delivered_receipt", "The first 16 hex digits of a delivered run's receipt sha256", ["loop-run"], [], True, True),
    _p("blocked_by", "The subject cannot go on until the object is done", ["task", "loop-run", "spec"], ANY, False, False),
    _p("implements", "The subject builds what the object specifies", ["task", "loop-run", "repo", "svc"],
       ["spec", "decision"], False, False),
    _p("supersedes", "The subject replaces the object", ["spec", "decision"], ["spec", "decision"], False, False),
    _p("targets", "The subject changes the object", ["loop-run", "task"], ["repo", "svc", "host", "spec", "system"],
       False, False),
)
PREDICATE_NAMES = tuple(p["predicate"] for p in PREDICATES)
SINGLE_VALUED = tuple(p["predicate"] for p in PREDICATES if p["single_valued"])
# The edges a failure travels back along (blast_radius): when the object fails, the subject is hit.
DEPENDENCY_PREDICATES = ("runs_on", "reads", "writes", "depends_on", "uses", "blocked_by", "includes")

TRUST_GRADES = (
    {"grade": "measured_live", "rank": 0, "description": "Measured on the live system as it ran",
     "evidence_kinds": ["probe", "run_receipt", "test_output"]},
    {"grade": "sourced", "rank": 1, "description": "Read from a source that says so",
     "evidence_kinds": ["doc", "operator_assertion", "probe", "run_receipt", "test_output"]},
    {"grade": "inferred", "rank": 2, "description": "Reasoned from other facts, not seen",
     "evidence_kinds": ["inferred", "doc", "operator_assertion"]},
    {"grade": "not_tested", "rank": 3, "description": "Claimed and not yet checked",
     "evidence_kinds": ["probe", "doc", "run_receipt", "test_output", "operator_assertion", "inferred"]},
)
GRADE_NAMES = tuple(g["grade"] for g in TRUST_GRADES)

EVIDENCE_KINDS = (
    {"kind": "probe", "description": "A live probe of the system (kubectl, an HTTP check)"},
    {"kind": "doc", "description": "A document: a spec, a README, a note"},
    {"kind": "run_receipt", "description": "A loop run's receipt, hashed"},
    {"kind": "test_output", "description": "The output of a test run"},
    {"kind": "operator_assertion", "description": "A person's own statement"},
    {"kind": "inferred", "description": "Reasoning from other facts"},
)
EVIDENCE_NAMES = tuple(e["kind"] for e in EVIDENCE_KINDS)

RULES = (
    {"id": "R1", "rule": "A subject is an entity key <kind>:<slug> of a known kind, in the predicate's domain"},
    {"id": "R2", "rule": "An object is an entity key of a kind in the predicate's range, or a scalar where it allows one"},
    {"id": "R3", "rule": "A trust grade is carried only by the evidence kinds it lists"},
    {"id": "R4", "rule": "evidence_sha256 is the sha256 of the evidence, 64 lower-case hex digits; the evidence is not kept"},
    {"id": "R5", "rule": "A single-valued predicate holds one active object per subject; two are a contradiction"},
    {"id": "R6", "rule": "Facts are append-only: a fact is superseded by a new one naming it, at most once"},
    {"id": "R7", "rule": "No field holds a credential: a fact names where a secret is kept, never the secret"},
)

ONTOLOGY = {
    "format": FORMAT,
    "version": VERSION,
    "entity_key": "<kind>:<slug>",
    "entity_kinds": list(ENTITY_KINDS),
    "predicates": list(PREDICATES),
    "trust_grades": list(TRUST_GRADES),
    "evidence_kinds": list(EVIDENCE_KINDS),
    "dependency_predicates": list(DEPENDENCY_PREDICATES),
    "rules": list(RULES),
}


def ontology_json() -> str:
    """The ontology as published: sorted keys, indented by 2, one final newline; the same text every time."""
    return json.dumps(ONTOLOGY, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def parse_entity(key: Any) -> tuple[str, str] | None:
    """(kind, slug) for an entity key of a known kind, else None."""
    if not isinstance(key, str):
        return None
    m = ENTITY_KEY.match(key)
    if m is None or m.group(1) not in KIND_NAMES:
        return None
    return m.group(1), m.group(2)


def predicate(name: str) -> dict | None:
    return next((p for p in PREDICATES if p["predicate"] == name), None)


def looks_like_a_credential(text: str) -> bool:
    return bool(_CREDENTIAL.search(text))


def evidence_sha256_for(text: str) -> str:
    """The sha256 of the evidence text's UTF-8 bytes: what a fact keeps instead of the text."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _plain(value: Any, low: int, high: int) -> str | None:
    """None when value is a string of low to high characters, not only spaces, with no control character; else why."""
    if not isinstance(value, str) or not low <= len(value) <= high:
        return f"is a string of {low} to {high} characters"
    if not value.strip():
        return "is not only spaces"
    if any(unicodedata.category(ch) in ("Cc", "Cs") for ch in value):
        return "has a control character or a lone surrogate"
    return None


def _err(field: str, code: str, message: str) -> dict:
    return {"field": field, "code": code, "message": f"{field} {message}"}


def validate_fact(subject: Any, predicate_name: Any, obj: Any, trust_grade: Any, evidence_kind: Any,
                  evidence_ref: Any, evidence_sha256: Any) -> list[dict]:
    """Every way the fact breaks the ontology, as {"field", "code", "message"}; [] when it fits. No message holds a
    value the caller gave."""
    errors: list[dict] = []
    for field, value, high in (("subject", subject, 144), ("object", obj, OBJECT_MAX),
                               ("evidence_ref", evidence_ref, EVIDENCE_REF_MAX)):
        why = _plain(value, 1, high)
        if why:
            errors.append(_err(field, "invalid_text", why))
        elif looks_like_a_credential(value):
            errors.append(_err(field, "secret_like", "looks like it holds a credential; name where it is kept instead"))
    parsed = parse_entity(subject) if not any(e["field"] == "subject" for e in errors) else None
    if parsed is None and not any(e["field"] == "subject" for e in errors):
        errors.append(_err("subject", "unknown_entity_kind",
                           f"is an entity key <kind>:<slug>, the kind one of {', '.join(KIND_NAMES)}"))
    p = predicate(predicate_name) if isinstance(predicate_name, str) else None
    if p is None:
        errors.append(_err("predicate", "unknown_predicate", f"is one of {', '.join(PREDICATE_NAMES)}"))
    if p is not None and parsed is not None and p["domain"] != ANY and parsed[0] not in p["domain"]:
        errors.append(_err("subject", "domain_mismatch",
                           f"of predicate {p['predicate']} is of kind {', '.join(p['domain'])}"))
    if p is not None and not any(e["field"] == "object" for e in errors):
        kinds, scalar = p["range"]["entity_kinds"], p["range"]["scalar"]
        target = parse_entity(obj)
        entity_ok = target is not None and (kinds == ANY or target[0] in kinds)
        if not entity_ok and not scalar:
            allowed = "any entity key" if kinds == ANY else f"an entity key of kind {', '.join(kinds)}"
            errors.append(_err("object", "range_mismatch", f"of predicate {p['predicate']} is {allowed}"))
    if trust_grade not in GRADE_NAMES:
        errors.append(_err("trust_grade", "unknown_trust_grade", f"is one of {', '.join(GRADE_NAMES)}"))
    if evidence_kind not in EVIDENCE_NAMES:
        errors.append(_err("evidence_kind", "unknown_evidence_kind", f"is one of {', '.join(EVIDENCE_NAMES)}"))
    if trust_grade in GRADE_NAMES and evidence_kind in EVIDENCE_NAMES:
        allowed = next(g["evidence_kinds"] for g in TRUST_GRADES if g["grade"] == trust_grade)
        if evidence_kind not in allowed:
            errors.append(_err("evidence_kind", "evidence_mismatch",
                               f"for trust grade {trust_grade} is one of {', '.join(allowed)}"))
    if not isinstance(evidence_sha256, str) or not SHA256_HEX.match(evidence_sha256):
        errors.append(_err("evidence_sha256", "invalid_sha256", "is 64 lower-case hex digits"))
    return errors
