"""Fetch and install a plugin or skill from a registered skill source (spec 0059, CONN-MARKETPLACE). Standard library only.

Spec 0049 let an admin register a skill source (skill_sources.py) and fetched nothing. `MarketplaceImport.run` is the
one fetch, and it is narrow on purpose:

- **Registered and on.** The source is a row of `skill_sources`, enabled (409 `source_disabled`). A `custom_skill` is
  its own SKILL.md text and is never fetched.
- **Allowlisted host.** A git source's host is one of LOOP_ENGINE_MARKETPLACE_HOSTS (a comma list of names, default
  `github.com`), else 403 `host_not_allowed`. A github.com repository is read from raw.githubusercontent.com
  (`/<owner>/<repo>/<ref>/<path>`), any other allowed host from `<repo_url>/raw/<ref>/<path>` (Gitea and Forgejo's
  form).
- **Pinned.** The source names a ref (409 `ref_not_pinned` without one). An install is pinned: the ref is a full
  40-digit commit, or the request names the manifest's `sha256` (an inspection answers it, so what is installed is
  what was inspected); else 409 `ref_not_pinned`. A named sha256 must be the fetched bytes' (409 `sha256_mismatch`).
- **Bounded and SSRF-safe.** One GET through `safe_fetch.safe_request` (every address the name resolves to must be
  public, the first pinned, no redirect followed), at most 256 KiB (413 `manifest_too_large`) and 10 seconds; a test
  passes `transport` instead of the network.
- **Verified structure.** The path (default `.claude-plugin/marketplace.json` for a git_marketplace,
  `.claude-plugin/plugin.json` for a plugin_repo; or any `.../SKILL.md`) is a checked relative path. A marketplace is a
  JSON object with a `plugins` list of at most 200 objects, each with a name; a plugin manifest an object with a name;
  a SKILL.md has YAML-style front matter with `name` and `description`. Anything else, or any text shaped like a key,
  is 422 `manifest_invalid`.

The answer names the manifest's sha256, its kind (`marketplace`, `plugin` or `skill`) and each item it offers with its
declared capabilities (commands, agents, skills, hooks, mcp_servers; a SKILL.md's `instructions`). Nothing is kept
unless `install` is true: then the one item (a marketplace's needs `item`, 400 `item_required`, 404 `no_such_item`)
becomes a `workbench_plugins` row, `<kind>:<slug>`, pinned to the source's ref and the manifest's sha256, with two rows
of the change trail in the same transaction: `plugin created` and `plugin executed` naming the source, ref and sha256.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from typing import Any, Callable, Mapping
from urllib.parse import quote, urlsplit

from .connector_actions import ConnectorRefused, check_path
from .policy_gate import PolicyGate
from .safe_fetch import FetchError, SsrfBlockedError, safe_request
from .skill_sources import SkillSources, check_source_id
from .workbench import PLUGIN_CATEGORY, WorkbenchInvalid, WorkbenchStore, check_change_actor, looks_like_a_key

HOSTS_ENV = "LOOP_ENGINE_MARKETPLACE_HOSTS"
DEFAULT_HOSTS = ("github.com",)
RAW_GITHUB = "raw.githubusercontent.com"
MANIFEST_MAX = 262_144
LICENSE_MAX = 120
TIMEOUT = 10.0
ITEMS_MAX = 200
COMMIT = re.compile(r"^[0-9a-f]{40}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
ITEM = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$")
DEFAULT_PATHS = {"git_marketplace": ".claude-plugin/marketplace.json", "plugin_repo": ".claude-plugin/plugin.json"}
CAPABILITY_KEYS = {"commands": "commands", "agents": "agents", "skills": "skills", "hooks": "hooks",
                   "mcpServers": "mcp_servers"}
BODY_FIELDS = ("source_id", "path", "item", "install", "sha256")

Transport = Callable[[str], tuple[int, bytes]]  # a test's stand-in for the one GET: url -> (status, body)


def _refused(status: int, code: str, detail: str) -> ConnectorRefused:
    return ConnectorRefused(status, code, detail)


def allowed_hosts(environ: Mapping[str, str] | None = None) -> frozenset[str]:
    env = os.environ if environ is None else environ
    raw = str(env.get(HOSTS_ENV, "") or "").strip()
    names = [h.strip().lower() for h in raw.split(",") if h.strip()] if raw else list(DEFAULT_HOSTS)
    return frozenset(names)


def _slug(name: str) -> str:
    slug = re.sub(r"[^a-z0-9._-]+", "-", name.lower()).strip("-._")[:64]
    if not slug or not slug[0].isalnum():
        raise _refused(422, "manifest_invalid", "an item's name gives no usable id")
    return slug


def _clean(value: Any, high: int, what: str, *, required: bool = False) -> str | None:
    if value is None and not required:
        return None
    if not isinstance(value, str) or (required and not value.strip()):
        raise _refused(422, "manifest_invalid", f"the manifest's {what} is not text")
    text = " ".join(value.split())[:high]
    if looks_like_a_key(text) or any(looks_like_a_key(w) for w in text.split()):
        raise _refused(422, "manifest_invalid", f"the manifest's {what} looks like it holds a key")
    return text


def _capabilities(entry: Mapping[str, Any]) -> list[str]:
    return sorted(cap for key, cap in CAPABILITY_KEYS.items() if entry.get(key) not in (None, [], {}, ""))


def _clean_license(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    if looks_like_a_key(text) or any(looks_like_a_key(w) for w in text.split()):
        raise _refused(422, "manifest_invalid", "the manifest's license looks like it holds a key")
    if len(text) > LICENSE_MAX:
        raise _refused(403, "license_not_foss", f"the manifest's license exceeds {LICENSE_MAX} characters")
    return text


def _item(entry: Any, kind: str = "plugin", *, default_license: Any = None, has_default_license: bool = False) -> dict:
    if not isinstance(entry, dict):
        raise _refused(422, "manifest_invalid", "a plugin entry is a JSON object")
    name = _clean(entry.get("name"), 120, "name", required=True)
    category = entry.get("category")
    version = entry.get("version")
    out = {"id": f"{kind}:{_slug(name)}", "kind": kind, "name": name,  # type: ignore[arg-type]
           "version": _clean(version, 40, "version") if isinstance(version, str) else None,
           "description": _clean(entry.get("description"), 500, "description") or "",
           "category": category if isinstance(category, str) and PLUGIN_CATEGORY.match(category) else "imported",
           "capabilities": _capabilities(entry)}
    if "license" in entry:
        out["license"] = _clean_license(entry.get("license"))
    elif has_default_license:
        out["license"] = _clean_license(default_license)
    return out


def _front_matter(text: str) -> dict:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        raise _refused(422, "manifest_invalid", "a SKILL.md opens with front matter between '---' lines")
    out: dict[str, str] = {}
    for line in lines[1:60]:
        if line.strip() == "---":
            return out
        key, sep, value = line.partition(":")
        if sep and re.fullmatch(r"[a-z][a-z0-9_-]{0,31}", key.strip()):
            out[key.strip()] = value.strip().strip("'\"")
    raise _refused(422, "manifest_invalid", "a SKILL.md's front matter is not closed")


def parse_manifest(kind: str, data: bytes) -> list[dict]:
    """The items a manifest offers: `kind` marketplace, plugin or skill. ManifestInvalid (422) for anything else."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise _refused(422, "manifest_invalid", "the manifest is not UTF-8 text") from None
    if kind == "skill":
        meta = _front_matter(text)
        entry: dict[str, Any] = {"name": meta.get("name"), "description": meta.get("description"),
                                 "category": meta.get("category")}
        if "license" in meta:
            entry["license"] = meta.get("license")
        item = _item(entry, "skill")
        return [{**item, "capabilities": ["instructions"]}]
    try:
        doc = json.loads(text)
    except ValueError:
        raise _refused(422, "manifest_invalid", "the manifest is not JSON") from None
    if not isinstance(doc, dict):
        raise _refused(422, "manifest_invalid", "the manifest is a JSON object")
    if kind == "plugin":
        return [_item(doc)]
    plugins = doc.get("plugins")
    if not isinstance(plugins, list) or not 1 <= len(plugins) <= ITEMS_MAX:
        raise _refused(422, "manifest_invalid", f"a marketplace lists 1 to {ITEMS_MAX} plugins")
    has_doc_license = "license" in doc
    doc_license = doc.get("license")
    items = [_item(p, default_license=doc_license, has_default_license=has_doc_license) for p in plugins]
    if len({i["id"] for i in items}) != len(items):
        raise _refused(422, "manifest_invalid", "two of the marketplace's plugins have the same id")
    return items


