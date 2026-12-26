# Local GPU Inference Pack (`local-gpu`)

Connect an existing OpenAI-compatible local GPU inference server in read-only mode.

## Quick Start (Connect Existing)

1. Set environment variables:
   - `LOCAL_LLM_BASE_URL` (e.g., `https://llm.example.test`)
   - `LOCAL_LLM_API_KEY` (optional API key placeholder)
2. Default read-only actions:
   - `gpu_models` — query `/v1/models` for loaded models.
   - `gpu_health` — measure endpoint readiness.

## Security Notes

- Keep inference endpoints on private networks or TLS-protected loopback.
- Never hardcode internal hostnames, IPs, or API keys.
