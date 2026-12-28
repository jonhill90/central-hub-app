"""The workbench's agents, model providers and models, today's usage, and a provider's reachability probe (spec 0035).
Standard library only; `PgWorkbenchStore` is in `pg_checkpoint.py`, so that module stays the only one importing
psycopg.

Every value is checked here before any statement runs, so both stores refuse the same input with the same sentence,
and no sentence repeats the value it refuses. The tables are configuration: a row changes in place, and an agent's
`version` grows by one with each change, so a writer that read version 3 and sends `"version": 3` is refused (409)
if someone else changed it first.

A provider never holds a key. `secret_ref` says where the key is kept, `openbao:<path>` or `env:<VARIABLE>`, and
`key_hint` is at most 16 characters of which at most 6 are letters or digits, enough to tell two keys apart. Text that
looks like a key (`sk-`, `ghp_`, `Bearer `, a long hex or base64 run) is refused in both.

`probe_provider` asks a provider's model list once, with no key, through `safe_fetch` (a public HTTPS address, pinned,
no redirect), or, for an `ollama` or (spec 0038) `openai_compatible` provider on loopback or a cluster Service only,
straight to that host, still with no redirect. Spec 0040 makes it honest: a 2xx answer is `connected`, 401 or 403
`auth_required` (the server is there and wants a key, which the probe never sends), any other 4xx `not_connected`
(`client_error`: a 404 never claims a connection), 500 and above `degraded`, and a refusal or failure `not_connected`
with the fetcher's reason code. The probe is a parameter, so tests never reach the internet.

Spec 0075: an `openai_compatible` provider (OmniRoute on the VPS) may name, over http or https, a host the deployment's
VPS egress proxy allowlists by name on one of its ports (`egress_proxy.proxy_for`: LOOP_ENGINE_VPS_EGRESS_PROXY set,
the host in LOOP_ENGINE_VPS_EGRESS_HOSTS, never an address); `check_base_url` admits it for that kind alone and only
while the proxy is set, and the probe and the chat reach it only through the proxy. Any other http host, and any address
that is not public, is `EgressNotAllowed` (a WorkbenchInvalid), which a chat turn answers as `egress_not_allowed`.

Spec 0040 pins a key to its endpoint: an `anthropic` provider's base_url is https://api.anthropic.com and an `openai`
one's https://api.openai.com, unless the deployment names the host in LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS (a comma list
of host names, empty by default); and a provider with a secret_ref on a cluster Service is reached over https only, so
a key never crosses the cluster's network in plaintext (a keyless loopback or cluster provider is unchanged).
`check_key_endpoint` is the rule, run on every create and change here and again by `secret_resolver` before a key is
read. Every create, change and delete of an agent, provider or model appends one row to `workbench_changes` (who, what,
which fields, and a summary that names only a base_url's host or a secret_ref, never a key or free text);
`list_changes` reads it.

`usage_summary` reads the policy gate's ledger (spec 0032) since midnight UTC: calls, tokens, the sum of reported
costs (None when no call reported one, never 0) and how many calls reported none, in all and by principal.

Spec 0038: a model may carry its price, `input_cost_per_mtok` and `output_cost_per_mtok` in US dollars a million
tokens, each None (unpriced) or an amount; a chat call is priced only when both are set.

Spec 0042: connectors, the systems an agent may reach (Proxmox, Grafana, OPNsense, Keycloak, Obsidian, Azure through
OpenTofu, an MCP server, a git forge), and the skills and plugins installed for agents. A connector keeps its key as a
provider does, never in the row: secret_ref (an env: one names LOOP_ENGINE_CONNECTOR_* or HUB_CONNECTOR_* only) and a
masked key_hint. Its endpoint_url is https, or http to loopback or a cluster Service for a connector with no
secret_ref. `probe_connector` asks its kind's keyless path once through the same probe as a provider's and records
`connected`, `auth_required`, `unreachable` or `error`. Both tables change in place with a version, as an agent does,
and every create, change and delete appends a `connector` or `plugin` row to the change trail.

Spec 0044: an `acpx_harness` provider is a subscription harness (Claude Max through claude-acpx, Codex through
codex-acpx, Gemini through gemini-acpx) run by a pull worker off the cluster (harness_dispatch.py, harness_worker.py): it
holds no key and no URL, its base_url is `acpx://<harness>`, and its probe asks the harness queue whether a worker that
runs the harness has heartbeated lately. The same database keeps the queue's workers and jobs.

Spec 0046: an agent names the saved connectors bound to it (`connector_ids`, each checked against the connectors that
exist when the list is written, and a bound connector cannot be deleted), and the same database keeps the boxes
launched for agents (`box_executions`, `box_events`; box_live.py reads and writes them). A connector's executed action
(connector_exec.py) and a box's launch, command and stop are rows of the change trail: op `executed`, or entity_kind
`box`.

Spec 0047: a provider names its lane, `api` (the default), `open_weight_fast` (a fast open-weight inference provider:
Groq, Cerebras, Together, an OmniRoute open-weight proxy or a local vLLM or Ollama) or `subscription` (an acpx_harness
provider, always, and no other); every answer carries the effective lane. `record_call_speed` keeps what a live call
measured, latency_ms and tokens_per_sec (output tokens a second), on its model and tokens_per_sec on its provider, so
/connect and /agents show each lane's speed. The same database keeps the scheduled triggers (scheduler.py).

Spec 0080: the same database keeps /studio's dashboards (`studio_dashboards`, replaced whole; studio_dashboards.py).

Spec 0043: the same database keeps /chat's threads (`chat_threads`, changed in place) and their append-only messages
(`chat_messages`); `chat_threads.py` reads and writes them through this store, and `_append_usage` lets a chat turn write
its usage ledger row in the same transaction as its messages.
"""

from __future__ import annotations

import contextlib
import datetime
import http.client
import ipaddress
import json
import os
import re
import sqlite3
import ssl
import threading
import time
import unicodedata
import uuid
from decimal import Decimal, InvalidOperation
from typing import Any, Callable, Iterable
from urllib.parse import urlsplit

from . import egress_proxy
from .checkpoint import canonical_json, iso_utc
from .policy_gate import COST_STEP, SQLITE_USAGE_SCHEMA, as_utc, utc_now
from .safe_fetch import USER_AGENT, FetchError, RedirectRefusedError, SsrfBlockedError, safe_fetch, validate_public_ip

SLUG = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
HANDLE = re.compile(r"^@[a-z0-9][a-z0-9_-]{0,63}$")
MODEL_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$")
CAPABILITY = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
AGENT_STATUSES = ("running", "idle", "paused", "draft")
BOX_RUNTIMES = ("k8s-job", "container", "none")
BOX_TARGETS = ("c1", "talos", "azure")
PROVIDER_KINDS = ("anthropic", "openai", "openai_compatible", "ollama", "acpx_harness")
# Spec 0044: the subscription harnesses an acpx_harness provider names, as acpx://<harness>.
ACPX_HARNESSES = ("claude-acpx", "codex-acpx", "gemini-acpx")
# W38: expanded with official direct workstation-bridge harnesses for worker dispatch.
HARNESSES = (
    "claude-acpx",
    "codex-acpx",
    "gemini-acpx",
    "antigravity",
    "hermes",
    "openclaw",
    "claude-code",
    "codex",
)
HARNESS_SCHEME = "acpx://"
# Spec 0047: a provider's lane; `subscription` is an acpx_harness provider's and only its.
LANES = ("api", "open_weight_fast", "subscription")
PROVIDER_STATUSES = ("connected", "auth_required", "not_connected", "degraded", "unknown")
MAX_INT = 2**31 - 1  # INTEGER
MAX_COST_LIMIT = Decimal("9999.999999")  # NUMERIC(10,6)
MAX_LIST = 64
MAX_CAPABILITIES = 32
MAX_CONTEXT_WINDOW = 100_000_000
MAX_SOUL = 16_000
MAX_URL = 512
KEY_HINT_MAX = 16
KEY_HINT_SHOWN = 6
USAGE_PRINCIPALS_MAX = 100

SECRET_REF = re.compile(r"^(openbao|env|vault):([A-Za-z0-9/_.-]{1,128})$")
# Spec 0045: a key kept in the workbench's own vault (secret_vault.py), a provider's under providers/, a connector's
# under connectors/.
VAULT_REF = re.compile(r"^vault:(providers|connectors)/[a-z0-9][a-z0-9_-]{0,63}$")
ENV_VARIABLE = re.compile(r"^[A-Z_][A-Z0-9_]{0,127}$")
OPENBAO_SEGMENT = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
# What a key looks like: a known prefix at the start or after a separator, or a long run of hex or token characters.
_KEY_PREFIX = re.compile(r"(?:^|[\s:/=])(?:sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer\s)", re.IGNORECASE)
_LONG_HEX = re.compile(r"[0-9a-fA-F]{32,}")
_LONG_TOKEN = re.compile(r"[A-Za-z0-9+_=-]{40,}")
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
CLUSTER_SUFFIX = ".svc.cluster.local"
# The kinds that may name loopback or a cluster Service: a self-hosted Ollama, or (spec 0038) an OpenAI-compatible
# server beside it, such as a gateway in the cluster.
LOCAL_KINDS = ("ollama", "openai_compatible")

# Spec 0040: the one host a kind's key is for, unless the deployment allows another by name.
PINNED_HOSTS = {"anthropic": "api.anthropic.com", "openai": "api.openai.com"}
# Spec 0078: the one endpoint a connector kind's key is for, with no exception (not loopback, not the egress proxy).
# Its value is the endpoint as stored; the paths it may be named by besides are "" and "/".
PINNED_CONNECTOR_ENDPOINTS = {"cloudflare": "https://api.cloudflare.com/client/v4"}
ALLOWED_HOSTS_ENV = "LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS"
HOST_NAME = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$")
CHANGE_KINDS = ("agent", "provider", "model", "connector", "plugin", "secret", "box", "schedule", "skill_source",
                "box_template")
CHANGE_OPS = ("created", "updated", "deleted", "executed")
CHANGE_ACTOR = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$")
DEFAULT_CHANGE_ACTOR = "api"
CHANGES_DEFAULT = 100
CHANGES_MAX = 500
SUMMARY_MAX = 1000

PROBE_PATHS = {"anthropic": "/v1/models", "openai": "/models", "openai_compatible": "/models", "ollama": "/api/tags"}
PROBE_TIMEOUT = 5.0
PROBE_MAX_BYTES = 65_536

# Spec 0042: the systems an agent may reach (connectors) and the skills and plugins installed for agents. Spec 0049: and
# the secret store (OpenBao), a Kubernetes cluster's API, a Paperclip instance and the Tailscale API. Spec 0078: and
# Cloudflare's API (connector_cloudflare.py); plus read-only web feeds (RSS/Atom/JSON Feed, connector_feeds.py).
CONNECTOR_KINDS = ("proxmox", "grafana", "opnsense", "keycloak", "obsidian", "azure_tofu", "mcp_server", "git_forge",
                   "openbao", "kubernetes", "paperclip", "tailscale", "cloudflare", "web_feed")
CONNECTOR_STATUSES = ("not_tested", "connected", "auth_required", "unreachable", "error")
ACCESS_MODES = ("read_only", "approval_gated")
# What a connector's probe asks under its endpoint_url: a path each system answers without a key ('' is the URL itself).
CONNECTOR_PROBE_PATHS = {
    "proxmox": "/api2/json/version", "grafana": "/api/health", "opnsense": "/api/core/firmware/status",
    "keycloak": "/.well-known/openid-configuration", "obsidian": "/", "azure_tofu": "", "mcp_server": "", "git_forge": "",
    "openbao": "/v1/sys/health", "kubernetes": "/version", "paperclip": "", "tailscale": "/api/v2",
    "cloudflare": "/user/tokens/verify", "web_feed": "",
}
# Spec 0078: the statuses a kind's keyless probe answers when it is there and wants the key the probe never sends,
# besides 401 and 403 (Cloudflare's API answers a call with no Authorization header 400).
PROBE_AUTH_STATUSES = {"cloudflare": (400,)}
# A connector's env: secret_ref names one of these and nothing else (secret_resolver.py reads them), never a variable
# named for a place or a connection.
CONNECTOR_ENV_PREFIXES = ("LOOP_ENGINE_CONNECTOR_", "HUB_CONNECTOR_")
DENIED_ENV_SUFFIXES = ("_DIR", "_PATH", "_FILE", "_URL", "_DSN")
CONNECTOR_SECRETS_DIR_ENV = "LOOP_ENGINE_CONNECTOR_SECRETS_DIR"
PLUGIN_KINDS = ("skill", "plugin", "mcp_bundle")
PLUGIN_ID = re.compile(r"^(skill|plugin|mcp_bundle):[a-z0-9][a-z0-9._-]{0,63}$")
SOURCE_REPO = re.compile(r"^[A-Za-z0-9_.-]{1,64}/[A-Za-z0-9_.-]{1,100}$")
PINNED_REF = re.compile(r"^[A-Za-z0-9._/+-]{0,64}$")
SHA256_HEX = re.compile(r"^[0-9a-f]{64}$")
PLUGIN_CATEGORY = re.compile(r"^[a-z][a-z0-9-]{0,39}$")
CONNECTOR_FIELDS = ("id", "name", "kind", "endpoint_url", "access_mode", "secret_ref", "key_hint", "enabled", "notes")
PLUGIN_FIELDS = ("id", "kind", "name", "source_repo", "pinned_ref", "sha256", "category", "description", "enabled")


class WorkbenchError(Exception):
    """The store could not be read or written. Its message names no DSN, path or driver text."""


class WorkbenchInvalid(ValueError):
    """A value the workbench refuses; its message names the field, never the value."""


class EgressNotAllowed(WorkbenchInvalid):
    """Spec 0075: a base_url c1's loop-engine cannot reach: http to a host that is neither local nor on the VPS egress
    proxy's allowlist, or an address that is not public."""


class WorkbenchNotFound(LookupError):
    """No such agent, provider or model."""


class WorkbenchConflict(Exception):
    """The id is taken, or the row changed since the version the writer read."""


# --- the checks ----------------------------------------------------------------------------------------------------------


def _text(value: Any, what: str, low: int, high: int, *, multiline: bool = False, blank: bool = False) -> str:
    if not isinstance(value, str) or not low <= len(value) <= high:
        raise WorkbenchInvalid(f"{what} is a string of {low} to {high} characters")
    if low and not blank and not value.strip():
        raise WorkbenchInvalid(f"{what} is not only spaces")
    for ch in value:
        if multiline and ch in "\n\r\t":
            continue
        if unicodedata.category(ch) in ("Cc", "Cs"):
            raise WorkbenchInvalid(f"{what} has a control character or a lone surrogate")
    return value


def _choice(value: Any, what: str, choices: tuple[str, ...]) -> str:
    if not isinstance(value, str) or value not in choices:
        raise WorkbenchInvalid(f"{what} is one of {', '.join(choices)}")
    return value


def _whole(value: Any, what: str, low: int = 0, high: int = MAX_INT) -> int:
    if type(value) is not int or not low <= value <= high:
        raise WorkbenchInvalid(f"{what} is a whole number from {low} to {high}")
    return value


def _flag(value: Any, what: str) -> bool:
    if type(value) is not bool:
        raise WorkbenchInvalid(f"{what} is true or false")
    return value


def _strings(value: Any, what: str, item_max: int, count_max: int = MAX_LIST) -> list[str]:
    if not isinstance(value, list) or len(value) > count_max:
        raise WorkbenchInvalid(f"{what} is a list of at most {count_max} strings")
    return [_text(v, f"each of {what}", 1, item_max) for v in value]


def _cost_limit(value: Any, what: str = "daily_cost_usd_limit") -> Decimal | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float, str, Decimal)):
        raise WorkbenchInvalid(f"{what} is null or an amount in US dollars")
    try:
        amount = Decimal(str(value).strip())
    except InvalidOperation:
        raise WorkbenchInvalid(f"{what} is null or an amount in US dollars") from None
    if not amount.is_finite() or amount < 0 or amount > MAX_COST_LIMIT:
        raise WorkbenchInvalid(f"{what} is from 0 to {MAX_COST_LIMIT}")
    if amount != amount.quantize(COST_STEP):
        raise WorkbenchInvalid(f"{what} has at most 6 decimal places")
    return amount.quantize(COST_STEP)


def looks_like_a_key(text: str) -> bool:
    """Whether text looks like a credential rather than a reference to one or a masked hint of it."""
    return bool(_KEY_PREFIX.search(text) or _LONG_HEX.search(text) or _LONG_TOKEN.search(text))


