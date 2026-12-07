"""Box templates: the reusable agent boxes an admin builds on /agents (spec 0050). Standard library only.

A box template (`loop.box_templates`, or the workbench file's `box_templates`) is what `box_runner.box_spec` builds an
agent's Job and NetworkPolicy from in place of the deployment's defaults:

- `base_image`: an image pinned by digest (`...@sha256:<64 hex>`), never a tag alone;
- `command`: an argv (by default the agent-box entrypoint for an agent-box image, spec 0058, or `["sleep", "1800"]` for
  a stock one, so the box stays Running for the terminal), checked by
  `box_runner.check_command`: never a shell or `sh -c` and a string, no shell metacharacter, nothing shaped like a key;
- `cpu_millicores` (100 to 4000), `memory_mb` (128 to 8192), `ephemeral_mb` (128 to 10240) and `timeout_seconds` (60
  to 7200): the container's requests and limits, its `/workspace` size and the Job's deadline;
- `egress_policy`: `deny_all`, `loop_engine_only` (the default) or `https_allowlist`, which names 1 to 16 public DNS
  hosts in `allowed_hosts` (never an address, loopback, a cluster Service or a private name) and only then;
- `connector_ids`: up to 16 connector ids the box is meant for (slugs; the connector's key stays in the vault).

The API answers `command`, `allowed_hosts` and `connector_ids` as arrays; the table keeps them as JSON text. Nothing in
a template may look like a key (every text field is checked), so facts_reader may read the row. A name is unique.
Each create, change and deletion is a `box_template` row of the change trail, in the same transaction.
"""

from __future__ import annotations

import ipaddress
import json
import re
import secrets
from typing import Any

from .box_runner import EGRESS_POLICIES, PINNED_IMAGE, box_spec, check_command, default_command
from .checkpoint import iso_utc
from .work_store import looks_like_a_credential
from .workbench import (
    HOST_NAME,
    WorkbenchConflict,
    WorkbenchInvalid,
    WorkbenchNotFound,
    WorkbenchStore,
    _text,
    check_change_actor,
    check_slug,
    is_local_host,
    looks_like_a_key,
)

TEMPLATE_ID = re.compile(r"^bt-[0-9a-f]{16}$")
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$")
PRIVATE_SUFFIXES = (".local", ".internal", ".lan", ".home.arpa", ".localdomain", ".corp", ".intranet", ".ts" ".net",
                    ".svc", ".cluster.local")
DESCRIPTION_MAX = 1000
HOSTS_MAX = 16
CONNECTORS_MAX = 16
LIST_MAX = 200
BOUNDS = {"cpu_millicores": (100, 4000, 500), "memory_mb": (128, 8192, 512), "ephemeral_mb": (128, 10240, 1024),
          "timeout_seconds": (60, 7200, 1800)}
FIELDS = ("name", "description", "base_image", "command", *BOUNDS, "egress_policy", "allowed_hosts", "connector_ids")
COLUMNS = ("template_id, name, description, base_image, command_json, cpu_millicores, memory_mb, ephemeral_mb,"
           " timeout_seconds, egress_policy, allowed_hosts_json, connector_ids_json, created_by, created_at, updated_at")


def check_template_id(value: Any) -> str:
    if not isinstance(value, str) or not TEMPLATE_ID.match(value):
        raise WorkbenchInvalid("a box template id is bt- and 16 lower-case hex digits")
    return value


def _no_secret(text: str, what: str) -> str:
    if looks_like_a_key(text) or looks_like_a_credential(text) or "PRIVATE KEY" in text.upper():
        raise WorkbenchInvalid(f"{what} looks like it holds a key; a box template never holds one")
    return text


def check_name(value: Any) -> str:
    _text(value, "name", 1, 80)
    if not NAME.match(value):
        raise WorkbenchInvalid("name is 1 to 80 letters, digits, spaces, '.', '_' or '-', starting with a letter or digit")
    return _no_secret(value, "name")


def check_description(value: Any) -> str:
    text = _text(value, "description", 0, DESCRIPTION_MAX, multiline=True)
    if any(looks_like_a_key(word) for word in text.split()) or looks_like_a_credential(text) \
            or "PRIVATE KEY" in text.upper():
        raise WorkbenchInvalid("description looks like it holds a key; a box template never holds one")
    return text


def check_image(value: Any) -> str:
    if not isinstance(value, str) or not PINNED_IMAGE.match(value):
        raise WorkbenchInvalid("base_image is pinned by digest: <registry/name>@sha256:<64 lower-case hex digits>")
    head = value.rsplit("@", 1)[0]
    if looks_like_a_key(head) or looks_like_a_credential(head):
        raise WorkbenchInvalid("base_image looks like it holds a key")
    return value


