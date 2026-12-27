# T3 Code Pack (`t3-code`)

Connect an existing T3 Code (`t3`) control plane in read-only mode to inspect server health and active threads.

## Quick Start (Connect Existing)

1. Ensure `t3` is installed and on `PATH`.
2. Optionally set `T3_SERVER_URL` (loopback or private endpoint).
3. Default read-only actions:
   - `t3_status` — verify CLI/service health and configured providers.
   - `t3_threads` — list active threads and workflow states.

## Security Notes

- Read-only probes only; no pairing tokens or credentials stored in manifests.
