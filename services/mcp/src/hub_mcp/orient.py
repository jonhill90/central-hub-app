"""hub_orient: one compact, read-only boot answer for a new agent session (spec 0017).

It gathers what the other tools would tell a front end on its first call: the notebook's checkout and which folders
are authoritative or frozen, the fact graph's counts and newest facts, c1's Argo CD applications, the working
contract and the tool list. Each part fails on its own: an unconfigured or broken backend becomes a section with
available false and a fixed reason, never an error for the whole call, and no reason carries a path, DSN, host or
driver text. The answer is deterministic for the same state (no clock) and never more than BUDGET_BYTES, either as
compact JSON or as the indented JSON text the MCP SDK sends; to fit, it drops recent facts first, then applications,
then entity kinds.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from hub_mcp import c1, graph, notebook

SCHEMA_VERSION = "hub-orient/v1"
BUDGET_BYTES = 6000
RECENT_FACTS = 8
APPS_MAX = 20
KINDS_MAX = 20
TEXT_MAX = 120
ERROR_MAX = 200

AUTHORITATIVE_ROOTS = (
    "01-notes/01a-atomic/", "01-notes/01r-research/", "01-notes/01h-handbook/",
    "02-projects/", "03-areas/", "04-resources/04r-repos/",
)
FROZEN_ROOTS = ("01-notes/01t-tasks/", "01-notes/01w-worklogs/", "01-notes/01i-incidents/")
WORKING_CONTRACT = (
    "FOSS only (STD-0006)",
    "Tag claims [measured live]/[sourced]/[not tested]",
    "Never read or print secrets",
    "WIP = 1",
    "c1 prod is sandbox: false",
)
TOOLS = {
    "hub_orient": "first call of a session: this summary",
    "notebook_search": "find notes by words in the searchable roots",
    "notebook_read": "read one note's lines by path",
    "graph_stats": "count the fact graph's entities, evidence and facts",
    "graph_query": "facts by subject, predicate, time and trust, with evidence",
    "c1_read": "read-only get on c1 (never Secrets)",
    "github_read": "PRs, issues or commits of an allowlisted repo",
}

_SHA_RE = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_REF_RE = re.compile(r"refs/[A-Za-z0-9._/-]{1,200}")
_GIT_FILE_MAX = 4096
_PACKED_REFS_MAX = 4 * 1024 * 1024
_SHORT_SHA = 12


def _clip(value: object, limit: int = TEXT_MAX) -> object:
    """Strings longer than limit end in an ellipsis at limit characters; other values pass unchanged."""
    if isinstance(value, str) and len(value) > limit:
        return value[: limit - 1] + "…"
    return value


def size(payload: dict) -> int:
    """The payload's size in bytes as compact JSON."""
    return len(json.dumps(payload, separators=(",", ":")).encode("utf-8"))


def rendered_size(payload: dict) -> int:
    """An upper bound, in bytes, on the text an MCP client is sent for this payload, and so on size() too.

    The SDK renders a tool's dict as JSON indented by 2 (pydantic_core.to_json); json.dumps with the same indent and
    separators escapes non-ASCII characters as well, so it is never smaller. BUDGET_BYTES bounds this measure.
    """
    return len(json.dumps(payload, indent=2).encode("utf-8"))


# ---------- notebook ----------

def _read_small(path: Path, limit: int = _GIT_FILE_MAX) -> str | None:
    try:
        with open(path, "rb") as fh:
            data = fh.read(limit + 1)
    except OSError:
        return None
    if len(data) > limit:
        return None
    return data.decode("utf-8", errors="replace")


def _git_dirs(checkout: Path) -> tuple[Path, Path] | None:
    """(git dir, common dir) for a checkout whose .git is a directory or a `gitdir:` file (worktree, submodule)."""
    dot_git = checkout / ".git"
    if dot_git.is_dir():
        git_dir = dot_git
    elif dot_git.is_file():
        text = _read_small(dot_git)
        if text is None or not text.startswith("gitdir:"):
            return None
        git_dir = checkout / text[len("gitdir:"):].strip()
        if not git_dir.is_dir():
            return None
    else:
        return None
    common = _read_small(git_dir / "commondir")
    common_dir = git_dir / common.strip() if common and common.strip() else git_dir
    return git_dir, common_dir


