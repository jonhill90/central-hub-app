# Neko Browser Screen Provider Pack

- **License:** Apache-2.0 (strict FOSS)
- **Core Slot:** `screen-provider`
- **Trust Zone:** `zone-1-agent-box`

Provides a read-only probe and workspace binding for `m1k1o/neko`, a self-hosted virtual browser running over WebRTC in Docker.

## Configuration

- `NEKO_URL`: Optional HTTP(S) base URL of a running `neko` instance.
- `NEKO_API_TOKEN`: Optional API token placeholder (never store literal secrets in manifests).

When `NEKO_URL` is unset, the probe honestly reports `unconfigured`.