def check_secret_ref(value: Any, namespace: str = "providers") -> str | None:
    """None, `env:<VARIABLE>` (upper-case, digits, '_'), `openbao:<path>` (segments of letters, digits, '_', '.'
    and '-') or (spec 0045) `vault:<namespace>/<slug>`, the namespace `providers` for a provider and `connectors` for
    a connector; never anything that looks like a key."""
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > 140:
        raise WorkbenchInvalid("secret_ref is null, openbao:<path>, env:<VARIABLE> or vault:<namespace>/<slug>")
    if looks_like_a_key(value):
        raise WorkbenchInvalid("secret_ref names where a key is kept, never the key itself")
    match = SECRET_REF.match(value)
    if not match:
        raise WorkbenchInvalid("secret_ref is null, openbao:<path>, env:<VARIABLE> or vault:<namespace>/<slug>")
    scheme, ref = match.groups()
    if scheme == "vault" and (not VAULT_REF.match(value) or not ref.startswith(f"{namespace}/")):
        raise WorkbenchInvalid(f"a vault: secret_ref here is vault:{namespace}/<slug>")
    if scheme == "env" and not ENV_VARIABLE.match(ref):
        raise WorkbenchInvalid("an env: secret_ref names an environment variable: upper-case letters, digits and '_'")
    if scheme == "openbao" and not all(OPENBAO_SEGMENT.match(s) and s not in (".", "..") for s in ref.split("/")):
        raise WorkbenchInvalid("an openbao: secret_ref is a path of non-empty segments, with no '.' or '..' segment")
    return value


def check_key_hint(value: Any) -> str | None:
    """None, or 1 to 16 characters with at most 6 letters or digits shown, such as '••••7Q2f'."""
    if value is None:
        return None
    _text(value, "key_hint", 1, KEY_HINT_MAX, blank=True)
    if looks_like_a_key(value):
        raise WorkbenchInvalid("key_hint is a masked hint, never the key itself")
    if sum(ch.isalnum() for ch in value) > KEY_HINT_SHOWN:
        raise WorkbenchInvalid(f"key_hint is masked: at most {KEY_HINT_SHOWN} letters or digits shown")
    return value


def is_local_host(host: str | None) -> bool:
    """Loopback by name or address, or a Kubernetes Service name: the hosts only a LOCAL_KINDS provider may name."""
    if not host:
        return False
    host = host.lower().rstrip(".")
    return host in LOCAL_HOSTS or host.endswith(CLUSTER_SUFFIX)


def check_base_url(kind: str, value: Any) -> str:
    """https to a host that is not local and, when it is an address, a public one; or, for an ollama or
    openai_compatible provider only, http or https to loopback or a cluster Service; or, for an openai_compatible
    provider only (spec 0075), http or https to a host the VPS egress proxy allowlists, while it is set. No user,
    password, query or fragment. Returned without a trailing '/'."""
    _text(value, "base_url", 1, MAX_URL)
    if kind == "acpx_harness" or value.startswith(HARNESS_SCHEME):
        if kind != "acpx_harness" or value not in acpx_harness_urls():
            raise WorkbenchInvalid("an acpx_harness provider's base_url is acpx://claude-acpx, acpx://codex-acpx or"
                                   " acpx://gemini-acpx, and only it names one")
        return value
    if any(ord(ch) <= 0x20 or ord(ch) >= 0x7F for ch in value) or "\\" in value:
        raise WorkbenchInvalid("base_url holds only printable ASCII, with no space or backslash")
    try:
        split = urlsplit(value)
        host = split.hostname
        port = split.port
    except ValueError:
        raise WorkbenchInvalid("base_url cannot be parsed") from None
    scheme = split.scheme.lower()
    if scheme not in ("https", "http") or not host:
        raise WorkbenchInvalid("base_url is an https URL with a host")
    if "@" in split.netloc or split.query or split.fragment or "?" in value or "#" in value:
        raise WorkbenchInvalid("base_url names no user, password, query or fragment")
    if port is not None and not 1 <= port <= 65535:
        raise WorkbenchInvalid("base_url's port is from 1 to 65535")
    local = is_local_host(host)
    if kind == "openai_compatible" and not local and egress_proxy.proxy_for(value) is not None:
        # Spec 0075: OmniRoute on the VPS, a host name (never an address) the proxy allowlists on one of its ports,
        # reached only through that proxy, so http (the tailnet's own encryption) is allowed for it alone.
        return value.rstrip("/") if split.path not in ("", "/") else f"{scheme}://{split.netloc}"
    if local and kind not in LOCAL_KINDS:
        raise WorkbenchInvalid("only an ollama or openai_compatible provider may be on loopback or a cluster Service")
    if scheme == "http" and not local:
        raise EgressNotAllowed("base_url is https; http is only for a provider on loopback or a cluster Service, or an"
                               " openai_compatible one on a host the VPS egress proxy allowlists")
    if not local:
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass  # a name: safe_fetch checks every address it resolves to, at each probe
        else:
            try:
                validate_public_ip(host)
            except SsrfBlockedError:
                raise EgressNotAllowed("base_url's address is not a public one") from None
    return value.rstrip("/") if split.path not in ("", "/") else f"{scheme}://{split.netloc}"


def acpx_harness_urls() -> tuple[str, ...]:
    return tuple(HARNESS_SCHEME + h for h in ACPX_HARNESSES)


def harness_urls() -> tuple[str, ...]:
    return tuple(HARNESS_SCHEME + h for h in HARNESSES)


def provider_harness(provider: dict) -> str | None:
    """The harness an acpx_harness provider names, else None."""
    url = provider.get("base_url") or ""
    if provider.get("kind") != "acpx_harness" or not url.startswith(HARNESS_SCHEME):
        return None
    harness = url[len(HARNESS_SCHEME):]
    return harness if harness in HARNESSES else None


def check_keyless_harness(kind: str, secret_ref: Any, key_hint: Any) -> None:
    """Spec 0044: an acpx_harness provider holds no key, no reference to one and no hint."""
    if kind == "acpx_harness" and (secret_ref is not None or key_hint is not None):
        raise WorkbenchInvalid("an acpx_harness provider needs no key: its secret_ref and key_hint are null")


def allowed_provider_hosts(environ: Any = None) -> frozenset[str]:
    """The deployment's extra provider hosts (LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS), lower-case names only; a value that
    is not a host name is left out."""
    env = os.environ if environ is None else environ
    names = (h.strip().lower().rstrip(".") for h in str(env.get(ALLOWED_HOSTS_ENV, "") or "").split(","))
    return frozenset(h for h in names if h and HOST_NAME.match(h))


def check_key_endpoint(kind: str, base_url: str, secret_ref: str | None, *, environ: Any = None) -> None:
    """Spec 0040: an anthropic or openai provider's base_url is its kind's own host (or one the deployment allows), and a
    provider with a secret_ref on a cluster Service is https. WorkbenchInvalid naming the rule, never the URL."""
    try:
        split = urlsplit(base_url)
        host = (split.hostname or "").lower().rstrip(".")
    except ValueError:
        raise WorkbenchInvalid("base_url cannot be parsed") from None
    pinned = PINNED_HOSTS.get(kind)
    if pinned is not None and host != pinned and host not in allowed_provider_hosts(environ):
        raise WorkbenchInvalid(
            f"an {kind} provider's base_url is https://{pinned}, or a host the deployment names in {ALLOWED_HOSTS_ENV}"
        )
    if secret_ref is not None and host.endswith(CLUSTER_SUFFIX) and split.scheme.lower() != "https":
        raise WorkbenchInvalid("a provider with a secret_ref on a cluster Service is https: a key never goes in plaintext")


def connector_env_allowed(variable: str) -> bool:
    """Whether a connector's env: secret_ref may name the variable (spec 0042): LOOP_ENGINE_CONNECTOR_* or
    HUB_CONNECTOR_*, and never one named for a place or a connection."""
    return (variable.startswith(CONNECTOR_ENV_PREFIXES) and variable != CONNECTOR_SECRETS_DIR_ENV
            and not variable.endswith(DENIED_ENV_SUFFIXES))


def check_connector_secret_ref(value: Any) -> str | None:
    """check_secret_ref, and an env: reference on the connectors' allowlist."""
    ref = check_secret_ref(value, "connectors")
    if ref is not None and ref.startswith("env:") and not connector_env_allowed(ref[4:]):
        raise WorkbenchInvalid("a connector's env: secret_ref names a LOOP_ENGINE_CONNECTOR_ or HUB_CONNECTOR_ variable")
    return ref


def check_endpoint_url(value: Any, secret_ref: str | None, kind: str | None = None) -> str:
    """Spec 0042, a connector's endpoint: https to a named host that is not local, or http or https to loopback or a
    cluster Service; never an address literal other than loopback (the web app's rule too). http only for a connector
    with no secret_ref, so a key never goes in plaintext. A path is kept (a Keycloak realm, say); no user, password,
    query or fragment, and nothing that looks like a key anywhere in it. Spec 0078: a kind in PINNED_CONNECTOR_ENDPOINTS
    (cloudflare) is its one endpoint, https on 443 to that exact host, and is stored as it; any other is refused, so its
    key is never sent elsewhere."""
    _text(value, "endpoint_url", 1, MAX_URL)
    if any(ord(ch) <= 0x20 or ord(ch) >= 0x7F for ch in value) or "\\" in value:
        raise WorkbenchInvalid("endpoint_url holds only printable ASCII, with no space or backslash")
    if looks_like_a_key(value):
        raise WorkbenchInvalid("endpoint_url holds no key: name where it is kept in secret_ref")
    try:
        split = urlsplit(value)
        host = split.hostname
        port = split.port
    except ValueError:
        raise WorkbenchInvalid("endpoint_url cannot be parsed") from None
    scheme = split.scheme.lower()
    if scheme not in ("https", "http") or not host:
        raise WorkbenchInvalid("endpoint_url is an https URL with a host")
    if "@" in split.netloc or split.query or split.fragment or "?" in value or "#" in value:
        raise WorkbenchInvalid("endpoint_url names no user, password, query or fragment")
    if port is not None and not 1 <= port <= 65535:
        raise WorkbenchInvalid("endpoint_url's port is from 1 to 65535")
    pinned = PINNED_CONNECTOR_ENDPOINTS.get(kind) if kind is not None else None
    if pinned is not None:
        want = urlsplit(pinned)
        if (scheme != want.scheme or host.lower() != want.hostname or port not in (None, 443)
                or split.path.rstrip("/") not in ("", want.path)):
            raise WorkbenchInvalid(f"a {kind} connector's endpoint_url is {pinned}: its key goes nowhere else")
        return pinned
    if egress_proxy.proxy_for(value) is not None:
        # Spec 0059: a host the deployment's VPS egress proxy allowlists by name (never an address), reached only
        # through that proxy, so http (the tailnet's own encryption) is allowed for it alone, with or without a key.
        return value.rstrip("/") if split.path not in ("", "/") else f"{scheme}://{split.netloc}"
    local = is_local_host(host)
    if scheme == "http" and not local:
        raise WorkbenchInvalid("endpoint_url is https; http is only for a keyless connector on loopback or a cluster Service")
    if scheme == "http" and secret_ref is not None:
        raise WorkbenchInvalid("a connector with a secret_ref is https: a key never goes in plaintext")
    if not local:
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass  # a name: safe_fetch checks every address it resolves to, at each probe
        else:
            raise WorkbenchInvalid("endpoint_url names a host, not an address")
    return value.rstrip("/") if split.path not in ("", "/") else f"{scheme}://{split.netloc}"


def _free_text(value: Any, what: str, high: int) -> str:
    """Up to `high` characters, lines allowed, and nothing that starts like a key."""
    text = _text(value, what, 0, high, multiline=True)
    if _KEY_PREFIX.search(text):
        raise WorkbenchInvalid(f"{what} holds no key")
    return text


_CONNECTOR_CHECKS: dict[str, Callable[[Any], Any]] = {
    "id": lambda v: check_slug(v, "id"),
    "name": lambda v: _text(v, "name", 1, 120),
    "kind": lambda v: _choice(v, "kind", CONNECTOR_KINDS),
    "endpoint_url": lambda v: _text(v, "endpoint_url", 1, MAX_URL),  # checked with secret_ref once both are known
    "access_mode": lambda v: _choice(v, "access_mode", ACCESS_MODES),
    "secret_ref": check_connector_secret_ref,
    "key_hint": check_key_hint,
    "enabled": lambda v: _flag(v, "enabled"),
    "notes": lambda v: _free_text(v, "notes", 1000),
}


def check_connector(data: Any, *, partial: bool) -> dict:
    """A connector's fields, checked. A new one names id, name, kind and endpoint_url; a change names only what
    changes, and may name the `version` it read."""
    _known(data, CONNECTOR_FIELDS, ("version",) if partial else ())
    out = {k: _CONNECTOR_CHECKS[k](v) for k, v in data.items() if k in _CONNECTOR_CHECKS}
    if "version" in data:
        out["version"] = _whole(data["version"], "version", 1)
    if not partial:
        for required in ("id", "name", "kind", "endpoint_url"):
            if required not in out:
                raise WorkbenchInvalid(f"a new connector names {required}")
        out = {"access_mode": "read_only", "secret_ref": None, "key_hint": None, "enabled": True, "notes": "", **out}
        out["endpoint_url"] = check_endpoint_url(out["endpoint_url"], out["secret_ref"], out["kind"])
    return out


def check_plugin_id(value: Any) -> str:
    if not isinstance(value, str) or len(value) > 80 or not PLUGIN_ID.match(value):
        raise WorkbenchInvalid("id is <kind>:<name>: skill, plugin or mcp_bundle, then 1 to 64 lower-case letters, digits,"
                               " '.', '_' or '-'")
    return value


_PLUGIN_CHECKS: dict[str, Callable[[Any], Any]] = {
    "id": check_plugin_id,
    "kind": lambda v: _choice(v, "kind", PLUGIN_KINDS),
    "name": lambda v: _text(v, "name", 1, 120),
    "source_repo": lambda v: v if v == "" else _matched(v, "source_repo", SOURCE_REPO, "empty or <owner>/<repository>"),
    "pinned_ref": lambda v: _matched(v, "pinned_ref", PINNED_REF, "a commit or tag: up to 64 letters, digits and . _ / + -"),
    "sha256": lambda v: v if v == "" else _matched(v, "sha256", SHA256_HEX, "empty or 64 lower-case hex digits"),
    "category": lambda v: _matched(v, "category", PLUGIN_CATEGORY, "1 to 40 lower-case letters, digits or '-'"),
    "description": lambda v: _free_text(v, "description", 500),
    "enabled": lambda v: _flag(v, "enabled"),
}


def check_plugin(data: Any, *, partial: bool) -> dict:
    """An installed skill or plugin's fields, checked; its kind is the id's prefix. A change may name `enabled`,
    `pinned_ref`, `sha256`, `category`, `description`, `name` and `source_repo`, and the `version` it read."""
    _known(data, PLUGIN_FIELDS, ("version",) if partial else ())
    out = {k: _PLUGIN_CHECKS[k](v) for k, v in data.items() if k in _PLUGIN_CHECKS}
    if "version" in data:
        out["version"] = _whole(data["version"], "version", 1)
    if partial and "kind" in out:
        raise WorkbenchInvalid("kind is the id's; it cannot be changed")
    if not partial:
        for required in ("id", "name"):
            if required not in out:
                raise WorkbenchInvalid(f"a new plugin names {required}")
        prefix = out["id"].split(":", 1)[0]
        if out.setdefault("kind", prefix) != prefix:
            raise WorkbenchInvalid("kind is the id's prefix")
        out = {"source_repo": "", "pinned_ref": "", "sha256": "", "category": "general", "description": "",
               "enabled": True, **out}
    return out


def check_change_actor(value: Any) -> str:
    """Who made a workbench change: the web app's signed-in actor or `api` (spec 0040)."""
    if value is None:
        return DEFAULT_CHANGE_ACTOR
    if not isinstance(value, str) or not CHANGE_ACTOR.match(value):
        raise WorkbenchInvalid("the actor is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'")
    return value


_OPERATOR_CUT = re.compile(r"[^a-z0-9._-]+")


def canonical_operator_id(actor: str) -> str:
    """SPEC-0129: one owner for operator rules and ideas whichever surface asks.

    The web app sends `web:<user>` (workbench-control.ts `changeActor`: the session's preferred_username lowercased,
    every character outside [a-z0-9._-] made '-', leading punctuation dropped, cut to 64). hub-mcp sends
    `mcp:<preferred_username>` from the verified token. A plain `mcp:<username>` is mapped through the same cut to
    `web:<cut>`, so both surfaces read and write one profile. Anything else keeps its own namespace: hub-mcp's
    namespaced or hashed principals (`mcp:sub:...`, `mcp:azp:...`, `...:act:...`, `...:h:<digest>` all hold a ':'),
    other prefixes, and a name that cuts to nothing (never folded into `web:owner`)."""
    if actor.lower().startswith("mcp:"):
        name = actor[4:]
        if ":" in name:
            return actor
        cut = re.sub(r"^[^a-z0-9]+", "", _OPERATOR_CUT.sub("-", name.lower()))[:64]
        return f"web:{cut}" if cut else actor
    return actor