def check_host(value: Any) -> str:
    """A public DNS name: never an address, loopback, a cluster Service or a private name; lower-case."""
    if not isinstance(value, str) or not 1 <= len(value) <= 253:
        raise WorkbenchInvalid("each allowed host is a DNS name of 1 to 253 characters")
    host = value.lower().rstrip(".")
    try:
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        pass
    else:
        raise WorkbenchInvalid("each allowed host is a name, never an address")
    if is_local_host(host) or "." not in host or host.endswith(PRIVATE_SUFFIXES) or not HOST_NAME.match(host):
        raise WorkbenchInvalid("each allowed host is a public DNS name, never loopback, a cluster Service or a private name")
    if looks_like_a_key(host):
        raise WorkbenchInvalid("an allowed host looks like it holds a key")
    return host


def _list(value: Any, what: str, most: int) -> list:
    if not isinstance(value, list) or len(value) > most:
        raise WorkbenchInvalid(f"{what} is a list of at most {most}")
    return value


def check_hosts(value: Any) -> list[str]:
    hosts = [check_host(h) for h in _list(value, "allowed_hosts", HOSTS_MAX)]
    if len(set(hosts)) != len(hosts):
        raise WorkbenchInvalid("allowed_hosts names each host once")
    return hosts


def check_connectors(value: Any) -> list[str]:
    ids = [check_slug(c, "each of connector_ids") for c in _list(value, "connector_ids", CONNECTORS_MAX)]
    if len(set(ids)) != len(ids):
        raise WorkbenchInvalid("connector_ids names each connector once")
    return ids


def _bound(value: Any, what: str) -> int:
    low, high, _ = BOUNDS[what]
    if type(value) is not int or not low <= value <= high:
        raise WorkbenchInvalid(f"{what} is a whole number from {low} to {high}")
    return value


def _policy(value: Any) -> str:
    if not isinstance(value, str) or value not in EGRESS_POLICIES:
        raise WorkbenchInvalid(f"egress_policy is one of {', '.join(EGRESS_POLICIES)}")
    return value


def _shape(template: dict) -> None:
    if template["egress_policy"] == "https_allowlist" and not template["allowed_hosts"]:
        raise WorkbenchInvalid("an https_allowlist template names 1 to 16 allowed_hosts")
    if template["egress_policy"] != "https_allowlist" and template["allowed_hosts"]:
        raise WorkbenchInvalid("only an https_allowlist template names allowed_hosts")


def check_fields(body: dict, base: dict | None = None) -> dict:
    """A template's fields, each checked, over `base` (a stored template) or the defaults."""
    merged: dict[str, Any] = dict(base) if base is not None else {
        "description": "", "command": None, "egress_policy": "loop_engine_only", "allowed_hosts": [],
        "connector_ids": [], **{k: d for k, (_, _, d) in BOUNDS.items()}}
    checks = {"name": check_name, "description": check_description, "base_image": check_image,
              "command": check_command, "egress_policy": _policy, "allowed_hosts": check_hosts,
              "connector_ids": check_connectors}
    for key, value in body.items():
        merged[key] = _bound(value, key) if key in BOUNDS else checks[key](value)
    if merged["command"] is None:  # spec 0058: the image's own keep-alive, once the image is known
        merged["command"] = default_command(merged.get("base_image", ""))
    _shape(merged)
    return merged


def _loads(text: Any) -> list:
    return json.loads(text) if isinstance(text, str) else list(text)


def _template(row: dict) -> dict:
    return {
        "template_id": row["template_id"], "name": row["name"], "description": row["description"],
        "base_image": row["base_image"], "command": _loads(row["command_json"]),
        **{k: int(row[k]) for k in BOUNDS}, "egress_policy": row["egress_policy"],
        "allowed_hosts": _loads(row["allowed_hosts_json"]), "connector_ids": _loads(row["connector_ids_json"]),
        "created_by": row["created_by"], "created_at": iso_utc(row["created_at"]),
        "updated_at": iso_utc(row["updated_at"]),
    }


def _summary(t: dict) -> str:
    return (f"{t['cpu_millicores']}m; {t['memory_mb']} MiB; {t['ephemeral_mb']} MiB disk; {t['timeout_seconds']} s;"
            f" egress {t['egress_policy']}; {len(t['command'])} argv")


def _dump(value: list) -> str:
    return json.dumps(value, separators=(",", ":"))


