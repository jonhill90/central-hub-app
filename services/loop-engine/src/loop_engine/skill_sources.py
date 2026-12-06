"""Skill sources: the marketplaces, plugin repositories and custom skills an admin adds (spec 0049). Standard library
only.

Spec 0042 pinned one catalog, jonhill90/skills at one commit. A skill source (`loop.skill_sources`, or the workbench
file's `skill_sources`) is one more place skills come from, added on /connect/extensions:

- `git_marketplace`: a git repository holding a marketplace (a list of plugins or skills), at `repo_url` and `ref`;
- `plugin_repo`: a git repository holding one plugin or skill, at `repo_url` and `ref`;
- `custom_skill`: a skill written in the browser, its SKILL.md text in `skill_markdown`, with no URL and no ref.

A repo_url is https to a named public host: never http, loopback, a cluster Service, a private name or an address
literal, and no user, password, query or fragment. A ref is a branch, tag or commit (`[A-Za-z0-9._/+-]`, no `..`).
Nothing in a source may look like a key or a credential: the name, the description, the URL, the ref (a 7 to 40
character lower-case hex commit is allowed) and every word of a custom skill's text are checked, so facts_reader may
read the row. Registering a source fetches nothing: it records where skills may come from, for a person (or a later
sync) to review; the pinned catalog stays what agents are given. `kind` is fixed once made. Each create, change and
deletion is a `skill_source` row of the change trail, in the same transaction.
"""

from __future__ import annotations

import ipaddress
import re
import secrets
from typing import Any
from urllib.parse import urlsplit

from .checkpoint import iso_utc
from .work_store import looks_like_a_credential
from .workbench import (
    HOST_NAME,
    MAX_URL,
    WorkbenchInvalid,
    WorkbenchNotFound,
    WorkbenchStore,
    _text,
    check_change_actor,
    is_local_host,
    looks_like_a_key,
)

SOURCE_ID = re.compile(r"^src-[0-9a-f]{8,64}$")
KINDS = ("git_marketplace", "plugin_repo", "custom_skill")
REF = re.compile(r"^[A-Za-z0-9._/+-]{1,128}$")
COMMIT = re.compile(r"^[0-9a-f]{7,40}$")
PRIVATE_SUFFIXES = (".local", ".internal", ".lan", ".home.arpa", ".localdomain", ".corp", ".intranet")
MARKDOWN_MAX = 65_536
DESCRIPTION_MAX = 1000
LIST_MAX = 200
FIELDS = ("name", "kind", "repo_url", "ref", "description", "skill_markdown", "enabled")
CHANGEABLE = ("name", "repo_url", "ref", "description", "skill_markdown", "enabled")
COLUMNS = ("source_id, name, kind, repo_url, ref, description, skill_markdown, enabled, created_by, created_at,"
           " updated_at")


def check_source_id(value: Any) -> str:
    if not isinstance(value, str) or not SOURCE_ID.match(value):
        raise WorkbenchInvalid("a skill source id is src- and 8 to 64 lower-case hex digits")
    return value


def _no_secret(text: str, what: str) -> str:
    if looks_like_a_key(text) or looks_like_a_credential(text) or "PRIVATE KEY" in text.upper():
        raise WorkbenchInvalid(f"{what} looks like it holds a key; a skill source never holds one")
    return text


def check_name(value: Any) -> str:
    return _no_secret(_text(value, "name", 1, 128), "name")


def check_description(value: Any) -> str:
    text = _text(value, "description", 0, DESCRIPTION_MAX, multiline=True)
    if any(looks_like_a_key(word) for word in text.split()):
        raise WorkbenchInvalid("description looks like it holds a key; a skill source never holds one")
    if looks_like_a_credential(text) or "PRIVATE KEY" in text.upper():
        raise WorkbenchInvalid("description looks like it holds a key; a skill source never holds one")
    return text