AGENT_FIELDS = (
    "agent_id", "display_name", "handle", "role", "status", "owner", "soul_md", "rules", "skills", "tools",
    "primary_model", "fallback_model", "rpm_limit", "daily_tokens_limit", "daily_cost_usd_limit",
    "max_delegation_depth", "box_runtime", "box_target", "box_gui_vnc", "connector_ids",
)
MAX_BOUND_CONNECTORS = 32
AGENT_DEFAULTS: dict[str, Any] = {
    "role": "", "status": "idle", "owner": "Jon", "soul_md": "", "rules": [], "skills": [], "tools": [],
    "primary_model": None, "fallback_model": None, "rpm_limit": 30, "daily_tokens_limit": 1_000_000,
    "daily_cost_usd_limit": None, "max_delegation_depth": 1, "box_runtime": "k8s-job", "box_target": "c1",
    "box_gui_vnc": False, "connector_ids": [],
}
PROVIDER_FIELDS = ("provider_id", "display_name", "kind", "base_url", "secret_ref", "key_hint", "enabled", "lane")
MODEL_FIELDS = (
    "model_id", "provider_id", "display_name", "context_window", "capabilities", "enabled", "input_cost_per_mtok",
    "output_cost_per_mtok",
)


def _model_ref(value: Any, what: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not MODEL_ID.match(value):
        raise WorkbenchInvalid(f"{what} is null or a model id: letters, digits and . _ : / @ + -, 1 to 256 characters")
    return value


_AGENT_CHECKS: dict[str, Callable[[Any], Any]] = {
    "agent_id": lambda v: check_slug(v, "agent_id"),
    "display_name": lambda v: _text(v, "display_name", 1, 128),
    "handle": lambda v: _matched(v, "handle", HANDLE, "'@' then 1 to 64 lower-case letters, digits, '_' or '-'"),
    "role": lambda v: _text(v, "role", 0, 500),
    "status": lambda v: _choice(v, "status", AGENT_STATUSES),
    "owner": lambda v: _text(v, "owner", 1, 128),
    "soul_md": lambda v: _text(v, "soul_md", 0, MAX_SOUL, multiline=True),
    "rules": lambda v: _strings(v, "rules", 500),
    "skills": lambda v: _strings(v, "skills", 128),
    "tools": lambda v: _strings(v, "tools", 128),
    "primary_model": lambda v: _model_ref(v, "primary_model"),
    "fallback_model": lambda v: _model_ref(v, "fallback_model"),
    "rpm_limit": lambda v: _whole(v, "rpm_limit"),
    "daily_tokens_limit": lambda v: _whole(v, "daily_tokens_limit"),
    "daily_cost_usd_limit": _cost_limit,
    "max_delegation_depth": lambda v: _whole(v, "max_delegation_depth", 0, 5),
    "box_runtime": lambda v: _choice(v, "box_runtime", BOX_RUNTIMES),
    "box_target": lambda v: _choice(v, "box_target", BOX_TARGETS),
    "box_gui_vnc": lambda v: _flag(v, "box_gui_vnc"),
    "connector_ids": lambda v: check_connector_ids(v),
}


def check_connector_ids(value: Any) -> list[str]:
    """Spec 0046: the connectors bound to an agent, at most MAX_BOUND_CONNECTORS connector ids, each once."""
    if not isinstance(value, list) or len(value) > MAX_BOUND_CONNECTORS:
        raise WorkbenchInvalid(f"connector_ids is a list of at most {MAX_BOUND_CONNECTORS} connector ids")
    ids = [check_slug(v, "each of connector_ids") for v in value]
    if len(set(ids)) != len(ids):
        raise WorkbenchInvalid("connector_ids names each connector once")
    return ids


def _matched(value: Any, what: str, pattern: re.Pattern, rule: str) -> str:
    if not isinstance(value, str) or not pattern.match(value):
        raise WorkbenchInvalid(f"{what} is {rule}")
    return value


def check_slug(value: Any, what: str) -> str:
    return _matched(value, what, SLUG, "1 to 64 lower-case letters, digits, '_' or '-', starting with a letter or digit")


def check_model_id(value: Any) -> str:
    return _matched(value, "model_id", MODEL_ID, "1 to 256 letters, digits and . _ : / @ + -, starting with one of the first two")


def _known(data: Any, fields: Iterable[str], extra: Iterable[str] = ()) -> dict:
    if not isinstance(data, dict):
        raise WorkbenchInvalid("the body is a JSON object")
    allowed = set(fields) | set(extra)
    unknown = sorted(k for k in data if k not in allowed)
    if unknown:
        # Field names only, at most 64 characters each, never a value.
        raise WorkbenchInvalid("unknown field: " + ", ".join(k[:64] if isinstance(k, str) else "?" for k in unknown[:5]))
    return data


def check_agent(data: Any, *, partial: bool) -> dict:
    """The agent's fields, checked. A new agent names agent_id and display_name, and the rest take their defaults;
    a change names only what changes, and may name the `version` it read."""
    _known(data, AGENT_FIELDS, ("version",) if partial else ())
    out = {k: _AGENT_CHECKS[k](v) for k, v in data.items() if k in _AGENT_CHECKS}
    if "version" in data:
        out["version"] = _whole(data["version"], "version", 1)
    if not partial:
        for required in ("agent_id", "display_name"):
            if required not in out:
                raise WorkbenchInvalid(f"a new agent names {required}")
        out = {**AGENT_DEFAULTS, "handle": f"@{out['agent_id']}", **out}
    return out


def check_provider(data: Any, *, partial: bool) -> dict:
    """The provider's fields, checked on their own; base_url is checked against the kind once both are known."""
    _known(data, PROVIDER_FIELDS)
    checks: dict[str, Callable[[Any], Any]] = {
        "provider_id": lambda v: check_slug(v, "provider_id"),
        "display_name": lambda v: _text(v, "display_name", 1, 128),
        "kind": lambda v: _choice(v, "kind", PROVIDER_KINDS),
        "base_url": lambda v: _text(v, "base_url", 1, MAX_URL),
        "secret_ref": check_secret_ref,
        "key_hint": check_key_hint,
        "enabled": lambda v: _flag(v, "enabled"),
        "lane": lambda v: None if v is None else _choice(v, "lane", LANES),
    }
    out = {k: checks[k](v) for k, v in data.items()}
    if not partial:
        for required in ("provider_id", "display_name", "kind", "base_url"):
            if required not in out:
                raise WorkbenchInvalid(f"a new provider names {required}")
        out = {"secret_ref": None, "key_hint": None, "enabled": True, "lane": None, **out}
    if "kind" in out and "base_url" in out:
        out["base_url"] = check_base_url(out["kind"], out["base_url"])
        if not partial:
            check_key_endpoint(out["kind"], out["base_url"], out["secret_ref"])
            check_keyless_harness(out["kind"], out["secret_ref"], out["key_hint"])
            check_lane(out["kind"], out["lane"])
    return out


def check_lane(kind: str, lane: Any) -> None:
    """Spec 0047: `subscription` is an acpx_harness provider's lane, and only its."""
    if lane is not None and (lane == "subscription") != (kind == "acpx_harness"):
        raise WorkbenchInvalid("lane subscription is an acpx_harness provider's, and an acpx_harness provider's only")


def effective_lane(provider: dict) -> str:
    """The lane a provider answers: subscription for an acpx_harness one, else its own, else api."""
    if provider.get("kind") == "acpx_harness":
        return "subscription"
    return provider.get("lane") or "api"


def tokens_per_second(tokens_out: Any, latency_ms: Any) -> float | None:
    """Output tokens a second over the call's wall time, to two places; None when either is unknown or zero."""
    if type(tokens_out) is not int or type(latency_ms) is not int or tokens_out <= 0 or latency_ms <= 0:
        return None
    return min(round(tokens_out * 1000 / latency_ms, 2), 99_999_999.99)


def check_model(data: Any) -> dict:
    _known(data, MODEL_FIELDS)
    for required in ("model_id", "provider_id", "display_name"):
        if required not in data:
            raise WorkbenchInvalid(f"a new model names {required}")
    context = data.get("context_window")
    return {
        "model_id": check_model_id(data["model_id"]),
        "provider_id": check_slug(data["provider_id"], "provider_id"),
        "display_name": _text(data["display_name"], "display_name", 1, 128),
        "context_window": None if context is None else _whole(context, "context_window", 1, MAX_CONTEXT_WINDOW),
        "capabilities": [
            _matched(c, "each capability", CAPABILITY, "1 to 32 lower-case letters, digits, '_' or '-'")
            for c in _strings(data.get("capabilities", []), "capabilities", 32, MAX_CAPABILITIES)
        ],
        "enabled": _flag(data.get("enabled", True), "enabled"),
        "input_cost_per_mtok": _cost_limit(data.get("input_cost_per_mtok"), "input_cost_per_mtok"),
        "output_cost_per_mtok": _cost_limit(data.get("output_cost_per_mtok"), "output_cost_per_mtok"),
    }


# --- the stores ----------------------------------------------------------------------------------------------------------

_AGENT_COLUMNS = (
    "agent_id, display_name, handle, role, status, owner, soul_md, rules_json, skills_json, tools_json, primary_model,"
    " fallback_model, rpm_limit, daily_tokens_limit, daily_cost_usd_limit, max_delegation_depth, box_runtime,"
    " box_target, box_gui_vnc, version, created_at, updated_at, connector_ids_json"
)
_PROVIDER_COLUMNS = (
    "provider_id, display_name, kind, base_url, secret_ref, key_hint, enabled, status, latency_ms, last_checked_at,"
    " created_at, updated_at, lane, tokens_per_sec, measured_at"
)
_MODEL_COLUMNS = (
    "model_id, provider_id, display_name, context_window, capabilities_json, enabled, updated_at, input_cost_per_mtok,"
    " output_cost_per_mtok, latency_ms, tokens_per_sec, measured_at"
)
_CONNECTOR_COLUMNS = (
    "id, name, kind, endpoint_url, access_mode, secret_ref, key_hint, enabled, status, last_latency_ms, last_checked_at,"
    " notes, version, updated_at"
)
_PLUGIN_COLUMNS = (
    "id, kind, name, source_repo, pinned_ref, sha256, category, description, enabled, installed_by, version, updated_at"
)
_LISTS = {"rules": "rules_json", "skills": "skills_json", "tools": "tools_json", "connector_ids": "connector_ids_json"}


def _money_text(value: Any) -> str | None:
    return None if value is None else str(Decimal(str(value)).quantize(COST_STEP))


DISPOSITIONS = ("UNTRIAGED", "ACT", "PARK", "DONE", "KILL")


class WorkbenchStore:
    """What both stores share: the checks, the merging and the answers. A store supplies `_rows` (a SELECT's rows as
    dicts), `_write` (one statement; the rows it changed), `_param` (a value as its driver takes it) and
    `_usage_groups`. Statements use '?' placeholders."""

    def __init__(self, clock: Callable[[], datetime.datetime] = utc_now) -> None:
        self._clock = clock

    def __enter__(self) -> WorkbenchStore:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:  # pragma: no cover - each store closes its own connection
        raise NotImplementedError

    def _now(self) -> datetime.datetime:
        return as_utc(self._clock())

    # SPEC-0125. The authenticated actor owns these rows. No directive is executed.
    def change_rule(self, actor: str, data: dict) -> dict:
        action = data.get("action")
        with self._tx():
            if action == "save":
                return self._save_profile_rule(actor, data)
            if action == "deactivate":
                if data.keys() != {"action", "id"}:
                    raise WorkbenchInvalid("deactivate requires only action and id")
                rule_id = _text(data["id"], "id", 1, 128)
                if self._rule_slot(actor, rule_id):
                    raise WorkbenchConflict("a locked priority can be replaced, not removed")
                if self._write("UPDATE operator_rules SET status = 'revoked', updated_at = ?"
                               " WHERE id = ? AND operator_id = ? AND status = 'confirmed'",
                               (self._param(self._now()), rule_id, actor)) != 1:
                    raise WorkbenchConflict("rule is not confirmed")
                return {"id": rule_id, "status": "revoked"}
            if action == "propose" and str(data.get("rule_key")).startswith("top5:"):
                raise WorkbenchInvalid("the top5: prefix is reserved for the profile")
            if action == "supersede" and (self._rule_slot(actor, data.get("id"))
                                          != self._rule_slot(actor, data.get("supersedes_id"))):
                raise WorkbenchConflict("a locked priority is replaced from the profile only")
            return self._transition_rule(actor, data)

    def _rule_slot(self, actor: str, rule_id: Any) -> int | None:
        from .operator_profile import slot_of

        rows = self._rows("SELECT rule_key FROM operator_rules WHERE id = ? AND operator_id = ?",
                          (rule_id if isinstance(rule_id, str) else "", actor))
        return slot_of(rows[0]["rule_key"]) if rows else None

    # SPEC-0128. One step for the profile page: insert the rule and confirm it, or supersede `id` with it. The text of a
    # stored rule never changes.
    def _save_profile_rule(self, actor: str, data: dict) -> dict:
        from .operator_profile import DIRECTIVE_MAX, GATES, PRIORITY_MAX, SLOTS, TOP, slot_key

        if data.keys() - {"action", "id", "directive", "gate", "priority"}:
            raise WorkbenchInvalid("unexpected profile field")
        gate = _choice(data.get("gate"), "gate", tuple(GATES))
        directive = " ".join(_text(data.get("directive"), "directive", 1, DIRECTIVE_MAX).split())
        previous = _text(data["id"], "id", 1, 128) if "id" in data else None
        priority = data.get("priority", 0)
        low, high = (1, SLOTS) if gate == TOP else (-PRIORITY_MAX, PRIORITY_MAX)
        if type(priority) is not int or not low <= priority <= high:
            raise WorkbenchInvalid(f"priority is a whole number from {low} to {high}")
        if previous and self._rule_slot(actor, previous) != (priority if gate == TOP else None):
            raise WorkbenchConflict("a locked priority keeps its slot")
        key = uuid.uuid4().hex
        if gate == TOP:
            key = f"{TOP}:{priority}:{key}" if previous else slot_key(priority, actor)
            if not previous and self._rows("SELECT id FROM operator_rules WHERE rule_key = ?", (key,)):
                raise WorkbenchConflict("the priority slot is taken; edit it instead")
            priority = 32767 - priority  # slot 1 first in every digest
        before = set(self.active_rules(actor, profile=True)["omitted"])
        candidate = self._transition_rule(actor, {
            "action": "propose", "rule_key": key, "directive": directive, "priority": priority,
            "evidence_ref": "profile", "enforcement_mode": "both" if GATES[gate] else "inject",
            "regex_check": GATES[gate],
        })
        result = self._transition_rule(actor, {
            "action": "supersede", "id": candidate["id"], "supersedes_id": previous,
        } if previous else {"action": "confirm", "id": candidate["id"]})
        profile = self.active_rules(actor, profile=True)
        if set(profile["omitted"]) - before:  # the raise rolls the whole save back
            raise WorkbenchConflict(f"the slice would pass {profile['limit']} bytes; shorten or remove a rule first")
        return result

    def check_reply(self, actor: str, data: dict) -> dict:
        from .operator_profile import REPLY_MAX, check_reply

        if data.keys() != {"action", "reply"}:
            raise WorkbenchInvalid("test requires only action and reply")
        reply = _text(data["reply"], "reply", 1, REPLY_MAX, multiline=True)
        return check_reply(self.active_rules(actor, profile=True), reply)

    def _transition_rule(self, actor: str, data: dict) -> dict:
        action = _choice(data.get("action"), "action", ("propose", "confirm", "supersede"))
        now = self._now()
        if action == "propose":
            if data.keys() - {"action", "rule_key", "directive", "scope_predicate", "priority",
                              "enforcement_mode", "regex_check", "evidence_ref"}:
                raise WorkbenchInvalid("unknown proposal field")
            mode = _choice(data.get("enforcement_mode"), "enforcement_mode", ("inject", "lint", "both"))
            pattern = data.get("regex_check")
            if mode != "inject" or pattern is not None:
                pattern = _text(pattern, "regex_check", 1, 512)
                try:
                    re.compile(pattern)
                except (re.error, OverflowError, RecursionError):
                    raise WorkbenchInvalid("invalid regex_check") from None
            priority = data.get("priority", 0)
            if type(priority) is not int or not -32768 <= priority <= 32767:
                raise WorkbenchInvalid("priority must be a signed 16-bit integer")
            rule_id = uuid.uuid4().hex
            self._insert("operator_rules", {
                "id": rule_id, "operator_id": actor, "rule_key": _text(data.get("rule_key"), "rule_key", 1, 128),
                "scope_predicate": _text(data.get("scope_predicate", "*"), "scope_predicate", 1, 128),
                "directive": _text(data.get("directive"), "directive", 1, 2000),
                "evidence_ref": _text(data.get("evidence_ref"), "evidence_ref", 1, 512),
                "enforcement_mode": mode, "regex_check": pattern, "priority": priority,
                "created_at": now, "updated_at": now,
            })
            return {"id": rule_id, "status": "candidate"}
        fields = {"action", "id"}
        if action == "supersede":
            fields.add("supersedes_id")
        if data.keys() != fields:
            raise WorkbenchInvalid("transition requires only action, id and, for supersede, supersedes_id")
        rule_id = _text(data["id"], "id", 1, 128)
        previous = None
        if action == "supersede":
            previous = _text(data["supersedes_id"], "supersedes_id", 1, 128)
            if self._write("UPDATE operator_rules SET status = 'superseded', updated_at = ?"
                           " WHERE id = ? AND operator_id = ? AND status = 'confirmed'",
                           (self._param(now), previous, actor)) != 1:
                raise WorkbenchConflict("predecessor is not confirmed")
        if self._write("UPDATE operator_rules SET status = 'confirmed', updated_at = ?, supersedes_id = ?"
                       " WHERE id = ? AND operator_id = ? AND status = 'candidate'",
                       (self._param(now), previous, rule_id, actor)) != 1:
            raise WorkbenchConflict("rule is not a candidate")
        return {"id": rule_id, "status": "confirmed", "supersedes_id": previous}

    def active_rules(self, actor: str, scope: str = "*", *, profile: bool = False) -> dict:
        rows = self._rows("SELECT id, rule_key, directive, enforcement_mode, regex_check, priority FROM operator_rules"
                          " WHERE operator_id = ? AND status = 'confirmed' AND scope_predicate IN ('*', ?)",
                          (actor, _text(scope, "scope", 1, 128)))
        # Python ordering avoids database collation differences. Keep checks even beyond the digest budget.
        rows.sort(key=lambda row: (-row["priority"], row["rule_key"]))
        if profile:
            from .operator_profile import compile_profile
            return compile_profile([dict(row) for row in rows])
        lines, checks = [], []
        remaining = 300
        for row in rows:
            if row["enforcement_mode"] != "inject":
                checks.append({key: row[key] for key in ("id", "rule_key", "regex_check")})
            if row["enforcement_mode"] != "lint":
                words = row["directive"].split()
                if len(words) <= remaining:
                    lines.append(" ".join(words))
                    remaining -= len(words)
        return {"data_only": True, "digest": "\n".join(lines), "checks": checks}

    def commit_idea_batch(self, actor: str, data: dict) -> dict:
        drops = data.get("drops")
        if data.keys() != {"drops", "source_harness"} or not isinstance(drops, list) or not 1 <= len(drops) <= 100:
            raise WorkbenchInvalid("expected source_harness and 1 to 100 drops")
        source = _text(data["source_harness"], "source_harness", 1, 128)
        batch = uuid.uuid4().hex
        now = self._now()
        with self._tx():
            for drop in drops:
                if not isinstance(drop, dict) or drop.keys() - {"raw_text", "summary", "target_ref", "disposition"}:
                    raise WorkbenchInvalid("invalid drop")
                target = drop.get("target_ref")
                self._insert("idea_ledger", {
                    "id": uuid.uuid4().hex, "batch_id": batch, "operator_id": actor, "source_harness": source,
                    "raw_text": _text(drop.get("raw_text"), "raw_text", 1, 4000, multiline=True),
                    "summary": _text(drop.get("summary", ""), "summary", 0, 512),
                    "target_ref": None if target is None else _text(target, "target_ref", 1, 512),
                    "disposition": _choice(drop.get("disposition", "UNTRIAGED"), "disposition", DISPOSITIONS),
                    "created_at": now, "updated_at": now,
                })
            counts = self._idea_counts(actor, batch)
            if counts["total"] != len(drops):
                raise WorkbenchError("incomplete batch")
        return {"batch_id": batch, "counts": counts}

    def _idea_counts(self, actor: str, batch: str | None = None) -> dict:
        sql = "SELECT disposition, count(*) AS n FROM idea_ledger WHERE operator_id = ?"
        rows = self._rows(sql + (" AND batch_id = ?" if batch else "") + " GROUP BY disposition",
                          (actor, batch) if batch else (actor,))
        counts = {name.lower(): 0 for name in DISPOSITIONS}
        for row in rows:
            counts[row["disposition"].lower()] = row["n"]
        return {"total": sum(counts.values()), **counts}

    def list_ideas(self, actor: str, disposition: str | None = None, offset: int = 0) -> dict:
        sql = "SELECT * FROM idea_ledger WHERE operator_id = ?"
        params = (actor,)
        if disposition is not None:
            sql += " AND disposition = ?"
            params += (_choice(disposition, "disposition", DISPOSITIONS),)
        rows = self._rows(sql + " ORDER BY created_at DESC, id LIMIT 10 OFFSET ?", (*params, offset))
        for row in rows:
            for key in ("created_at", "updated_at"):
                if isinstance(row[key], datetime.datetime):
                    row[key] = _iso(row[key])
        return {"items": rows, "counts": self._idea_counts(actor)}

    # --- agents ------------------------------------------------------------------------------------------------------

    def list_agents(self) -> list[dict]:
        return [_agent(r) for r in self._rows(f"SELECT {_AGENT_COLUMNS} FROM workbench_agents ORDER BY agent_id", ())]

    def get_agent(self, agent_id: str) -> dict | None:
        check_slug(agent_id, "agent_id")
        rows = self._rows(f"SELECT {_AGENT_COLUMNS} FROM workbench_agents WHERE agent_id = ?", (agent_id,))
        return _agent(rows[0]) if rows else None

    def _upsert_agent(self, data: Any, *, mode: str = "upsert", actor: str | None = None) -> dict:
        """mode `create` (WorkbenchConflict when the id is taken), `update` (WorkbenchNotFound when it is not; the
        fields not named keep their values, and version grows by one) or `upsert` (either). `actor` is who the change
        trail names (spec 0040), `api` when None."""
        if mode not in ("create", "update", "upsert"):
            raise ValueError("mode is create, update or upsert")
        actor = check_change_actor(actor)
        if not isinstance(data, dict) or "agent_id" not in data:
            raise WorkbenchInvalid("an agent names agent_id")
        agent_id = check_slug(data["agent_id"], "agent_id")
        current = None if mode == "create" else self.get_agent(agent_id)
        if current is None:
            if mode == "update":
                raise WorkbenchNotFound("no such agent")
            row = check_agent(data, partial=False)
            self._known_connectors(row["connector_ids"])
            now = self._now()
            values = {**row, "version": 1, "created_at": now, "updated_at": now}
            self._insert("workbench_agents", _agent_row(values))
            self._record_change("agent", agent_id, "created", actor, sorted(k for k in data if k in AGENT_FIELDS))
            return self.get_agent(agent_id)  # type: ignore[return-value]
        changes = check_agent(data, partial=True)
        expected = changes.pop("version", None)
        if expected is not None and expected != current["version"]:
            raise WorkbenchConflict("the agent changed since the version you read")
        if "connector_ids" in changes:
            self._known_connectors([c for c in changes["connector_ids"] if c not in current["connector_ids"]])
        merged = {**current, **changes}
        merged["daily_cost_usd_limit"] = _cost_limit(merged["daily_cost_usd_limit"])
        row = _agent_row({**merged, "updated_at": self._now()})
        settable = [c for c in row if c not in ("agent_id", "version", "created_at")]
        changed = self._write(
            f"UPDATE workbench_agents SET {', '.join(f'{c} = ?' for c in settable)}, version = version + 1"
            " WHERE agent_id = ? AND version = ?",
            tuple(self._param(row[c]) for c in settable) + (agent_id, current["version"]),
        )
        if changed != 1:
            raise WorkbenchConflict("the agent changed meanwhile; read it again")
        after = self.get_agent(agent_id)
        self._record_change("agent", agent_id, "updated", actor, _differs(current, after, AGENT_FIELDS))
        return after  # type: ignore[return-value]

    def _known_connectors(self, ids: list[str]) -> None:
        """Spec 0046: every id names a saved connector; the sentence names none of them."""
        if ids:
            saved = {r["id"] for r in self._rows("SELECT id FROM workbench_connectors", ())}
            if any(i not in saved for i in ids):
                raise WorkbenchInvalid("connector_ids names a connector that is not saved on /connect")

    def bound_agents(self, connector_id: str) -> list[str]:
        """Spec 0046: the agents a connector is bound to, by id."""
        return sorted(a["agent_id"] for a in self.list_agents() if connector_id in a["connector_ids"])

    def _delete_agent(self, agent_id: str, *, actor: str | None = None) -> None:
        check_slug(agent_id, "agent_id")
        actor = check_change_actor(actor)
        if self._write("DELETE FROM workbench_agents WHERE agent_id = ?", (agent_id,)) != 1:
            raise WorkbenchNotFound("no such agent")
        self._record_change("agent", agent_id, "deleted", actor, [])

    # --- providers ---------------------------------------------------------------------------------------------------

    def list_providers(self) -> list[dict]:
        sql = f"SELECT {_PROVIDER_COLUMNS} FROM workbench_providers ORDER BY provider_id"
        return [_provider(r) for r in self._rows(sql, ())]

    def get_provider(self, provider_id: str) -> dict | None:
        check_slug(provider_id, "provider_id")
        rows = self._rows(f"SELECT {_PROVIDER_COLUMNS} FROM workbench_providers WHERE provider_id = ?", (provider_id,))
        return _provider(rows[0]) if rows else None

    def _upsert_provider(self, data: Any, *, mode: str = "upsert", actor: str | None = None) -> dict:
        """As upsert_agent. A change of kind or base_url is checked against the other's current value, and the key's
        endpoint rule (spec 0040) against all three; a change of base_url sets the status back to `unknown` until the
        next probe."""
        if mode not in ("create", "update", "upsert"):
            raise ValueError("mode is create, update or upsert")
        actor = check_change_actor(actor)
        if not isinstance(data, dict) or "provider_id" not in data:
            raise WorkbenchInvalid("a provider names provider_id")
        provider_id = check_slug(data["provider_id"], "provider_id")
        current = None if mode == "create" else self.get_provider(provider_id)
        now = self._now()
        if current is None:
            if mode == "update":
                raise WorkbenchNotFound("no such provider")
            row = check_provider(data, partial=False)
            self._insert(
                "workbench_providers",
                {**{k: row[k] for k in PROVIDER_FIELDS}, "status": "not_connected", "created_at": now, "updated_at": now},
            )
            made = self.get_provider(provider_id)
            self._record_change("provider", provider_id, "created", actor,
                                sorted(k for k in data if k in PROVIDER_FIELDS), _provider_summary(None, made))
            return made  # type: ignore[return-value]
        changes = check_provider(data, partial=True)
        merged = {**current, **changes}
        merged["base_url"] = check_base_url(merged["kind"], merged["base_url"])
        check_key_endpoint(merged["kind"], merged["base_url"], merged["secret_ref"])
        check_keyless_harness(merged["kind"], merged["secret_ref"], merged["key_hint"])
        check_lane(merged["kind"], merged["lane"])
        moved = merged["base_url"] != current["base_url"] or merged["kind"] != current["kind"]
        settable = [k for k in PROVIDER_FIELDS if k != "provider_id"]
        values = [merged[k] for k in settable] + [now]
        sql = f"UPDATE workbench_providers SET {', '.join(f'{c} = ?' for c in settable)}, updated_at = ?"
        if moved:
            sql += ", status = 'unknown', latency_ms = NULL, last_checked_at = NULL"
        if self._write(sql + " WHERE provider_id = ?", tuple(self._param(v) for v in values) + (provider_id,)) != 1:
            raise WorkbenchNotFound("no such provider")
        after = self.get_provider(provider_id)
        self._record_change("provider", provider_id, "updated", actor, _differs(current, after, PROVIDER_FIELDS),
                            _provider_summary(current, after))
        return after  # type: ignore[return-value]

    def _delete_provider(self, provider_id: str, *, actor: str | None = None) -> None:
        """Its models go with it (ON DELETE CASCADE)."""
        check_slug(provider_id, "provider_id")
        actor = check_change_actor(actor)
        if self._write("DELETE FROM workbench_providers WHERE provider_id = ?", (provider_id,)) != 1:
            raise WorkbenchNotFound("no such provider")
        self._record_change("provider", provider_id, "deleted", actor, [], "its models went with it")

    def record_provider_probe(self, provider_id: str, status: str, latency_ms: int | None) -> dict:
        check_slug(provider_id, "provider_id")
        _choice(status, "status", PROVIDER_STATUSES)
        if latency_ms is not None:
            _whole(latency_ms, "latency_ms")
        changed = self._write(
            "UPDATE workbench_providers SET status = ?, latency_ms = ?, last_checked_at = ? WHERE provider_id = ?",
            (status, latency_ms, self._param(self._now()), provider_id),
        )
        if changed != 1:
            raise WorkbenchNotFound("no such provider")
        return self.get_provider(provider_id)  # type: ignore[return-value]

    def record_call_speed(self, model_id: str, latency_ms: Any, tokens_per_sec: Any) -> None:
        """Spec 0047: what a live call measured, kept on its model and (tokens_per_sec) its provider. A value that is not
        a measure is kept as NULL; a model that is gone is no error (it was deleted meanwhile)."""
        check_model_id(model_id)
        latency = latency_ms if type(latency_ms) is int and 0 <= latency_ms <= MAX_INT else None
        speed = (round(float(tokens_per_sec), 2) if isinstance(tokens_per_sec, (int, float))
                 and not isinstance(tokens_per_sec, bool) and 0 <= tokens_per_sec < 1e8 else None)
        now = self._param(self._now())
        value = None if speed is None else self._param(Decimal(str(speed)))
        with self._tx():
            self._write("UPDATE workbench_models SET latency_ms = ?, tokens_per_sec = ?, measured_at = ? WHERE model_id = ?",
                        (latency, value, now, model_id))
            self._write("UPDATE workbench_providers SET tokens_per_sec = ?, measured_at = ? WHERE provider_id ="
                        " (SELECT provider_id FROM workbench_models WHERE model_id = ?)", (value, now, model_id))

    # --- models ------------------------------------------------------------------------------------------------------

    def list_models(self) -> list[dict]:
        sql = f"SELECT {_MODEL_COLUMNS} FROM workbench_models ORDER BY provider_id, model_id"
        return [_model(r) for r in self._rows(sql, ())]

    def get_model(self, model_id: str) -> dict | None:
        check_model_id(model_id)
        rows = self._rows(f"SELECT {_MODEL_COLUMNS} FROM workbench_models WHERE model_id = ?", (model_id,))
        return _model(rows[0]) if rows else None

    def _upsert_model(self, data: Any, *, mode: str = "upsert", actor: str | None = None) -> dict:
        """A model of a provider that exists (WorkbenchInvalid otherwise). `create` refuses an id that is taken;
        `upsert` replaces the model's fields."""
        if mode not in ("create", "upsert"):
            raise ValueError("mode is create or upsert")
        actor = check_change_actor(actor)
        row = check_model(data)
        if self.get_provider(row["provider_id"]) is None:
            raise WorkbenchInvalid("provider_id names no provider")
        values = {**{k: v for k, v in row.items() if k != "capabilities"},
                  "capabilities_json": canonical_json(row["capabilities"]), "updated_at": self._now()}
        current = self.get_model(row["model_id"]) if mode == "upsert" else None
        if current is not None:
            settable = [c for c in values if c != "model_id"]
            self._write(
                f"UPDATE workbench_models SET {', '.join(f'{c} = ?' for c in settable)} WHERE model_id = ?",
                tuple(self._param(values[c]) for c in settable) + (row["model_id"],),
            )
        else:
            self._insert("workbench_models", values)
        after = self.get_model(row["model_id"])
        fields = sorted(k for k in data if k in MODEL_FIELDS) if current is None else _differs(current, after, MODEL_FIELDS)
        self._record_change("model", row["model_id"], "created" if current is None else "updated", actor, fields,
                            f"provider {row['provider_id']}")
        return after  # type: ignore[return-value]

    def _set_model_enabled(self, model_id: str, enabled: bool, *, actor: str | None = None) -> dict:
        check_model_id(model_id)
        _flag(enabled, "enabled")
        actor = check_change_actor(actor)
        changed = self._write(
            "UPDATE workbench_models SET enabled = ?, updated_at = ? WHERE model_id = ?",
            (self._param(enabled), self._param(self._now()), model_id),
        )
        if changed != 1:
            raise WorkbenchNotFound("no such model")
        self._record_change("model", model_id, "updated", actor, ["enabled"], f"enabled {str(enabled).lower()}")
        return self.get_model(model_id)  # type: ignore[return-value]

    def _delete_model(self, model_id: str, *, actor: str | None = None) -> None:
        check_model_id(model_id)
        actor = check_change_actor(actor)
        if self._write("DELETE FROM workbench_models WHERE model_id = ?", (model_id,)) != 1:
            raise WorkbenchNotFound("no such model")
        self._record_change("model", model_id, "deleted", actor, [])

    # --- connectors (spec 0042) --------------------------------------------------------------------------------------

    def list_connectors(self) -> list[dict]:
        return [_connector(r) for r in self._rows(f"SELECT {_CONNECTOR_COLUMNS} FROM workbench_connectors ORDER BY id", ())]

    def get_connector(self, connector_id: str) -> dict | None:
        check_slug(connector_id, "id")
        rows = self._rows(f"SELECT {_CONNECTOR_COLUMNS} FROM workbench_connectors WHERE id = ?", (connector_id,))
        return _connector(rows[0]) if rows else None

    def _upsert_connector(self, data: Any, *, mode: str, actor: str | None = None) -> dict:
        """mode `create` (WorkbenchConflict when the id is taken) or `update` (WorkbenchNotFound when it is not; the
        fields not named keep their values and version grows by one; a `version` that is not the row's is
        WorkbenchConflict). A change of kind or endpoint_url sets the status back to not_tested until the next probe."""
        if mode not in ("create", "update"):
            raise ValueError("mode is create or update")
        actor = check_change_actor(actor)
        if not isinstance(data, dict) or "id" not in data:
            raise WorkbenchInvalid("a connector names id")
        connector_id = check_slug(data["id"], "id")
        now = self._now()
        if mode == "create":
            row = check_connector(data, partial=False)
            self._insert("workbench_connectors", {**{k: row[k] for k in CONNECTOR_FIELDS}, "status": "not_tested",
                                                  "version": 1, "updated_at": now})
            made = self.get_connector(connector_id)
            self._record_change("connector", connector_id, "created", actor,
                                sorted(k for k in data if k in CONNECTOR_FIELDS), _connector_summary(None, made))
            return made  # type: ignore[return-value]
        current = self.get_connector(connector_id)
        if current is None:
            raise WorkbenchNotFound("no such connector")
        changes = check_connector(data, partial=True)
        expected = changes.pop("version", None)
        if expected is not None and expected != current["version"]:
            raise WorkbenchConflict("the connector changed since the version you read")
        merged = {**current, **changes}
        merged["endpoint_url"] = check_endpoint_url(merged["endpoint_url"], merged["secret_ref"], merged["kind"])
        moved = merged["endpoint_url"] != current["endpoint_url"] or merged["kind"] != current["kind"]
        settable = [k for k in CONNECTOR_FIELDS if k != "id"]
        sql = f"UPDATE workbench_connectors SET {', '.join(f'{c} = ?' for c in settable)}, updated_at = ?, version = version + 1"
        if moved:
            sql += ", status = 'not_tested', last_latency_ms = NULL, last_checked_at = NULL"
        params = tuple(self._param(merged[k]) for k in settable) + (self._param(now), connector_id, current["version"])
        if self._write(sql + " WHERE id = ? AND version = ?", params) != 1:
            raise WorkbenchConflict("the connector changed meanwhile; read it again")
        after = self.get_connector(connector_id)
        self._record_change("connector", connector_id, "updated", actor, _differs(current, after, CONNECTOR_FIELDS),
                            _connector_summary(current, after))
        return after  # type: ignore[return-value]

    def _delete_connector(self, connector_id: str, *, actor: str | None = None) -> None:
        check_slug(connector_id, "id")
        actor = check_change_actor(actor)
        if self.bound_agents(connector_id):  # spec 0046: an agent's prompt would name a connector that is gone
            raise WorkbenchConflict("the connector is bound to an agent; unbind it on /agents first")
        if self._write("DELETE FROM workbench_connectors WHERE id = ?", (connector_id,)) != 1:
            raise WorkbenchNotFound("no such connector")
        self._record_change("connector", connector_id, "deleted", actor, [])

    def record_connector_probe(self, connector_id: str, status: str, latency_ms: int | None) -> dict:
        """What a probe found; not a change of configuration, so neither the version nor the change trail moves."""
        check_slug(connector_id, "id")
        _choice(status, "status", CONNECTOR_STATUSES)
        if latency_ms is not None:
            _whole(latency_ms, "latency_ms")
        changed = self._write(
            "UPDATE workbench_connectors SET status = ?, last_latency_ms = ?, last_checked_at = ? WHERE id = ?",
            (status, latency_ms, self._param(self._now()), connector_id),
        )
        if changed != 1:
            raise WorkbenchNotFound("no such connector")
        return self.get_connector(connector_id)  # type: ignore[return-value]

    # --- installed skills and plugins (spec 0042) --------------------------------------------------------------------

    def list_plugins(self) -> list[dict]:
        return [_plugin(r) for r in self._rows(f"SELECT {_PLUGIN_COLUMNS} FROM workbench_plugins ORDER BY id", ())]

    def get_plugin(self, plugin_id: str) -> dict | None:
        check_plugin_id(plugin_id)
        rows = self._rows(f"SELECT {_PLUGIN_COLUMNS} FROM workbench_plugins WHERE id = ?", (plugin_id,))
        return _plugin(rows[0]) if rows else None

    def _upsert_plugin(self, data: Any, *, mode: str, actor: str | None = None) -> dict:
        """As _upsert_connector. A new row's installed_by is the actor that installed it."""
        if mode not in ("create", "update"):
            raise ValueError("mode is create or update")
        actor = check_change_actor(actor)
        if not isinstance(data, dict) or "id" not in data:
            raise WorkbenchInvalid("a plugin names id")
        plugin_id = check_plugin_id(data["id"])
        now = self._now()
        if mode == "create":
            row = check_plugin(data, partial=False)
            self._insert("workbench_plugins", {**{k: row[k] for k in PLUGIN_FIELDS}, "installed_by": actor,
                                               "version": 1, "updated_at": now})
            made = self.get_plugin(plugin_id)
            self._record_change("plugin", plugin_id, "created", actor, sorted(k for k in data if k in PLUGIN_FIELDS),
                                _plugin_summary(None, made))
            return made  # type: ignore[return-value]
        current = self.get_plugin(plugin_id)
        if current is None:
            raise WorkbenchNotFound("no such plugin")
        changes = check_plugin(data, partial=True)
        expected = changes.pop("version", None)
        if expected is not None and expected != current["version"]:
            raise WorkbenchConflict("the plugin changed since the version you read")
        merged = {**current, **changes}
        settable = [k for k in PLUGIN_FIELDS if k not in ("id", "kind")]
        sql = f"UPDATE workbench_plugins SET {', '.join(f'{c} = ?' for c in settable)}, updated_at = ?, version = version + 1"
        params = tuple(self._param(merged[k]) for k in settable) + (self._param(now), plugin_id, current["version"])
        if self._write(sql + " WHERE id = ? AND version = ?", params) != 1:
            raise WorkbenchConflict("the plugin changed meanwhile; read it again")
        after = self.get_plugin(plugin_id)
        self._record_change("plugin", plugin_id, "updated", actor, _differs(current, after, PLUGIN_FIELDS),
                            _plugin_summary(current, after))
        return after  # type: ignore[return-value]

    def _delete_plugin(self, plugin_id: str, *, actor: str | None = None) -> None:
        check_plugin_id(plugin_id)
        actor = check_change_actor(actor)
        if self._write("DELETE FROM workbench_plugins WHERE id = ?", (plugin_id,)) != 1:
            raise WorkbenchNotFound("no such plugin")
        self._record_change("plugin", plugin_id, "deleted", actor, [])

    # --- the change trail (spec 0040) --------------------------------------------------------------------------------

    def list_changes(self, *, entity_kind: str | None = None, entity_id: str | None = None,
                     limit: int = CHANGES_DEFAULT) -> dict:
        """The newest `limit` changes, newest first, of one kind (and one id) when named."""
        if entity_kind is not None:
            _choice(entity_kind, "entity_kind", CHANGE_KINDS)
        if entity_id is not None:
            _text(entity_id, "entity_id", 1, 256)
        if type(limit) is not int or not 1 <= limit <= CHANGES_MAX:
            raise WorkbenchInvalid(f"limit is a whole number from 1 to {CHANGES_MAX}")
        rows = self._rows(
            "SELECT seq, entity_kind, entity_id, op, actor, changed_fields, summary, created_at FROM workbench_changes"
            " WHERE (CAST(? AS TEXT) IS NULL OR entity_kind = CAST(? AS TEXT))"
            " AND (CAST(? AS TEXT) IS NULL OR entity_id = CAST(? AS TEXT)) ORDER BY seq DESC LIMIT ?",
            (entity_kind, entity_kind, entity_id, entity_id, limit),
        )
        changes = [{
            "seq": int(r["seq"]), "entity_kind": r["entity_kind"], "entity_id": r["entity_id"], "op": r["op"],
            "actor": r["actor"], "summary": r["summary"], "created_at": iso_utc(r["created_at"]),
            "changed_fields": json.loads(r["changed_fields"]) if isinstance(r["changed_fields"], str) else r["changed_fields"],
        } for r in rows]
        return {"changes": changes, "count": len(changes), "limit": limit}

    def _record_change(self, kind: str, entity_id: str, op: str, actor: str, fields: list[str],
                       summary: str = "") -> None:
        """One row of the change trail. Field names and safe metadata only; a summary that could hold a key is cut."""
        summary = "" if looks_like_a_key(summary) else summary[:SUMMARY_MAX]
        self._insert("workbench_changes", {
            "entity_kind": kind, "entity_id": entity_id, "op": op, "actor": actor,
            "changed_fields": canonical_json(sorted(set(fields))), "summary": summary, "created_at": self._now(),
        })

    def record_connector_execution(self, connector_id: str, summary: str, *, actor: str | None = None) -> None:
        """Spec 0046: a connector's action run, on the change trail: `connector` `<id>`, op executed, the summary its
        action, status, HTTP status and latency only (never a parameter, a key or the answer)."""
        check_slug(connector_id, "id")
        with self._tx():
            self._record_change("connector", connector_id, "executed", check_change_actor(actor), [], summary)

    def record_box_change(self, box_id: str, op: str, summary: str, *, actor: str | None = None) -> None:
        """Spec 0046: a box launched (created), sent a command (executed) or stopped (updated), on the change trail."""
        _choice(op, "op", ("created", "executed", "updated"))
        self._record_change("box", box_id, op, check_change_actor(actor), [], summary)

    def record_secret_change(self, namespace: str, slug: str, op: str, *, actor: str | None = None) -> None:
        """Spec 0045: a vault write or removal on the change trail: `secret` `<namespace>/<slug>`, op updated (saved) or
        deleted (removed), the summary "secret saved" or "secret removed"; spec 0084's human-only reveal is op executed,
        "secret revealed". Never the value, nor its hint."""
        _choice(op, "op", ("updated", "deleted", "executed"))
        summary = {"updated": "secret saved", "deleted": "secret removed", "executed": "secret revealed"}[op]
        with self._tx():
            self._record_change("secret", f"{namespace}/{slug}", op, check_change_actor(actor), [], summary)

    # --- the changes, each one transaction with its row of the change trail (spec 0040) ------------------------------

    def upsert_agent(self, data: Any, *, mode: str = "upsert", actor: str | None = None) -> dict:
        with self._tx():
            return self._upsert_agent(data, mode=mode, actor=actor)

    def delete_agent(self, agent_id: str, *, actor: str | None = None) -> None:
        with self._tx():
            self._delete_agent(agent_id, actor=actor)

    def upsert_provider(self, data: Any, *, mode: str = "upsert", actor: str | None = None) -> dict:
        with self._tx():
            return self._upsert_provider(data, mode=mode, actor=actor)

    def delete_provider(self, provider_id: str, *, actor: str | None = None) -> None:
        with self._tx():
            self._delete_provider(provider_id, actor=actor)

    def upsert_model(self, data: Any, *, mode: str = "upsert", actor: str | None = None) -> dict:
        with self._tx():
            return self._upsert_model(data, mode=mode, actor=actor)

    def set_model_enabled(self, model_id: str, enabled: bool, *, actor: str | None = None) -> dict:
        with self._tx():
            return self._set_model_enabled(model_id, enabled, actor=actor)

    def delete_model(self, model_id: str, *, actor: str | None = None) -> None:
        with self._tx():
            self._delete_model(model_id, actor=actor)

    def create_connector(self, data: Any, *, actor: str | None = None) -> dict:
        with self._tx():
            return self._upsert_connector(data, mode="create", actor=actor)

    def update_connector(self, data: Any, *, actor: str | None = None) -> dict:
        with self._tx():
            return self._upsert_connector(data, mode="update", actor=actor)

    def delete_connector(self, connector_id: str, *, actor: str | None = None) -> None:
        with self._tx():
            self._delete_connector(connector_id, actor=actor)

    def create_plugin(self, data: Any, *, actor: str | None = None) -> dict:
        with self._tx():
            return self._upsert_plugin(data, mode="create", actor=actor)

    def update_plugin(self, data: Any, *, actor: str | None = None) -> dict:
        with self._tx():
            return self._upsert_plugin(data, mode="update", actor=actor)

    def delete_plugin(self, plugin_id: str, *, actor: str | None = None) -> None:
        with self._tx():
            self._delete_plugin(plugin_id, actor=actor)

    # --- usage -------------------------------------------------------------------------------------------------------

    def usage_summary(self) -> dict:
        """Today's (UTC) usage from the ledger: calls, tokens, the sum of reported costs (None when none reported
        one), and the calls that reported none; in all, and for the USAGE_PRINCIPALS_MAX busiest principals."""
        now = self._now()
        day = now.replace(hour=0, minute=0, second=0, microsecond=0)
        groups = self._usage_groups(day, now)
        by = []
        for principal, calls, t_in, t_out, cost, priced in groups:
            by.append({
                "principal": principal, "calls": calls, "tokens_in": t_in, "tokens_out": t_out,
                "tokens_total": t_in + t_out, "cost_usd": _money_text(cost) if priced else None,
                "priced_calls": priced, "unpriced_calls": calls - priced,
            })
        by.sort(key=lambda p: (-p["tokens_total"], p["principal"]))
        calls = sum(p["calls"] for p in by)
        priced = sum(p["priced_calls"] for p in by)
        t_in = sum(p["tokens_in"] for p in by)
        t_out = sum(p["tokens_out"] for p in by)
        cost = sum((Decimal(p["cost_usd"]) for p in by if p["cost_usd"] is not None), Decimal(0))
        return {
            "day_start": day.isoformat(timespec="microseconds"),
            "as_of": now.isoformat(timespec="microseconds"),
            "calls": calls, "tokens_in": t_in, "tokens_out": t_out, "tokens_total": t_in + t_out,
            "cost_usd": _money_text(cost) if priced else None,
            "priced_calls": priced, "unpriced_calls": calls - priced,
            "principals": len(by), "by_principal": by[:USAGE_PRINCIPALS_MAX],
        }

    # --- what a store supplies ---------------------------------------------------------------------------------------

    def _tx(self) -> Any:
        """One transaction for a change and its change-trail row, so neither is kept without the other; a nested call
        joins the outer one. A store that has none commits each statement on its own."""
        return contextlib.nullcontext()

    def _insert(self, table: str, values: dict) -> None:
        columns = list(values)
        self._write(
            f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join('?' for _ in columns)})",
            tuple(self._param(values[c]) for c in columns),
        )

    def _rows(self, sql: str, params: tuple) -> list[dict]:
        raise NotImplementedError

    def _write(self, sql: str, params: tuple) -> int:
        raise NotImplementedError

    def _param(self, value: Any) -> Any:
        raise NotImplementedError

    def _usage_groups(self, day: datetime.datetime, now: datetime.datetime) -> list[tuple]:
        """(principal, calls, tokens_in, tokens_out, sum of reported costs, calls that reported one) per principal."""
        raise NotImplementedError

    def _append_usage(self, principal: str, model: str, tokens_in: int, tokens_out: int, cost_usd: Decimal | None,
                      recorded_at: datetime.datetime) -> int:
        """Spec 0043: one checked usage ledger row on this store's connection, inside its transaction; its usage_id."""
        raise NotImplementedError

    def _claim_lock(self) -> str:
        """Spec 0044: what a SELECT of the harness queue's next job adds so two workers never claim the same one. SQLite
        adds nothing: `_tx` is BEGIN IMMEDIATE, so a second writer waits for the first's commit."""
        return ""


