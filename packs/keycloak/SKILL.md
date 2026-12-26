# Keycloak Pack (`keycloak`)

Connect an existing Keycloak OIDC provider in read-only mode for readiness and realm discovery metadata.

## Quick Start (Connect Existing)

1. Set environment variables:
   - `KEYCLOAK_URL` (e.g., `https://sso.example.test`)
   - `KEYCLOAK_CLIENT_ID` (read-only viewer client id)
   - `KEYCLOAK_CLIENT_SECRET` (env-var placeholder only)
2. Default read-only actions:
   - `keycloak_health` — check `/health/ready` and OIDC discovery.
   - `keycloak_realms` — list permitted realm metadata.

## Security Notes

- Use view-only service account roles; never store client secrets in manifests.
- Zero hardcoded realm hostnames or tokens.
