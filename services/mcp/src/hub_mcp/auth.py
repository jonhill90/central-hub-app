"""Fail-closed Keycloak OIDC bearer auth for the streamable-http transport.

Every HTTP request except the exempt health and RFC 9728 metadata paths must carry
`Authorization: Bearer <jwt>` signed by a key from the issuer's JWKS, with a
valid exp/iss, our audience in `aud` (or as `azp`, unless `HUB_MCP_STRICT_AUDIENCE`
requires `aud`), at least one allowed group, and any configured `HUB_MCP_REQUIRED_SCOPES`.
Tokens are never logged or echoed back.

The verified caller's groups are kept for the request in a ContextVar (`current_caller`), so a tool can ask for more
than the allowed groups (spec 0024: the loop control tools need an admin group). Spec 0078: and who the caller is
(`current_actor`): `mcp:` and the token's `preferred_username`, else its `sub`, cut to loop-engine's actor alphabet,
with optional RFC 8693 `act` delegation attribution (`:act:<actor>`), which loop_control.py sends to loop-engine as
`X-Central-Hub-Actor`.
"""

from __future__ import annotations

import contextvars
import hashlib
import ipaddress
import json
import logging
import os
import re
import ssl
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

import anyio.to_thread
import jwt

log = logging.getLogger("hub_mcp.auth")

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
# A Kubernetes Service name: the JWKS may be fetched over plain http from inside the cluster (Keycloak's
# internal Service, as central-hub-app does), never the issuer, which must match the tokens' https `iss`.
CLUSTER_SERVICE_SUFFIXES = (".svc", ".svc.cluster.local")
DEFAULT_ALLOWED_GROUPS = "lab-admins,lab-viewers"
# Asymmetric only: never HS* (shared secret) or "none".
ALLOWED_ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"]
LEEWAY_SECONDS = 30
JWKS_CACHE_SECONDS = 300
JWKS_TIMEOUT_SECONDS = 10
JWKS_MAX_BYTES = 1024 * 1024

KeyResolver = Callable[[str], Any]

# Who is calling, for this request only: a verified token's normalized groups (a frozenset), LOCAL_CALLER for the
# unauthenticated loopback app, or None outside any HTTP request (stdio). Set by the middlewares below and reset in
# their `finally`; the MCP SDK runs a stateless request's tool in a copy of this context.
LOCAL_CALLER = "local-unauthenticated"
_caller: contextvars.ContextVar[frozenset[str] | str | None] = contextvars.ContextVar("hub_mcp_caller", default=None)
# Spec 0078: the verified caller's identity, `mcp:<preferred_username|sub|azp>`, or None (no token, or no usable claim).
_actor: contextvars.ContextVar[str | None] = contextvars.ContextVar("hub_mcp_actor", default=None)
# True only inside a BearerAuthMiddleware OIDC request, so admin/write tools can fail closed when a verified token
# carries no usable identity claim (`preferred_username`, `sub` or `azp`).
_oidc_request: contextvars.ContextVar[bool] = contextvars.ContextVar("hub_mcp_oidc_request", default=False)
ACTOR_PREFIX = "mcp:"
ACTOR_ACT_SEP = ":act:"
ACTOR_MAX = 128  # loop-engine's X-Central-Hub-Actor: ^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$
WORK_ACTOR_MAX = 64  # loop-engine's work_tasks/work_events actor: ^[a-z0-9][a-z0-9._-]{0,63}$
_ACTOR_FULL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$")
_ACTOR_OUT = re.compile(r"[^A-Za-z0-9._:@-]")
_WORK_ACTOR_OUT = re.compile(r"[^a-z0-9._-]")
_VERIFIED_DIGEST_TAG = re.compile(r":h:[0-9a-fA-F]{12}$", re.IGNORECASE)
_RESERVED_CLAIM_PREFIXES = ("sub:", "azp:")
_RESERVED_ACT_MARKER = ":act:"
# RFC 6749 section 3.3 scope-token: printable ASCII excluding space, '"' and '\'.
_SCOPE_TOKEN_RE = re.compile(r"^[\x21\x23-\x5b\x5d-\x7e]+$")
# Set once an HTTP app is built: from then on a tool that finds no caller refuses rather than taking itself for stdio.
_http_app_built = False


