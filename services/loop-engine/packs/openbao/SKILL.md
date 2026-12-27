# OpenBao Pack (`openbao`)

Monitor an existing OpenBao instance's seal, init, and leader status in strictly read-only mode.

## Quick Start (Connect Existing)

1. Set environment variables:
   - `OPENBAO_ADDR` (e.g., `https://openbao.example.test:8200`)
   - `OPENBAO_TOKEN` (optional least-privilege status token placeholder)
2. Default read-only actions:
   - `openbao_health` — query `/v1/sys/health` for seal and cluster status.
   - `openbao_mounts` — list mounted engine metadata only.

## Security Notes

- Never reads secret values, unseal keys, or root tokens.
- Keep `OPENBAO_ADDR` on private networks or loopback only.
