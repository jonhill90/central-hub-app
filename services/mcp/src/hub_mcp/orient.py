"""hub_orient: one compact, read-only boot answer for a new agent session (spec 0017).

Its `mode` is "read-only", or "read+loop-control" when HUB_MCP_LOOP_API_URL turns the loop control tools on (spec
0024); only then does `tools` list them.

It gathers what the other tools would tell a front end on its first call: the notebook's checkout and which folders
are authoritative or frozen, the fact graph's counts and newest facts, c1's Argo CD applications, the working
contract and the tool list. c1's part counts every application (synced, healthy), lists each one that is not
Synced and Healthy, gives the hub's own applications in full and names them all. Each part fails on its own: an
unconfigured or broken backend becomes a section with available false and a reason from a fixed set of codes
(REASONS), never an error for the whole call; no exception's or driver's text ever reaches the answer. It starts
no process: c1 is read only in pure-HTTP in-cluster mode, and jumpbox mode (SSH) is skipped. The answer is deterministic for the same state (no clock) and never more than
BUDGET_BYTES, either as compact JSON or as the indented JSON text the MCP SDK sends; to fit, it drops application
names first, then recent facts, then entity kinds, then applications needing attention; the counts always stay.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from hub_mcp import c1, graph, loop_control, notebook

SCHEMA_VERSION = "hub-orient/v1"
BUDGET_BYTES = 6000
RECENT_FACTS = 8
RECENT_EVENTS_LIMIT = 5
WORK_SUMMARY_LIMIT = 5
PREFERENCES_MAX_BYTES = 2048
PREFERENCES_PATH_ENV = "HUB_MCP_PREFERENCES_PATH"
APPS_MAX = 60
ATTENTION_MAX = 20
# The hub's own applications, shown in full in c1.core whenever c1 has them, whatever their state.
CORE_APPS = ("central-hub-app", "facts-db", "hub-mcp")
KINDS_MAX = 20
TEXT_MAX = 120

# The only reasons a section can give; each is a fixed code, never built from an exception or a setting.
NOT_CONFIGURED = "not_configured"
NOTEBOOK_UNAVAILABLE = "notebook_unavailable"
GRAPH_MISCONFIGURED = "graph_misconfigured"
GRAPH_UNAVAILABLE = "graph_unavailable"
C1_UNAVAILABLE = "c1_unavailable"
JUMPBOX_MODE_SKIPPED = "jumpbox_mode_skipped"
CUT_TO_BUDGET = "cut_to_budget"
REASONS = frozenset({NOT_CONFIGURED, NOTEBOOK_UNAVAILABLE, GRAPH_MISCONFIGURED, GRAPH_UNAVAILABLE, C1_UNAVAILABLE,
                     JUMPBOX_MODE_SKIPPED, CUT_TO_BUDGET})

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
    "DNS: Split->Unbound; DNS-01 *.<zone>; plain naming",
)
TOOLS = {
    "hub_orient": "first call of a session: this summary",
    "notebook_search": "find notes by words in the searchable roots",
    "notebook_read": "read one note's lines by path",
    "graph_stats": "count the fact graph's entities, evidence and facts",
    "graph_query": "facts by subject, predicate, time and trust, with evidence",
    "c1_read": "read-only get on c1 (never Secrets)",
    "github_read": "PRs, issues or commits of an allowlisted repo",
    "loop_runs": "loop-engine's newest runs and their status",
    "loop_run_detail": "one loop run's receipt, steps and events",
    "work_list": "the shared task board: tasks, holders, status counts",
    "work_get": "one task with its claim and handoff timeline",
}
# Listed only in mode read+loop-control (spec 0024).
CONTROL_TOOLS = {
    "loop_graphs": "the graph files loop_start can run, with descriptions",
    "loop_start": "admin: start a loop-engine run of a graph file (dry run by default)",
    "loop_steer": "admin: queue a note for a run's next worker",
    "loop_approve": "admin: answer a paused run's question YES or NO",
    "loop_resume": "admin: resume an answered or failed run",
    "work_create": "admin: add a task to the board",
    "work_claim": "admin: claim a task (force with a reason)",
    "work_update": "admin: change a task at its expected_version",
    "work_handoff": "admin: hand a task to another agent with a note",
    "work_release": "admin: let go of a claimed task",
    "work_comment": "admin: comment on a task's timeline",
    "facts_assert": "admin: append a runtime fact",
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
            out["reason"] = NOTEBOOK_UNAVAILABLE
    else:
        out["reason"] = NOT_CONFIGURED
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


def graph_section() -> dict:
    """The graph's counts and newest facts. A failure's text (graph.py's, graph_pg.py's or the driver's, which can
    hold a path, a DSN or a server's message) is never read: only the store setting picks the reason code."""
    store = _graph_store()
    out: dict = {"configured": store != "none", "store": store}
    if store == "none":
        reason = NOT_CONFIGURED
    elif store == "both":
        reason = GRAPH_MISCONFIGURED
    else:
        try:
            view = graph.overview(RECENT_FACTS)
        except Exception:  # noqa: BLE001 - one backend never fails the whole call
            view = {"available": False}
        reason = None if view.get("available") else GRAPH_UNAVAILABLE
    if reason is not None:
        out["stats"] = {"available": False, "reason": reason}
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
    """Whether c1_read could answer here; hub_orient itself reads c1 only in incluster mode."""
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


def _incluster_apps() -> list[dict] | None:
    path = c1.build_incluster_path("get", "applications", "all")
    result = c1._api_get(path)
    if result.get("exit_code") != 0:
        return None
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


def c1_section() -> dict:
    """c1's applications, read only in incluster mode (one HTTPS GET, no process). Jumpbox mode would start ssh, so
    hub_orient skips it even when it is configured; c1_read still serves it."""
    mode = c1.c1_mode()
    out: dict = {"configured": _c1_configured(mode), "mode": mode if mode in c1.C1_MODES else "unknown"}
    if mode == "jumpbox":
        out.update(available=False, reason=JUMPBOX_MODE_SKIPPED)
        return out
    if not out["configured"]:
        out.update(available=False, reason=NOT_CONFIGURED)
        return out
    try:
        apps = _incluster_apps()
    except Exception:  # noqa: BLE001 - one backend never fails the whole call
        apps = None
    if apps is None:
        out.update(available=False, reason=C1_UNAVAILABLE)
        return out
    out.update(available=True, **summarize_apps(apps))
    return out


def _needs_attention(app: dict) -> bool:
    return app["sync"] != "Synced" or app["health"] != "Healthy"


def summarize_apps(apps: list[dict]) -> dict:
    """Counts over every application, then the ones needing attention (not Synced or not Healthy) in full, the
    hub's own (CORE_APPS) in full, and every name; only the lists are capped, each by name."""
    apps = sorted(apps, key=lambda a: a["name"])
    attention = [a for a in apps if _needs_attention(a)]
    by_name = {a["name"]: a for a in apps}
    return {
        "total": len(apps),
        "synced": sum(a["sync"] == "Synced" for a in apps),
        "healthy": sum(a["health"] == "Healthy" for a in apps),
        "attention_total": len(attention),
        "attention": attention[:ATTENTION_MAX],
        "core": [by_name[n] for n in CORE_APPS if n in by_name],
        "apps": [a["name"] for a in apps[:APPS_MAX]],
    }


# ---------- optional control-plane context (RB-0314) ----------

def _compact_work_summary(result: dict) -> dict | None:
    tasks = result.get("tasks") if isinstance(result.get("tasks"), list) else []
    counts = result.get("counts") if isinstance(result.get("counts"), dict) else {}
    top_open: list[dict] = []
    for item in tasks:
        if not isinstance(item, dict):
            continue
        status = str(item.get("status", "")).lower()
        if status in ("done", "closed", "cancelled"):
            continue
        top_open.append({
            "id": _clip(str(item.get("task_id") or item.get("id") or ""), 48),
            "title": _clip(str(item.get("title") or ""), 80),
            "status": _clip(status, 24),
        })
        if len(top_open) >= WORK_SUMMARY_LIMIT:
            break
    return {
        "counts": {str(_clip(k, 24)): v for k, v in list(counts.items())[:8] if isinstance(v, int)},
        "open": top_open,
    }


def _control_plane_orient_enabled() -> bool:
    return loop_control.configured() and os.environ.get("HUB_MCP_CONTROL_PLANE_ENABLED", "").strip().lower() in (
        "1", "true", "yes", "on",
    )


def work_summary_section() -> dict | None:
    if not _control_plane_orient_enabled():
        return None
    try:
        answer = loop_control._control(lambda: None, lambda: ("/work?limit=10", None), admin=False)
    except Exception:  # noqa: BLE001 - optional section never fails hub_orient
        return None
    if answer.get("ok") is not True or not isinstance(answer.get("result"), dict):
        return None
    return _compact_work_summary(answer["result"])


def recent_events_section() -> list[dict] | None:
    if not _control_plane_orient_enabled():
        return None
    try:
        answer = loop_control._control(
            lambda: None,
            lambda: (f"/api/v1/events/recent?limit={RECENT_EVENTS_LIMIT}", None),
            admin=False,
        )
    except Exception:  # noqa: BLE001 - optional section never fails hub_orient
        return None
    if answer.get("ok") is not True or not isinstance(answer.get("result"), dict):
        return None
    raw_events = answer["result"].get("events")
    if not isinstance(raw_events, list):
        return None
    compact: list[dict] = []
    for ev in raw_events[:RECENT_EVENTS_LIMIT]:
        if not isinstance(ev, dict):
            continue
        compact.append({
            "topic": _clip(str(ev.get("topic") or ""), 48),
            "summary": _clip(str(ev.get("summary") or ""), 96),
            "source": _clip(str(ev.get("source") or ""), 32),
        })
    return compact


def _read_local_preferences() -> str | None:
    raw_path = os.environ.get(PREFERENCES_PATH_ENV, "").strip()
    if not raw_path:
        return None
    try:
        data = Path(raw_path).read_bytes()[:PREFERENCES_MAX_BYTES]
    except OSError:
        return None
    text = data.decode("utf-8", errors="replace").strip()
    return text or None


def preferences_active_section() -> dict | list | str | None:
    if _control_plane_orient_enabled():
        try:
            answer = loop_control._control(lambda: None, lambda: ("/api/v1/preferences", None), admin=False)
        except Exception:  # noqa: BLE001 - optional section never fails hub_orient
            answer = {}
        if answer.get("ok") is True and isinstance(answer.get("result"), dict):
            res = answer["result"]
            raw = res.get("preferences")
            digest_text = ""
            try:
                rules = loop_control._control(
                    lambda: None,
                    lambda: ("/workbench/operator-rules", None),
                    admin=False,
                )
            except Exception:  # noqa: BLE001 - optional section never fails hub_orient
                rules = {}
            if isinstance(rules, dict) and rules.get("ok") is True and isinstance(rules.get("result"), dict):
                digest = rules["result"].get("digest")
                if isinstance(digest, str) and digest.strip():
                    digest_text = digest.strip()
            if raw is None:
                is_empty_store = (
                    res.get("total") == 0
                    and not res.get("likes")
                    and not res.get("dislikes")
                    and not res.get("active_constraints")
                )
                if is_empty_store and digest_text:
                    raw = digest_text
                elif digest_text:
                    # Place operator_rules FIRST so end-truncation at PREFERENCES_MAX_BYTES never drops them.
                    merged: dict = {"operator_rules": digest_text, **res}
                    existing_slice = res.get("compiled_slice")
                    if isinstance(existing_slice, str) and existing_slice.strip():
                        digest_lines = [ln.strip() for ln in digest_text.splitlines() if ln.strip()]
                        existing_set = {ln.strip() for ln in existing_slice.splitlines() if ln.strip()}
                        added = [ln for ln in digest_lines if ln not in existing_set]
                        if added:
                            merged["compiled_slice"] = "## Operator Rules\n" + "\n".join(added) + "\n\n" + existing_slice
                    raw = merged
                else:
                    raw = res
            elif digest_text:
                raw = {"operator_rules": digest_text, "preferences": raw}
            if isinstance(raw, str):
                encoded = raw.encode("utf-8")
                return raw if len(encoded) <= PREFERENCES_MAX_BYTES else encoded[:PREFERENCES_MAX_BYTES].decode("utf-8", errors="ignore")
            encoded = json.dumps(raw, separators=(",", ":")).encode("utf-8")
            if len(encoded) <= PREFERENCES_MAX_BYTES:
                return raw
            return encoded[:PREFERENCES_MAX_BYTES].decode("utf-8", errors="ignore")
    return _read_local_preferences()


# ---------- the answer ----------

def _fits(payload: dict) -> bool:
    """Both measures within the budget: compact JSON and the indented text the SDK sends."""
    return size(payload) <= BUDGET_BYTES and rendered_size(payload) <= BUDGET_BYTES


def mode() -> str:
    return "read+loop-control" if loop_control.configured() else "read-only"


def _minimal() -> dict:
    """The last resort: the fixed shape with nothing in it, a few hundred bytes."""
    cut = {"available": False, "reason": CUT_TO_BUDGET}
    return {"schema_version": SCHEMA_VERSION, "mode": mode(), "trimmed": True,
            "notebook": dict(cut), "graph": dict(cut), "c1": dict(cut), "working_contract": [], "tools": {}}


def _fit(payload: dict) -> dict:
    """Drop optional control-plane sections first, then application names, recent facts, entity kinds, and
    applications needing attention, until the payload fits; c1's counts and core applications stay.

    If fixed parts alone were ever too big, each backend section is cut to its availability; if even that does not
    fit, the answer is _minimal(). The result is checked against both measures before it is returned."""
    if _fits(payload):
        return payload
    payload["trimmed"] = True
    for opt_key in ("recent_events", "preferences_active", "work_summary"):
        if not _fits(payload) and opt_key in payload:
            payload.pop(opt_key, None)
    graph_out, c1_out = payload["graph"], payload["c1"]
    while not _fits(payload) and c1_out.get("apps"):
        c1_out["apps"].pop()
    while not _fits(payload) and graph_out.get("recent_facts"):
        graph_out["recent_facts"].pop()
    kinds = graph_out.get("stats", {}).get("by_kind")
    while not _fits(payload) and kinds:
        kinds.popitem()
    while not _fits(payload) and c1_out.get("attention"):
        c1_out["attention"].pop()
    if not _fits(payload):
        for key in ("notebook", "graph", "c1"):
            section = payload[key]
            payload[key] = {"configured": section.get("configured"), "available": False, "reason": CUT_TO_BUDGET}
    if not _fits(payload):
        payload = _minimal()
    if not _fits(payload):
        raise RuntimeError("hub_orient's minimal answer exceeds its size budget")
    return payload


def orient() -> dict:
    """The hub_orient answer: never raises for a backend's failure, never over BUDGET_BYTES (size and rendered_size)."""
    current = mode()
    payload: dict = {
        "schema_version": SCHEMA_VERSION,
        "mode": current,
        "notebook": notebook_section(),
        "graph": graph_section(),
        "c1": c1_section(),
        "working_contract": list(WORKING_CONTRACT),
        "tools": {**TOOLS, **(CONTROL_TOOLS if current == "read+loop-control" else {})},
    }
    work_summary = work_summary_section()
    if work_summary is not None:
        payload["work_summary"] = work_summary
    recent_events = recent_events_section()
    if recent_events is not None:
        payload["recent_events"] = recent_events
    preferences_active = preferences_active_section()
    if preferences_active is not None:
        payload["preferences_active"] = preferences_active
    return _fit(payload)