def raw_url(repo_url: str, ref: str, segments: list[str]) -> str:
    split = urlsplit(repo_url)
    path = "/".join(quote(s, safe="") for s in segments)
    if (split.hostname or "").lower() == "github.com":
        parts = [p for p in split.path.split("/") if p]
        if len(parts) != 2:
            raise _refused(422, "manifest_invalid", "a github.com source names <owner>/<repository>")
        owner, repo = parts[0], parts[1].removesuffix(".git")
        return f"https://{RAW_GITHUB}/{quote(owner, safe='')}/{quote(repo, safe='')}/{quote(ref, safe='')}/{path}"
    return f"{repo_url.removesuffix('.git')}/raw/{quote(ref, safe='')}/{path}"


def _source_repo(repo_url: str | None) -> str:
    if not repo_url:
        return ""
    parts = [p for p in urlsplit(repo_url).path.split("/") if p]
    if len(parts) < 2:
        return ""
    candidate = f"{parts[-2]}/{parts[-1].removesuffix('.git')}"
    return candidate if re.fullmatch(r"[A-Za-z0-9_.-]{1,64}/[A-Za-z0-9_.-]{1,100}", candidate) else ""


class MarketplaceImport:
    """The fetch, check and install (the module says how). `transport` and `resolver`/`connector` are for tests."""

    def __init__(self, *, environ: Mapping[str, str] | None = None, transport: Transport | None = None,
                 resolver: Callable | None = None, connector: Callable | None = None, timeout: float = TIMEOUT,
                 gate: PolicyGate | None = None, require_license: bool = True) -> None:
        self._env = os.environ if environ is None else environ
        self._transport, self._resolver, self._connector, self._timeout = transport, resolver, connector, timeout
        self._sources = SkillSources()
        self._gate = gate
        self._require_license = require_license

    def _fetch(self, url: str) -> bytes:
        if self._transport is not None:
            status, data = self._transport(url)
        else:
            try:
                page = safe_request(url, headers={"Accept": "application/json, text/markdown, text/plain"},
                                    timeout=self._timeout, max_bytes=MANIFEST_MAX, resolver=self._resolver,
                                    connector=self._connector)
            except SsrfBlockedError:
                raise _refused(403, "ssrf_blocked", "the source's host resolves to an address that is not public") from None
            except FetchError as exc:
                if exc.reason == "response_too_large":
                    raise _refused(413, "manifest_too_large", f"the manifest is over {MANIFEST_MAX} bytes") from None
                raise _refused(502, "fetch_failed", "the manifest could not be fetched") from None
            status, data = page.status, page.body
        if len(data) > MANIFEST_MAX:
            raise _refused(413, "manifest_too_large", f"the manifest is over {MANIFEST_MAX} bytes")
        if status != 200:
            raise _refused(502, "fetch_failed", f"the source answered http {status if 100 <= status <= 599 else 'none'}")
        return data

    def run(self, store: WorkbenchStore, body: Any, *, actor: str | None = None) -> tuple[int, dict]:
        """(201 when installed else 200, the answer). A refusal is ConnectorRefused (its status and code)."""
        actor = check_change_actor(actor)
        if not isinstance(body, dict) or "source_id" not in body or set(body) - set(BODY_FIELDS):
            raise WorkbenchInvalid(f"the body takes {', '.join(BODY_FIELDS)} (source_id required)")
        source = self._sources.get(store, check_source_id(body["source_id"]))
        install = body.get("install", False)
        if not isinstance(install, bool):
            raise WorkbenchInvalid("install is true or false")
        expected = body.get("sha256")
        if expected is not None and (not isinstance(expected, str) or not SHA256.match(expected)):
            raise WorkbenchInvalid("sha256 is 64 lower-case hex digits")
        item_name = body.get("item")
        if item_name is not None and (not isinstance(item_name, str) or not ITEM.match(item_name)):
            raise WorkbenchInvalid("item is a plugin's name: 1 to 64 letters, digits, spaces, '.', '_' or '-'")
        if not source["enabled"]:
            raise _refused(409, "source_disabled", "the skill source is switched off")
        if source["kind"] == "custom_skill":
            if body.get("path") is not None:
                raise WorkbenchInvalid("a custom skill is its own text: it takes no path")
            data, path, manifest_kind = source["skill_markdown"].encode("utf-8"), None, "skill"
        else:
            path = body.get("path") or DEFAULT_PATHS[source["kind"]]
            segments = check_path(path)
            if len(path) > 256:
                raise WorkbenchInvalid("path is at most 256 characters")
            manifest_kind = ("skill" if segments[-1] == "SKILL.md" else "marketplace" if segments[-1] == "marketplace.json"
                             else "plugin" if segments[-1].endswith(".json") else None)
            if manifest_kind is None:
                raise WorkbenchInvalid("path names a marketplace.json, a plugin's .json manifest or a SKILL.md")
            host = (urlsplit(source["repo_url"]).hostname or "").lower()
            if host not in allowed_hosts(self._env):
                raise _refused(403, "host_not_allowed", f"the source's host is not one {HOSTS_ENV} allows")
            ref = source["ref"]
            if ref is None or (install and not COMMIT.match(ref) and expected is None):
                raise _refused(409, "ref_not_pinned", "the source names a ref, and an install is pinned by a full commit"
                               " or by the manifest's sha256 (an inspection answers it)")
            data = self._fetch(raw_url(source["repo_url"], ref, segments))
        digest = hashlib.sha256(data).hexdigest()
        if expected is not None and digest != expected:
            raise _refused(409, "sha256_mismatch", "the manifest's sha256 is not the one the request named")
        items = parse_manifest(manifest_kind, data)
        answer = {"source_id": source["source_id"], "repo_url": source["repo_url"], "ref": source["ref"], "path": path,
                  "manifest_sha256": digest, "manifest_kind": manifest_kind, "items": items, "installed": None}
        if not install:
            return 200, answer
        if len(items) > 1 and item_name is None:
            raise _refused(400, "item_required", "the marketplace offers several plugins: name the item to install")
        chosen = items[0] if item_name is None else next(
            (i for i in items if item_name in (i["name"], i["id"].split(":", 1)[1])), None)
        if chosen is None:
            raise _refused(404, "no_such_item", "the manifest offers no such item")
        if "license" in chosen or self._require_license:
            admit = self._gate.admit_license if self._gate is not None else PolicyGate.admit_license
            if not admit(chosen.get("license")).allowed:
                raise _refused(403, "license_not_foss", "the item's license is not an approved FOSS SPDX license (STD-0006)")
        pinned = source["ref"] or ""
        if len(pinned) > 64:
            raise _refused(409, "ref_not_pinned", "the source's ref is longer than a plugin's pin (64 characters)")
        row = {"id": chosen["id"], "name": chosen["name"], "source_repo": _source_repo(source["repo_url"]),
               "pinned_ref": pinned, "sha256": digest, "category": chosen["category"],
               "description": chosen["description"], "enabled": True}
        with store._tx():
            made = store.create_plugin(row, actor=actor)
            store._record_change("plugin", made["id"], "executed", actor, [],
                                 f"imported from skill source {source['source_id']} @ {pinned[:12] or '-'};"
                                 f" {manifest_kind} sha256 {digest[:16]}")
        return 201, {**answer, "installed": made}


__all__ = ["DEFAULT_HOSTS", "HOSTS_ENV", "MANIFEST_MAX", "MarketplaceImport", "allowed_hosts", "parse_manifest",
           "raw_url"]