def current_caller() -> frozenset[str] | str | None:
    return _caller.get()


def current_actor() -> str | None:
    """Who the verified caller is, as loop-engine records an actor (spec 0078); None without a verified token."""
    return _actor.get()


def is_oidc_request() -> bool:
    """Whether the current execution context is an OIDC-authenticated HTTP request."""
    return _oidc_request.get()


def is_valid_verified_actor(actor: str | None) -> bool:
    """Validate the final serialized principal after truncation, matching loop-engine's actor check."""
    if not isinstance(actor, str) or not _ACTOR_FULL.fullmatch(actor):
        return False
    if actor.lower().startswith(ACTOR_PREFIX):
        suffix = actor[len(ACTOR_PREFIX):]
        return bool(suffix) and any(ch.isalnum() for ch in suffix)
    return any(ch.isalnum() for ch in actor)


def _extract_act_claim(claims: Mapping[str, Any]) -> tuple[str, str, str] | None:
    """Extract RFC 8693 `act` claim (`preferred_username`, else `sub`).
    Returns `(claim_name, raw_value, sanitized)` when valid and containing at least one alphanumeric character;
    malformed, empty, non-mapping, or punctuation-only `act` values safely return None."""
    act = claims.get("act")
    if not isinstance(act, Mapping):
        return None
    for claim in ("preferred_username", "sub"):
        value = act.get(claim)
        if isinstance(value, str) and value.strip("-. "):
            raw = value.strip()
            sanitized = _ACTOR_OUT.sub("-", raw)
            if any(ch.isalnum() for ch in sanitized):
                return claim, value, sanitized
    return None


def _budget_sponsor_and_act(sponsor: str, act: str, max_body: int) -> tuple[str, str]:
    """Split `max_body` characters between sponsor and act without starving either side."""
    if len(sponsor) + len(act) <= max_body:
        return sponsor, act
    half_sponsor = (max_body + 1) // 2
    half_act = max_body - half_sponsor
    if len(sponsor) <= half_sponsor:
        return sponsor, act[: max_body - len(sponsor)]
    if len(act) <= half_act:
        return sponsor[: max_body - len(act)], act
    return sponsor[:half_sponsor], act[:half_act]


def _claim_digest(*parts: str) -> str:
    """Unambiguous 12-hex SHA-256 digest over a canonical JSON array of claim strings."""
    return hashlib.sha256(json.dumps(list(parts), separators=(",", ":")).encode("utf-8")).hexdigest()[:12]