def _differs(before: dict | None, after: dict | None, fields: Iterable[str]) -> list[str]:
    """The fields whose value changed, by name."""
    if before is None or after is None:
        return []
    return sorted(k for k in fields if k in before and k in after and before[k] != after[k])


def _host(url: Any) -> str:
    try:
        return (urlsplit(str(url)).hostname or "?").lower()
    except ValueError:
        return "?"


def _provider_summary(before: dict | None, after: dict | None) -> str:
    """A provider change's safe metadata: its kind, base_url's host and secret_ref (a reference, never a key), each
    with what it was when it changed; a key_hint only as changed or not."""
    if after is None:
        return ""
    parts = []
    for key, show in (("kind", str), ("base_url", _host), ("secret_ref", lambda v: "none" if v is None else str(v))):
        name = "base_url host" if key == "base_url" else key
        new = show(after.get(key))
        if before is None:
            parts.append(f"{name} {new}")
        elif before.get(key) != after.get(key):
            parts.append(f"{name} {show(before.get(key))} -> {new}")
    if before is not None and before.get("key_hint") != after.get("key_hint"):
        parts.append("key_hint changed")
    if before is not None and before.get("enabled") != after.get("enabled"):
        parts.append(f"enabled {str(after.get('enabled')).lower()}")
    return "; ".join(parts)