def check_repo_url(value: Any) -> str:
    """https to a named public host; no user, password, query or fragment; nothing shaped like a key. Returned without a
    trailing '/'."""
    _text(value, "repo_url", 1, MAX_URL)
    if any(ord(ch) <= 0x20 or ord(ch) >= 0x7F for ch in value) or "\\" in value:
        raise WorkbenchInvalid("repo_url holds only printable ASCII, with no space or backslash")
    if looks_like_a_key(value) or looks_like_a_credential(value):
        raise WorkbenchInvalid("repo_url holds no key")
    try:
        split = urlsplit(value)
        host = split.hostname
        port = split.port
    except ValueError:
        raise WorkbenchInvalid("repo_url cannot be parsed") from None
    if split.scheme.lower() != "https" or not host:
        raise WorkbenchInvalid("repo_url is an https URL with a host")
    if "@" in split.netloc or split.query or split.fragment or "?" in value or "#" in value:
        raise WorkbenchInvalid("repo_url names no user, password, query or fragment")
    if port is not None and not 1 <= port <= 65535:
        raise WorkbenchInvalid("repo_url's port is from 1 to 65535")
    host = host.lower().rstrip(".")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        raise WorkbenchInvalid("repo_url names a host, not an address")
    if is_local_host(host) or "." not in host or host.endswith(PRIVATE_SUFFIXES) or not HOST_NAME.match(host):
        raise WorkbenchInvalid("repo_url names a public host, never loopback, a cluster Service or a private name")
    if ".." in split.path:
        raise WorkbenchInvalid("repo_url's path has no '..'")
    return value.rstrip("/") if split.path not in ("", "/") else f"https://{split.netloc}"


def check_ref(value: Any) -> str | None:
    """None, or a branch, tag or commit: [A-Za-z0-9._/+-], 1 to 128 characters, no '..', nothing shaped like a key
    (a 7 to 40 character lower-case hex commit is allowed)."""
    if value is None:
        return None
    if not isinstance(value, str) or not REF.match(value) or ".." in value:
        raise WorkbenchInvalid("ref is null or a branch, tag or commit: 1 to 128 letters, digits, '.', '_', '/', '+' or"
                               " '-', with no '..'")
    if not COMMIT.match(value) and (looks_like_a_key(value) or looks_like_a_credential(value)):
        raise WorkbenchInvalid("ref looks like it holds a key")
    return value


def check_markdown(value: Any) -> str:
    text = _text(value, "skill_markdown", 1, MARKDOWN_MAX, multiline=True)
    if looks_like_a_credential(text) or "PRIVATE KEY" in text.upper() or any(looks_like_a_key(w) for w in text.split()):
        raise WorkbenchInvalid("skill_markdown looks like it holds a key; a skill names where one is kept, never it")
    return text


def _flag(value: Any) -> bool:
    if not isinstance(value, bool):
        raise WorkbenchInvalid("enabled is true or false")
    return value


def _shape(kind: str, repo_url: str | None, ref: str | None, markdown: str | None) -> None:
    if kind == "custom_skill":
        if markdown is None:
            raise WorkbenchInvalid("a custom_skill names skill_markdown")
        if repo_url is not None or ref is not None:
            raise WorkbenchInvalid("a custom_skill has no repo_url and no ref")
    else:
        if repo_url is None:
            raise WorkbenchInvalid(f"a {kind} names repo_url")
        if markdown is not None:
            raise WorkbenchInvalid(f"a {kind} has no skill_markdown")


def _source(row: dict) -> dict:
    return {
        "source_id": row["source_id"], "name": row["name"], "kind": row["kind"], "repo_url": row["repo_url"],
        "ref": row["ref"], "description": row["description"], "skill_markdown": row["skill_markdown"],
        "enabled": bool(row["enabled"]), "created_by": row["created_by"],
        "created_at": iso_utc(row["created_at"]), "updated_at": iso_utc(row["updated_at"]),
    }


def _summary(s: dict) -> str:
    where = s["repo_url"] + (f" @ {s['ref']}" if s["ref"] else "") if s["repo_url"] else f"{len(s['skill_markdown'])} characters"
    return f"{s['kind']}; {where}; {'enabled' if s['enabled'] else 'off'}"


