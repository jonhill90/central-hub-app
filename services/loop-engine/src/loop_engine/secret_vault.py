"""The workbench's secret vault (spec 0045; spec 0084's human-only reveal). Standard library only.

A person pastes a provider's or a connector's key once on /connect; the web app sends it here, it is written to the
vault, and from then on the row holds only `vault:<namespace>/<slug>` (namespace `providers` or `connectors`, slug a
workbench slug): a reference, never the key. `put` answers `{secret_ref, stored, hint}` (`hint` the last four
characters, and only of a value of 12 or more), `delete` `{secret_ref, deleted}`, `status` the backend, whether it is
writable and the references stored. The value is read back by `resolve`, at the moment of a live call
(secret_resolver.py), and never kept; and, since spec 0084, by `reveal`, which only the API's human-only reveal route
calls (a signed-in admin on the web app's Vault workspace; hub-mcp has no tool that reaches it).

Spec 0084's third namespace, `credentials`, holds a person's own credentials (a console password, a recovery code): a
row never names one, and `resolve` refuses it, so no live call, and so no agent, ever reads one.

The backend is chosen by LOOP_ENGINE_VAULT_BACKEND (or serve's --vault-backend):

    disabled     the default: no vault; `vault:` references resolve to nothing and writes are refused (503)
    file         LOOP_ENGINE_VAULT_DIR, a 0700 directory of 0600 files <namespace>/<slug>, each written to a
                 temporary file and renamed over the old one (os.replace), so a reader sees the old value or the new one;
                 for local development and tests
    k8s-secret   one Kubernetes Secret (LOOP_ENGINE_VAULT_K8S_SECRET, default `workbench-secrets`) in the pod's own
                 namespace, read and merge-patched through the API server with the pod's projected ServiceAccount token
                 and CA; each key is `<namespace>__<slug>`
    openbao      OpenBao's KV v2 at LOOP_ENGINE_VAULT_ADDR (https only, its CA in LOOP_ENGINE_VAULT_CA_FILE), signed in
                 with the pod's ServiceAccount JWT at /v1/auth/<mount>/login (LOOP_ENGINE_VAULT_AUTH_MOUNT, default
                 `kubernetes`; LOOP_ENGINE_VAULT_ROLE), each secret at
                 /v1/<kv mount>/data/<prefix>/<namespace>/<slug> (LOOP_ENGINE_VAULT_KV_MOUNT, default `secret`;
                 LOOP_ENGINE_VAULT_PREFIX, default `c1/workbench`) as {"value": ...}

Both HTTPS backends speak only https, check the server's certificate against the CA they were given, follow no
redirect and use no proxy. Every refusal is `VaultError(code, detail)`, `detail` a fixed sentence that names no value,
path, address or response body: vault_disabled, vault_invalid, vault_unavailable, vault_not_found. A value is 1 to 8,192 bytes of UTF-8
with no control character (no NUL, no newline); spaces around it are trimmed.
"""

from __future__ import annotations

import base64
import contextlib
import datetime
import json
import os
import re
import ssl
import stat
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Mapping

NAMESPACES = ("providers", "connectors", "credentials")
# What `resolve` (a live call's read) takes: never `credentials`, which only a person reveals.
LIVE_NAMESPACES = ("providers", "connectors")
SLUG = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
VAULT_REF = re.compile(r"^vault:(providers|connectors|credentials)/([a-z0-9][a-z0-9_-]{0,63})$")
BACKENDS = ("disabled", "file", "k8s-secret", "openbao")
MAX_VALUE_BYTES = 8192
HINT_MIN_LENGTH = 12
HINT_LENGTH = 4
TIMEOUT = 5.0
MAX_ANSWER_BYTES = 1_048_576
CODES = ("vault_disabled", "vault_invalid", "vault_unavailable", "vault_not_found")