def _connector_summary(before: dict | None, after: dict | None) -> str:
    """A connector change's safe metadata, as _provider_summary's: its kind, endpoint_url's host, access_mode and
    secret_ref (a reference), each with what it was; a key_hint only as changed or not, the notes never."""
    if after is None:
        return ""
    parts = []
    shows = (("kind", str), ("endpoint_url", _host), ("access_mode", str),
             ("secret_ref", lambda v: "none" if v is None else str(v)))
    for key, show in shows:
        name = "endpoint host" if key == "endpoint_url" else key
        if before is None:
            parts.append(f"{name} {show(after.get(key))}")
        elif before.get(key) != after.get(key):
            parts.append(f"{name} {show(before.get(key))} -> {show(after.get(key))}")
    if before is not None and before.get("key_hint") != after.get("key_hint"):
        parts.append("key_hint changed")
    if before is not None and before.get("enabled") != after.get("enabled"):
        parts.append(f"enabled {str(after.get('enabled')).lower()}")
    return "; ".join(parts)


def _plugin_summary(before: dict | None, after: dict | None) -> str:
    """A plugin change's safe metadata: its kind, pinned_ref and whether it is enabled."""
    if after is None:
        return ""
    if before is None:
        return f"kind {after['kind']}; pinned_ref {after['pinned_ref'] or 'none'}; enabled {str(after['enabled']).lower()}"
    parts = []
    if before.get("pinned_ref") != after.get("pinned_ref"):
        parts.append(f"pinned_ref {before.get('pinned_ref') or 'none'} -> {after.get('pinned_ref') or 'none'}")
    if before.get("sha256") != after.get("sha256"):
        parts.append("sha256 changed")
    if before.get("enabled") != after.get("enabled"):
        parts.append(f"enabled {str(after.get('enabled')).lower()}")
    return "; ".join(parts)


