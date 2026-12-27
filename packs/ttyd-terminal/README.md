# ttyd Terminal Screen Provider Pack

- **License:** MIT (strict FOSS)
- **Core Slot:** `screen-provider`
- **Trust Zone:** `zone-1-agent-box`

Provides a read-only probe and workspace binding for `ttyd`, a lightweight web terminal for sharing agent-box shell sessions.

## Configuration

- `TTYD_URL`: Optional HTTP(S) base URL of a running `ttyd` instance.
- `TTYD_AUTH_TOKEN`: Optional auth token placeholder (never store literal secrets in manifests).

When neither `TTYD_URL` nor the `ttyd` CLI is available, the probe honestly reports `unconfigured`.
