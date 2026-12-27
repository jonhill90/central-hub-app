# Docker Engine Pack (`docker`)

Connect an existing Docker Engine instance in read-only mode.

## Quick Start (Connect Existing)

1. Point the connector at a local or mTLS-protected Docker Engine using environment variables:
   - `DOCKER_HOST` (for example `unix:///var/run/docker.sock` or `tcp://127.0.0.1:2376`)
   - `DOCKER_TLS_VERIFY` (`1` when using mTLS over TCP)
2. Verify connectivity with the read-only probe:
   - `GET /_ping` -> HTTP `200`
3. Default actions are strictly read-only:
   - `list_containers`
   - `inspect_container`
   - `engine_info`

## Security Notes

- Never commit TLS certificates, keys, or inline credentials into `pack.json`.
- Prefer a read-only socket proxy when exposing Docker Engine metadata to agents.