def _connector(row: dict) -> dict:
    out = {k: row[k] for k in CONNECTOR_FIELDS}
    out["enabled"] = bool(out["enabled"])
    out["status"], out["last_latency_ms"] = row["status"], row["last_latency_ms"]
    out["has_secret_ref"] = row["secret_ref"] is not None
    out["version"] = int(row["version"])
    out["last_checked_at"] = None if row["last_checked_at"] is None else iso_utc(row["last_checked_at"])
    out["updated_at"] = iso_utc(row["updated_at"])
    return out


def _plugin(row: dict) -> dict:
    out = {k: row[k] for k in PLUGIN_FIELDS}
    out["enabled"] = bool(out["enabled"])
    out["installed_by"], out["version"] = row["installed_by"], int(row["version"])
    out["updated_at"] = iso_utc(row["updated_at"])
    return out


def _agent_row(agent: dict) -> dict:
    row = {k: agent[k] for k in AGENT_FIELDS if k not in _LISTS}
    for key, column in _LISTS.items():
        row[column] = canonical_json(agent[key])
    for key in ("version", "created_at", "updated_at"):
        if key in agent:
            row[key] = agent[key]
    return row


def _agent(row: dict) -> dict:
    out = {k: row[k] for k in AGENT_FIELDS if k not in _LISTS}
    for key, column in _LISTS.items():
        out[key] = json.loads(row[column])
    out["box_gui_vnc"] = bool(out["box_gui_vnc"])
    out["daily_cost_usd_limit"] = _money_text(out["daily_cost_usd_limit"])
    out["version"] = int(row["version"])
    out["created_at"], out["updated_at"] = iso_utc(row["created_at"]), iso_utc(row["updated_at"])
    return out


def _provider(row: dict) -> dict:
    out = {k: row[k] for k in PROVIDER_FIELDS}
    out["enabled"] = bool(out["enabled"])
    out["status"], out["latency_ms"] = row["status"], row["latency_ms"]
    out["has_secret_ref"] = row["secret_ref"] is not None
    out["harness"] = provider_harness(out)
    out["lane"] = effective_lane(out)
    out["tokens_per_sec"] = _speed(row["tokens_per_sec"])
    for key in ("last_checked_at", "created_at", "updated_at", "measured_at"):
        out[key] = None if row[key] is None else iso_utc(row[key])
    return out


def _speed(value: Any) -> float | None:
    return None if value is None else round(float(value), 2)


def _model(row: dict) -> dict:
    return {
        "model_id": row["model_id"], "provider_id": row["provider_id"], "display_name": row["display_name"],
        "context_window": row["context_window"], "capabilities": json.loads(row["capabilities_json"]),
        "enabled": bool(row["enabled"]), "updated_at": iso_utc(row["updated_at"]),
        "input_cost_per_mtok": _money_text(row["input_cost_per_mtok"]),
        "output_cost_per_mtok": _money_text(row["output_cost_per_mtok"]),
        "latency_ms": row["latency_ms"], "tokens_per_sec": _speed(row["tokens_per_sec"]),
        "measured_at": None if row["measured_at"] is None else iso_utc(row["measured_at"]),
    }


