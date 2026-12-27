"""A box's own short-lived token to loop-engine (spec 0058). Standard library only.

A live box gets one token at launch, minted here and handed to the cluster as a Secret the Job mounts as a projected,
read-only file (`/var/run/secrets/central-hub/box-token`, mode 0400): never in `env`, an argument, an answer, a row or a
log line. It amends D-0014 rule 3 (boxes are secretless) by exactly this one narrow credential, and is off unless serve
runs with LOOP_ENGINE_BOX_TOKENS=1.

**The token.** `chbx1.<claims>.<signature>`: the claims are JSON in unpadded base64url, the signature HMAC-SHA256 of
`chbx1.<claims>` under the box-token key, also base64url. The claims are exactly `v` (1), `box_id`, `agent_id`,
`run_id` (or null), `scopes`, `iat`, `exp` and `jti` (16 random bytes, hex). `scopes` is a subset of SCOPES; anything
else, an admin or a vault scope above all, is refused at minting. The TTL is LOOP_ENGINE_BOX_TOKEN_TTL_SECONDS (default
1800, 60 to 14400: at most 4 hours).

**The key.** LOOP_ENGINE_BOX_TOKEN_SECRET (at least 32 characters, never serve's bearer token), or, without it, a key
derived from serve's bearer token (HMAC-SHA256 of a fixed label under it), so the box key changes with the API token
and is never the API token itself. With box tokens on and neither, serve refuses to start (fail closed).

**Checking one.** `verify` takes the signature in constant time, then the claims' shape, `iat` (at most 60 s ahead of
this clock) and `exp`, then the revocation list; each refusal is `BoxTokenInvalid(code)`, a fixed code that names no
claim's value. A box's tokens are revoked the moment it stops (`revoke_box`), and api.py also refuses a token whose box
is no longer queued, creating or running, so a restart that forgets the in-memory list still refuses a stopped box's.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from typing import Any, Callable, Mapping

ENABLED_ENV = "LOOP_ENGINE_BOX_TOKENS"
SECRET_ENV = "LOOP_ENGINE_BOX_TOKEN_SECRET"
TTL_ENV = "LOOP_ENGINE_BOX_TOKEN_TTL_SECONDS"
PREFIX = "chbx1"
SCOPES = ("box:heartbeat", "box:events", "box:read", "work:read", "box:egress")
DEFAULT_SCOPES = SCOPES
TTL_DEFAULT, TTL_MIN, TTL_MAX = 1800, 60, 14_400
SKEW = 60
SECRET_MIN = 32
TOKEN_MAX = 2048
MOUNT_DIR = "/var/run/secrets/central-hub"
TOKEN_PATH = f"{MOUNT_DIR}/box-token"
SECRET_KEY = "box-token"
DERIVE_LABEL = b"central-hub/loop-engine/box-token/v1"
TOKEN_SHAPE = re.compile(r"chbx1\.[A-Za-z0-9_-]{16,1400}\.[A-Za-z0-9_-]{43}")
BOX_ID = re.compile(r"^bx-[0-9a-f]{8,64}$")
AGENT_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
JTI = re.compile(r"^[0-9a-f]{32}$")
CLAIMS = frozenset({"v", "box_id", "agent_id", "run_id", "scopes", "iat", "exp", "jti"})
OPTIONAL_CLAIMS = frozenset({"allowed_hosts"})
ALL_CLAIMS = CLAIMS | OPTIONAL_CLAIMS
HOST_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,252}$")
REDACTED = "<redacted box token>"


class BoxTokenConfig(Exception):
    """A setting serve refuses to start with; its text names no value."""


class BoxTokenInvalid(Exception):
    """A token refused: `code` is malformed, bad_signature, expired, not_yet_valid or revoked."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def looks_like_a_box_token(text: str) -> bool:
    return bool(TOKEN_SHAPE.search(text or ""))


def redact_box_tokens(text: str) -> str:
    return TOKEN_SHAPE.sub(REDACTED, text)


def derive_key(bearer_token: str) -> bytes:
    return hmac.new(bearer_token.encode("utf-8"), DERIVE_LABEL, hashlib.sha256).digest()


