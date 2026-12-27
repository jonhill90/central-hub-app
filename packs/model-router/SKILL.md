# Model Router (`model-router`)

Unified OpenAI-compatible LLM routing gateway across local and cloud pools.

## License & Posture
- License: `MIT` (STD-0006 strict-FOSS)
- Mode: `connect-existing` (read-only by default)

## Connectivity Probe
- Type: `http`
- Path: `/health`
- Env Var: `MODEL_ROUTER_URL`

## Safety Rules
- Never store literal secrets, private hostnames, or local user paths.
- Never mutate production infrastructure directly; use GitOps PRs only.