SQLITE_WORKBENCH_SCHEMA = """
CREATE TABLE IF NOT EXISTS operator_rules (
    id TEXT PRIMARY KEY,
    rule_key TEXT NOT NULL UNIQUE,
    operator_id TEXT NOT NULL,
    scope_predicate TEXT NOT NULL,
    directive TEXT NOT NULL,
    enforcement_mode TEXT NOT NULL CHECK (enforcement_mode IN ('inject','lint','both')),
    regex_check TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','confirmed','superseded','revoked')),
    supersedes_id TEXT UNIQUE REFERENCES operator_rules(id),
    evidence_ref TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (enforcement_mode = 'inject' OR length(coalesce(regex_check, '')) > 0),
    CHECK (supersedes_id <> id)
);
CREATE INDEX IF NOT EXISTS operator_rules_active ON operator_rules (operator_id, status);

CREATE TABLE IF NOT EXISTS idea_ledger (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    operator_id TEXT NOT NULL,
    raw_text TEXT NOT NULL CHECK (length(trim(raw_text)) > 0),
    summary TEXT NOT NULL,
    disposition TEXT NOT NULL DEFAULT 'UNTRIAGED' CHECK (disposition IN ('UNTRIAGED','ACT','PARK','DONE','KILL')),
    target_ref TEXT,
    source_harness TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idea_ledger_operator ON idea_ledger (operator_id, created_at, id);
CREATE INDEX IF NOT EXISTS idea_ledger_batch ON idea_ledger (batch_id);

PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS workbench_agents (
  agent_id             TEXT PRIMARY KEY,
  display_name         TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 128),
  handle               TEXT NOT NULL,
  role                 TEXT NOT NULL DEFAULT '' CHECK (length(role) <= 500),
  status               TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('running', 'idle', 'paused', 'draft')),
  owner                TEXT NOT NULL DEFAULT 'Jon' CHECK (length(owner) BETWEEN 1 AND 128),
  soul_md              TEXT NOT NULL DEFAULT '' CHECK (length(soul_md) <= 16000),
  rules_json           TEXT NOT NULL DEFAULT '[]' CHECK (json_type(rules_json) = 'array'),
  skills_json          TEXT NOT NULL DEFAULT '[]' CHECK (json_type(skills_json) = 'array'),
  tools_json           TEXT NOT NULL DEFAULT '[]' CHECK (json_type(tools_json) = 'array'),
  primary_model        TEXT,
  fallback_model       TEXT,
  rpm_limit            INTEGER NOT NULL DEFAULT 30 CHECK (rpm_limit >= 0),
  daily_tokens_limit   INTEGER NOT NULL DEFAULT 1000000 CHECK (daily_tokens_limit >= 0),
  daily_cost_usd_limit TEXT,
  max_delegation_depth INTEGER NOT NULL DEFAULT 1 CHECK (max_delegation_depth BETWEEN 0 AND 5),
  box_runtime          TEXT NOT NULL DEFAULT 'k8s-job' CHECK (box_runtime IN ('k8s-job', 'container', 'none')),
  box_target           TEXT NOT NULL DEFAULT 'c1' CHECK (box_target IN ('c1', 'talos', 'azure')),
  box_gui_vnc          INTEGER NOT NULL DEFAULT 0 CHECK (box_gui_vnc IN (0, 1)),
  version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  connector_ids_json   TEXT NOT NULL DEFAULT '[]' CHECK (json_type(connector_ids_json) = 'array')
);
CREATE TABLE IF NOT EXISTS workbench_providers (
  provider_id     TEXT PRIMARY KEY,
  display_name    TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 128),
  kind            TEXT NOT NULL CHECK (kind IN ('anthropic', 'openai', 'openai_compatible', 'ollama', 'acpx_harness')),
  base_url        TEXT NOT NULL CHECK (length(base_url) BETWEEN 1 AND 512),
  secret_ref      TEXT,
  key_hint        TEXT CHECK (key_hint IS NULL OR length(key_hint) BETWEEN 1 AND 16),
  enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status          TEXT NOT NULL DEFAULT 'not_connected'
                  CHECK (status IN ('connected', 'auth_required', 'not_connected', 'degraded', 'unknown')),
  latency_ms      INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  last_checked_at TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  lane            TEXT CHECK (lane IS NULL OR lane IN ('api', 'open_weight_fast', 'subscription')),
  tokens_per_sec  REAL CHECK (tokens_per_sec IS NULL OR tokens_per_sec >= 0),
  measured_at     TEXT
);
CREATE TABLE IF NOT EXISTS workbench_models (
  model_id          TEXT PRIMARY KEY CHECK (length(model_id) BETWEEN 1 AND 256),
  provider_id       TEXT NOT NULL REFERENCES workbench_providers (provider_id) ON DELETE CASCADE,
  display_name      TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 128),
  context_window    INTEGER CHECK (context_window IS NULL OR context_window > 0),
  capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK (json_type(capabilities_json) = 'array'),
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at        TEXT NOT NULL,
  input_cost_per_mtok  TEXT,
  output_cost_per_mtok TEXT,
  latency_ms        INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  tokens_per_sec    REAL CHECK (tokens_per_sec IS NULL OR tokens_per_sec >= 0),
  measured_at       TEXT
);
CREATE INDEX IF NOT EXISTS workbench_models_provider ON workbench_models (provider_id);
CREATE TABLE IF NOT EXISTS workbench_changes (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_kind    TEXT NOT NULL CHECK (entity_kind IN ('agent', 'provider', 'model', 'connector', 'plugin', 'secret', 'box',
                                                     'schedule', 'skill_source', 'box_template')),
  entity_id      TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 256),
  op             TEXT NOT NULL CHECK (op IN ('created', 'updated', 'deleted', 'executed')),
  actor          TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  changed_fields TEXT NOT NULL DEFAULT '[]' CHECK (json_type(changed_fields) = 'array'),
  summary        TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 1000),
  created_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workbench_connectors (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind            TEXT NOT NULL CHECK (kind IN ('proxmox', 'grafana', 'opnsense', 'keycloak', 'obsidian', 'azure_tofu',
                                               'mcp_server', 'git_forge', 'openbao', 'kubernetes', 'paperclip',
                                               'tailscale', 'cloudflare', 'web_feed')),
  endpoint_url    TEXT NOT NULL CHECK (length(endpoint_url) BETWEEN 1 AND 512),
  access_mode     TEXT NOT NULL DEFAULT 'read_only' CHECK (access_mode IN ('read_only', 'approval_gated')),
  secret_ref      TEXT,
  key_hint        TEXT CHECK (key_hint IS NULL OR length(key_hint) BETWEEN 1 AND 16),
  enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status          TEXT NOT NULL DEFAULT 'not_tested'
                  CHECK (status IN ('not_tested', 'connected', 'auth_required', 'unreachable', 'error')),
  last_latency_ms INTEGER CHECK (last_latency_ms IS NULL OR last_latency_ms >= 0),
  last_checked_at TEXT,
  notes           TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  version         INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workbench_plugins (
  id           TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 80),
  kind         TEXT NOT NULL CHECK (kind IN ('skill', 'plugin', 'mcp_bundle')),
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  source_repo  TEXT NOT NULL DEFAULT '',
  pinned_ref   TEXT NOT NULL DEFAULT '' CHECK (length(pinned_ref) <= 64),
  sha256       TEXT NOT NULL DEFAULT '' CHECK (sha256 = '' OR length(sha256) = 64),
  category     TEXT NOT NULL DEFAULT 'general' CHECK (length(category) BETWEEN 1 AND 40),
  description  TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  installed_by TEXT NOT NULL DEFAULT 'owner' CHECK (length(installed_by) BETWEEN 1 AND 128),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at   TEXT NOT NULL,
  CHECK (substr(id, 1, length(kind) + 1) = kind || ':')
);
CREATE TABLE IF NOT EXISTS chat_threads (
  thread_id       TEXT PRIMARY KEY CHECK (length(thread_id) BETWEEN 11 AND 67),
  agent_id        TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 64),
  title           TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  task_id         TEXT CHECK (task_id IS NULL OR length(task_id) BETWEEN 1 AND 80),
  run_id          TEXT CHECK (run_id IS NULL OR length(run_id) BETWEEN 1 AND 128),
  archived        INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  message_count   INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  last_message_at TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_threads_agent ON chat_threads (agent_id, archived, updated_at);
CREATE TABLE IF NOT EXISTS chat_messages (
  message_id    TEXT PRIMARY KEY CHECK (length(message_id) BETWEEN 11 AND 67),
  thread_id     TEXT NOT NULL REFERENCES chat_threads (thread_id) ON DELETE RESTRICT,
  seq           INTEGER NOT NULL CHECK (seq >= 1),
  role          TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content       TEXT NOT NULL CHECK (length(content) <= 32000),
  provider_id   TEXT,
  model_id      TEXT CHECK (model_id IS NULL OR length(model_id) BETWEEN 1 AND 256),
  usage_id      TEXT,
  tokens_in     INTEGER NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out    INTEGER NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  cost_usd      TEXT,
  status        TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'blocked', 'error')),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_type(metadata_json) = 'object'),
  created_at    TEXT NOT NULL,
  UNIQUE (thread_id, seq),
  CHECK (status = 'ok' OR role = 'system')
);
CREATE TRIGGER IF NOT EXISTS chat_messages_no_update BEFORE UPDATE ON chat_messages
  BEGIN SELECT RAISE(ABORT, 'chat_messages is append-only'); END;
CREATE TRIGGER IF NOT EXISTS chat_messages_no_delete BEFORE DELETE ON chat_messages
  BEGIN SELECT RAISE(ABORT, 'chat_messages is append-only'); END;
CREATE TABLE IF NOT EXISTS harness_workers (
  worker_id         TEXT PRIMARY KEY CHECK (length(worker_id) BETWEEN 1 AND 64),
  display_name      TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 128),
  host_label        TEXT NOT NULL DEFAULT 'agent-box' CHECK (length(host_label) BETWEEN 1 AND 64),
  harnesses_json    TEXT NOT NULL DEFAULT '[]' CHECK (json_type(harnesses_json) = 'array'),
  status            TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'busy', 'offline')),
  active_job_id     TEXT,
  last_heartbeat_at TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS harness_jobs (
  job_id           TEXT PRIMARY KEY CHECK (length(job_id) BETWEEN 11 AND 67),
  job_kind         TEXT NOT NULL CHECK (job_kind IN ('chat', 'loop_step')),
  harness          TEXT NOT NULL CHECK (harness IN ('claude-acpx', 'codex-acpx', 'gemini-acpx', 'antigravity', 'hermes', 'claude-code', 'codex')),
  agent_id         TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 64),
  thread_id        TEXT,
  run_id           TEXT,
  step_id          TEXT CHECK (step_id IS NULL OR length(step_id) BETWEEN 1 AND 128),
  status           TEXT NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'claimed', 'running', 'completed', 'failed', 'cancelled', 'expired')),
  prompt_text      TEXT NOT NULL CHECK (length(prompt_text) BETWEEN 1 AND 400000),
  context_json     TEXT NOT NULL DEFAULT '{}' CHECK (json_type(context_json) = 'object'),
  result_text      TEXT CHECK (result_text IS NULL OR length(result_text) <= 64000),
  error_text       TEXT CHECK (error_text IS NULL OR length(error_text) <= 1000),
  tokens_in        INTEGER NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out       INTEGER NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  duration_ms      INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  claimed_by       TEXT,
  lease_expires_at TEXT,
  heartbeat_at     TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  completed_at     TEXT,
  CHECK ((status IN ('queued', 'expired', 'cancelled')) OR claimed_by IS NOT NULL),
  CHECK ((status IN ('completed', 'failed', 'cancelled', 'expired')) = (completed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS harness_jobs_queue ON harness_jobs (status, harness, created_at);
CREATE TABLE IF NOT EXISTS ontology_meta (
  version         TEXT PRIMARY KEY CHECK (length(version) BETWEEN 1 AND 16),
  sha256          TEXT NOT NULL CHECK (length(sha256) = 64),
  kind_count      INTEGER NOT NULL CHECK (kind_count >= 0),
  predicate_count INTEGER NOT NULL CHECK (predicate_count >= 0),
  synced_at       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ontology_kinds (
  kind        TEXT PRIMARY KEY CHECK (length(kind) BETWEEN 1 AND 16),
  label       TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 64),
  description TEXT NOT NULL CHECK (length(description) <= 500),
  version     TEXT NOT NULL,
  synced_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ontology_predicates (
  predicate          TEXT PRIMARY KEY CHECK (length(predicate) BETWEEN 1 AND 32),
  subject_kinds_json TEXT NOT NULL CHECK (json_valid(subject_kinds_json)),
  object_kinds_json  TEXT NOT NULL CHECK (json_valid(object_kinds_json)),
  object_scalar      INTEGER NOT NULL DEFAULT 0 CHECK (object_scalar IN (0, 1)),
  cardinality        TEXT NOT NULL CHECK (cardinality IN ('one', 'many')),
  description        TEXT NOT NULL CHECK (length(description) <= 500),
  version            TEXT NOT NULL,
  synced_at          TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS box_executions (
  box_id          TEXT PRIMARY KEY CHECK (length(box_id) BETWEEN 11 AND 67),
  agent_id        TEXT NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 64),
  run_id          TEXT CHECK (run_id IS NULL OR length(run_id) BETWEEN 1 AND 128),
  target          TEXT NOT NULL CHECK (target IN ('c1', 'talos', 'azure', 'local')),
  k8s_namespace   TEXT NOT NULL CHECK (length(k8s_namespace) BETWEEN 1 AND 63),
  k8s_job_name    TEXT NOT NULL CHECK (length(k8s_job_name) BETWEEN 1 AND 63),
  pod_name        TEXT CHECK (pod_name IS NULL OR length(pod_name) BETWEEN 1 AND 253),
  status          TEXT NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'creating', 'running', 'succeeded', 'failed', 'stopped')),
  exit_code       INTEGER CHECK (exit_code IS NULL OR exit_code BETWEEN 0 AND 255),
  command_summary TEXT NOT NULL DEFAULT '' CHECK (length(command_summary) <= 200),
  created_by      TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  dry_run         INTEGER NOT NULL DEFAULT 0 CHECK (dry_run IN (0, 1)),
  log_lines_read  INTEGER NOT NULL DEFAULT 0 CHECK (log_lines_read >= 0),
  started_at      TEXT,
  finished_at     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  CHECK ((status IN ('succeeded', 'failed', 'stopped')) = (finished_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS box_executions_agent ON box_executions (agent_id, created_at);
CREATE TABLE IF NOT EXISTS box_events (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  box_id     TEXT NOT NULL REFERENCES box_executions (box_id) ON DELETE RESTRICT,
  kind       TEXT NOT NULL CHECK (kind IN ('lifecycle', 'stdout', 'stderr', 'terminal')),
  line       TEXT NOT NULL CHECK (length(line) <= 4000),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS box_events_box ON box_events (box_id, seq);
CREATE TRIGGER IF NOT EXISTS box_events_no_update BEFORE UPDATE ON box_events
  BEGIN SELECT RAISE(ABORT, 'box_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS box_events_no_delete BEFORE DELETE ON box_events
  BEGIN SELECT RAISE(ABORT, 'box_events is append-only'); END;
CREATE TABLE IF NOT EXISTS scheduled_triggers (
  schedule_id      TEXT PRIMARY KEY CHECK (length(schedule_id) BETWEEN 12 AND 68),
  name             TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  graph_id         TEXT NOT NULL CHECK (length(graph_id) BETWEEN 6 AND 128),
  agent_id         TEXT CHECK (agent_id IS NULL OR length(agent_id) BETWEEN 1 AND 64),
  interval_seconds INTEGER NOT NULL CHECK (interval_seconds BETWEEN 60 AND 604800),
  payload_json     TEXT NOT NULL DEFAULT '{}' CHECK (json_type(payload_json) = 'object' AND length(payload_json) <= 65536),
  enabled          INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  last_run_id      TEXT CHECK (last_run_id IS NULL OR length(last_run_id) BETWEEN 1 AND 128),
  last_run_at      TEXT,
  next_run_at      TEXT,
  last_error       TEXT CHECK (last_error IS NULL OR length(last_error) <= 500),
  created_by       TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  CHECK (enabled = (next_run_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS scheduled_triggers_due ON scheduled_triggers (enabled, next_run_at);
CREATE TABLE IF NOT EXISTS skill_sources (
  source_id      TEXT PRIMARY KEY CHECK (length(source_id) BETWEEN 12 AND 68),
  name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  kind           TEXT NOT NULL CHECK (kind IN ('git_marketplace', 'plugin_repo', 'custom_skill')),
  repo_url       TEXT CHECK (repo_url IS NULL OR length(repo_url) BETWEEN 1 AND 512),
  ref            TEXT CHECK (ref IS NULL OR length(ref) BETWEEN 1 AND 128),
  description    TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  skill_markdown TEXT CHECK (skill_markdown IS NULL OR length(skill_markdown) BETWEEN 1 AND 65536),
  enabled        INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_by     TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  CHECK ((kind = 'custom_skill') = (skill_markdown IS NOT NULL) AND (kind = 'custom_skill') = (repo_url IS NULL)
         AND (kind <> 'custom_skill' OR ref IS NULL))
);
CREATE TABLE IF NOT EXISTS box_templates (
  template_id        TEXT PRIMARY KEY CHECK (length(template_id) = 19 AND template_id LIKE 'bt-%'),
  name               TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 80),
  description        TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  base_image         TEXT NOT NULL CHECK (length(base_image) <= 300 AND base_image LIKE '%@sha256:%'),
  command_json       TEXT NOT NULL DEFAULT '["sleep","1800"]' CHECK (length(command_json) BETWEEN 2 AND 8192
                                                                     AND command_json LIKE '[%]'),
  cpu_millicores     INTEGER NOT NULL DEFAULT 500 CHECK (cpu_millicores BETWEEN 100 AND 4000),
  memory_mb          INTEGER NOT NULL DEFAULT 512 CHECK (memory_mb BETWEEN 128 AND 8192),
  ephemeral_mb       INTEGER NOT NULL DEFAULT 1024 CHECK (ephemeral_mb BETWEEN 128 AND 10240),
  timeout_seconds    INTEGER NOT NULL DEFAULT 1800 CHECK (timeout_seconds BETWEEN 60 AND 7200),
  egress_policy      TEXT NOT NULL DEFAULT 'loop_engine_only'
                       CHECK (egress_policy IN ('deny_all', 'loop_engine_only', 'https_allowlist')),
  allowed_hosts_json TEXT NOT NULL DEFAULT '[]' CHECK (length(allowed_hosts_json) <= 8192 AND allowed_hosts_json LIKE '[%]'),
  connector_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (length(connector_ids_json) <= 4096 AND connector_ids_json LIKE '[%]'),
  created_by         TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  CHECK ((egress_policy = 'https_allowlist') = (allowed_hosts_json <> '[]'))
);
CREATE TABLE IF NOT EXISTS connector_approvals (
  approval_id   TEXT PRIMARY KEY CHECK (length(approval_id) = 28 AND approval_id LIKE 'apr-%'),
  connector_id  TEXT NOT NULL CHECK (length(connector_id) BETWEEN 1 AND 64),
  kind          TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
  action        TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 64),
  params_json   TEXT NOT NULL CHECK (json_type(params_json) = 'object' AND length(params_json) <= 8192),
  run_id        TEXT CHECK (run_id IS NULL OR length(run_id) BETWEEN 1 AND 128),
  requested_by  TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128),
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'failed')),
  decided_by    TEXT CHECK (decided_by IS NULL OR length(decided_by) BETWEEN 1 AND 128),
  decided_at    TEXT,
  decision_note TEXT NOT NULL DEFAULT '' CHECK (length(decision_note) <= 500),
  receipt_json  TEXT CHECK (receipt_json IS NULL OR json_type(receipt_json) = 'object'),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  CHECK ((status = 'pending') = (decided_by IS NULL)),
  CHECK ((status IN ('executed', 'failed')) = (receipt_json IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS connector_approvals_status ON connector_approvals (status, created_at);
CREATE TRIGGER IF NOT EXISTS connector_approvals_moves_once BEFORE UPDATE ON connector_approvals
  WHEN NOT ((OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected'))
            OR (OLD.status = 'approved' AND NEW.status IN ('executed', 'failed')))
    OR NEW.approval_id IS NOT OLD.approval_id OR NEW.connector_id IS NOT OLD.connector_id OR NEW.kind IS NOT OLD.kind
    OR NEW.action IS NOT OLD.action OR NEW.params_json IS NOT OLD.params_json OR NEW.run_id IS NOT OLD.run_id
    OR NEW.requested_by IS NOT OLD.requested_by OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'a connector approval moves pending, approved or rejected, then executed or failed, once'); END;
CREATE TRIGGER IF NOT EXISTS connector_approvals_no_delete BEFORE DELETE ON connector_approvals
  BEGIN SELECT RAISE(ABORT, 'connector_approvals is never deleted'); END;
CREATE TABLE IF NOT EXISTS studio_dashboards (
  id            TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  payload_json  TEXT NOT NULL CHECK (json_type(payload_json) = 'object' AND length(payload_json) <= 262144),
  updated_by    TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 128),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workbench_changes_entity ON workbench_changes (entity_kind, entity_id, seq);
CREATE TRIGGER IF NOT EXISTS workbench_changes_no_update BEFORE UPDATE ON workbench_changes
  BEGIN SELECT RAISE(ABORT, 'workbench_changes is append-only'); END;
CREATE TRIGGER IF NOT EXISTS workbench_changes_no_delete BEFORE DELETE ON workbench_changes
  BEGIN SELECT RAISE(ABORT, 'workbench_changes is append-only'); END;
"""
# The change trail's index and guards, made again after _allow_new_change_kinds rebuilds the table.
_SQLITE_CHANGES_GUARDS = SQLITE_WORKBENCH_SCHEMA[SQLITE_WORKBENCH_SCHEMA.index("CREATE INDEX IF NOT EXISTS workbench_changes_entity"):]
# Spec 0038's price columns, added to a file made before them (SQLite has no ADD COLUMN IF NOT EXISTS).
# Spec 0046's connector_ids_json likewise, and spec 0047's lane and measured speed.
_SQLITE_ADDED = (("workbench_models", "input_cost_per_mtok", "TEXT"), ("workbench_models", "output_cost_per_mtok", "TEXT"),
                 ("workbench_agents", "connector_ids_json",
                  "TEXT NOT NULL DEFAULT '[]' CHECK (json_type(connector_ids_json) = 'array')"),
                 ("workbench_providers", "lane",
                  "TEXT CHECK (lane IS NULL OR lane IN ('api', 'open_weight_fast', 'subscription'))"),
                 ("workbench_providers", "tokens_per_sec", "REAL CHECK (tokens_per_sec IS NULL OR tokens_per_sec >= 0)"),
                 ("workbench_providers", "measured_at", "TEXT"),
                 ("workbench_models", "latency_ms", "INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0)"),
                 ("workbench_models", "tokens_per_sec", "REAL CHECK (tokens_per_sec IS NULL OR tokens_per_sec >= 0)"),
                 ("workbench_models", "measured_at", "TEXT"),
                 ("chat_threads", "project_id",
                  "TEXT NOT NULL DEFAULT 'general' CHECK (length(project_id) BETWEEN 1 AND 64)"),
                 ("chat_threads", "mode",
                  "TEXT NOT NULL DEFAULT 'direct' CHECK (mode IN ('direct', 'room'))"),
                 ("chat_threads", "parent_thread_id",
                  "TEXT CHECK (parent_thread_id IS NULL OR length(parent_thread_id) BETWEEN 11 AND 67)"),
                 ("chat_threads", "participants_json",
                  "TEXT NOT NULL DEFAULT '[]' CHECK (json_type(participants_json) = 'array')"),
                 ("chat_messages", "sender_agent_id",
                  "TEXT CHECK (sender_agent_id IS NULL OR length(sender_agent_id) BETWEEN 1 AND 64)"),
                 ("chat_messages", "idempotency_key",
                  "TEXT CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 128)"))


def _allow_auth_required(db: sqlite3.Connection) -> None:
    """Spec 0040: a file made before `auth_required` has the old status CHECK, which SQLite cannot alter; the table is
    made again with the new one and its rows copied, as SQLite's own procedure does it (foreign keys off for the swap,
    so no model is cascaded away, and checked after)."""
    row = db.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workbench_providers'").fetchone()
    # Spec 0044: and a file made before acpx_harness has the old kind CHECK, made again the same way.
    if row is None or ("auth_required" in row["sql"] and "'acpx_harness'" in row["sql"]):
        return
    create = SQLITE_WORKBENCH_SCHEMA.split("CREATE TABLE IF NOT EXISTS workbench_providers (", 1)[1].split(");", 1)[0]
    db.execute("PRAGMA foreign_keys = OFF")
    try:
        db.execute("BEGIN IMMEDIATE")
        try:
            db.execute(f"CREATE TABLE workbench_providers_0040 ({create})")
            db.execute("INSERT INTO workbench_providers_0040 SELECT * FROM workbench_providers")
            db.execute("DROP TABLE workbench_providers")
            db.execute("ALTER TABLE workbench_providers_0040 RENAME TO workbench_providers")
            if db.execute("PRAGMA foreign_key_check").fetchall():
                raise sqlite3.IntegrityError("foreign key check failed")
        except BaseException:
            db.execute("ROLLBACK")
            raise
        db.execute("COMMIT")
    finally:
        db.execute("PRAGMA foreign_keys = ON")


def _allow_new_connector_kinds(db: sqlite3.Connection) -> None:
    """Spec 0049: a file made before the openbao, kubernetes, paperclip and tailscale connectors has the old kind CHECK, which
    SQLite cannot alter; the table is made again with the new one and its rows copied in order (foreign keys off for the
    swap, and checked after), as _allow_auth_required does for the providers. Spec 0078: and one made before the
    cloudflare kind the same way."""
    row = db.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workbench_connectors'").fetchone()
    if row is None or all(word in row["sql"] for word in ("'tailscale'", "'cloudflare'", "'web_feed'")):
        return
    create = SQLITE_WORKBENCH_SCHEMA.split("CREATE TABLE IF NOT EXISTS workbench_connectors (", 1)[1].split(");", 1)[0]
    db.execute("PRAGMA foreign_keys = OFF")
    try:
        db.execute("BEGIN IMMEDIATE")
        try:
            db.execute(f"CREATE TABLE workbench_connectors_0049 ({create})")
            db.execute("INSERT INTO workbench_connectors_0049 SELECT * FROM workbench_connectors ORDER BY rowid")
            db.execute("DROP TABLE workbench_connectors")
            db.execute("ALTER TABLE workbench_connectors_0049 RENAME TO workbench_connectors")
            if db.execute("PRAGMA foreign_key_check").fetchall():
                raise sqlite3.IntegrityError("foreign key check failed")
        except BaseException:
            db.execute("ROLLBACK")
            raise
        db.execute("COMMIT")
    finally:
        db.execute("PRAGMA foreign_keys = ON")