class BoxScopeEscalation(ValueError):
    """Raised when a child token requests scopes outside its parent's scope set."""

    def __init__(self, escalated: list[str], parent_scopes: list[str], requested_scopes: list[str]) -> None:
        self.escalated = list(escalated)
        self.parent_scopes = list(parent_scopes)
        self.requested_scopes = list(requested_scopes)
        super().__init__(
            f"scope escalation denied: requested {', '.join(self.escalated)} "
            f"not in parent scopes ({', '.join(self.parent_scopes)})"
        )


def check_scopes(scopes: Any) -> list[str]:
    if not isinstance(scopes, (list, tuple)) or not scopes or len(set(scopes)) != len(scopes) \
            or any(s not in SCOPES for s in scopes):
        raise ValueError(f"a box token's scopes are 1 or more of {', '.join(SCOPES)}, each once")
    return list(scopes)


def normalize_allowed_hosts(allowed_hosts: Any) -> list[str]:
    """Validate and normalize an optional ``allowed_hosts`` claim to sorted lowercase hostnames."""
    if not isinstance(allowed_hosts, (list, tuple)):
        raise ValueError("allowed_hosts must be a list of hostnames")
    normalized: set[str] = set()
    for raw in allowed_hosts:
        if not isinstance(raw, str):
            raise ValueError("allowed_hosts entries must be strings")
        host = raw.strip().lower().rstrip(".")
        if not host or not HOST_RE.match(host):
            raise ValueError(f"invalid hostname in allowed_hosts: {raw!r}")
        normalized.add(host)
    return sorted(normalized)


def attenuate_allowed_hosts(parent_hosts: Any, requested_hosts: Any) -> list[str] | None:
    """Intersect/attenuate child ``allowed_hosts`` against parent ``allowed_hosts``.

    Returns ``None`` when neither parent nor child specifies ``allowed_hosts``.
    Raises ``ValueError`` if child requests any host absent from parent's allowlist.
    """
    if parent_hosts is None:
        return normalize_allowed_hosts(requested_hosts) if requested_hosts is not None else None
    parent_norm = normalize_allowed_hosts(parent_hosts)
    if requested_hosts is None:
        return parent_norm
    req_norm = normalize_allowed_hosts(requested_hosts)
    parent_set = set(parent_norm)
    escalated = [h for h in req_norm if h not in parent_set]
    if escalated:
        raise ValueError(f"allowed_hosts escalation denied: {', '.join(escalated)} not in parent allowed_hosts")
    return req_norm


def attenuate_scopes(parent_scopes: Any, requested_scopes: Any) -> list[str]:
    """Return strict intersection of requested_scopes within parent_scopes.

    Raises BoxScopeEscalation if requested_scopes contains any scope absent from parent_scopes,
    or ValueError if either list is invalid or the intersection is empty.
    """
    parent = check_scopes(parent_scopes)
    if not isinstance(requested_scopes, (list, tuple)) or not requested_scopes:
        raise ValueError("requested_scopes must be a non-empty list of scopes")
    if len(set(requested_scopes)) != len(requested_scopes):
        raise ValueError("requested_scopes must not contain duplicates")
    if any(not isinstance(s, str) for s in requested_scopes):
        raise ValueError("requested_scopes entries must be strings")
    parent_set = set(parent)
    escalated = [s for s in requested_scopes if s not in parent_set]
    if escalated:
        raise BoxScopeEscalation(escalated=escalated, parent_scopes=parent, requested_scopes=list(requested_scopes))
    child = [s for s in requested_scopes if s in parent_set]
    if not child:
        raise ValueError("attenuated child scopes cannot be empty")
    return child