def actor_from_claims(claims: Mapping[str, Any]) -> str | None:
    """`mcp:` and the token's preferred_username (else sub, else azp), every character outside loop-engine's actor
    alphabet made '-', cut to 128 characters; validated after truncation so punctuation-only prefixes fail closed.
    When an RFC 8693 `act` object carries a usable `preferred_username` or `sub`, appends `:act:<sanitized_act>`
    within the same 128-character actor budget."""
    max_suffix = ACTOR_MAX - len(ACTOR_PREFIX)
    act_info = _extract_act_claim(claims)
    for claim in ("preferred_username", "sub", "azp"):
        value = claims.get(claim)
        if isinstance(value, str) and value.strip("-. "):
            sponsor_sanitized = _ACTOR_OUT.sub("-", value.strip())
            sponsor_only = ACTOR_PREFIX + sponsor_sanitized[:max_suffix]
            if not is_valid_verified_actor(sponsor_only):
                continue
            if act_info is None:
                return sponsor_only
            act_claim, act_value, act_sanitized = act_info
            max_body = ACTOR_MAX - len(ACTOR_PREFIX) - len(ACTOR_ACT_SEP)
            sponsor_part, act_part = _budget_sponsor_and_act(sponsor_sanitized, act_sanitized, max_body)
            if any(ch.isalnum() for ch in sponsor_part) and any(ch.isalnum() for ch in act_part):
                candidate = f"{ACTOR_PREFIX}{sponsor_part}{ACTOR_ACT_SEP}{act_part}"
                if is_valid_verified_actor(candidate):
                    return candidate
            # Long punctuation-prefixed sponsor or act lost its alphanumeric char on truncation:
            # preserve delegation with a deterministic hash rather than downgrading to sponsor-only.
            digest = _claim_digest(claim, value, "act", act_claim, act_value)
            max_hashed_body = max_body - 15
            s_part, a_part = _budget_sponsor_and_act(sponsor_sanitized, act_sanitized, max_hashed_body)
            s_prefix = s_part.rstrip("-:") if any(ch.isalnum() for ch in s_part) else "u"
            a_prefix = a_part.rstrip("-:") if any(ch.isalnum() for ch in a_part) else "a"
            candidate = f"{ACTOR_PREFIX}{s_prefix}{ACTOR_ACT_SEP}{a_prefix}:h:{digest}"
            if is_valid_verified_actor(candidate):
                return candidate
    return None


def verified_actor_from_claims(claims: Mapping[str, Any]) -> str | None:
    """Unambiguous OIDC principal derivation used by BearerAuthMiddleware for the configured OIDC issuer:
    - `preferred_username` -> `mcp:<username>` (matching spec 0078) unless lossy, starting with a reserved
      claim namespace (`sub:` / `azp:`), containing `:act:`, or ending with `:h:<12-hex>`;
    - `sub` fallback -> `mcp:sub:<sub>` (disjoint from `preferred_username` and `azp`);
    - `azp` fallback -> `mcp:azp:<azp>` (disjoint from `preferred_username` and `sub`);
    - optional RFC 8693 `act` object (`preferred_username` or `sub`) -> appends `:act:<actor>` (both sponsor
      and actor recorded within 128 characters).
    Any whitespace-padded, sanitized, over-length, boundary-ambiguous, or reserved-tag claim appends
    `:h:<sha256[:12]>` (preserving the legacy NUL-delimited `(iss, claim, raw_value)` digest for
    non-delegated claims, and using a canonical JSON array `[iss, claim, raw_value, "act", act_claim, act_value]`
    for delegated claims) so distinct claims never collide."""
    iss = claims.get("iss") if isinstance(claims.get("iss"), str) else ""
    act_info = _extract_act_claim(claims)
    for claim in ("preferred_username", "sub", "azp"):
        value = claims.get(claim)
        if isinstance(value, str) and value.strip("-. "):
            raw = value.strip()
            sanitized = _ACTOR_OUT.sub("-", raw)
            ns = "" if claim == "preferred_username" else f"{claim}:"
            max_body = ACTOR_MAX - len(ACTOR_PREFIX) - len(ns)
            if not any(ch.isalnum() for ch in sanitized[:max_body]):
                continue
            reserved_prefix = claim == "preferred_username" and raw.lower().startswith(_RESERVED_CLAIM_PREFIXES)
            sponsor_lossy = (
                value != raw
                or sanitized != raw
                or reserved_prefix
                or _RESERVED_ACT_MARKER in raw.lower()
                or bool(_VERIFIED_DIGEST_TAG.search(raw))
            )
            if act_info is not None:
                act_claim, act_value, act_sanitized = act_info
                act_raw = act_value.strip()
                boundary_ambiguous = (
                    raw.lower().endswith((":", ":act"))
                    or act_raw.lower().startswith((":", "act:"))
                )
                act_lossy = (
                    act_value != act_raw
                    or act_sanitized != act_raw
                    or _RESERVED_ACT_MARKER in act_raw.lower()
                    or bool(_VERIFIED_DIGEST_TAG.search(act_raw))
                    or boundary_ambiguous
                )
                max_combined = max_body - len(ACTOR_ACT_SEP)
                if not sponsor_lossy and not act_lossy and len(raw) + len(act_raw) <= max_combined:
                    candidate = f"{ACTOR_PREFIX}{ns}{raw}{ACTOR_ACT_SEP}{act_raw}"
                else:
                    max_hashed_body = max_combined - 15
                    sponsor_part, act_part = _budget_sponsor_and_act(sanitized, act_sanitized, max_hashed_body)
                    digest = _claim_digest(iss, claim, value, "act", act_claim, act_value)
                    s_prefix = sponsor_part.rstrip("-:") if any(ch.isalnum() for ch in sponsor_part) else "u"
                    a_prefix = act_part.rstrip("-:") if any(ch.isalnum() for ch in act_part) else "a"
                    candidate = f"{ACTOR_PREFIX}{ns}{s_prefix}{ACTOR_ACT_SEP}{a_prefix}:h:{digest}"
                if is_valid_verified_actor(candidate):
                    return candidate
                continue
            lossy = sponsor_lossy or len(raw) > max_body
            if not lossy:
                candidate = f"{ACTOR_PREFIX}{ns}{raw}"
            else:
                digest = hashlib.sha256(f"{iss}\x00{claim}\x00{value}".encode("utf-8")).hexdigest()[:12]
                prefix = sanitized[: max_body - 15].rstrip("-:") or "u"
                candidate = f"{ACTOR_PREFIX}{ns}{prefix}:h:{digest}"
            if is_valid_verified_actor(candidate):
                return candidate
    return None