def _allow_new_change_kinds(db: sqlite3.Connection) -> None:
    """Spec 0042: a file made before connectors and plugins has the change trail's old entity_kind CHECK; the table is
    made again with the new one and every row copied (an INSERT, which the guards allow; DROP TABLE fires no trigger),
    then its index and guards are made again."""
    row = db.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workbench_changes'").fetchone()
    # Spec 0045: and a file made before the vault's `secret` rows is made again the same way; spec 0046: and one made
    # before the `box` kind and the `executed` op; spec 0047: and one made before the `schedule` kind.
    # Spec 0049: and one made before the `skill_source` kind; spec 0050: and one made before the `box_template` kind.
    if row is None or all(word in row["sql"] for word in ("'secret'", "'box'", "'executed'", "'schedule'", "'skill_source'",
                                                          "'box_template'")):
        return
    create = SQLITE_WORKBENCH_SCHEMA.split("CREATE TABLE IF NOT EXISTS workbench_changes (", 1)[1].split(");", 1)[0]
    db.execute("BEGIN IMMEDIATE")
    try:
        db.execute(f"CREATE TABLE workbench_changes_0046 ({create})")
        db.execute("INSERT INTO workbench_changes_0046 SELECT * FROM workbench_changes")
        db.execute("DROP TABLE workbench_changes")
        db.execute("ALTER TABLE workbench_changes_0046 RENAME TO workbench_changes")
        for statement in _SQLITE_CHANGES_GUARDS.split(";\n"):  # a trigger's inner ';' is followed by a space
            if statement.strip():
                db.execute(statement)
    except BaseException:
        db.execute("ROLLBACK")
        raise
    db.execute("COMMIT")


def _allow_new_harnesses(db: sqlite3.Connection) -> None:
    """W38-S1: a SQLite file made before antigravity/hermes/claude-code/codex has the old 3-harness CHECK on
    harness_jobs, which SQLite cannot alter; rebuild the table in a transaction preserving rows and its index."""
    row = db.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'harness_jobs'").fetchone()
    if row is None or all(
        word in row["sql"] for word in ("'antigravity'", "'hermes'", "'claude-code'", "'codex'")
    ):
        return
    create = SQLITE_WORKBENCH_SCHEMA.split("CREATE TABLE IF NOT EXISTS harness_jobs (", 1)[1].split(");", 1)[0]
    db.execute("PRAGMA foreign_keys = OFF")
    try:
        db.execute("BEGIN IMMEDIATE")
        try:
            db.execute(f"CREATE TABLE harness_jobs_w38 ({create})")
            cols = [r["name"] for r in db.execute("PRAGMA table_info(harness_jobs)")]
            col_list = ", ".join(cols)
            db.execute(f"INSERT INTO harness_jobs_w38 ({col_list}) SELECT {col_list} FROM harness_jobs ORDER BY rowid")
            db.execute("DROP TABLE harness_jobs")
            db.execute("ALTER TABLE harness_jobs_w38 RENAME TO harness_jobs")
            db.execute("CREATE INDEX IF NOT EXISTS harness_jobs_queue ON harness_jobs (status, harness, created_at)")
            if db.execute("PRAGMA foreign_key_check").fetchall():
                raise sqlite3.IntegrityError("foreign key check failed")
        except BaseException:
            db.execute("ROLLBACK")
            raise
        db.execute("COMMIT")
    finally:
        db.execute("PRAGMA foreign_keys = ON")


def _iso(value: datetime.datetime) -> str:
    # One fixed-width UTC form, the policy ledger's, so SQLite's text comparison is time order.
    return value.astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")


class SqliteWorkbenchStore(WorkbenchStore):
    """The workbench in a SQLite file (or memory), with the columns of PostgreSQL's `loop.workbench_*`. The file also
    gets the policy gate's `usage_ledger` table (if it has none), so a `SqliteUsageLedger` on the same file is what
    `usage_summary` reads."""

    def __init__(self, path: str = ":memory:", clock: Callable[[], datetime.datetime] = utc_now) -> None:
        super().__init__(clock)
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = sqlite3.connect(str(path), isolation_level=None, check_same_thread=False)
            self._db.row_factory = sqlite3.Row
            self._db.executescript(SQLITE_WORKBENCH_SCHEMA + SQLITE_USAGE_SCHEMA)
            for table, column, kind in _SQLITE_ADDED:
                if column not in {r["name"] for r in self._db.execute(f"PRAGMA table_info({table})")}:
                    self._db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
            self._db.executescript(
                "CREATE INDEX IF NOT EXISTS chat_threads_project_mode"
                " ON chat_threads (project_id, mode, archived, updated_at);\n"
                "CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_idempotency"
                " ON chat_messages (thread_id, idempotency_key) WHERE idempotency_key IS NOT NULL;"
            )
            _allow_auth_required(self._db)
            _allow_new_change_kinds(self._db)
            _allow_new_connector_kinds(self._db)
            _allow_new_harnesses(self._db)
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the workbench store cannot be opened ({exc.__class__.__name__})") from None

    def close(self) -> None:
        self._db.close()

    @contextlib.contextmanager
    def _tx(self) -> Any:
        """BEGIN IMMEDIATE, so the change and its trail row commit or roll back together; nested calls join."""
        with self._lock:
            if self._depth:
                self._depth += 1
                try:
                    yield
                finally:
                    self._depth -= 1
                return
            try:
                self._db.execute("BEGIN IMMEDIATE")
            except sqlite3.Error as exc:
                raise WorkbenchError(f"the workbench store cannot be written ({exc.__class__.__name__})") from None
            self._depth = 1
            try:
                yield
            except BaseException:
                self._depth = 0
                with contextlib.suppress(sqlite3.Error):
                    self._db.execute("ROLLBACK")
                raise
            self._depth = 0
            try:
                self._db.execute("COMMIT")
            except sqlite3.Error as exc:
                raise WorkbenchError(f"the workbench store refused the change ({exc.__class__.__name__})") from None

    def _param(self, value: Any) -> Any:
        if isinstance(value, datetime.datetime):
            return _iso(value)
        if isinstance(value, bool):
            return int(value)
        if isinstance(value, Decimal):
            return str(value)
        return value

    def _rows(self, sql: str, params: tuple) -> list[dict]:
        try:
            with self._lock:
                return [dict(r) for r in self._db.execute(sql, params).fetchall()]
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the workbench store cannot be read ({exc.__class__.__name__})") from None

    def _write(self, sql: str, params: tuple) -> int:
        try:
            with self._lock:
                return self._db.execute(sql, params).rowcount
        except sqlite3.IntegrityError as exc:
            text = str(exc)
            if "UNIQUE" in text:
                raise WorkbenchConflict("the id is taken") from None
            if "FOREIGN KEY" in text:
                raise WorkbenchInvalid("provider_id names no provider") from None
            raise WorkbenchInvalid("the store refused a value") from None
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the workbench store refused the change ({exc.__class__.__name__})") from None

    def _usage_groups(self, day: datetime.datetime, now: datetime.datetime) -> list[tuple]:
        rows = self._rows(
            "SELECT principal, tokens_in, tokens_out, cost_usd FROM usage_ledger"
            " WHERE recorded_at >= ? AND recorded_at <= ?",
            (_iso(day), _iso(now)),
        )
        groups: dict[str, list] = {}
        for r in rows:
            g = groups.setdefault(r["principal"], [0, 0, 0, Decimal(0), 0])
            g[0] += 1
            g[1] += int(r["tokens_in"])
            g[2] += int(r["tokens_out"])
            if r["cost_usd"] is not None:
                try:
                    cost = Decimal(r["cost_usd"])
                except InvalidOperation:
                    raise WorkbenchError("the usage ledger holds a cost that is not an amount") from None
                if not cost.is_finite() or cost < 0:
                    raise WorkbenchError("the usage ledger holds a cost that is not an amount")
                g[3] += cost
                g[4] += 1
        return [(p, *g) for p, g in groups.items()]

    def _append_usage(self, principal: str, model: str, tokens_in: int, tokens_out: int, cost_usd: Decimal | None,
                      recorded_at: datetime.datetime) -> int:
        try:
            with self._lock:
                return int(self._db.execute(
                    "INSERT INTO usage_ledger (principal, run_id, model, tokens_in, tokens_out, cost_usd, recorded_at)"
                    " VALUES (?, NULL, ?, ?, ?, ?, ?)",
                    (principal, model, tokens_in, tokens_out, None if cost_usd is None else str(cost_usd),
                     _iso(recorded_at)),
                ).lastrowid)
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the usage ledger refused the row ({exc.__class__.__name__})") from None


# --- the probe -----------------------------------------------------------------------------------------------------------

Probe = Callable[[str, bool], int]


def probe_target(provider: dict) -> tuple[str, bool]:
    """The URL the probe asks (the kind's model list under base_url, re-checked) and whether it is the local path."""
    base = check_base_url(provider["kind"], provider["base_url"])
    url = base + PROBE_PATHS[provider["kind"]]
    return url, provider["kind"] in LOCAL_KINDS and is_local_host(urlsplit(url).hostname)


def default_probe(url: str, local: bool, *, timeout: float = PROBE_TIMEOUT, fetch: Callable = safe_fetch,
                  **fetch_options: Any) -> int:
    """The HTTP status of one GET, with no credential and no redirect followed; FetchError (with its reason code)
    when it is refused or fails. Not local: `safe_fetch`, https to a public address only, or (spec 0075) through the VPS
    egress proxy for a host on its allowlist. Local: straight to the loopback or cluster host, which is_local_host has
    admitted."""
    proxy = None if local else egress_proxy.proxy_for(url)
    if proxy is not None:
        try:
            status, _ = egress_proxy.send(proxy, url, "GET", {"User-Agent": USER_AGENT, "Accept": "application/json"},
                                          None, timeout=timeout, max_bytes=PROBE_MAX_BYTES, truncate=True)
        except egress_proxy.ProxyRefused:
            raise FetchError("the target is not on the egress proxy's allowlist", "egress_not_allowed") from None
        return status
    if not local:
        page = fetch(url, timeout=timeout, max_bytes=PROBE_MAX_BYTES, allow_truncated=True, **fetch_options)
        return page.status
    split = urlsplit(url)
    if not is_local_host(split.hostname) or split.scheme not in ("http", "https"):
        raise FetchError("the local probe asks only loopback or a cluster Service", "url_refused")
    if split.scheme == "https":
        context = ssl.create_default_context()
        extra = os.environ.get("LOOP_ENGINE_CONNECTOR_CA_FILE", "").strip()
        if extra:  # spec 0046: a self-signed loopback system (Obsidian's Local REST API) probes as its actions reach it
            try:
                context.load_verify_locations(cafile=extra)
            except (OSError, ssl.SSLError):
                raise FetchError("the connector CA cannot be read", "tls_failed") from None
        conn: http.client.HTTPConnection = http.client.HTTPSConnection(
            split.hostname, split.port or 443, timeout=timeout, context=context
        )
    else:
        conn = http.client.HTTPConnection(split.hostname, split.port or 80, timeout=timeout)
    try:
        conn.request("GET", split.path or "/", headers={"User-Agent": USER_AGENT, "Accept": "application/json",
                                                         "Connection": "close"})
        resp = conn.getresponse()
        if 300 <= resp.status < 400:
            raise RedirectRefusedError(resp.status, None)
        resp.read(PROBE_MAX_BYTES)
        return resp.status
    except FetchError:
        raise
    except TimeoutError:
        raise FetchError("the probe ran past its timeout", "timeout") from None
    except ssl.SSLError:
        raise FetchError("TLS failed", "tls_failed") from None
    except OSError:
        raise FetchError("cannot connect", "connect_failed") from None
    except http.client.HTTPException:
        raise FetchError("the exchange failed", "protocol_error") from None
    finally:
        conn.close()


def probe_provider(
    store: WorkbenchStore,
    provider_id: str,
    probe: Probe = default_probe,
    timer: Callable[[], float] = time.monotonic,
) -> dict:
    """Probe one provider and record what it found. The answer names its status, latency, the HTTP status it got
    and, when it did not connect, the fetcher's reason code; never its URL or the address it reached."""
    provider = store.get_provider(provider_id)
    if provider is None:
        raise WorkbenchNotFound("no such provider")
    try:
        target: tuple[str, bool] | None = probe_target(provider)
    except EgressNotAllowed:  # spec 0075: c1 cannot reach it (the egress proxy unset, say); nothing is dialled
        target = None
    started = timer()
    code: int | None = None
    try:
        if target is None:
            raise FetchError("the base_url is reached only through the VPS egress proxy", "egress_not_allowed")
        code = probe(*target)
    except FetchError as exc:
        status, reason, latency = "not_connected", exc.reason, None
    except Exception:  # noqa: BLE001 - a probe that fails in any other way is a failed probe, never a 500
        status, reason, latency = "not_connected", "probe_error", None
    else:
        latency = max(0, min(MAX_INT, int(round((timer() - started) * 1000))))
        if type(code) is not int or not 100 <= code <= 599:
            status, reason, code = "unknown", "probe_error", None
        elif 200 <= code < 300:
            status, reason = "connected", None
        elif code in (401, 403):
            status, reason = "auth_required", "auth_required"
        elif 400 <= code < 500:
            status, reason = "not_connected", "client_error"
        elif code >= 500:
            status, reason = "degraded", "server_error"
        else:  # 1xx or 3xx: no answer to the question asked
            status, reason = "unknown", "unexpected_status"
    recorded = store.record_provider_probe(provider_id, status, latency)
    return {
        "provider_id": provider_id, "status": status, "latency_ms": latency, "http_status": code,
        "reason": reason, "checked_at": recorded["last_checked_at"],
    }



# --- a connector's probe (spec 0042) -------------------------------------------------------------------------------------


def connector_probe_target(connector: dict) -> tuple[str, bool]:
    """The URL a connector's probe asks (its kind's keyless path under endpoint_url, the endpoint re-checked) and whether
    it is the local path."""
    base = check_endpoint_url(connector["endpoint_url"], connector["secret_ref"], connector["kind"])
    url = base + CONNECTOR_PROBE_PATHS[connector["kind"]]
    return url, is_local_host(urlsplit(url).hostname)


def probe_connector(
    store: WorkbenchStore,
    connector_id: str,
    probe: Probe = default_probe,
    timer: Callable[[], float] = time.monotonic,
) -> dict:
    """Ask a connector once, with no key, and record what it found: a 2xx answer is `connected`, 401 or 403
    `auth_required` (it is there and wants the key the probe never sends), a refusal or failure to reach it
    `unreachable` with the fetcher's reason code, and anything else `error` with its reason. The answer never names the
    URL or the address reached."""
    connector = store.get_connector(connector_id)
    if connector is None:
        raise WorkbenchNotFound("no such connector")
    url, local = connector_probe_target(connector)
    started = timer()
    code: int | None = None
    try:
        code = probe(url, local)
    except FetchError as exc:
        status, reason, latency = "unreachable", exc.reason, None
    except Exception:  # noqa: BLE001 - a probe that fails in any other way is a failed probe, never a 500
        status, reason, latency = "error", "probe_error", None
    else:
        latency = max(0, min(MAX_INT, int(round((timer() - started) * 1000))))
        if type(code) is not int or not 100 <= code <= 599:
            status, reason, code = "error", "probe_error", None
        elif 200 <= code < 300:
            status, reason = "connected", None
        elif code in (401, 403) or code in PROBE_AUTH_STATUSES.get(connector["kind"], ()):
            status, reason = "auth_required", "auth_required"
        elif 400 <= code < 500:
            status, reason = "error", "client_error"
        elif code >= 500:
            status, reason = "error", "server_error"
        else:  # 1xx or 3xx: no answer to the question asked
            status, reason = "error", "unexpected_status"
    recorded = store.record_connector_probe(connector_id, status, latency)
    return {
        "id": connector_id, "status": status, "latency_ms": latency, "http_status": code, "reason": reason,
        "checked_at": recorded["last_checked_at"],
    }
