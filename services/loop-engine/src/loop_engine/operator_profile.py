"""SPEC-0128. Compile one operator's confirmed rules into a slice of at most 2 KiB, export it into a harness's own
instruction file, and check a reply against the built-in stop gates.

Only the expressions in this file ever run against a reply. A rule row that carries any other expression is reported as
unchecked, never executed (SPEC-0125: stored patterns are untrusted data).
"""
from __future__ import annotations

import hashlib
import http.client
import json
import os
import re
import sys
import tempfile

SLICE_LIMIT = 2048
DIRECTIVE_MAX = 280
REPLY_MAX = 12_000
SLOTS = 5
PRIORITY_MAX = 100
TOP = "top5"

# gate -> the expression that means "reject", or None for a rule that is only injected. Every expression keeps its
# repeats bounded or separated by a character they cannot match, so none backtracks exponentially.
GATES = {
    "preference": None,
    TOP: None,
    "no_promises": (
        r"(?i)\b(?:i promise|you have my word|(?:i(?:['’]ll| will) (?:never|not)|i won['’]t)\b[^.\n]{0,80}\bagain"
        r"|it won['’]t happen again|i(?:['’]ll| will) (?:do better|be more careful))\b"
    ),
    "max_table_rows": (
        r"(?m)^[^\n|]*\|[^\n]*\n(?=[^\n|]*\|)(?=[^\n-]*-)[-|: \t>]+\n(?:[^\n|]*\|[^\n]*(?:\n|\Z)){6}"
    ),
    "evidence_required": (
        r"(?im)^(?!.*(?:\[(?:measured|source:)|https?://)).*\b(?:all|everything|fully)(?: [a-z]+)?(?: is| are|['’]s)?"
        r"(?: now)? (?:live|green|done|working|passing|deployed|fixed|verified|complete)\b(?=\s*(?:[.!,;:]|$|and\b))"
    ),
}
GATE_INFO = {
    "no_promises": ("No promises", "Never promise future behavior. State the fix or the mechanism instead."),
    "max_table_rows": ("5-row tables", "Keep every table to five data rows or fewer."),
    "evidence_required": ("Evidence for claims", "Put [measured] or [source: ...] on the same line as any claim that"
                                                 " everything is live, done or passing."),
}
_BY_PATTERN = {pattern: gate for gate, pattern in GATES.items() if pattern}
# The instruction file each harness reads for every project. Kept here, not in the web app, whose build names no home folder.
HARNESS_FILES = {
    "antigravity": "~/.gemini/GEMINI.md",
    "codex": "~/.codex/AGENTS.md",
    "claude-code": "~/.claude/CLAUDE.md",
    "hermes": "~/.hermes/SOUL.md",
}
BLOCK_START = "<!-- operator-profile:start -->"
BLOCK_END = "<!-- operator-profile:end -->"


def slot_of(rule_key: str) -> int | None:
    """The locked priority slot a rule holds, or None. The store reserves the `top5:` prefix for profile saves."""
    match = re.match(r"top5:([1-5]):", rule_key)
    return int(match[1]) if match else None


def slot_key(slot: int, actor: str) -> str:
    """The first holder's key. rule_key is unique, so a second first holder conflicts instead of doubling the slot."""
    return f"{TOP}:{slot}:{hashlib.sha256(actor.encode()).hexdigest()[:32]}"


def compile_profile(rows: list[dict]) -> dict:
    """Group confirmed rows and build the slice: locked priorities, then hard gates, then preferences.

    A line that would pass the limit is left out whole and its id listed in `omitted`; nothing is cut mid-sentence."""
    priorities = [{"slot": n, "id": None, "directive": None} for n in range(1, SLOTS + 1)]
    hard, soft = [], []
    for row in rows:
        slot = slot_of(row["rule_key"])
        text = " ".join(row["directive"].split())
        if slot:
            priorities[slot - 1] = {"slot": slot, "id": row["id"], "directive": text}
        elif row["enforcement_mode"] == "inject":
            soft.append({"id": row["id"], "directive": text, "priority": row["priority"]})
        else:
            hard.append({"id": row["id"], "directive": text, "priority": row["priority"],
                         "gate": _BY_PATTERN.get(row["regex_check"], "custom"), "regex_check": row["regex_check"],
                         "injected": row["enforcement_mode"] == "both"})
    sections = [
        ("Priority order (locked)", [(p["id"], f"{p['slot']}. {p['directive']}") for p in priorities if p["id"]]),
        ("Hard gates", [(r["id"], "- " + r["directive"]) for r in hard if r["injected"]]),
        ("Preferences", [(r["id"], "- " + r["directive"]) for r in soft]),
    ]
    text, omitted = "# Operator profile\n", []
    for title, lines in sections:
        heading = f"\n## {title}\n"
        for rule_id, line in lines:
            added = heading + line + "\n"
            if len((text + added).encode()) > SLICE_LIMIT:
                omitted.append(rule_id)
                continue
            text, heading = text + added, ""
    return {
        "data_only": True, "slice": text, "bytes": len(text.encode()), "limit": SLICE_LIMIT, "omitted": omitted,
        "priorities": priorities, "hard": hard, "soft": soft,
        "gates": [{"id": gate, "label": label, "directive": directive}
                  for gate, (label, directive) in GATE_INFO.items()],
    }