class BoxTokens:
    """Mints and checks box tokens under one key; holds the revoked ids in memory."""

    def __init__(self, key: bytes, *, ttl: int = TTL_DEFAULT, clock: Callable[[], float] = time.time) -> None:
        if not isinstance(key, bytes) or len(key) < SECRET_MIN:
            raise BoxTokenConfig(f"the box-token key is at least {SECRET_MIN} bytes")
        if type(ttl) is not int or not TTL_MIN <= ttl <= TTL_MAX:
            raise BoxTokenConfig(f"{TTL_ENV} is a whole number of seconds from {TTL_MIN} to {TTL_MAX}")
        self._key, self.ttl, self._clock = key, ttl, clock
        self._lock = threading.Lock()
        self._revoked: dict[str, int] = {}  # jti -> its exp, forgotten once past it
        self._by_box: dict[str, set[str]] = {}

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None, *, bearer_token: str | None = None,
                 clock: Callable[[], float] = time.time) -> BoxTokens | None:
        """None unless LOOP_ENGINE_BOX_TOKENS=1; then the tokens under LOOP_ENGINE_BOX_TOKEN_SECRET or a key derived
        from the bearer token, or BoxTokenConfig (fail closed)."""
        env = os.environ if environ is None else environ
        if str(env.get(ENABLED_ENV, "") or "") != "1":
            return None
        raw_ttl = str(env.get(TTL_ENV, "") or "").strip()
        if raw_ttl and not raw_ttl.isdigit():
            raise BoxTokenConfig(f"{TTL_ENV} is a whole number of seconds from {TTL_MIN} to {TTL_MAX}")
        ttl = int(raw_ttl) if raw_ttl else TTL_DEFAULT
        secret = str(env.get(SECRET_ENV, "") or "")
        if secret:
            if len(secret) < SECRET_MIN:
                raise BoxTokenConfig(f"{SECRET_ENV} is at least {SECRET_MIN} characters")
            if bearer_token and hmac.compare_digest(secret.encode("utf-8"), bearer_token.encode("utf-8")):
                raise BoxTokenConfig(f"{SECRET_ENV} is never serve's bearer token")
            return cls(hashlib.sha256(secret.encode("utf-8")).digest(), ttl=ttl, clock=clock)
        if not bearer_token:
            raise BoxTokenConfig(f"box tokens ({ENABLED_ENV}=1) need {SECRET_ENV} or a bearer token to derive a key from;"
                                 " refusing to start")
        return cls(derive_key(bearer_token), ttl=ttl, clock=clock)

    def _sign(self, body: str) -> str:
        return _b64(hmac.new(self._key, f"{PREFIX}.{body}".encode("ascii"), hashlib.sha256).digest())

    def mint(self, box_id: str, agent_id: str, run_id: str | None = None,
             scopes: tuple[str, ...] | list[str] = DEFAULT_SCOPES, ttl: int | None = None,
             allowed_hosts: tuple[str, ...] | list[str] | None = None) -> tuple[str, dict]:
        """(token, claims) for one box; ValueError for a claim out of shape or a scope that is not a box's."""
        if not isinstance(box_id, str) or not BOX_ID.match(box_id):
            raise ValueError("box_id is a box id")
        if not isinstance(agent_id, str) or not AGENT_ID.match(agent_id):
            raise ValueError("agent_id is an agent id")
        if run_id is not None and (not isinstance(run_id, str) or not RUN_ID.match(run_id)):
            raise ValueError("run_id is null or a run id")
        life = self.ttl if ttl is None else ttl
        if type(life) is not int or not TTL_MIN <= life <= TTL_MAX:
            raise ValueError(f"a box token lives {TTL_MIN} to {TTL_MAX} seconds")
        now = int(self._clock())
        claims: dict[str, Any] = {
            "v": 1, "box_id": box_id, "agent_id": agent_id, "run_id": run_id,
            "scopes": check_scopes(scopes), "iat": now, "exp": now + life, "jti": secrets.token_hex(16),
        }
        if allowed_hosts is not None:
            claims["allowed_hosts"] = normalize_allowed_hosts(allowed_hosts)
        body = _b64(json.dumps(claims, sort_keys=True, separators=(",", ":")).encode("utf-8"))
        with self._lock:
            self._by_box.setdefault(box_id, set()).add(claims["jti"])
        return f"{PREFIX}.{body}.{self._sign(body)}", claims

    def mint_child(
        self,
        parent: str | Mapping[str, Any],
        box_id: str,
        *,
        agent_id: str | None = None,
        run_id: str | None = None,
        requested_scopes: tuple[str, ...] | list[str] | None = None,
        allowed_hosts: tuple[str, ...] | list[str] | None = None,
        ttl: int | None = None,
    ) -> tuple[str, dict]:
        """Mint an attenuated child box token from a parent token string or verified claims dict.

        Raises BoxScopeEscalation if requested_scopes includes any scope outside the parent's scopes.
        Attenuates ``allowed_hosts`` if present on parent or child.
        """
        parent_claims = self.verify(parent) if isinstance(parent, str) else dict(parent)
        parent_scopes = parent_claims.get("scopes")
        parent_agent = parent_claims.get("agent_id")
        if isinstance(parent_agent, str) and agent_id is not None and agent_id != parent_agent:
            raise ValueError("child agent_id cannot differ from parent agent_id")
        child_agent = parent_agent if isinstance(parent_agent, str) else agent_id
        if not isinstance(child_agent, str):
            raise ValueError("agent_id is required when parent claims omit it")
        parent_run = parent_claims.get("run_id")
        if isinstance(parent_run, str) and run_id is not None and run_id != parent_run:
            raise ValueError("child run_id cannot differ from parent run_id")
        child_run = parent_run if isinstance(parent_run, str) else run_id
        req = parent_scopes if requested_scopes is None else requested_scopes
        child_scopes = attenuate_scopes(parent_scopes, req)
        child_hosts = attenuate_allowed_hosts(parent_claims.get("allowed_hosts"), allowed_hosts)
        life = self.ttl if ttl is None else ttl
        if type(life) is not int or not TTL_MIN <= life <= TTL_MAX:
            raise ValueError(f"a box token lives {TTL_MIN} to {TTL_MAX} seconds")
        parent_exp = parent_claims.get("exp")
        if isinstance(parent_exp, int):
            remaining = parent_exp - int(self._clock())
            if remaining < TTL_MIN:
                raise BoxTokenInvalid("expired")
            life = min(life, remaining)
        return self.mint(box_id, child_agent, run_id=child_run, scopes=child_scopes, ttl=life,
                         allowed_hosts=child_hosts)

    def verify(self, token: str) -> dict:
        """The claims of a sound, current, unrevoked token, or BoxTokenInvalid."""
        if not isinstance(token, str) or len(token) > TOKEN_MAX or not TOKEN_SHAPE.fullmatch(token):
            raise BoxTokenInvalid("malformed")
        _, body, signature = token.split(".")
        if not hmac.compare_digest(self._sign(body).encode("ascii"), signature.encode("ascii")):
            raise BoxTokenInvalid("bad_signature")
        try:
            claims = json.loads(_unb64(body).decode("utf-8"))
        except (binascii.Error, UnicodeDecodeError, ValueError):
            raise BoxTokenInvalid("malformed") from None
        if not isinstance(claims, dict) or not (CLAIMS <= set(claims) <= ALL_CLAIMS) or claims["v"] != 1 \
                or not isinstance(claims["box_id"], str) or not BOX_ID.match(claims["box_id"]) \
                or not isinstance(claims["agent_id"], str) or not AGENT_ID.match(claims["agent_id"]) \
                or not (claims["run_id"] is None or (isinstance(claims["run_id"], str) and RUN_ID.match(claims["run_id"]))) \
                or not isinstance(claims["jti"], str) or not JTI.match(claims["jti"]) \
                or type(claims["iat"]) is not int or type(claims["exp"]) is not int \
                or not 0 < claims["exp"] - claims["iat"] <= TTL_MAX:
            raise BoxTokenInvalid("malformed")
        try:
            check_scopes(claims["scopes"])
            if "allowed_hosts" in claims:
                normalize_allowed_hosts(claims["allowed_hosts"])
        except ValueError:
            raise BoxTokenInvalid("malformed") from None
        now = int(self._clock())
        if claims["iat"] > now + SKEW:
            raise BoxTokenInvalid("not_yet_valid")
        if now >= claims["exp"]:
            raise BoxTokenInvalid("expired")
        with self._lock:
            if claims["jti"] in self._revoked:
                raise BoxTokenInvalid("revoked")
        return claims

    def revoke(self, jti: str, exp: int | None = None) -> None:
        with self._lock:
            self._forget_expired()
            self._revoked[jti] = int(self._clock()) + TTL_MAX if exp is None else exp

    def revoke_box(self, box_id: str) -> int:
        """Revoke every token minted here for the box; how many."""
        with self._lock:
            self._forget_expired()
            jtis = self._by_box.pop(box_id, set())
            for jti in jtis:
                self._revoked[jti] = int(self._clock()) + TTL_MAX
        return len(jtis)

    def _forget_expired(self) -> None:
        now = int(self._clock())
        for jti in [j for j, exp in self._revoked.items() if exp <= now]:
            del self._revoked[jti]