def _ref_sha(dirs: tuple[Path, ...], ref: str) -> str | None:
    for base in dirs:
        loose = _read_small(base / ref)
        if loose is not None and _SHA_RE.fullmatch(loose.strip()):
            return loose.strip()
    for base in dirs:
        packed = _read_small(base / "packed-refs", _PACKED_REFS_MAX)
        for line in (packed or "").splitlines():
            sha, _, name = line.partition(" ")
            if name == ref and _SHA_RE.fullmatch(sha):
                return sha
    return None


def head_sha(checkout: Path) -> str | None:
    """The short SHA HEAD points to, read from the git files themselves (no git process); None when unreadable.

    Only a validated hexadecimal SHA ever leaves this function, never a file's text.
    """
    dirs = _git_dirs(checkout)
    if dirs is None:
        return None
    head = _read_small(dirs[0] / "HEAD")
    if head is None:
        return None
    head = head.strip()
    if _SHA_RE.fullmatch(head):  # detached
        return head[:_SHORT_SHA]
    if not head.startswith("ref:"):
        return None
    ref = head[len("ref:"):].strip()
    if not _REF_RE.fullmatch(ref) or ".." in ref.split("/"):
        return None
    sha = _ref_sha(tuple(dict.fromkeys(dirs)), ref)
    return sha[:_SHORT_SHA] if sha else None


def notebook_section() -> dict:
    out: dict = {"configured": False, "available": False, "head_sha": None}
    value = os.environ.get(notebook.NOTEBOOK_DIR_ENV, "").strip()
    if value:
        out["configured"] = True
        root = Path(value)
        if root.is_dir():
            out["available"] = True
            out["head_sha"] = head_sha(root)
        else:
            out["note"] = f"no directory exists at the path in {notebook.NOTEBOOK_DIR_ENV}"
    else:
        out["note"] = f"{notebook.NOTEBOOK_DIR_ENV} is not set"
    out["authoritative_roots"] = list(AUTHORITATIVE_ROOTS)
    out["frozen_roots"] = list(FROZEN_ROOTS)
    out["searchable_roots"] = sorted(s + "/" for s in notebook.ALLOWED_SUBTREES)
    return out


# ---------- graph ----------

def _graph_store() -> str:
    dsn = os.environ.get(graph.GRAPH_DSN_ENV, "").strip()
    db = os.environ.get(graph.GRAPH_DB_ENV, "").strip()
    if dsn and db:
        return "both"
    return "postgres" if dsn else "sqlite" if db else "none"


def _safe_error(exc: Exception) -> str:
    """graph.py's and graph_pg.py's ValueErrors are fixed texts that name no value; anything else is reduced to its
    type. As a second guard, a message holding either variable's value is replaced."""
    if isinstance(exc, ValueError):
        message = str(exc)
        for name in (graph.GRAPH_DSN_ENV, graph.GRAPH_DB_ENV):
            value = os.environ.get(name, "").strip()
            if value and value in message:
                return "the graph could not be read"
        return str(_clip(message, ERROR_MAX))
    return f"the graph could not be read ({type(exc).__name__})"


def graph_section() -> dict:
    store = _graph_store()
    out: dict = {"configured": store != "none", "store": store}
    try:
        view = graph.overview(RECENT_FACTS)
    except Exception as exc:  # noqa: BLE001 - one backend never fails the whole call
        out["stats"] = {"available": False, "error": _safe_error(exc)}
        out["recent_facts"] = []
        return out
    if not view.get("available"):
        out["stats"] = {"available": False, "error": str(_clip(view.get("reason", ""), ERROR_MAX))}
        out["recent_facts"] = []
        return out
    kinds = sorted(view["by_kind"].items(), key=lambda kv: (-kv[1], str(kv[0])))
    out["stats"] = {
        "available": True,
        "entities": view["entities"],
        "evidence": view["evidence"],
        "facts": view["facts"],
        "active_facts": view["active_facts"],
        "by_kind": {str(_clip(k, 40)): n for k, n in kinds[:KINDS_MAX]},
        "by_trust_grade": view["by_trust"],
    }
    out["recent_facts"] = [
        {
            "subject_id": _clip(f["subject_id"]),
            "predicate": _clip(f["predicate"]),
            "object_value": _clip(f["object_value"]),
            "trust_grade": f["trust_grade"],
            "valid_from": _clip(f["valid_from"], 40),
        }
        for f in view["recent_facts"]
    ]
    return out


# ---------- c1 ----------

