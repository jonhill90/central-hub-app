---
id: D-0047
kind: adr
title: Adopt openid-client for OIDC sign-in
status: proposed
date: 2026-12-29
created: 2026-12-29
updated: 2026-12-29
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: [D-0005]
superseded-by:
revisit-when: openid-client stops being maintained or the app moves to a proxy-based sign-in (oauth2-proxy)
---

# Adopt openid-client for OpenID Connect sign-in

## Context and Problem Statement

[D-0005](0005-sign-in-without-an-auth-library.md) originally chose to implement OpenID Connect sign-in on `node:crypto` without an auth library, noting that a later move to a library would be cheap and acceptable. On 2026-12-29, the owner approved replacing the hand-rolled token exchange with the standard **`openid-client`** library (`v6.9.1`).

## Decision Drivers

- **Standard OIDC implementation:** rely on a maintained, widely audited OpenID Connect client library (`openid-client` v6) instead of hand-rolled authorization-code exchange logic.
- **Full backwards compatibility:** preserve all existing Keycloak/Dex/Entra environment variables, mounted file inputs under `HUB_OIDC_DIR`, cookie session format (`seal`/`unseal`/`deriveKey`), routes, and auth test contracts.
- **Defense in depth:** retain explicit JWKS signature/issuer/audience/nonce/expiry verification against the provider's `jwks_uri`.

## Considered Options

1. **Adopt `openid-client` v6 in `services/web/src/lib/auth/flow.ts` (chosen).**
2. Keep the hand-rolled `node:crypto` authorization-code exchange (D-0005, superseded).
3. Auth.js.
4. A proxy in front (`oauth2-proxy`).

## Decision Outcome

Proposed: **option 1**, superseding [D-0005](0005-sign-in-without-an-auth-library.md).

- Pin `openid-client@6.9.1` (`--save-exact`) in `services/web/package.json`.
- Use `openid-client` v6 (`Configuration`, `ClientSecretPost`, `authorizationCodeGrant`, `allowInsecureRequests`, `customFetch`) in `services/web/src/lib/auth/flow.ts`.
- Keep cookie sealing/unsealing (`deriveKey`, `seal`, `unseal`), discovery origin guards, and `verifyIdToken` JWKS verification intact for full compatibility with existing sessions and tests.

### Consequences

- Good: authorization code exchange and OAuth2/OIDC response validation are delegated to `openid-client` v6.
- Good: zero breaking changes to deployed environment variables, mounted files, session cookies, or routes.
- Bad: adds one pinned runtime dependency (`openid-client@6.9.1` and its transitive tree).

### Confirmation

- All existing auth tests (`auth.test.ts`, `pluggable-auth.test.ts`, `spec0079-auth-swap.test.ts`) pass without skipping or weakening assertions.
- `npx tsc --noEmit` and `npm run build` succeed.

### Exit path

Swap `services/web/src/lib/auth/flow.ts` back or to another library behind the same `decide()` guard and cookie format.

## Pros and Cons of the Options

| Option | Pros | Cons |
|---|---|---|
| `openid-client` v6 (chosen) | Maintained standard OIDC client; zero breaking changes to config/cookies/routes | Adds one pinned dependency (`openid-client@6.9.1`) |
| Hand-rolled `node:crypto` (D-0005) | Zero dependencies | Custom token-exchange code to maintain |
| Auth.js | Rich ecosystem | Heavy tree, own session/DB model |
| `oauth2-proxy` | Offloads sign-in to a sidecar | Adds a second process per app |

## More Information

- Supersedes: [D-0005](0005-sign-in-without-an-auth-library.md).
- Related: [spec 0007](../specs/0007-sign-in-with-openid-connect.md), [spec 0079](../specs/0079-live-agent-sprites-zero-crossing-loops-and-oidc-swap-proof.md).