def work_actor_from_principal(principal: str) -> str:
    """Deterministically map a verified principal (e.g. `mcp:Alice`) into loop-engine's task-board actor alphabet
    (`^[a-z0-9][a-z0-9._-]{0,63}$`) with a 12-hex SHA-256 digest of the exact unmodified principal so lossy
    normalization (punctuation, case-folding, truncation) cannot collide distinct principals."""
    exact = principal.strip()
    slug = _WORK_ACTOR_OUT.sub("-", exact.lower())[: WORK_ACTOR_MAX - 13].rstrip("-") or "u"
    digest = hashlib.sha256(exact.encode("utf-8")).hexdigest()[:12]
    return f"{slug}-{digest}"


def http_app_built() -> bool:
    return _http_app_built


def mark_http_app_built() -> None:
    global _http_app_built
    _http_app_built = True


def normalize_groups(values: object) -> frozenset[str]:
    """A token's groups claim as a set of names: strings only, Keycloak's leading '/' removed."""
    if not isinstance(values, list):
        return frozenset()
    return frozenset(g.lstrip("/") for g in values if isinstance(g, str))


class StartupError(Exception):
    """Configuration that must stop the server from starting."""


class AuthError(Exception):
    def __init__(self, status: int, reason: str):
        super().__init__(reason)
        self.status = status
        self.reason = reason


@dataclass(frozen=True)
class OIDCConfig:
    issuer: str
    audience: str
    allowed_groups: frozenset[str]
    jwks_url: str
    ca_bundle: str | None = None
    groups_claim: str = "groups"
    strict_audience: bool = False
    required_scopes: frozenset[str] = frozenset()


def _parse_bool_env(label: str, raw: str) -> bool:
    norm = raw.strip().lower()
    if norm in ("", "false", "0"):
        return False
    if norm in ("true", "1"):
        return True
    raise StartupError(f"{label} must be true/1 or false/0")


def _parse_required_scopes(raw: str) -> frozenset[str]:
    tokens = [s for s in re.split(r"[\s,]+", raw.strip()) if s]
    for tok in tokens:
        if not _SCOPE_TOKEN_RE.fullmatch(tok):
            raise StartupError("HUB_MCP_REQUIRED_SCOPES contains an invalid OAuth scope token")
    return frozenset(tokens)