BACKEND_ENV = "LOOP_ENGINE_VAULT_BACKEND"
DIR_ENV = "LOOP_ENGINE_VAULT_DIR"
ADDR_ENV = "LOOP_ENGINE_VAULT_ADDR"
CA_ENV = "LOOP_ENGINE_VAULT_CA_FILE"
ROLE_ENV = "LOOP_ENGINE_VAULT_ROLE"
AUTH_MOUNT_ENV = "LOOP_ENGINE_VAULT_AUTH_MOUNT"
KV_MOUNT_ENV = "LOOP_ENGINE_VAULT_KV_MOUNT"
PREFIX_ENV = "LOOP_ENGINE_VAULT_PREFIX"
JWT_ENV = "LOOP_ENGINE_VAULT_JWT_FILE"
K8S_API_ENV = "LOOP_ENGINE_VAULT_K8S_API"
K8S_SECRET_ENV = "LOOP_ENGINE_VAULT_K8S_SECRET"
K8S_NAMESPACE_ENV = "LOOP_ENGINE_VAULT_K8S_NAMESPACE"
SA_DIR_ENV = "LOOP_ENGINE_VAULT_SA_DIR"
SA_DIR = "/var/run/secrets/kubernetes.io/serviceaccount"
K8S_API = "https://kubernetes.default.svc"
K8S_SECRET = "workbench-secrets"
DEFAULT_PREFIX = "c1/workbench"
MOUNT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
# One segment of an OpenBao path (a mount, or a part of the prefix): never `.` or `..`, which the first character rules out.
SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$")
PREFIX_SEGMENTS = 8
# What a value is trimmed of at both ends, here and in the web app's secret-vault.ts: ASCII spaces and tabs.
TRIM = " \t"
K8S_NAME = re.compile(r"^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$")


