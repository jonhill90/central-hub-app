"""A provider's key, found from its `secret_ref` at the moment of a live call and never kept (spec 0038). Standard
library only.

A provider row names where its key is kept, never the key (spec 0035). `resolve_provider_secret` reads it:

    env:<VARIABLE>     the process's environment, and only a variable on the allowlist: an exact provider key name
                       (ALLOWED_ENV_EXACT) or one starting LOOP_ENGINE_PROVIDER_ or HUB_PROVIDER_. Nothing else, so a
                       row cannot name LOOP_ENGINE_API_TOKEN, a DSN or PGPASSWORD and have it sent to a provider.
                       Spec 0040: not even with those prefixes may it name LOOP_ENGINE_PROVIDER_SECRETS_DIR or any
                       variable ending _DIR, _PATH, _FILE, _URL or _DSN: a location or a connection, never a key.
    openbao:<path>     a file under the directory LOOP_ENGINE_PROVIDER_SECRETS_DIR names: the platform's OpenBao agent
                       or a Kubernetes Secret volume renders each key there. `<path>`'s segments are directories under
                       it; or, since a Secret's keys cannot hold '/', the one file named by the path with each '/' as
                       '__' (openbao:c1/providers/anthropic is c1/providers/anthropic or c1__providers__anthropic).
    vault:providers/<slug>  spec 0045: the value the workbench's own vault (secret_vault.py: OpenBao KV v2, one
                       Kubernetes Secret or a local folder) holds there, written once from /connect and read here at the
                       call; with the vault off, or nothing stored there, it is secret_not_mounted. A connector's is
                       vault:connectors/<slug>.

The file is found by walking from the directory one segment at a time on directory file descriptors (`openat`), each
opened without following a link, so nothing can be swapped between a check and the open. A symbolic link on the way is
followed only when its target is relative and only descends (no absolute path, no `..` segment), as a Secret
volume's own `<key>` to `..data/<key>` and `..data` to its timestamped folder are; any other link refuses the
reference. A key, from a file or a variable, is one line of at most 4,096 bytes of UTF-8 with no space or control
character inside once trimmed.

A provider needs no key when it is `ollama`, or `openai_compatible` on loopback or a cluster Service; any other with
no secret_ref is refused before a call. Spec 0040, again here as in workbench.py: before a key is read, its provider's
base_url must be the endpoint the key is for (`workbench.check_key_endpoint`: api.anthropic.com for anthropic,
api.openai.com for openai, unless LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS names the host; https for a cluster Service), so a
row changed around the store's checks still cannot send a key elsewhere; it is secret_ref_disallowed. Every refusal is `SecretResolutionError(code, detail)`, and no detail names a
path, a variable's value or the key: the codes are secret_not_mounted, secret_ref_missing, secret_ref_disallowed and
secret_invalid. `describe_provider_secret_status` says only which of ready, not_required, not_mounted, missing_ref and
disallowed a provider is in, for the pages.
"""

from __future__ import annotations

import os
import stat
from typing import Mapping
from urllib.parse import urlsplit

from . import secret_vault

from .workbench import (
    CONNECTOR_SECRETS_DIR_ENV,
    WorkbenchInvalid,
    check_connector_secret_ref,
    check_key_endpoint,
    check_secret_ref,
    is_local_host,
)

