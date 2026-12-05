"""A provider's key, found from its `secret_ref` at the moment of a live call and never kept (spec 0038). Standard
library only.

A provider row names where its key is kept, never the key (spec 0035). `resolve_provider_secret` reads it:

    env:<VARIABLE>     the process's environment, and only a variable on the allowlist: an exact provider key name
                       (ALLOWED_ENV_EXACT) or one starting LOOP_ENGINE_PROVIDER_ or HUB_PROVIDER_. Nothing else, so a
                       row cannot name LOOP_ENGINE_API_TOKEN, a DSN or PGPASSWORD and have it sent to a provider.
    openbao:<path>     a file under the directory LOOP_ENGINE_PROVIDER_SECRETS_DIR names: the platform's OpenBao agent
                       or a Kubernetes Secret volume renders each key there. `<path>`'s segments are directories under
                       it; or, since a Secret's keys cannot hold '/', the one file named by the path with each '/' as
                       '__' (openbao:c1/providers/anthropic is c1/providers/anthropic or c1__providers__anthropic).

A file is read only when every segment stays inside the directory: a symbolic link is followed only when its target,
resolved, is inside it too (a Secret volume's own `..data` links are), and the file is opened by its resolved path
without following a link, so nothing outside can be read through a link. It holds one line, at most 4,096 bytes of
UTF-8, with no space or control character inside once trimmed.

A provider needs no key when it is `ollama`, or `openai_compatible` on loopback or a cluster Service; any other with
no secret_ref is refused before a call. Every refusal is `SecretResolutionError(code, detail)`, and no detail names a
path, a variable's value or the key: the codes are secret_not_mounted, secret_ref_missing, secret_ref_disallowed and
secret_invalid. `describe_provider_secret_status` says only which of ready, not_required, not_mounted, missing_ref and
disallowed a provider is in, for the pages.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Mapping
from urllib.parse import urlsplit

from .workbench import WorkbenchInvalid, check_secret_ref, is_local_host

ALLOWED_ENV_PREFIXES = ("LOOP_ENGINE_PROVIDER_", "HUB_PROVIDER_")
ALLOWED_ENV_EXACT = frozenset({"ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "OMNIROUTE_API_KEY"})
SECRETS_DIR_ENV = "LOOP_ENGINE_PROVIDER_SECRETS_DIR"
MAX_KEY_BYTES = 4096
SECRET_CODES = ("secret_not_mounted", "secret_ref_missing", "secret_ref_disallowed", "secret_invalid")
SECRET_STATUSES = ("ready", "not_required", "not_mounted", "missing_ref", "disallowed")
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
    """Whether a provider may be called with no key: ollama, or openai_compatible on loopback or a cluster Service."""
    if provider_kind == "ollama":
        return True
    if provider_kind != "openai_compatible":
        return False
    try:
        return is_local_host(urlsplit(base_url).hostname)
    except ValueError:
        return False


def env_allowed(variable: str) -> bool:
    return variable in ALLOWED_ENV_EXACT or variable.startswith(ALLOWED_ENV_PREFIXES)


def resolve_provider_secret(
    provider_kind: str,
    base_url: str,
    secret_ref: str | None,
    *,
    environ: Mapping[str, str] | None = None,
    secrets_dir: str | os.PathLike | None = None,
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
    if secret_ref.startswith("env:"):
        variable = secret_ref[4:]
        if not env_allowed(variable):
            raise SecretResolutionError("secret_ref_disallowed", "env secret_ref is outside the provider allowlist")
        env = os.environ if environ is None else environ
        return _one_line(env.get(variable, "").strip(), "provider env secret is not set")
    return _from_file(secret_ref[len("openbao:"):], environ, secrets_dir)


def describe_provider_secret_status(
    provider_kind: str,
    base_url: str,
    secret_ref: str | None,
    *,
    environ: Mapping[str, str] | None = None,
    secrets_dir: str | os.PathLike | None = None,
) -> str:
    """One of SECRET_STATUSES; never the key."""
    try:
        key = resolve_provider_secret(provider_kind, base_url, secret_ref, environ=environ, secrets_dir=secrets_dir)
    except SecretResolutionError as exc:
        return _STATUS_OF.get(exc.code, "not_mounted")
    except Exception:  # noqa: BLE001 - a status is never an error
        return "not_mounted"
    return "not_required" if key is None else "ready"


def _one_line(text: str, missing: str) -> str:
    if not text:
        raise SecretResolutionError("secret_not_mounted", missing)
    if any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in text):
        raise SecretResolutionError("secret_invalid", "provider secret is not one line of text")
    return text


def _from_file(rel: str, environ: Mapping[str, str] | None, secrets_dir: str | os.PathLike | None) -> str:
    env = os.environ if environ is None else environ
    named = str(secrets_dir) if secrets_dir is not None else env.get(SECRETS_DIR_ENV, "").strip()
    if not named or not os.path.isdir(named):
        raise SecretResolutionError("secret_not_mounted", "provider secrets directory is not mounted")
    root = Path(named)
    real_root = root.resolve()
    for segments in (rel.split("/"), [rel.replace("/", "__")]):
        path = _walk(root, real_root, segments)
        if path is not None:
            return _read(path)
    raise SecretResolutionError("secret_not_mounted", "provider secret is not mounted")


def _walk(root: Path, real_root: Path, segments: list[str]) -> Path | None:
    """The resolved file the segments name under root, or None when it is not there; SecretResolutionError when a
    segment would leave root."""
    path = root
    for segment in segments:
        if not segment or segment in (".", "..") or "/" in segment or "\0" in segment:
            raise SecretResolutionError("secret_ref_disallowed", "secret_ref leaves the provider secrets directory")
        path = path / segment
        if path.is_symlink() and not _inside(path.resolve(), real_root):
            raise SecretResolutionError("secret_ref_disallowed", "secret_ref leaves the provider secrets directory")
        if not path.exists():
            return None
    real = path.resolve()
    if not _inside(real, real_root):
        raise SecretResolutionError("secret_ref_disallowed", "secret_ref leaves the provider secrets directory")
    return real if real.is_file() else None


def _inside(path: Path, root: Path) -> bool:
    return path == root or path.is_relative_to(root)


def _read(real: Path) -> str:
    try:
        fd = os.open(real, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0))
    except OSError:
        raise SecretResolutionError("secret_not_mounted", "provider secret cannot be read") from None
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