def _require_https(label: str, url: str, allow_cluster_http: bool = False) -> None:
    parsed = urlparse(url)
    if parsed.scheme == "https" and parsed.hostname:
        return
    if parsed.scheme == "http" and parsed.hostname in LOOPBACK_HOSTS:
        return  # local test IdP only
    if allow_cluster_http and parsed.scheme == "http" and (parsed.hostname or "").endswith(CLUSTER_SERVICE_SUFFIXES):
        return  # in-cluster Service; the pod's egress policy allows only the identity namespace
    allowed = "loopback or a cluster Service name" if allow_cluster_http else "loopback"
    raise StartupError(f"{label} must be an https:// URL (http only allowed for {allowed})")


def load_oidc_config(env: Mapping[str, str] | None = None) -> OIDCConfig | None:
    """Return OIDC config from env, None if no OIDC vars are set, StartupError if partial/invalid."""
    env = os.environ if env is None else env
    issuer = env.get("HUB_MCP_OIDC_ISSUER", "").strip().rstrip("/")
    audience = env.get("HUB_MCP_OIDC_AUDIENCE", "").strip()
    jwks_url = env.get("HUB_MCP_OIDC_JWKS_URL", "").strip()
    if not issuer and not audience and not jwks_url:
        return None
    if not issuer or not audience:
        raise StartupError("HUB_MCP_OIDC_ISSUER and HUB_MCP_OIDC_AUDIENCE must both be set")
    groups = frozenset(
        g.strip().lstrip("/") for g in env.get("HUB_MCP_ALLOWED_GROUPS", DEFAULT_ALLOWED_GROUPS).split(",") if g.strip()
    )
    if not groups:
        raise StartupError("HUB_MCP_ALLOWED_GROUPS must list at least one group")
    jwks_url = jwks_url or f"{issuer}/protocol/openid-connect/certs"
    _require_https("HUB_MCP_OIDC_ISSUER", issuer)
    _require_https("HUB_MCP_OIDC_JWKS_URL", jwks_url, allow_cluster_http=True)
    ca_bundle = env.get("HUB_MCP_OIDC_CA_BUNDLE", "").strip() or None
    if ca_bundle and not os.path.isfile(ca_bundle):
        raise StartupError("HUB_MCP_OIDC_CA_BUNDLE does not point to a file")
    strict_audience = _parse_bool_env("HUB_MCP_STRICT_AUDIENCE", env.get("HUB_MCP_STRICT_AUDIENCE", ""))
    required_scopes = _parse_required_scopes(env.get("HUB_MCP_REQUIRED_SCOPES", ""))
    return OIDCConfig(
        issuer=issuer,
        audience=audience,
        allowed_groups=groups,
        jwks_url=jwks_url,
        ca_bundle=ca_bundle,
        groups_claim=env.get("HUB_MCP_OIDC_GROUPS_CLAIM", "groups").strip() or "groups",
        strict_audience=strict_audience,
        required_scopes=required_scopes,
    )