def _c1_configured(mode: str) -> bool:
    if mode == "incluster":
        return True
    if mode == "jumpbox":
        return all(os.environ.get(n, "").strip()
                   for n in ("HUB_MCP_JUMPBOX_HOST", "HUB_MCP_SSH_KEY", "HUB_MCP_KNOWN_HOSTS"))
    return False


def _short_revision(value: object) -> str | None:
    return value[:_SHORT_SHA] if isinstance(value, str) and _SHA_RE.fullmatch(value) else None


def _app(name: object, sync: object, health: object, revision: str | None) -> dict:
    return {"name": _clip(str(name or "")), "sync": _clip(str(sync or ""), 40),
            "health": _clip(str(health or ""), 40), "revision": revision}


def _incluster_apps() -> list[dict] | str:
    path = c1.build_incluster_path("get", "applications", "all")
    result = c1._api_get(path)
    if result.get("exit_code") != 0:
        return "c1's API server did not answer the read"
    apps = []
    for item in (result.get("data") or {}).get("items") or []:
        if not isinstance(item, dict):
            continue
        summary = c1._summarize(item)  # status only: an Application's spec (its sources) stays unread
        status = item.get("status") if isinstance(item.get("status"), dict) else {}
        sync = status.get("sync") if isinstance(status.get("sync"), dict) else {}
        apps.append(_app(summary.get("name"), summary.get("sync"), summary.get("health"),
                         _short_revision(sync.get("revision"))))
    return apps


def _jumpbox_apps() -> list[dict] | str:
    """kubectl's table through the wrapper: NAMESPACE NAME SYNC STATUS HEALTH STATUS; it shows no revision.

    Only parsed cells leave here; the wrapper's stderr, which can name the jumpbox, is never passed on."""
    result = c1.c1_read("get", "applications", "all")
    if result.get("exit_code") != 0:
        return "the read through the jumpbox failed"
    apps = []
    for line in (result.get("stdout") or "").splitlines()[1:]:
        cells = line.split()
        if len(cells) >= 4:
            apps.append(_app(cells[1], cells[2], cells[3], None))
    return apps


def c1_section() -> dict:
    mode = c1.c1_mode()
    out: dict = {"configured": _c1_configured(mode), "mode": mode if mode in c1.C1_MODES else "unknown"}
    if not out["configured"]:
        out.update(available=False, note=f"c1_read is not configured here (HUB_MCP_C1_MODE={out['mode']})")
        return out
    try:
        apps = _incluster_apps() if mode == "incluster" else _jumpbox_apps()
    except Exception as exc:  # noqa: BLE001 - one backend never fails the whole call
        apps = f"the read failed ({type(exc).__name__})"
    if isinstance(apps, str):
        out.update(available=False, note=apps)
        return out
    apps.sort(key=lambda a: a["name"])
    out.update(available=True, total=len(apps), apps=apps[:APPS_MAX])
    return out


# ---------- the answer ----------

def _fit(payload: dict) -> dict:
    """Drop the newest-facts list from its end, then applications, then entity kinds, until the payload fits.

    If fixed parts alone were ever too big, each backend section is cut to its availability, so the bound holds."""
    if rendered_size(payload) <= BUDGET_BYTES:
        return payload
    payload["trimmed"] = True
    graph_out, c1_out = payload["graph"], payload["c1"]
    while rendered_size(payload) > BUDGET_BYTES and graph_out.get("recent_facts"):
        graph_out["recent_facts"].pop()
    while rendered_size(payload) > BUDGET_BYTES and c1_out.get("apps"):
        c1_out["apps"].pop()
    kinds = graph_out.get("stats", {}).get("by_kind")
    while rendered_size(payload) > BUDGET_BYTES and kinds:
        kinds.popitem()
    if rendered_size(payload) > BUDGET_BYTES:
        for key in ("notebook", "graph", "c1"):
            section = payload[key]
            payload[key] = {"configured": section.get("configured"), "available": False,
                            "note": "cut to fit the size budget"}
    return payload


def orient() -> dict:
    """The hub_orient answer: never raises for a backend's failure, never over BUDGET_BYTES (rendered_size)."""
    payload = {
        "schema_version": SCHEMA_VERSION,
        "mode": "read-only",
        "notebook": notebook_section(),
        "graph": graph_section(),
        "c1": c1_section(),
        "working_contract": list(WORKING_CONTRACT),
        "tools": dict(TOOLS),
    }
    return _fit(payload)
