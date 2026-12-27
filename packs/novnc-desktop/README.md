# noVNC Desktop Screen Provider Pack

- **License:** MPL-2.0 (strict FOSS)
- **Core Slot:** `screen-provider`
- **Trust Zone:** `zone-1-agent-box`

Provides a read-only probe and workspace binding for `noVNC`, an HTML5 VNC client for viewing remote desktop sessions inside an isolated agent box.

## Configuration

- `NOVNC_URL`: Optional HTTP(S) base URL of a running `noVNC` instance.
- `NOVNC_AUTH_TOKEN`: Optional auth token placeholder (never store literal secrets in manifests).

When `NOVNC_URL` is unset, the probe honestly reports `unconfigured`.