def resolve_auth(
    transport: str, host: str, allow_insecure_local: bool, env: Mapping[str, str] | None = None
) -> OIDCConfig | None:
    """Decide the auth mode at startup. Raises StartupError instead of ever running open on a network."""
    if transport == "stdio":
        return None
    config = load_oidc_config(env)
    if config is not None:
        return config
    if allow_insecure_local:
        if host not in LOOPBACK_HOSTS:
            raise StartupError(f"--allow-insecure-local is only permitted on loopback {sorted(LOOPBACK_HOSTS)}, not {host!r}")
        return None
    raise StartupError(
        "streamable-http requires HUB_MCP_OIDC_ISSUER + HUB_MCP_OIDC_AUDIENCE "
        "(or --allow-insecure-local on a loopback host)"
    )


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow 3xx: urlopen then raises HTTPError, so a JWKS URL can't send us to another host or scheme."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class _NoRedirectJWKClient(jwt.PyJWKClient):
    """PyJWKClient whose fetch never follows a redirect (whatever the PyJWT version) and reads at most JWKS_MAX_BYTES."""

    def fetch_data(self) -> Any:
        handlers: list[Any] = [_NoRedirect()]
        if self.ssl_context is not None:
            handlers.append(urllib.request.HTTPSHandler(context=self.ssl_context))
        opener = urllib.request.build_opener(*handlers)
        req = urllib.request.Request(url=self.uri, headers=self.headers, method="GET")
        try:
            with opener.open(req, timeout=self.timeout) as resp:
                body = resp.read(JWKS_MAX_BYTES + 1)
        except urllib.error.HTTPError as exc:
            exc.close()
            raise jwt.PyJWKClientConnectionError(f"JWKS endpoint returned HTTP {exc.code}") from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise jwt.PyJWKClientConnectionError(f"JWKS fetch failed ({type(exc).__name__})") from None
        if len(body) > JWKS_MAX_BYTES:
            raise jwt.PyJWKClientConnectionError("JWKS response too large")
        try:
            jwk_set = json.loads(body)
        except ValueError:
            raise jwt.PyJWKClientError("JWKS endpoint did not return JSON") from None
        if not isinstance(jwk_set, dict):
            raise jwt.PyJWKClientError("JWKS endpoint did not return a JSON object")
        # Cache only a successful fetch, as PyJWKClient itself does.
        if self.jwk_set_cache is not None:
            self.jwk_set_cache.put(jwk_set)
        self._last_successful_fetch = time.monotonic()
        return jwk_set


def jwks_key_resolver(config: OIDCConfig) -> KeyResolver:
    ctx = ssl.create_default_context(cafile=config.ca_bundle) if config.ca_bundle else ssl.create_default_context()
    client = _NoRedirectJWKClient(
        config.jwks_url, cache_keys=True, lifespan=JWKS_CACHE_SECONDS, timeout=JWKS_TIMEOUT_SECONDS, ssl_context=ctx
    )
    return lambda token: client.get_signing_key_from_jwt(token).key


class JWTVerifier:
    def __init__(self, config: OIDCConfig, key_resolver: KeyResolver | None = None):
        self.config = config
        self._resolve_key = key_resolver or jwks_key_resolver(config)

    def verify(self, token: str) -> dict:
        """Return claims, or raise AuthError(401) for a bad token / AuthError(403) for a missing group."""
        try:
            key = self._resolve_key(token)
            claims = jwt.decode(
                token,
                key,
                algorithms=ALLOWED_ALGORITHMS,
                issuer=self.config.issuer,
                leeway=LEEWAY_SECONDS,
                options={"require": ["exp", "iss"], "verify_aud": False},
            )
        except jwt.ExpiredSignatureError:
            raise AuthError(401, "token expired") from None
        except (jwt.PyJWTError, ValueError, TypeError) as exc:
            # Class name only: exception text can carry token fragments.
            raise AuthError(401, f"invalid token ({type(exc).__name__})") from None

        aud = claims.get("aud")
        if isinstance(aud, str):
            auds = [aud]
        elif isinstance(aud, list):
            auds = [a for a in aud if isinstance(a, str)]
        else:
            auds = []
        if self.config.strict_audience:
            if self.config.audience not in auds:
                raise AuthError(401, "invalid token (audience)")
        elif self.config.audience not in auds and claims.get("azp") != self.config.audience:
            raise AuthError(401, "invalid token (audience)")

        if not self.groups(claims) & self.config.allowed_groups:
            raise AuthError(403, "no allowed group")

        if self.config.required_scopes:
            raw_scope = claims.get("scope")
            token_scopes = (
                frozenset(s for s in raw_scope.split(" ") if s) if isinstance(raw_scope, str) else frozenset()
            )
            if not self.config.required_scopes.issubset(token_scopes):
                raise AuthError(403, "missing required scope")
        return claims

    def groups(self, claims: dict) -> frozenset[str]:
        return normalize_groups(claims.get(self.config.groups_claim))