class BoxTemplates:
    """The routes' rules over a workbench store."""

    def get(self, store: WorkbenchStore, template_id: str) -> dict:
        rows = store._rows(f"SELECT {COLUMNS} FROM box_templates WHERE template_id = ?", (check_template_id(template_id),))
        if not rows:
            raise WorkbenchNotFound("no such box template")
        return _template(rows[0])

    def listing(self, store: WorkbenchStore) -> dict:
        rows = store._rows(f"SELECT {COLUMNS} FROM box_templates ORDER BY name, template_id LIMIT ?", (LIST_MAX,))
        templates = [_template(r) for r in rows]
        return {"box_templates": templates, "count": len(templates)}

    def _name_free(self, store: WorkbenchStore, name: str, template_id: str | None = None) -> None:
        rows = store._rows("SELECT template_id FROM box_templates WHERE name = ?", (name,))
        if any(r["template_id"] != template_id for r in rows):
            raise WorkbenchConflict("a box template of that name exists")

    def create(self, store: WorkbenchStore, body: Any, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        if not isinstance(body, dict) or set(body) - set(FIELDS):
            raise WorkbenchInvalid(f"a box template takes {', '.join(FIELDS)}")
        for required in ("name", "base_image"):
            if required not in body:
                raise WorkbenchInvalid(f"a new box template names {required}")
        t = check_fields(body)
        now = store._now()
        template_id = "bt-" + secrets.token_hex(8)
        with store._tx():
            self._name_free(store, t["name"])
            store._write(
                f"INSERT INTO box_templates ({COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (template_id, t["name"], t["description"], t["base_image"], _dump(t["command"]), t["cpu_millicores"],
                 t["memory_mb"], t["ephemeral_mb"], t["timeout_seconds"], t["egress_policy"], _dump(t["allowed_hosts"]),
                 _dump(t["connector_ids"]), actor, store._param(now), store._param(now)),
            )
            made = self.get(store, template_id)
            store._record_change("box_template", template_id, "created", actor, sorted(body), _summary(made))
        return made

    def update(self, store: WorkbenchStore, template_id: str, body: Any, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        if not isinstance(body, dict) or not body or set(body) - set(FIELDS):
            raise WorkbenchInvalid(f"a change names one or more of {', '.join(FIELDS)}")
        current = self.get(store, template_id)
        t = check_fields(body, current)
        with store._tx():
            self._name_free(store, t["name"], current["template_id"])
            store._write(
                "UPDATE box_templates SET name = ?, description = ?, base_image = ?, command_json = ?, cpu_millicores = ?,"
                " memory_mb = ?, ephemeral_mb = ?, timeout_seconds = ?, egress_policy = ?, allowed_hosts_json = ?,"
                " connector_ids_json = ?, updated_at = ? WHERE template_id = ?",
                (t["name"], t["description"], t["base_image"], _dump(t["command"]), t["cpu_millicores"], t["memory_mb"],
                 t["ephemeral_mb"], t["timeout_seconds"], t["egress_policy"], _dump(t["allowed_hosts"]),
                 _dump(t["connector_ids"]), store._param(store._now()), current["template_id"]),
            )
            after = self.get(store, current["template_id"])
            changed = sorted(k for k in FIELDS if after[k] != current[k])
            store._record_change("box_template", current["template_id"], "updated", actor, changed, _summary(after))
        return after

    def delete(self, store: WorkbenchStore, template_id: str, *, actor: str | None = None) -> dict:
        actor = check_change_actor(actor)
        current = self.get(store, template_id)
        with store._tx():
            if store._write("DELETE FROM box_templates WHERE template_id = ?", (current["template_id"],)) != 1:
                raise WorkbenchNotFound("no such box template")
            store._record_change("box_template", current["template_id"], "deleted", actor, [], _summary(current))
        return {"deleted": True, "template_id": current["template_id"]}

    def preview(self, store: WorkbenchStore, body: Any) -> dict:
        """An unsaved template's manifests for one agent (its `agent_id`, or a placeholder agent on c1): nothing is
        stored. The body is a template's fields (name and base_image required) and an optional agent_id."""
        if not isinstance(body, dict) or set(body) - {*FIELDS, "agent_id"}:
            raise WorkbenchInvalid(f"a preview takes {', '.join(FIELDS)} and agent_id")
        fields = {k: v for k, v in body.items() if k != "agent_id"}
        for required in ("name", "base_image"):
            if required not in fields:
                raise WorkbenchInvalid(f"a preview names {required}")
        t = check_fields(fields)
        t["template_id"] = "bt-" + "0" * 16  # not stored: a preview has no id of its own
        agent_id = body.get("agent_id")
        if agent_id is None:
            agent = {"agent_id": "preview", "box_runtime": "k8s-job", "box_target": "c1", "box_gui_vnc": False,
                     "skills": []}
        else:
            agent = store.get_agent(check_slug(agent_id, "agent_id"))
            if agent is None:
                raise WorkbenchNotFound("no such agent")
            if agent["box_runtime"] == "none":
                agent = {**agent, "box_runtime": "k8s-job"}
        spec = box_spec(agent, template=t)
        return {key: spec[key] for key in ("agent_id", "image", "image_pinned", "command", "egress_policy",
                                           "loop_namespace", "manifest_yaml", "checklist", "checks_passed",
                                           "checks_total")}