ALLOWED_ENV_PREFIXES = ("LOOP_ENGINE_PROVIDER_", "HUB_PROVIDER_")
ALLOWED_ENV_EXACT = frozenset({"ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "OMNIROUTE_API_KEY"})
SECRETS_DIR_ENV = "LOOP_ENGINE_PROVIDER_SECRETS_DIR"
# Spec 0040: a variable named for a place or a connection is never a key, whatever its prefix.
DENIED_ENV_SUFFIXES = ("_DIR", "_PATH", "_FILE", "_URL", "_DSN")
MAX_KEY_BYTES = 4096
MAX_LINKS = 8  # links followed in one walk: a Secret volume needs two
SECRET_CODES = ("secret_not_mounted", "secret_ref_missing", "secret_ref_disallowed", "secret_invalid")
# Spec 0044: subscription_harness, an acpx_harness provider, which needs no key at all (the worker's own sign-in runs it).
SECRET_STATUSES = ("ready", "not_required", "not_mounted", "missing_ref", "disallowed", "subscription_harness")
_STATUS_OF = {
    "secret_not_mounted": "not_mounted",
    "secret_invalid": "not_mounted",  # there, but not a usable key: the same to fix, mount a good one
    "secret_ref_missing": "missing_ref",
    "secret_ref_disallowed": "disallowed",
}


class SecretResolutionError(Exception):
    """A key that cannot be had; `code` is one of SECRET_CODES and `detail` a fixed sentence naming no path or value."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code, self.detail = code, detail


def keyless(provider_kind: str, base_url: str) -> bool:
    """Whether a provider may be called with no key: ollama, an acpx_harness (spec 0044), or openai_compatible on
    loopback or a cluster Service."""
    if provider_kind in ("ollama", "acpx_harness"):
        return True
    if provider_kind != "openai_compatible":
        return False
    try:
        return is_local_host(urlsplit(base_url).hostname)
    except ValueError:
        return False


def env_allowed(variable: str) -> bool:
    if variable == SECRETS_DIR_ENV or variable.endswith(DENIED_ENV_SUFFIXES):
        return False
    return variable in ALLOWED_ENV_EXACT or variable.startswith(ALLOWED_ENV_PREFIXES)


def resolve_provider_secret(
    provider_kind: str,
    base_url: str,
    secret_ref: str | None,
    *,
    environ: Mapping[str, str] | None = None,
    secrets_dir: str | os.PathLike | None = None,
    vault: secret_vault.Vault | None = None,
) -> str | None:
    """The provider's key, or None when it needs none; SecretResolutionError otherwise."""
    if secret_ref is None:
        if keyless(provider_kind, base_url):
            return None
        raise SecretResolutionError("secret_ref_missing", "provider requires a secret_ref before live calls")
    try:
        check_secret_ref(secret_ref)
    except WorkbenchInvalid:
        raise SecretResolutionError("secret_ref_disallowed", "secret_ref is not a reference the workbench takes") from None
    try:
        check_key_endpoint(provider_kind, base_url, secret_ref, environ=environ)
    except WorkbenchInvalid:
        raise SecretResolutionError(
            "secret_ref_disallowed", "the provider's base_url is not the endpoint its key is for"
        ) from None
    if secret_ref.startswith("env:"):
        variable = secret_ref[4:]
        if not env_allowed(variable):
            raise SecretResolutionError("secret_ref_disallowed", "env secret_ref is outside the provider allowlist")
        env = os.environ if environ is None else environ
        return _one_line(env.get(variable, "").strip(), "provider env secret is not set")
    if secret_ref.startswith("vault:"):
        return _from_vault(secret_ref, vault)
    return _from_file(secret_ref[len("openbao:"):], environ, secrets_dir)


def describe_provider_secret_status(
    provider_kind: str,
    base_url: str,
    secret_ref: str | None,
    *,
    environ: Mapping[str, str] | None = None,
    secrets_dir: str | os.PathLike | None = None,
    vault: secret_vault.Vault | None = None,
) -> str:
    """One of SECRET_STATUSES; never the key."""
    if provider_kind == "acpx_harness":
        return "subscription_harness" if secret_ref is None else "disallowed"
    try:
        key = resolve_provider_secret(provider_kind, base_url, secret_ref, environ=environ, secrets_dir=secrets_dir,
                                      vault=vault)
    except SecretResolutionError as exc:
        return _STATUS_OF.get(exc.code, "not_mounted")
    except Exception:  # noqa: BLE001 - a status is never an error
        return "not_mounted"
    return "not_required" if key is None else "ready"


def describe_connector_secret_status(
    secret_ref: str | None,
    *,
    environ: Mapping[str, str] | None = None,
    secrets_dir: str | os.PathLike | None = None,
    vault: secret_vault.Vault | None = None,
) -> str:
    """Spec 0042: whether a connector's key can be found now, one of SECRET_STATUSES, never the key. No secret_ref is
    not_required; an env: reference must be on the connectors' allowlist (workbench.connector_env_allowed); an
    openbao: one is a file under LOOP_ENGINE_CONNECTOR_SECRETS_DIR, found as a provider's is. Nothing here sends the key
    anywhere: a connector's probe never carries one."""
    if secret_ref is None:
        return "not_required"
    try:
        check_connector_secret_ref(secret_ref)
    except WorkbenchInvalid:
        return "disallowed"
    env = os.environ if environ is None else environ
    try:
        if secret_ref.startswith("env:"):
            _one_line(env.get(secret_ref[4:], "").strip(), "connector env secret is not set")
        elif secret_ref.startswith("vault:"):
            _from_vault(secret_ref, vault)
        else:
            named = secrets_dir if secrets_dir is not None else env.get(CONNECTOR_SECRETS_DIR_ENV, "").strip()
            _from_file(secret_ref[len("openbao:"):], env, named or "")
    except SecretResolutionError as exc:
        return _STATUS_OF.get(exc.code, "not_mounted")
    except Exception:  # noqa: BLE001 - a status is never an error
        return "not_mounted"
    return "ready"


def resolve_connector_secret(secret_ref: str, *, environ: Mapping[str, str] | None = None,
                             secrets_dir: str | os.PathLike | None = None,
                             vault: secret_vault.Vault | None = None) -> str:
    """Spec 0045: a connector's key, for a caller that sends it (a connector's probe never does); SecretResolutionError
    as a provider's."""
    try:
        check_connector_secret_ref(secret_ref)
    except WorkbenchInvalid:
        raise SecretResolutionError("secret_ref_disallowed", "secret_ref is not a reference the workbench takes") from None
    env = os.environ if environ is None else environ
    if secret_ref.startswith("env:"):
        return _one_line(env.get(secret_ref[4:], "").strip(), "connector env secret is not set")
    if secret_ref.startswith("vault:"):
        return _from_vault(secret_ref, vault)
    named = secrets_dir if secrets_dir is not None else env.get(CONNECTOR_SECRETS_DIR_ENV, "").strip()
    return _from_file(secret_ref[len("openbao:"):], env, named or "")


def _from_vault(ref: str, vault: secret_vault.Vault | None) -> str:
    """Spec 0045: the vault's value, as one line; secret_not_mounted when the vault is off, unreachable or holds nothing
    there, and never the vault's own detail (which names no value either, but a status is all a page needs)."""
    try:
        value = secret_vault.resolve_secret(ref, vault)
    except secret_vault.VaultError:
        raise SecretResolutionError("secret_not_mounted", "the vault holds no usable secret for this reference") from None
    return _one_line(value, "the vault holds no usable secret for this reference")


def _one_line(text: str, missing: str) -> str:
    if not text:
        raise SecretResolutionError("secret_not_mounted", missing)
    if len(text.encode("utf-8", errors="surrogatepass")) > MAX_KEY_BYTES:
        raise SecretResolutionError("secret_invalid", f"provider secret is over {MAX_KEY_BYTES} bytes")
    if any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in text):
        raise SecretResolutionError("secret_invalid", "provider secret is not one line of text")
    return text


def _from_file(rel: str, environ: Mapping[str, str] | None, secrets_dir: str | os.PathLike | None) -> str:
    env = os.environ if environ is None else environ
    named = str(secrets_dir) if secrets_dir is not None else env.get(SECRETS_DIR_ENV, "").strip()
    if not named or not os.path.isdir(named):
        raise SecretResolutionError("secret_not_mounted", "provider secrets directory is not mounted")
    try:
        root = os.open(named, os.O_RDONLY | os.O_DIRECTORY | _CLOEXEC)
    except OSError:
        raise SecretResolutionError("secret_not_mounted", "provider secrets directory is not mounted") from None
    try:
        for segments in (rel.split("/"), [rel.replace("/", "__")]):
            fd = _open_inside(root, segments, 0)
            if fd is not None:
                return _read(fd)
    finally:
        os.close(root)
    raise SecretResolutionError("secret_not_mounted", "provider secret is not mounted")


_CLOEXEC = getattr(os, "O_CLOEXEC", 0)
_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)