METADATA_PATH = "/.well-known/oauth-protected-resource"
# RFC 9728 metadata for an OIDC sign-in: what a client may ask the issuer for. Never the JWKS URL or CA bundle.
SCOPES_SUPPORTED = ("openid", "profile", "email", "offline_access")
# A Host header value: a DNS name or IPv4 address, or a bracketed IPv6 address, and an optional port. Nothing else.
_HOST_RE = re.compile(r"(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*"
                      r"|\[[0-9A-Fa-f:.]{2,45}\])(?::[0-9]{1,5})?")


def _origin_or_none(scheme: str, host: str) -> str | None:
    """`scheme://host[:port]` when host is a plain host and the scheme is https, or http on loopback; else None."""
    if scheme not in ("https", "http") or len(host) > 260 or not _HOST_RE.fullmatch(host):
        return None
    try:
        parsed = urlparse(f"{scheme}://{host}")
        port = parsed.port
        if host.startswith("["):
            ipaddress.IPv6Address(parsed.hostname or "")
    except ValueError:  # a bad port, or brackets around something that is not an IPv6 address
        return None
    if port == 0 or not parsed.hostname:
        return None
    if scheme == "http" and parsed.hostname not in LOOPBACK_HOSTS:
        return None
    return f"{scheme}://{host.lower()}"


def load_public_url(env: Mapping[str, str] | None = None) -> str | None:
    """HUB_MCP_PUBLIC_URL as a bare origin (https, or http on loopback), None if unset, StartupError if invalid."""
    env = os.environ if env is None else env
    raw = env.get("HUB_MCP_PUBLIC_URL", "")
    if not raw:
        return None  # no stripping below: surrounding whitespace or CR/LF is refused, not trimmed
    scheme, sep, rest = raw.partition("://")
    origin = _origin_or_none(scheme.lower(), rest.rstrip("/")) if sep else None
    if origin is None:
        raise StartupError("HUB_MCP_PUBLIC_URL must be an origin like https://mcp.example.com (no path, query or user)")
    return origin


@dataclass(frozen=True)
class ProtectedResource:
    """RFC 9728 protected resource metadata for the MCP endpoint at `mcp_path`, signed in at `issuer`."""

    issuer: str
    mcp_path: str = "/mcp"
    public_url: str | None = None
    required_scopes: frozenset[str] = frozenset()

    @property
    def metadata_paths(self) -> frozenset[str]:
        # RFC 9728 3.1: a resource with a path has its metadata at the well-known path with the resource's path
        # appended; the bare well-known path is also served, for clients that look only there.
        return frozenset({METADATA_PATH, METADATA_PATH + self.mcp_path})

    def origin(self, scope: dict) -> str | None:
        """The public origin: HUB_MCP_PUBLIC_URL, else X-Forwarded-Proto (or the request scheme) and Host,
        accepted only when they are a plain https host or http on loopback. None when they are anything else."""
        if self.public_url:
            return self.public_url
        headers: dict[bytes, bytes] = {}
        for name, value in scope.get("headers") or []:
            headers.setdefault(name.lower(), value)
        try:
            host = headers.get(b"host", b"").decode("ascii")
            proto = headers.get(b"x-forwarded-proto", b"").decode("ascii").lower()
        except UnicodeDecodeError:
            return None
        if proto and proto not in ("https", "http"):
            return None
        return _origin_or_none(proto or scope.get("scheme", ""), host)

    def metadata_url(self, origin: str) -> str:
        return origin + METADATA_PATH + self.mcp_path

    def document(self, origin: str) -> dict:
        scopes = list(SCOPES_SUPPORTED)
        for scope in sorted(self.required_scopes):
            if scope not in scopes:
                scopes.append(scope)
        return {
            "resource": origin + self.mcp_path,
            "authorization_servers": [self.issuer],
            "bearer_methods_supported": ["header"],
            "scopes_supported": scopes,
        }


def _bearer_token(scope: dict) -> str | None:
    for name, value in scope.get("headers") or []:
        if name.lower() == b"authorization":
            scheme, _, token = value.decode("latin-1").partition(" ")
            token = token.strip()
            if scheme.lower() == "bearer" and token:
                return token
            return None
    return None