class SkillSources:
    """The routes' rules over a workbench store."""

    def get(self, store: WorkbenchStore, source_id: str) -> dict:
        rows = store._rows(f"SELECT {COLUMNS} FROM skill_sources WHERE source_id = ?", (check_source_id(source_id),))
        if not rows:
            raise WorkbenchNotFound("no such skill source")
        return _source(rows[0])

    def listing(self, store: WorkbenchStore) -> dict:
        rows = store._rows(f"SELECT {COLUMNS} FROM skill_sources ORDER BY name, source_id LIMIT ?", (LIST_MAX,))
        sources = [_source(r) for r in rows]
        return {"skill_sources": sources, "count": len(sources)}

    def create(self, store: WorkbenchStore, body: Any, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        if not isinstance(body, dict) or set(body) - set(FIELDS):
            raise WorkbenchInvalid(f"a skill source takes {', '.join(FIELDS)}")
        for required in ("name", "kind"):
            if required not in body:
                raise WorkbenchInvalid(f"a new skill source names {required}")
        name = check_name(body["name"])
        kind = body["kind"]
        if not isinstance(kind, str) or kind not in KINDS:
            raise WorkbenchInvalid(f"kind is one of {', '.join(KINDS)}")
        repo_url = None if body.get("repo_url") is None else check_repo_url(body["repo_url"])
        ref = check_ref(body.get("ref"))
        markdown = None if body.get("skill_markdown") is None else check_markdown(body["skill_markdown"])
        _shape(kind, repo_url, ref, markdown)
        description = check_description(body.get("description", ""))
        enabled = _flag(body.get("enabled", True))
        now = store._now()
        source_id = "src-" + secrets.token_hex(8)
        with store._tx():
            store._write(
                f"INSERT INTO skill_sources ({COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (source_id, name, kind, repo_url, ref, description, markdown, store._param(enabled), actor,
                 store._param(now), store._param(now)),
            )
            made = self.get(store, source_id)
            store._record_change("skill_source", source_id, "created", actor, sorted(body), _summary(made))
        return made

    def update(self, store: WorkbenchStore, source_id: str, body: Any, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        if isinstance(body, dict) and "kind" in body:
            raise WorkbenchInvalid("a skill source's kind is fixed once it is made")
        if not isinstance(body, dict) or not body or set(body) - set(CHANGEABLE):
            raise WorkbenchInvalid(f"a change names one or more of {', '.join(CHANGEABLE)}")
        current = self.get(store, source_id)
        merged = dict(current)
        if "name" in body:
            merged["name"] = check_name(body["name"])
        if "repo_url" in body:
            merged["repo_url"] = None if body["repo_url"] is None else check_repo_url(body["repo_url"])
        if "ref" in body:
            merged["ref"] = check_ref(body["ref"])
        if "description" in body:
            merged["description"] = check_description(body["description"])
        if "skill_markdown" in body:
            merged["skill_markdown"] = None if body["skill_markdown"] is None else check_markdown(body["skill_markdown"])
        if "enabled" in body:
            merged["enabled"] = _flag(body["enabled"])
        _shape(merged["kind"], merged["repo_url"], merged["ref"], merged["skill_markdown"])
        with store._tx():
            store._write(
                "UPDATE skill_sources SET name = ?, repo_url = ?, ref = ?, description = ?, skill_markdown = ?,"
                " enabled = ?, updated_at = ? WHERE source_id = ?",
                (merged["name"], merged["repo_url"], merged["ref"], merged["description"], merged["skill_markdown"],
                 store._param(merged["enabled"]), store._param(store._now()), current["source_id"]),
            )
            after = self.get(store, current["source_id"])
            changed = sorted(k for k in CHANGEABLE if after[k] != current[k])
            store._record_change("skill_source", current["source_id"], "updated", actor, changed, _summary(after))
        return after

    def delete(self, store: WorkbenchStore, source_id: str, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        current = self.get(store, source_id)
        with store._tx():
            if store._write("DELETE FROM skill_sources WHERE source_id = ?", (current["source_id"],)) != 1:
                raise WorkbenchNotFound("no such skill source")
            store._record_change("skill_source", current["source_id"], "deleted", actor, [], _summary(current))
        return {"deleted": True, "source_id": current["source_id"]}