def _leaves() -> SecretResolutionError:
    return SecretResolutionError("secret_ref_disallowed", "secret_ref leaves the provider secrets directory")


def _open_inside(parent: int, segments: list[str], links: int) -> int | None:
    """An open descriptor of the regular file the segments name below the directory `parent`, or None when it is not
    there. Each step is relative to the last directory's descriptor and opened with O_NOFOLLOW; a link is read and its
    target walked from the same directory only when it is relative and only descends."""
    cur = os.dup(parent)
    try:
        for i, segment in enumerate(segments):
            if segment in ("", ".", "..") or "\0" in segment:
                raise _leaves()
            try:
                st = os.stat(segment, dir_fd=cur, follow_symlinks=False)
            except FileNotFoundError:
                return None
            except OSError:
                raise SecretResolutionError("secret_not_mounted", "provider secret cannot be read") from None
            if stat.S_ISLNK(st.st_mode):
                if links >= MAX_LINKS:
                    raise _leaves()
                try:
                    target = os.readlink(segment, dir_fd=cur)
                except OSError:
                    raise SecretResolutionError("secret_not_mounted", "provider secret cannot be read") from None
                parts = target.split("/")
                if target.startswith("/") or ".." in parts:
                    raise _leaves()
                return _open_inside(cur, [x for x in parts if x not in ("", ".")] + segments[i + 1:], links + 1)
            last = i == len(segments) - 1
            if last and not stat.S_ISREG(st.st_mode):
                return None
            if not last and not stat.S_ISDIR(st.st_mode):
                return None
            flags = os.O_RDONLY | _NOFOLLOW | _CLOEXEC | (0 if last else os.O_DIRECTORY)
            try:
                nxt = os.open(segment, flags, dir_fd=cur)
            except OSError:  # swapped for a link or removed since the check: never followed
                raise SecretResolutionError("secret_not_mounted", "provider secret cannot be read") from None
            if last:
                if not stat.S_ISREG(os.fstat(nxt).st_mode):
                    os.close(nxt)
                    return None
                return nxt
            os.close(cur)
            cur = nxt
        return None
    finally:
        os.close(cur)


def _read(fd: int) -> str:
    try:
        with os.fdopen(fd, "rb") as handle:
            data = handle.read(MAX_KEY_BYTES + 1)
    except OSError:
        raise SecretResolutionError("secret_not_mounted", "provider secret cannot be read") from None
    if len(data) > MAX_KEY_BYTES:
        raise SecretResolutionError("secret_invalid", f"provider secret is over {MAX_KEY_BYTES} bytes")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise SecretResolutionError("secret_invalid", "provider secret is not UTF-8 text") from None
    return _one_line(text.strip(), "provider secret is empty")
