#!/usr/bin/env python3
"""Import the owner's visual dictionary into the web app (spec 0055).

    python3 -I scripts/import_dictionary_data.py --words-manifest W.json --pdf-manifest P.json   # write the data
    python3 -I scripts/import_dictionary_data.py --check                                       # parity of the data
    python3 -I scripts/import_dictionary_data.py --check --words-manifest W.json --pdf-manifest P.json

The owner's notebook keeps two manifests: every numbered word of its words pages (1 to 1,453) and every term, with its
pages, of the paper arXiv:2608.21156v2 together with an index of the paper's 5,190 normalized words. The notebook is
private, so this repository never names where they live: their paths are arguments, and only their sha256 is kept.
Out come four files under services/web/src/lib/dictionary-data/, each one JSON value with one entry a line:

- words-entries.json: the 1,453 words (word_id, term, aka, category, definition, when, visual_family, draw_key,
  source_group); the bookmark links and handles are left behind, and --owner-name's name is written "the owner";
- pdf-terms.json: the 996 paper terms (id, term, normalized, category, pages, frequency, definition, context_snippet,
  visual_family);
- pdf-vocab-index.json: every one of the 5,190 normalized words -> its sorted, distinct 1-based pages;
- manifest-meta.json: the counts, the sources' sha256 and each data file's sha256.

Each entry's visual_family is one of FAMILIES, picked by keyword (the term counts three times, the category twice, the
definition once) with a tie or no hit settled by a stable hash of the entry, so the same input always draws the same
picture; words 1436 to 1453 (the X-research bookmark words) are x_research_motion, each with its own routine.

--check without the manifests rereads the four files and fails (exit 1) on a broken count, a gap in 1..1,453, an unknown
family or a sha256 that is not the file's; with them, it also rebuilds every file and fails on any byte of drift.
Standard library only.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "services/web/src/lib/dictionary-data"
FILES = ("words-entries.json", "pdf-terms.json", "pdf-vocab-index.json")
META = "manifest-meta.json"
SCHEMA = "central-hub-dictionary-data/1"
WORDS, PDF_TERMS, VOCAB = 1453, 996, 5190
BOOKMARK = range(1436, 1454)
X_RESEARCH = "x_research_motion"

# The sixteen parameterized families and the stems that pull an entry towards each. A stem matches at a word's start.
FAMILIES: dict[str, tuple[str, ...]] = {
    "graph_topology": ("graph", "node", "edge", "topolog", "constellation", "neighbo", "link", "web", "mesh", "cluster", "path"),
    "agent_orchestration": ("agent", "orchestrat", "swarm", "delegat", "supervis", "multi-agent", "team", "harness", "worker", "crew", "planner", "subagent"),
    "pipeline_flow": ("pipeline", "flow", "workflow", "stream", "queue", "deliver", "sequence", "dag", "chain-of", "handoff", "process", "funnel", "sankey"),
    "memory_retrieval": ("memory", "retriev", "rag", "index", "search", "recall", "cache", "embedding", "vector", "lookup", "note", "remember", "context"),
    "evaluation_metric": ("metric", "accuracy", "score", "eval", "gauge", "percent", "kpi", "stat", "measure", "number", "chart", "bar", "success", "rate", "count"),
    "security_boundary": ("secur", "firewall", "secret", "wallet", "auth", "permission", "sandbox", "guard", "policy", "attack", "vpn", "tunnel", "encrypt", "trust", "privacy", "safety", "jailbreak"),
    "network_packet": ("packet", "tcp", "udp", "dns", "ip", "ipv4", "rout", "subnet", "balanc", "proxy", "nat", "cdn", "vlan", "latency", "bgp", "network", "anycast", "osi", "port", "dhcp", "arp"),
    "ui_layout": ("layout", "page", "screen", "panel", "card", "tile", "widget", "interface", "button", "dashboard", "grid", "ui", "menu", "sidebar", "view", "canvas", "look", "style", "font", "type"),
    "spatial_geometry": ("3d", "space", "camera", "depth", "geometr", "shape", "particle", "physic", "orbit", "world", "globe", "light", "glow", "motion", "scene", "room", "hall", "place"),
    "data_structure": ("table", "tree", "list", "array", "schema", "block", "ledger", "record", "column", "row", "hash", "struct", "file", "json", "database", "token"),
    "state_machine": ("state", "loop", "status", "transition", "lifecycle", "retry", "checkpoint", "phase", "step", "runtime", "run", "progress", "sprint"),
    "protocol_handshake": ("protocol", "handshake", "message", "request", "respons", "api", "call", "mcp", "communicat", "talk", "tool", "interact", "dialog", "chat"),
    "benchmark_radar": ("benchmark", "bench", "leaderboard", "compar", "rank", "arena", "suite", "dataset", "test"),
    "ontology_hierarchy": ("ontolog", "taxonom", "hierarch", "categor", "class", "folder", "concept", "kind", "tag", "knowledge", "parts", "level", "ladder"),
    "consensus_vote": ("vote", "consensus", "judge", "verdict", "mining", "stak", "validator", "approv", "review", "critic", "debate", "reward", "coin", "chain"),
    "probability_wave": ("probab", "uncertain", "entropy", "forecast", "distribution", "spread", "statistic", "noise", "sound", "music", "wave", "random", "model", "llm", "sampl", "temperature", "learn", "train"),
}
FAMILY_IDS = tuple(FAMILIES)
STEMS = {f: re.compile(r"\b(?:" + "|".join(re.escape(s) for s in stems) + r")") for f, stems in FAMILIES.items()}
# A PDF term with no keyword hit falls back on its category before the hash.
PDF_FALLBACK = {"benchmark": "benchmark_radar", "metric": "evaluation_metric", "architecture": "agent_orchestration",
                "acronym": "protocol_handshake", "concept": "ontology_hierarchy", "method": "pipeline_flow"}


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def stable(s: str) -> int:
    return int(hashlib.sha256(s.encode("utf-8")).hexdigest()[:8], 16)


def family(key: str, term: str, category: str, definition: str, fallback: str | None = None) -> str:
    """The family whose stems an entry's words hit most (term x3, category x2, definition x1); a tie or no hit is
    settled by a stable hash of `key`."""
    t, c, d = term.lower(), category.lower(), definition.lower()
    score = {f: 3 * len(rx.findall(t)) + 2 * len(rx.findall(c)) + len(rx.findall(d)) for f, rx in STEMS.items()}
    best = max(score.values())
    if best == 0:
        return fallback or FAMILY_IDS[stable(key) % len(FAMILY_IDS)]
    top = [f for f in FAMILY_IDS if score[f] == best]
    return top[stable(key) % len(top)]


OWNER: re.Pattern | None = None  # set by --owner-name: the owner's name, written "the owner" in the data (a public repo)


def clean(s: object) -> str:
    s = re.sub(r"\s+", " ", str(s or "")).strip()
    return OWNER.sub("the owner", s) if OWNER else s


def words_entries(manifest: dict) -> list[dict]:
    out = []
    for e in sorted(manifest["entries"], key=lambda e: int(e["word_id"])):
        wid = int(e["word_id"])
        term, cat, definition = clean(e["term"]), clean(e["category"]), clean(e["definition"])
        out.append({
            "word_id": wid, "term": term, "aka": clean(e.get("aka")), "category": cat, "definition": definition,
            "when": clean(e.get("example")),
            "visual_family": X_RESEARCH if wid in BOOKMARK else family(f"w{wid}:{term}:{cat}", term, cat, definition),
            "draw_key": clean(e.get("draw_key")),
            "source_group": Path(str(e.get("source_file") or "")).stem,
        })
    return out


def pdf_terms(manifest: dict) -> list[dict]:
    out = []
    for t in manifest["terms"]:
        term, cat, definition = clean(t["term"]), clean(t["category"]), clean(t["definition"])
        out.append({
            "id": t["id"], "term": term, "normalized": clean(t["normalized"]), "category": cat,
            "pages": sorted({int(p) for p in t["pages"]}), "frequency": int(t["frequency"]), "definition": definition,
            "context_snippet": clean(t.get("context_snippet")),
            "visual_family": family(f"{t['id']}:{term}:{cat}", term, cat, definition, PDF_FALLBACK.get(cat)),
        })
    return out


def vocab_index(manifest: dict) -> dict[str, list[int]]:
    raw = manifest["raw_normalized_tokens_index"]
    return {k: sorted({int(p) for p in raw[k]}) for k in sorted(raw)}


def dump_list(rows: list) -> bytes:
    return ("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows) + "\n]\n").encode("utf-8")


def dump_index(ix: dict[str, list[int]]) -> bytes:
    lines = [json.dumps(k, ensure_ascii=False) + ":" + json.dumps(v, separators=(",", ":")) for k, v in ix.items()]
    return ("{\n" + ",\n".join(lines) + "\n}\n").encode("utf-8")


def build(words_path: Path, pdf_path: Path) -> dict[str, bytes]:
    wb, pb = words_path.read_bytes(), pdf_path.read_bytes()
    wm, pm = json.loads(wb), json.loads(pb)
    words, terms, ix = words_entries(wm), pdf_terms(pm), vocab_index(pm)
    files = {"words-entries.json": dump_list(words), "pdf-terms.json": dump_list(terms), "pdf-vocab-index.json": dump_index(ix)}
    src = pm["source_pdf"]
    meta = {
        "schema": SCHEMA,
        "words": len(words), "pdf_terms": len(terms), "pdf_vocab_tokens": len(ix), "total_cards": len(words) + len(terms),
        "x_research_words": [w["word_id"] for w in words if w["visual_family"] == X_RESEARCH],
        "source_pdf_arxiv": src["arxiv_id"], "source_pdf_title": src["title"], "source_pdf_pages": int(src["page_count"]),
        "source_pdf_sha256": src["sha256"],
        "words_manifest_schema": wm.get("schema"), "words_manifest_sha256": sha256_bytes(wb),
        "pdf_manifest_schema": pm.get("schema"), "pdf_manifest_sha256": sha256_bytes(pb),
        "visual_families": [*FAMILY_IDS, X_RESEARCH],
        "files": {name: sha256_bytes(b) for name, b in files.items()},
    }
    files[META] = (json.dumps(meta, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    return files


def check_files(out: Path) -> list[str]:
    """Every failure of the data files on disk, against their own meta and the counts this spec fixes."""
    errs: list[str] = []
    try:
        meta = json.loads((out / META).read_text(encoding="utf-8"))
        data = {n: (out / n).read_bytes() for n in FILES}
    except (OSError, ValueError) as e:
        return [f"cannot read the data: {e}"]
    for n, b in data.items():
        if meta.get("files", {}).get(n) != sha256_bytes(b):
            errs.append(f"{n}: sha256 is not manifest-meta.json's")
    words, terms, ix = (json.loads(data[n]) for n in FILES)
    ids = [w["word_id"] for w in words]
    if ids != list(range(1, WORDS + 1)):
        errs.append(f"words-entries.json: word ids are not 1..{WORDS} (got {len(ids)})")
    if len(terms) != PDF_TERMS or len({t["id"] for t in terms}) != PDF_TERMS:
        errs.append(f"pdf-terms.json: {len(terms)} terms, expected {PDF_TERMS} distinct")
    if len(ix) != VOCAB:
        errs.append(f"pdf-vocab-index.json: {len(ix)} words, expected {VOCAB}")
    if any(not v or v != sorted(set(v)) for v in ix.values()):
        errs.append("pdf-vocab-index.json: a word's pages are empty or not sorted and distinct")
    expect = {"words": WORDS, "pdf_terms": PDF_TERMS, "pdf_vocab_tokens": VOCAB, "total_cards": WORDS + PDF_TERMS}
    for k, v in expect.items():
        if meta.get(k) != v:
            errs.append(f"manifest-meta.json: {k} is {meta.get(k)!r}, expected {v}")
    known = {*FAMILY_IDS, X_RESEARCH}
    bad = [w["word_id"] for w in words if w["visual_family"] not in known] + [t["id"] for t in terms if t["visual_family"] not in known]
    if bad:
        errs.append(f"unknown visual_family on {bad[:5]}")
    xr = [w["word_id"] for w in words if w["visual_family"] == X_RESEARCH]
    if xr != list(BOOKMARK) or meta.get("x_research_words") != xr:
        errs.append(f"x_research_motion is not exactly words 1436..1453: {xr}")
    blob = b"".join([*data.values(), (out / META).read_bytes()])
    for leak in (b"/Users/", b"agent-notebook", b".gemini"):
        if leak in blob:
            errs.append(f"the data holds {leak.decode()!r}")
    if OWNER and OWNER.search(blob.decode("utf-8")):
        errs.append("the data holds the owner's name")
    return errs


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--words-manifest", type=Path, help="the notebook's dictionary-words-manifest.json")
    p.add_argument("--pdf-manifest", type=Path, help="the notebook's dictionary-pdf-manifest.json")
    p.add_argument("--out", type=Path, default=OUT)
    p.add_argument("--check", action="store_true", help="fail on any drift instead of writing")
    p.add_argument("--owner-name", default="", help="a name the words pages use for the owner; written 'the owner'")
    a = p.parse_args(argv)
    global OWNER
    OWNER = re.compile(r"\b" + re.escape(a.owner_name) + r"\b") if a.owner_name else None
    if bool(a.words_manifest) != bool(a.pdf_manifest):
        p.error("give both manifests, or neither with --check")
    if not a.check and not a.words_manifest:
        p.error("writing needs --words-manifest and --pdf-manifest")
    if a.words_manifest:
        built = build(a.words_manifest, a.pdf_manifest)
        if not a.check:
            a.out.mkdir(parents=True, exist_ok=True)
            for name, b in built.items():
                (a.out / name).write_bytes(b)
        else:
            drift = [n for n, b in built.items() if not (a.out / n).is_file() or (a.out / n).read_bytes() != b]
            if drift:
                print(f"drift: {', '.join(drift)} differ from the manifests; rerun without --check", file=sys.stderr)
                return 1
    errs = check_files(a.out)
    for e in errs:
        print(e, file=sys.stderr)
    if errs:
        return 1
    meta = json.loads((a.out / META).read_text(encoding="utf-8"))
    print(f"ok: {meta['words']} words + {meta['pdf_terms']} PDF terms = {meta['total_cards']} cards, "
          f"{meta['pdf_vocab_tokens']} PDF words indexed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