def _log_safe(value: object) -> str:
    # Request data in a log line: no CR/LF (no forged lines), bounded length.
    return str(value).replace("\r", "").replace("\n", "")[:200]


async def _send_json(send, status: int, body: dict, headers: list[tuple[bytes, bytes]]) -> None:
    payload = json.dumps(body).encode()
    await send({
        "type": "http.response.start",
        "status": status,
        "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(payload)).encode()), *headers],
    })
    await send({"type": "http.response.body", "body": payload})


class BearerAuthMiddleware:
    """Pure ASGI middleware: every HTTP path except `exempt_paths` requires a verified bearer JWT.

    With `resource`, it also answers GET on the RFC 9728 metadata paths without a token, and each challenge
    names that metadata in `resource_metadata`, so an MCP client can find the issuer and sign in by itself.
    """

    def __init__(
        self, app, verifier: JWTVerifier, exempt_paths: frozenset[str] = frozenset({"/healthz"}),
        resource: ProtectedResource | None = None,
    ):
        self.app = app
        self.verifier = verifier
        self.exempt_paths = exempt_paths
        self.resource = resource

    def _challenge(self, scope: dict, error: str | None) -> list[tuple[bytes, bytes]]:
        value = 'Bearer realm="hub-mcp"'
        if error:
            value += f', error="{error}"'
        origin = self.resource.origin(scope) if self.resource else None
        if origin:
            value += f', resource_metadata="{self.resource.metadata_url(origin)}"'
        return [(b"www-authenticate", value.encode("ascii"))]

    async def _metadata(self, scope: dict, send) -> None:
        if scope.get("method") not in ("GET", "HEAD"):
            await _send_json(send, 405, {"error": "method not allowed"}, [(b"allow", b"GET, HEAD")])
            return
        origin = self.resource.origin(scope)
        # Built from the request's headers unless HUB_MCP_PUBLIC_URL is set, so never stored by a cache.
        nostore = [(b"cache-control", b"no-store")]
        if origin is None:
            await _send_json(send, 400, {"error": "bad host"}, nostore)
            return
        await _send_json(send, 200, self.resource.document(origin), nostore)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("path") in self.exempt_paths:
            await self.app(scope, receive, send)
            return
        if self.resource is not None and scope.get("path") in self.resource.metadata_paths:
            await self._metadata(scope, send)
            return
        token = _bearer_token(scope)
        if token is None:
            await _send_json(send, 401, {"error": "unauthorized"}, self._challenge(scope, None))
            return
        try:
            claims = await anyio.to_thread.run_sync(self.verifier.verify, token)
        except AuthError as exc:
            log.warning("auth rejected %s %s: %s", _log_safe(scope.get("method")), _log_safe(scope.get("path")), exc.reason)
            if exc.status == 403:
                await _send_json(send, 403, {"error": "forbidden"}, self._challenge(scope, "insufficient_scope"))
            else:
                await _send_json(send, 401, {"error": "unauthorized"}, self._challenge(scope, "invalid_token"))
            return
        actor = verified_actor_from_claims(claims)
        state = scope.setdefault("state", {})
        state["hub_mcp_subject"] = claims.get("sub", "")
        state["hub_mcp_actor"] = actor
        reset = _caller.set(self.verifier.groups(claims))
        reset_actor = _actor.set(actor)
        reset_oidc = _oidc_request.set(True)
        try:
            await self.app(scope, receive, send)
        finally:
            _oidc_request.reset(reset_oidc)
            _actor.reset(reset_actor)
            _caller.reset(reset)


class LocalCallerMiddleware:
    """For the unauthenticated loopback app (--allow-insecure-local): marks each HTTP request's caller LOCAL_CALLER,
    so a tool tells it from a request whose verified caller went missing."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        reset = _caller.set(LOCAL_CALLER)
        try:
            await self.app(scope, receive, send)
        finally:
            _caller.reset(reset)