def check_reply(profile: dict, reply: str) -> dict:
    """Run the active built-in gates over a reply. With no gate to run the verdict is UNCHECKED, never PASS."""
    reply = reply.replace("\r\n", "\n").replace("\r", "\n")
    violations, unchecked, checked = [], [], 0
    for rule in profile["hard"]:
        pattern = GATES.get(rule["gate"])
        if pattern is None:
            unchecked.append(rule["id"])
            continue
        checked += 1
        found = re.search(pattern, reply)
        if found:
            violations.append({"id": rule["id"], "gate": rule["gate"], "directive": rule["directive"],
                               "match": found[0].strip()[:200]})
    verdict = "REJECT" if violations else "PASS" if checked else "UNCHECKED"
    return {"verdict": verdict, "checked": checked, "unchecked": unchecked, "violations": violations}


# --- the export CLI ------------------------------------------------------------------------------------------------------


def add_arguments(parser) -> None:
    parser.add_argument("--api-url", required=True, help="loop-engine's base URL: https, or http to loopback")
    parser.add_argument("--actor", required=True, help="whose rules, as the workbench records them (web:<user>)")
    credential = parser.add_mutually_exclusive_group()
    credential.add_argument("--bearer-token-env", metavar="VAR")
    credential.add_argument("--token-file", metavar="FILE", help="a mode 0600 file holding the API token")
    parser.add_argument("--format", choices=("markdown", "json"), default="markdown")
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--harness", choices=tuple(HARNESS_FILES), help="replace only the marked block in that harness's"
                        " own instruction file, keeping all other text")
    target.add_argument("--into", metavar="FILE", help="the same, in FILE")


def fetch_profile(api_url: str, actor: str, token: str | None) -> dict:
    from .harness_worker import check_hub_url

    target = check_hub_url(api_url)
    connection = http.client.HTTPSConnection if target.scheme == "https" else http.client.HTTPConnection
    client = connection(target.hostname, target.port, timeout=10)
    headers = {"Accept": "application/json", "X-Central-Hub-Actor": actor}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        client.request("GET", target.path.rstrip("/") + "/workbench/operator-rules?view=profile", headers=headers)
        response = client.getresponse()
        raw = response.read(1024 * 1024)
        if response.status != 200:
            raise ValueError(f"loop-engine answered {response.status}")
        profile = json.loads(raw)
        text = profile["slice"]
        if not isinstance(text, str) or len(text.encode()) > SLICE_LIMIT:
            raise ValueError("loop-engine sent no slice within the limit")
        return profile
    finally:
        client.close()


def merge_block(existing: str, text: str) -> str:
    """`existing` with the one marked block replaced, or appended when there is none. Unpaired markers are refused."""
    if BLOCK_START in text or BLOCK_END in text:
        raise ValueError("a rule holds an operator-profile marker; reword it")
    block = f"{BLOCK_START}\n{text.rstrip()}\n{BLOCK_END}"
    starts, ends = existing.count(BLOCK_START), existing.count(BLOCK_END)
    if (starts, ends) == (0, 0):
        return (existing.rstrip("\n") + "\n\n" if existing.strip() else "") + block + "\n"
    head, tail = existing.find(BLOCK_START), existing.find(BLOCK_END)
    if (starts, ends) != (1, 1) or tail < head:
        raise ValueError("the file's operator-profile markers are not one matched pair; fix it by hand")
    return existing[:head] + block + existing[tail + len(BLOCK_END):]


def write_block(path: str, text: str) -> None:
    path = os.path.realpath(os.path.expanduser(path))  # a symlinked instruction file stays a symlink
    try:
        with open(path, encoding="utf-8", newline="") as handle:
            existing = handle.read()
        mode = os.stat(path).st_mode & 0o777
    except FileNotFoundError:
        existing, mode = "", 0o600
    merged = merge_block(existing, text)
    if merged == existing:
        return
    descriptor, temporary = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".operator-profile-")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="") as handle:
            handle.write(merged)
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    except BaseException:
        os.unlink(temporary)
        raise


def export_profile(args) -> int:
    from .harness_worker import WorkerError, read_token

    try:
        into = HARNESS_FILES[args.harness] if args.harness else args.into
        if into and args.format == "json":
            raise ValueError("--harness and --into write Markdown only")
        token = None
        if args.token_file:
            token = read_token(args.token_file)
        elif args.bearer_token_env:
            token = os.environ.get(args.bearer_token_env)
            if not token:
                raise ValueError(f"{args.bearer_token_env} is not set")
        profile = fetch_profile(args.api_url, args.actor, token)
        if into:
            write_block(into, profile["slice"])
            print(f"{into}: {profile['bytes']} bytes", file=sys.stderr)
        else:
            sys.stdout.write(profile["slice"] if args.format == "markdown"
                             else json.dumps(profile, indent=2, ensure_ascii=True) + "\n")
        if profile["omitted"]:
            print(f"warning: {len(profile['omitted'])} rule(s) did not fit in {SLICE_LIMIT} bytes", file=sys.stderr)
        return 0
    except (OSError, ValueError, KeyError, TypeError, WorkerError, http.client.HTTPException) as exc:
        print(f"export-profile: {exc}", file=sys.stderr)
        return 1
