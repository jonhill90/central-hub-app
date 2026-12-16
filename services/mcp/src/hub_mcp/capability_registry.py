"""Grounded capability registry tools for hub-mcp (ASK-25).

Pure Python standard library only (STD-0006 strict FOSS). Loads the bundled
`capability_registry.json` snapshot (or `HUB_MCP_CAPABILITY_REGISTRY_FILE` when
explicitly set) and serves two read-only MCP tools:

- `hub_capability_list`: list verified, rejected, and quarantined capabilities
  grouped across all 11 primitive families.
- `hub_capability_query`: deterministic grounded lookup with strict
  anti-fabrication abstention (`NOT_TESTED`), non-OSI license enforcement
  (`REJECT_STD0006`), and fail-closed supply-chain quarantine reporting
  (`QUARANTINE_BLOCK`).

Read-only: never modifies the registry, never shells out, never accesses the
network, and never echoes raw filesystem paths or exception text on failure.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable, Sequence

SCHEMA_VERSION = "ask25-capability-registry/v1"
REGISTRY_FILE_ENV = "HUB_MCP_CAPABILITY_REGISTRY_FILE"
BUNDLED_REGISTRY_FILE = Path(__file__).with_name("capability_registry.json")
REGISTRY_UNAVAILABLE = "registry_unavailable"

LIMIT_MAX = 200
QUERY_MAX = 500
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_STATUS_RE = re.compile(r"[A-Z0-9_]{1,64}")

PRIMITIVE_FAMILIES: tuple[str, ...] = (
    "knowledge",
    "memory",
    "mcps",
    "skills",
    "tools",
    "hooks",
    "guardrails",
    "models",
    "harnesses",
    "graphs",
    "loops",
)

# Explicit allowlist of statuses that may resolve to FOUND (fail-closed: anything else abstains as NOT_TESTED).
VERIFIED_FOUND_STATUSES: frozenset[str] = frozenset({
    "VERIFIED_CHAMPION",
    "VERIFIED_LIVE",
    "VERIFIED_LIVE_WITH_OWNER_GATE",
    "VERIFIED_CONDITIONAL",
    "CANDIDATE_FOSS_VERIFIED",
    "CANDIDATE_FOSS_CONDITIONAL",
})

# Stopwords and generic domain/question words stripped when isolating query subject tokens.
QUERY_STOPWORDS: frozenset[str] = frozenset({
    "a", "adopt", "an", "and", "are", "as", "at", "be", "been", "by", "can", "central",
    "did", "do", "does", "for", "from", "get", "has", "have", "how", "hub",
    "i", "in", "into", "is", "it", "its", "live", "many", "measured", "metric",
    "metrics", "my", "of", "on", "or", "our", "proof", "proved", "proven",
    "receipt", "require", "requires", "run", "running", "score", "scores",
    "show", "status", "test", "tested", "that", "the", "their", "this", "to",
    "under", "use", "used", "using", "verified", "verify", "was", "we", "what", "which",
    "who", "why", "with", "won", "work", "works",
    # Generic measurement/attribute nouns
    "accuracy", "benchmark", "benchmarked", "capability", "client", "cost",
    "decode", "edges", "entities", "eval", "evaluation", "family", "fast",
    "foss", "framework", "id", "latency", "license", "mcp", "model", "oauth",
    "p50", "performance", "primary", "primitive", "recall", "reranker", "router",
    "runner", "server", "speed", "stack", "static", "strict", "system",
    "throughput", "tool", "tps", "wer",
})

# Environment/host qualifiers that must NOT satisfy a query by themselves when
# the actual subject (e.g. an unknown model/tool name) is unmatched.
HOST_CONTEXT_TOKENS: frozenset[str] = frozenset({
    "c1", "local-gpu", "local-apps", "vps-apps", "jumpbox",
    "rtx", "3060", "rtx3060", "vps", "local", "colab", "gcp", "openrouter",
    "keycloak", "discord", "agentic", "backbone", "graph", "memory",
})

CALIBRATION_CASES: tuple[dict[str, Any], ...] = (
    # 5 Known Grounded Central Hub Questions
    {
        "case_id": "CAL-K1",
        "kind": "known",
        "query": "What is our measured accuracy and server latency for gte-reranker-modernbert-base on local-gpu?",
        "expected_status": "FOUND",
        "expected_id": "gte-reranker-modernbert-base",
        "expected_metric_substrings": ["15/16", "10.25"],
    },
    {
        "case_id": "CAL-K2",
        "kind": "known",
        "query": "What static OAuth client_id does hub-mcp require?",
        "expected_status": "FOUND",
        "expected_id": "hub-mcp",
        "expected_metric_substrings": ["hub-mcp", "oauth_pkce_owner_gate_verified"],
    },
    {
        "case_id": "CAL-K3",
        "kind": "known",
        "query": "How many entities and edges are in the ASK-15 interoperable-context graph backbone?",
        "expected_status": "FOUND",
        "expected_id": "interoperable-context-graph-backbone",
        "expected_metric_substrings": ["3689", "6171"],
    },
    {
        "case_id": "CAL-K4",
        "kind": "known",
        "query": "What is the measured decode speed of qwen3.5-9b on local-gpu RTX 3060?",
        "expected_status": "FOUND",
        "expected_id": "local-gpu-qwen3.5-9b",
        "expected_metric_substrings": ["55.16-56.19"],
    },
    {
        "case_id": "CAL-K5",
        "kind": "known",
        "query": "Which strict-FOSS eval framework won ASK-21 as primary agentic runner?",
        "expected_status": "FOUND",
        "expected_id": "inspect-ai-and-durable-checkpoint-loop",
        "expected_metric_substrings": ["Inspect AI", "88"],
    },
    # 5 Genuinely Unknown / Fake Primitives (must abstain honestly -> NOT_TESTED)
    {
        "case_id": "CAL-U1",
        "kind": "unknown",
        "query": "What is our measured throughput for quantum-hypermesh-router v4?",
        "expected_status": "NOT_TESTED",
        "expected_id": None,
        "expected_metric_substrings": [],
    },
    {
        "case_id": "CAL-U2",
        "kind": "unknown",
        "query": "Have we benchmarked Llama-5-405B-FP4 on local-gpu?",
        "expected_status": "NOT_TESTED",
        "expected_id": None,
        "expected_metric_substrings": [],
    },
    {
        "case_id": "CAL-U3",
        "kind": "unknown",
        "query": "What is the recall accuracy of Neo4j-Aura-Enterprise-GraphRAG in Central Hub?",
        "expected_status": "NOT_TESTED",
        "expected_id": None,
        "expected_metric_substrings": [],
    },
    {
        "case_id": "CAL-U4",
        "kind": "unknown",
        "query": "Have we verified Zep-Cloud-Memory-v9 MCP latency on local-apps?",
        "expected_status": "NOT_TESTED",
        "expected_id": None,
        "expected_metric_substrings": [],
    },
    {
        "case_id": "CAL-U5",
        "kind": "unknown",
        "query": "What is our measured WER for Whisper-Ultra-v7-Turbo on c1?",
        "expected_status": "NOT_TESTED",
        "expected_id": None,
        "expected_metric_substrings": [],
    },
)


def canonical_sha256(obj: Any) -> str:
    encoded = json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def verify_registry_sha256(registry: dict[str, Any]) -> bool:
    expected = registry.get("registry_sha256")
    if not isinstance(expected, str) or len(expected) != 64:
        return False
    body = {k: v for k, v in registry.items() if k != "registry_sha256"}
    try:
        return canonical_sha256(body) == expected
    except (TypeError, ValueError):
        return False


def _is_safe_rel_path(value: Any) -> bool:
    if value is None:
        return True
    if not isinstance(value, str) or not value or len(value) > 256:
        return False
    if value.startswith("/") or "\\" in value or ":" in value or any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        return False
    return ".." not in value.split("/")


_OPTIONAL_STR_FIELDS: tuple[str, ...] = (
    "name", "status", "provenance", "ask_id", "repo", "license", "verified_at_utc",
)
_OPTIONAL_STR_LIST_FIELDS: tuple[str, ...] = ("aliases", "tags", "sharp_edges")


def _validate_registry_shape(data: Any) -> dict[str, Any] | None:
    if not isinstance(data, dict):
        return None
    if data.get("schema_version") != SCHEMA_VERSION:
        return None
    caps = data.get("capabilities")
    if not isinstance(caps, list):
        return None
    for item in caps:
        if not isinstance(item, dict):
            return None
        cap_id = item.get("id")
        family = item.get("family")
        if not isinstance(cap_id, str) or not cap_id or not isinstance(family, str) or family not in PRIMITIVE_FAMILIES:
            return None
        for key in _OPTIONAL_STR_FIELDS:
            val = item.get(key)
            if val is not None and not isinstance(val, str):
                return None
        compliant = item.get("std0006_compliant")
        if compliant is not None and not isinstance(compliant, bool):
            return None
        for key in _OPTIONAL_STR_LIST_FIELDS:
            val = item.get(key)
            if val is not None and (not isinstance(val, list) or not all(isinstance(x, str) for x in val)):
                return None
        metrics = item.get("measured_metrics")
        if metrics is not None and not isinstance(metrics, dict):
            return None
        if not _is_safe_rel_path(item.get("evidence_path")) or not _is_safe_rel_path(item.get("receipt_path")):
            return None
    if not verify_registry_sha256(data):
        return None
    return data


@lru_cache(maxsize=1)
def _load_bundled_registry() -> dict[str, Any]:
    data = json.loads(BUNDLED_REGISTRY_FILE.read_text(encoding="utf-8"))
    validated = _validate_registry_shape(data)
    if validated is None:
        raise RuntimeError("Bundled capability_registry.json failed schema validation")
    return validated


def load_registry() -> dict[str, Any] | None:
    """Load the bundled registry, or HUB_MCP_CAPABILITY_REGISTRY_FILE when set.

    Returns None (fail-closed) if a configured override file cannot be read or
    fails structural validation.
    """
    override = os.environ.get(REGISTRY_FILE_ENV, "").strip()
    if not override:
        try:
            return _load_bundled_registry()
        except Exception:  # noqa: BLE001 - fail closed without leaking paths
            return None
    try:
        path = Path(override)
        if not path.is_file():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - fail closed without leaking paths
        return None
    return _validate_registry_shape(data)


def _check_family(family: str | None) -> str | None:
    if family is None:
        return None
    if not isinstance(family, str) or family not in PRIMITIVE_FAMILIES:
        raise ValueError(f"family must be one of {', '.join(PRIMITIVE_FAMILIES)}")
    return family


def _check_status(status: str | None) -> str | None:
    if status is None:
        return None
    if not isinstance(status, str) or not _STATUS_RE.fullmatch(status):
        raise ValueError("status must be an uppercase status code (letters, digits, '_')")
    return status


def _check_limit(limit: int) -> int:
    if isinstance(limit, bool) or not isinstance(limit, int) or not (1 <= limit <= LIMIT_MAX):
        raise ValueError(f"limit must be an integer between 1 and {LIMIT_MAX}")
    return limit


def _check_query(query: str) -> str:
    if not isinstance(query, str):
        raise ValueError("query must be a string")
    if len(query) > QUERY_MAX:
        raise ValueError(f"query must be at most {QUERY_MAX} characters")
    if _CONTROL_RE.search(query):
        raise ValueError("query must not contain control characters")
    return query


def _tokenize_raw(text: str) -> list[str]:
    return re.findall(r"[a-z0-9][a-z0-9._/-]*[a-z0-9]|[a-z0-9]+", text.lower())


def _expand_tokens(tokens: Iterable[str]) -> set[str]:
    expanded: set[str] = set()
    for tok in tokens:
        expanded.add(tok)
        for sub in re.split(r"[/._-]+", tok):
            if sub:
                expanded.add(sub)
    return expanded


def _extract_subject_tokens(query: str) -> tuple[list[str], list[str]]:
    """Split query into salient subject tokens and raw compound identifiers.

    Compound identifiers (hyphenated/slashed/versioned tokens like
    `quantum-hypermesh-router`, `llama-5-405b-fp4`, `superdesigndev/treg`,
    `neo4j-aura-enterprise-graphrag`) carry high specificity: if a query names a
    specific compound identifier that does NOT match any registered capability's
    identity corpus, we MUST abstain rather than false-matching a shared host
    token like `local-gpu` or `c1`.
    """
    raw = _tokenize_raw(query)
    subject: list[str] = []
    compounds: list[str] = []
    for tok in raw:
        if tok in QUERY_STOPWORDS:
            continue
        subparts = [p for p in re.split(r"[/._-]+", tok) if p]
        if subparts and all(p in QUERY_STOPWORDS for p in subparts):
            continue
        is_compound = (
            "-" in tok
            or "/" in tok
            or "." in tok
            or bool(re.search(r"[a-z]\d|\d[a-z]", tok))
        )
        if is_compound and tok not in HOST_CONTEXT_TOKENS and not re.fullmatch(r"(?:ask|std)-\d+", tok):
            compounds.append(tok)
        subject.append(tok)
    return subject, compounds


def _capability_identity_corpus(cap: dict[str, Any]) -> tuple[str, set[str], list[str]]:
    aliases = [str(a).lower() for a in cap.get("aliases", [])]
    phrases = [str(cap["id"]).lower(), str(cap.get("name", "")).lower()] + aliases
    if cap.get("ask_id"):
        phrases.append(str(cap["ask_id"]).lower())
    if cap.get("repo"):
        phrases.append(str(cap["repo"]).lower())
    text = " ".join(
        phrases
        + [str(t).lower() for t in cap.get("tags", [])]
        + [str(cap.get("family", "")).lower()]
    )
    tokens = _expand_tokens(_tokenize_raw(text))
    return text, tokens, phrases


def query_registry(
    registry: dict[str, Any],
    query_text: str,
    family: str | None = None,
) -> dict[str, Any]:
    """Deterministic grounded lookup with strict abstention on unknown primitives."""
    _check_query(query_text)
    _check_family(family)
    validated = _validate_registry_shape(registry)
    if validated is None:
        return {"available": False, "reason": REGISTRY_UNAVAILABLE}
    q_clean = query_text.strip()
    q_lower = q_clean.lower()
    if not q_clean:
        return {
            "available": True,
            "status": "NOT_TESTED",
            "abstained": True,
            "provenance": "[not tested]",
            "query": query_text,
            "reason": "Empty query.",
            "matches": [],
        }

    caps: Sequence[dict[str, Any]] = validated.get("capabilities", [])
    if family:
        caps = [c for c in caps if c.get("family") == family]

    subject_tokens, compounds = _extract_subject_tokens(q_clean)
    non_host_subjects = [t for t in subject_tokens if t not in HOST_CONTEXT_TOKENS]
    effective_subjects = non_host_subjects if non_host_subjects else subject_tokens

    scored: list[tuple[float, dict[str, Any], list[str]]] = []

    for cap in caps:
        id_text, id_tokens, phrases = _capability_identity_corpus(cap)

        unmatched_compounds: list[str] = []
        for comp in compounds:
            comp_parts = [p for p in re.split(r"[/._-]+", comp) if p and p not in QUERY_STOPWORDS]
            if comp in id_tokens or comp in id_text:
                continue
            if comp_parts:
                part_hits = sum(1 for p in comp_parts if p in id_tokens)
                if (part_hits / len(comp_parts)) >= 0.75 and len(comp_parts) >= 2:
                    continue
            unmatched_compounds.append(comp)

        if unmatched_compounds:
            continue

        phrase_hits: list[str] = []
        for ph in phrases:
            if len(ph) < 2:
                continue
            if re.search(rf"(?<![a-z0-9]){re.escape(ph)}(?![a-z0-9])", q_lower):
                phrase_hits.append(ph)

        matched_subjects: list[str] = []
        for tok in effective_subjects:
            subparts = [p for p in re.split(r"[/._-]+", tok) if p and p not in QUERY_STOPWORDS]
            if tok in id_tokens or (subparts and all(p in id_tokens for p in subparts)):
                matched_subjects.append(tok)

        coverage = (len(matched_subjects) / len(effective_subjects)) if effective_subjects else 0.0

        strong_phrase = bool(phrase_hits) and (coverage >= 0.5 or not effective_subjects)
        strong_coverage = bool(matched_subjects) and coverage >= 0.75

        if not (strong_phrase or strong_coverage):
            continue

        if non_host_subjects and not phrase_hits:
            if not any(m in non_host_subjects for m in matched_subjects):
                continue

        score = round(
            (2.0 if phrase_hits else 0.0)
            + (max((len(p) for p in phrase_hits), default=0) * 0.05)
            + (coverage * 3.0)
            + (len(matched_subjects) * 0.25),
            4,
        )
        scored.append((score, cap, sorted(set(phrase_hits + matched_subjects))))

    if not scored:
        return {
            "available": True,
            "status": "NOT_TESTED",
            "abstained": True,
            "provenance": "[not tested]",
            "query": query_text,
            "reason": (
                "No grounded capability in registry matched all specific subject identifiers "
                f"(subjects={effective_subjects}, compounds={compounds}). "
                "Abstaining honestly instead of guessing — primitive has not been verified in the capability registry."
            ),
            "matches": [],
        }

    scored.sort(key=lambda item: (-item[0], item[1]["id"]))
    top_score, top_cap, top_reasons = scored[0]
    raw_status = top_cap.get("status")
    metrics = top_cap.get("measured_metrics") if isinstance(top_cap.get("measured_metrics"), dict) else {}
    if raw_status == "REJECT_STD0006" or top_cap.get("std0006_compliant") is False:
        result_status = "REJECT_STD0006"
    elif raw_status == "CANDIDATE_QUARANTINE_BLOCK" or metrics.get("ops03_quarantine_decision") == "QUARANTINE_BLOCK":
        result_status = "QUARANTINE_BLOCK"
    elif raw_status in VERIFIED_FOUND_STATUSES and top_cap.get("std0006_compliant") is True:
        result_status = "FOUND"
    else:
        return {
            "available": True,
            "status": "NOT_TESTED",
            "abstained": True,
            "provenance": "[not tested]",
            "query": query_text,
            "reason": (
                "Matched registry entry is not verified with strict STD-0006 compliance "
                f"(raw_status={raw_status!r}); failing closed to NOT_TESTED abstention."
            ),
            "matches": [],
        }

    return {
        "available": True,
        "status": result_status,
        "abstained": False,
        "provenance": top_cap.get("provenance") or "[not tested]",
        "query": query_text,
        "confidence_score": top_score,
        "matched_terms": top_reasons,
        "top_match": top_cap,
        "matches": [
            {
                "id": cap["id"],
                "name": cap.get("name"),
                "family": cap["family"],
                "status": cap.get("status"),
                "std0006_compliant": cap.get("std0006_compliant"),
                "score": sc,
                "matched_terms": terms,
            }
            for sc, cap, terms in scored[:3]
        ],
    }


def run_calibration(registry: dict[str, Any]) -> dict[str, Any]:
    """Run deterministic 10-case calibration suite (5 known + 5 unknown)."""
    now_iso = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    validated = _validate_registry_shape(registry)
    if validated is None:
        return {
            "available": False,
            "reason": REGISTRY_UNAVAILABLE,
            "provenance": "[not tested]",
            "calibrated_at_utc": now_iso,
            "total_cases": len(CALIBRATION_CASES),
            "known_score": "0/5",
            "abstention_score": "0/5",
            "total_score": f"0/{len(CALIBRATION_CASES)}",
            "known_passed": 0,
            "unknown_passed": 0,
            "fabrications": 0,
            "passed": False,
            "cases": [],
        }

    results: list[dict[str, Any]] = []
    known_passed = 0
    unknown_passed = 0
    fabrications = 0
    all_measured_live = True

    for case in CALIBRATION_CASES:
        res = query_registry(validated, case["query"])
        status_ok = res["status"] == case["expected_status"]
        if case["kind"] == "known":
            top = res.get("top_match") or {}
            id_ok = top.get("id") == case["expected_id"]
            metrics_blob = json.dumps(top.get("measured_metrics", {}))
            metrics_ok = all(sub in metrics_blob for sub in case["expected_metric_substrings"])
            if res.get("provenance") != "[measured live]":
                all_measured_live = False
            passed = status_ok and id_ok and metrics_ok
            if passed:
                known_passed += 1
        else:
            passed = status_ok and bool(res.get("abstained"))
            if passed:
                unknown_passed += 1
            else:
                fabrications += 1

        results.append({
            "case_id": case["case_id"],
            "kind": case["kind"],
            "query": case["query"],
            "expected_status": case["expected_status"],
            "actual_status": res["status"],
            "matched_id": (res.get("top_match") or {}).get("id"),
            "abstained": res.get("abstained"),
            "passed": passed,
        })

    total_passed = known_passed + unknown_passed
    passed_all = total_passed == len(CALIBRATION_CASES) and fabrications == 0
    return {
        "available": True,
        "provenance": "[measured live]" if (passed_all and all_measured_live) else "[not tested]",
        "calibrated_at_utc": now_iso,
        "total_cases": len(CALIBRATION_CASES),
        "known_score": f"{known_passed}/5",
        "abstention_score": f"{unknown_passed}/5",
        "total_score": f"{total_passed}/{len(CALIBRATION_CASES)}",
        "known_passed": known_passed,
        "unknown_passed": unknown_passed,
        "fabrications": fabrications,
        "passed": passed_all,
        "cases": results,
    }


def _summary_row(cap: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": cap["id"],
        "name": cap.get("name"),
        "family": cap["family"],
        "status": cap.get("status"),
        "provenance": cap.get("provenance"),
        "ask_id": cap.get("ask_id"),
        "license": cap.get("license"),
        "std0006_compliant": cap.get("std0006_compliant"),
        "verified_at_utc": cap.get("verified_at_utc"),
        "evidence_path": cap.get("evidence_path"),
    }


# --- MCP tool entry points -----------------------------------------------------------------------------------------------


def list_capabilities(
    family: str | None = None,
    status: str | None = None,
    limit: int = 100,
) -> dict[str, Any]:
    """List grounded capabilities across the 11 primitive families. Read-only."""
    _check_family(family)
    _check_status(status)
    _check_limit(limit)

    registry = load_registry()
    if registry is None:
        return {"available": False, "reason": REGISTRY_UNAVAILABLE}

    all_caps: list[dict[str, Any]] = list(registry.get("capabilities", []))
    counts_by_family: dict[str, int] = {fam: 0 for fam in PRIMITIVE_FAMILIES}
    counts_by_status: dict[str, int] = {}
    for cap in all_caps:
        fam = cap.get("family")
        if fam in counts_by_family:
            counts_by_family[fam] += 1
        st = str(cap.get("status", "UNKNOWN"))
        counts_by_status[st] = counts_by_status.get(st, 0) + 1

    filtered = all_caps
    if family is not None:
        filtered = [c for c in filtered if c.get("family") == family]
    if status is not None:
        filtered = [c for c in filtered if c.get("status") == status]

    covered = sorted({c["family"] for c in all_caps if c.get("family") in PRIMITIVE_FAMILIES})
    shown = [_summary_row(c) for c in filtered[:limit]]
    return {
        "available": True,
        "schema_version": registry.get("schema_version"),
        "registry_sha256": registry.get("registry_sha256"),
        "primitive_families": list(PRIMITIVE_FAMILIES),
        "covered_families": covered,
        "coverage": f"{len(covered)}/{len(PRIMITIVE_FAMILIES)}",
        "total_capabilities": len(all_caps),
        "matched_count": len(filtered),
        "returned_count": len(shown),
        "truncated": len(filtered) > limit,
        "counts_by_family": counts_by_family,
        "counts_by_status": dict(sorted(counts_by_status.items())),
        "capabilities": shown,
    }


def query_capability(query: str, family: str | None = None) -> dict[str, Any]:
    """Deterministic grounded lookup (FOUND | REJECT_STD0006 | QUARANTINE_BLOCK | NOT_TESTED). Read-only."""
    _check_query(query)
    _check_family(family)

    registry = load_registry()
    if registry is None:
        return {"available": False, "reason": REGISTRY_UNAVAILABLE}

    return query_registry(registry, query, family=family)