class VaultError(Exception):
    """A vault call that cannot be done; `code` is one of CODES and `detail` a fixed sentence naming no value."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code, self.detail = code, detail


# --- the rules -----------------------------------------------------------------------------------------------------------


def check_namespace(value: Any) -> str:
    if value not in NAMESPACES:
        raise VaultError("vault_invalid", "namespace is providers, connectors or credentials")
    return value


def check_slug(value: Any) -> str:
    if not isinstance(value, str) or not SLUG.match(value):
        raise VaultError("vault_invalid", "slug is 1 to 64 lower-case letters, digits, '_' or '-', starting with a letter or digit")
    return value


def check_value(value: Any) -> str:
    """The value to store: a string of 1 to MAX_VALUE_BYTES bytes of UTF-8 once trimmed of TRIM (spaces and tabs) at both
    ends, with no control character. The refusal never repeats it."""
    if not isinstance(value, str):
        raise VaultError("vault_invalid", "value is a string")
    value = value.strip(TRIM)
    if not value:
        raise VaultError("vault_invalid", "value is not empty")
    try:
        size = len(value.encode("utf-8"))
    except UnicodeEncodeError:
        raise VaultError("vault_invalid", "value is UTF-8 text") from None
    if size > MAX_VALUE_BYTES:
        raise VaultError("vault_invalid", f"value is at most {MAX_VALUE_BYTES} bytes")
    if any(ord(ch) < 0x20 or 0x7F <= ord(ch) <= 0x9F for ch in value):
        raise VaultError("vault_invalid", "value is one line with no control character (no NUL, no newline)")
    return value


def check_vault_path(value: Any, segments: int = 1) -> str:
    """An OpenBao mount (one segment) or prefix (1 to `segments` segments joined by '/'): each segment SEGMENT, so no
    `.`, `..`, empty segment or leading or trailing '/' can turn the path elsewhere."""
    parts = value.split("/") if isinstance(value, str) else []
    if not 1 <= len(parts) <= segments or not all(SEGMENT.match(p) and p not in (".", "..") for p in parts):
        raise VaultError("vault_unavailable", "the vault's mounts and prefix are path segments")
    return value


def secret_ref(namespace: str, slug: str) -> str:
    return f"vault:{check_namespace(namespace)}/{check_slug(slug)}"


def parse_ref(ref: Any) -> tuple[str, str] | None:
    """(namespace, slug) of a `vault:` reference, else None."""
    match = VAULT_REF.match(ref) if isinstance(ref, str) else None
    return (match.group(1), match.group(2)) if match else None


def hint_of(value: str) -> str | None:
    """The last four characters of a value of 12 or more, so two keys can be told apart; None for a shorter one, of
    which four characters would be too much."""
    return value[-HINT_LENGTH:] if len(value) >= HINT_MIN_LENGTH else None


# --- the backends --------------------------------------------------------------------------------------------------------


class Vault:
    """A backend. `get` returns the value or None; `put`, `delete` and `refs` change or list; every failure is a
    VaultError."""

    name = "disabled"
    writable = False

    def get(self, namespace: str, slug: str) -> str | None:
        raise VaultError("vault_disabled", "the secret vault is off: LOOP_ENGINE_VAULT_BACKEND is not set")

    def put_value(self, namespace: str, slug: str, value: str) -> None:
        raise VaultError("vault_disabled", "the secret vault is off: LOOP_ENGINE_VAULT_BACKEND is not set")

    def delete_value(self, namespace: str, slug: str) -> bool:
        raise VaultError("vault_disabled", "the secret vault is off: LOOP_ENGINE_VAULT_BACKEND is not set")

    def slugs(self, namespace: str) -> list[str]:
        return []

    # What the API answers: never a value.

    def put(self, namespace: Any, slug: Any, value: Any) -> dict:
        ref = secret_ref(namespace, slug)
        value = check_value(value)
        self.put_value(namespace, slug, value)
        return {"secret_ref": ref, "stored": True, "hint": hint_of(value)}

    def delete(self, namespace: Any, slug: Any) -> dict:
        ref = secret_ref(namespace, slug)
        self.delete_value(namespace, slug)
        return {"secret_ref": ref, "deleted": True}

    def reveal(self, namespace: Any, slug: Any) -> dict:
        """Spec 0084: the stored value, for the API's human-only reveal route and nothing else. vault_not_found when
        nothing is stored there; every refusal is a fixed sentence that names no value."""
        ref = secret_ref(namespace, slug)
        value = self.get(namespace, slug)
        if value is None:
            raise VaultError("vault_not_found", "nothing is stored under that reference")
        revealed_at = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        return {"secret_ref": ref, "found": True, "value": value, "hint": hint_of(value), "revealed_at": revealed_at}

    def refs(self) -> list[str]:
        out: list[str] = []
        for namespace in NAMESPACES:
            out.extend(f"vault:{namespace}/{s}" for s in sorted(self.slugs(namespace)) if SLUG.match(s))
        return out

    def status(self) -> dict:
        try:
            refs = self.refs() if self.writable else []
            reachable = True
        except VaultError:
            refs, reachable = [], False
        return {"backend": self.name, "writable": self.writable and reachable, "refs": refs}

    def resolve(self, ref: str) -> str | None:
        """The value a `vault:` reference names, or None when nothing is stored there."""
        parsed = parse_ref(ref)
        if parsed is None or parsed[0] not in LIVE_NAMESPACES:
            raise VaultError("vault_invalid", "the reference is not vault:<providers|connectors>/<slug>")
        return self.get(*parsed)


class DisabledVault(Vault):
    pass


class FileVault(Vault):
    """<root>/<namespace>/<slug>, the root and its folders 0700, each file 0600, written by rename."""

    name = "file"
    writable = True

    def __init__(self, root: str | os.PathLike) -> None:
        self.root = str(root)
        if not self.root:
            raise VaultError("vault_unavailable", f"the file vault needs {DIR_ENV}")

    def _folder(self, namespace: str, create: bool) -> str | None:
        check_namespace(namespace)
        for path in (self.root, os.path.join(self.root, namespace)):
            try:
                st = os.lstat(path)
            except FileNotFoundError:
                if not create:
                    return None
                try:
                    os.mkdir(path, 0o700)
                except OSError:
                    raise VaultError("vault_unavailable", "the file vault's directory cannot be made") from None
                st = os.lstat(path)
            except OSError:
                raise VaultError("vault_unavailable", "the file vault's directory cannot be read") from None
            if not stat.S_ISDIR(st.st_mode):  # a link or a file where a folder belongs: never followed
                raise VaultError("vault_unavailable", "the file vault's directory is not a plain directory")
            if create and stat.S_IMODE(st.st_mode) & 0o077:
                with contextlib.suppress(OSError):
                    os.chmod(path, 0o700)
        return os.path.join(self.root, namespace)

    def get(self, namespace: str, slug: str) -> str | None:
        folder = self._folder(namespace, create=False)
        if folder is None:
            return None
        try:
            fd = os.open(os.path.join(folder, check_slug(slug)), os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        except FileNotFoundError:
            return None
        except OSError:
            raise VaultError("vault_unavailable", "the stored secret cannot be read") from None
        with os.fdopen(fd, "rb") as handle:
            if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                raise VaultError("vault_unavailable", "the stored secret is not a plain file")
            data = handle.read(MAX_VALUE_BYTES + 1)
        try:
            return check_value(data.decode("utf-8"))
        except (UnicodeDecodeError, VaultError):
            raise VaultError("vault_unavailable", "the stored secret is not a usable value") from None

    def put_value(self, namespace: str, slug: str, value: str) -> None:
        folder = self._folder(namespace, create=True)
        target = os.path.join(folder, check_slug(slug))  # type: ignore[arg-type]
        try:
            fd, temporary = tempfile.mkstemp(prefix=".tmp-", dir=folder)
        except OSError:
            raise VaultError("vault_unavailable", "the file vault cannot be written") from None
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "wb") as handle:
                handle.write(value.encode("utf-8"))
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, target)
        except OSError:
            with contextlib.suppress(OSError):
                os.unlink(temporary)
            raise VaultError("vault_unavailable", "the file vault cannot be written") from None

    def delete_value(self, namespace: str, slug: str) -> bool:
        folder = self._folder(namespace, create=False)
        if folder is None:
            return False
        try:
            os.unlink(os.path.join(folder, check_slug(slug)))
        except FileNotFoundError:
            return False
        except OSError:
            raise VaultError("vault_unavailable", "the stored secret cannot be removed") from None
        return True

    def slugs(self, namespace: str) -> list[str]:
        folder = self._folder(namespace, create=False)
        if folder is None:
            return []
        try:
            return [n for n in os.listdir(folder) if SLUG.match(n)]
        except OSError:
            raise VaultError("vault_unavailable", "the file vault cannot be listed") from None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        raise VaultError("vault_unavailable", "the vault answered with a redirect, which is never followed")


class _Https:
    """One HTTPS JSON call at a time to one origin: its CA only, no proxy, no redirect, a bounded answer. A failure is
    VaultError with the status, never the body."""

    def __init__(self, base_url: str, ca_file: str | None) -> None:
        split = urllib.parse.urlsplit(base_url or "")
        if split.scheme != "https" or not split.hostname or split.username or split.query or split.fragment:
            raise VaultError("vault_unavailable", "the vault's address is an https URL with a host")
        self.base = base_url.rstrip("/")
        try:
            context = ssl.create_default_context(cafile=ca_file or None)
        except (OSError, ssl.SSLError):
            raise VaultError("vault_unavailable", "the vault's CA file cannot be read") from None
        self._opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=context), _NoRedirect()
        )

    def call(self, method: str, path: str, body: Any = None, headers: Mapping[str, str] | None = None,
             content_type: str = "application/json") -> tuple[int, Any]:
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(self.base + path, data=data, method=method)
        request.add_header("Accept", "application/json")
        if data is not None:
            request.add_header("Content-Type", content_type)
        for key, value in (headers or {}).items():
            request.add_header(key, value)
        try:
            with self._opener.open(request, timeout=TIMEOUT) as answer:
                status, raw = answer.status, answer.read(MAX_ANSWER_BYTES + 1)
        except urllib.error.HTTPError as exc:
            with contextlib.suppress(Exception):
                exc.read(MAX_ANSWER_BYTES)
            exc.close()
            return exc.code, None
        except VaultError:
            raise
        except (urllib.error.URLError, OSError, ValueError):
            raise VaultError("vault_unavailable", "the vault cannot be reached") from None
        if len(raw) > MAX_ANSWER_BYTES:
            raise VaultError("vault_unavailable", "the vault's answer is too large")
        if not raw:
            return status, None
        try:
            return status, json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise VaultError("vault_unavailable", "the vault's answer is not JSON") from None


def _read_small(path: str, what: str) -> str:
    try:
        with open(path, "rb") as handle:
            text = handle.read(65_536).decode("utf-8").strip()
    except (OSError, UnicodeDecodeError):
        raise VaultError("vault_unavailable", f"the {what} cannot be read") from None
    if not text:
        raise VaultError("vault_unavailable", f"the {what} is empty")
    return text


def _failed(status: int) -> VaultError:
    if status in (401, 403):
        return VaultError("vault_unavailable", f"the vault refused this server's credentials ({status})")
    return VaultError("vault_unavailable", f"the vault answered {status}")


class K8sSecretVault(Vault):
    """One Secret in the pod's namespace through the API server; each key `<namespace>__<slug>`, base64 as Kubernetes
    keeps it. The ServiceAccount token is read again on each call, since a projected token is rotated."""

    name = "k8s-secret"
    writable = True

    def __init__(self, api_url: str = K8S_API, *, namespace: str, secret_name: str = K8S_SECRET,
                 token_file: str, ca_file: str | None) -> None:
        if not K8S_NAME.match(namespace or "") or not K8S_NAME.match(secret_name or ""):
            raise VaultError("vault_unavailable", "the Secret's namespace and name are Kubernetes names")
        self._http = _Https(api_url, ca_file)
        self._path = f"/api/v1/namespaces/{namespace}/secrets/{secret_name}"
        self._collection = f"/api/v1/namespaces/{namespace}/secrets"
        self._secret_name = secret_name
        self._token_file = token_file
        self._lock = threading.Lock()

    @staticmethod
    def key(namespace: str, slug: str) -> str:
        return f"{check_namespace(namespace)}__{check_slug(slug)}"

    def _auth(self) -> dict:
        return {"Authorization": "Bearer " + _read_small(self._token_file, "ServiceAccount token")}

    def _data(self) -> dict | None:
        status, body = self._http.call("GET", self._path, headers=self._auth())
        if status == 404:
            return None
        if status != 200 or not isinstance(body, dict):
            raise _failed(status)
        data = body.get("data") or {}
        return data if isinstance(data, dict) else {}

    def get(self, namespace: str, slug: str) -> str | None:
        encoded = (self._data() or {}).get(self.key(namespace, slug))
        if encoded is None:
            return None
        try:
            return check_value(base64.b64decode(encoded, validate=True).decode("utf-8"))
        except (ValueError, UnicodeDecodeError, VaultError):
            raise VaultError("vault_unavailable", "the stored secret is not a usable value") from None

    def put_value(self, namespace: str, slug: str, value: str) -> None:
        key = self.key(namespace, slug)
        encoded = base64.b64encode(value.encode("utf-8")).decode("ascii")
        with self._lock:
            status, _ = self._http.call("PATCH", self._path, {"data": {key: encoded}}, self._auth(),
                                        "application/merge-patch+json")
            if status == 404:
                status, _ = self._http.call("POST", self._collection, {
                    "apiVersion": "v1", "kind": "Secret", "type": "Opaque",
                    "metadata": {"name": self._secret_name, "labels": {"app.kubernetes.io/managed-by": "loop-engine"}},
                    "data": {key: encoded}}, self._auth())
            if status not in (200, 201):
                raise _failed(status)

    def delete_value(self, namespace: str, slug: str) -> bool:
        key = self.key(namespace, slug)
        with self._lock:
            if key not in (self._data() or {}):
                return False
            status, _ = self._http.call("PATCH", self._path, {"data": {key: None}}, self._auth(),
                                        "application/merge-patch+json")
            if status != 200:
                raise _failed(status)
        return True

    def slugs(self, namespace: str) -> list[str]:
        prefix = f"{check_namespace(namespace)}__"
        return [k[len(prefix):] for k in (self._data() or {}) if k.startswith(prefix)]


class OpenBaoVault(Vault):
    """OpenBao KV v2, signed in with the Kubernetes auth method. The client token is kept in memory until 30 seconds
    before its lease ends, and signed in again once when a call is refused with 403."""

    name = "openbao"
    writable = True

    def __init__(self, addr: str, *, ca_file: str | None, role: str, jwt_file: str, auth_mount: str = "kubernetes",
                 kv_mount: str = "secret", prefix: str = DEFAULT_PREFIX,
                 clock: Callable[[], float] = time.monotonic) -> None:
        check_vault_path(auth_mount), check_vault_path(kv_mount), check_vault_path(prefix, PREFIX_SEGMENTS)
        if not role or not MOUNT.match(role):
            raise VaultError("vault_unavailable", f"the openbao vault needs {ROLE_ENV}")
        self._http = _Https(addr, ca_file)
        self._role, self._jwt_file = role, jwt_file
        self._auth_mount, self._kv, self._prefix = auth_mount, kv_mount, prefix
        self._clock = clock
        self._token: str | None = None
        self._until = 0.0
        self._lock = threading.Lock()

    def _login(self) -> str:
        with self._lock:
            if self._token and self._clock() < self._until:
                return self._token
            jwt = _read_small(self._jwt_file, "ServiceAccount token")
            status, body = self._http.call("POST", f"/v1/auth/{self._auth_mount}/login", {"role": self._role, "jwt": jwt})
            auth = body.get("auth") if isinstance(body, dict) else None
            token = auth.get("client_token") if isinstance(auth, dict) else None
            if status != 200 or not isinstance(token, str) or not token:
                raise _failed(status if status != 200 else 502)
            lease = auth.get("lease_duration") if isinstance(auth.get("lease_duration"), int) else 300
            self._token, self._until = token, self._clock() + max(lease - 30, 1)
            return token

    def _call(self, method: str, path: str, body: Any = None) -> tuple[int, Any]:
        for attempt in (0, 1):
            status, answer = self._http.call(method, path, body, {"X-Vault-Token": self._login()})
            if status == 403 and attempt == 0:
                with self._lock:
                    self._token = None
                continue
            return status, answer
        return status, answer  # pragma: no cover - the loop always returns

    def _where(self, kind: str, namespace: str, slug: str | None = None) -> str:
        tail = f"{self._prefix}/{check_namespace(namespace)}" + ("" if slug is None else f"/{check_slug(slug)}")
        return f"/v1/{self._kv}/{kind}/{tail}"

    def get(self, namespace: str, slug: str) -> str | None:
        status, body = self._call("GET", self._where("data", namespace, slug))
        if status == 404:
            return None
        if status != 200:
            raise _failed(status)
        try:
            value = body["data"]["data"]["value"]
        except (KeyError, TypeError):
            return None
        try:
            return check_value(value)
        except VaultError:
            raise VaultError("vault_unavailable", "the stored secret is not a usable value") from None

    def put_value(self, namespace: str, slug: str, value: str) -> None:
        status, _ = self._call("POST", self._where("data", namespace, slug), {"data": {"value": value}})
        if status not in (200, 204):
            raise _failed(status)

    def delete_value(self, namespace: str, slug: str) -> bool:
        # Every version and the key's metadata, so nothing is left to undelete; where the policy allows only the data
        # path, the latest version is deleted there instead (KV v2's soft delete; an operator destroys the rest).
        status, _ = self._call("DELETE", self._where("metadata", namespace, slug))
        if status in (403, 405):
            status, _ = self._call("DELETE", self._where("data", namespace, slug))
        if status == 404:
            return False
        if status not in (200, 204):
            raise _failed(status)
        return True

    def slugs(self, namespace: str) -> list[str]:
        status, body = self._call("LIST", self._where("metadata", namespace))
        if status == 404:
            return []
        if status != 200:
            raise _failed(status)
        keys = body.get("data", {}).get("keys", []) if isinstance(body, dict) else []
        return [k for k in keys if isinstance(k, str) and not k.endswith("/")]


# --- the one the process uses ----------------------------------------------------------------------------------------------


def from_env(environ: Mapping[str, str] | None = None, backend: str | None = None) -> Vault:
    """The backend LOOP_ENGINE_VAULT_BACKEND (or `backend`) names, built from the environment; DisabledVault when none
    is named. VaultError for a name it does not know or a setting it needs and lacks."""
    env = os.environ if environ is None else environ
    name = (backend if backend is not None else env.get(BACKEND_ENV, "")).strip() or "disabled"
    if name not in BACKENDS:
        raise VaultError("vault_invalid", f"the vault backend is one of {', '.join(BACKENDS)}")
    if name == "disabled":
        return DisabledVault()
    if name == "file":
        root = env.get(DIR_ENV, "").strip()
        if not root:
            raise VaultError("vault_unavailable", f"the file vault needs {DIR_ENV}")
        return FileVault(root)
    sa_dir = env.get(SA_DIR_ENV, "").strip() or SA_DIR
    if name == "k8s-secret":
        namespace = env.get(K8S_NAMESPACE_ENV, "").strip() or _read_small(os.path.join(sa_dir, "namespace"),
                                                                           "pod's namespace")
        return K8sSecretVault(env.get(K8S_API_ENV, "").strip() or K8S_API, namespace=namespace,
                              secret_name=env.get(K8S_SECRET_ENV, "").strip() or K8S_SECRET,
                              token_file=os.path.join(sa_dir, "token"), ca_file=os.path.join(sa_dir, "ca.crt"))
    return OpenBaoVault(env.get(ADDR_ENV, "").strip(), ca_file=env.get(CA_ENV, "").strip() or None,
                        role=env.get(ROLE_ENV, "").strip(),
                        jwt_file=env.get(JWT_ENV, "").strip() or os.path.join(sa_dir, "token"),
                        auth_mount=env.get(AUTH_MOUNT_ENV, "").strip() or "kubernetes",
                        kv_mount=env.get(KV_MOUNT_ENV, "").strip() or "secret",
                        prefix=env.get(PREFIX_ENV, "").strip() or DEFAULT_PREFIX)


_default: Vault | None = None
_default_lock = threading.Lock()


def configure(vault: Vault | None) -> None:
    """Set the process's vault (serve does, from --vault-backend); None goes back to reading the environment."""
    global _default
    with _default_lock:
        _default = vault


def default_vault() -> Vault:
    """The process's vault: the one `configure` set, else the environment's, built once; a broken setting is a
    DisabledVault here (serve refuses to start with one, so only a library caller sees this)."""
    global _default
    with _default_lock:
        if _default is None:
            try:
                _default = from_env()
            except VaultError:
                return DisabledVault()
        return _default


def resolve_secret(ref: str, vault: Vault | None = None) -> str:
    """The value a `vault:` reference names, for a live call; VaultError when it cannot be had (nothing stored is
    vault_unavailable too, so a caller never learns more than "not there")."""
    value = (vault or default_vault()).resolve(ref)
    if value is None:
        raise VaultError("vault_unavailable", "nothing is stored under that reference")
    return value
