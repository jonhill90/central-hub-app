// Spec 0047, Decision #2A: the Fast Open-Weight lane. A provider is in one of three lanes, which /connect and /agents
// badge: a subscription harness run by an acpx worker (spec 0044), an open-weight model served fast (Groq, Cerebras,
// Together, OmniRoute's open-weight route or a local vLLM or Ollama), or a plain API. loop-engine answers each provider's
// effective `lane` (an acpx_harness is always `subscription`; a provider saved before spec 0047 is `api`) and, from its
// last live call, `tokens_per_sec`; each model its last live call's `latency_ms` and `tokens_per_sec`.
//
// The presets are quick-connect forms: each is saved through the same provider modal as any other, its key through the
// write-only vault (vault:providers/<provider_id>), then its suggested models are added with one button. Nothing here
// reads a file or calls anything.
import type { ProviderKind, WbModel, WbProvider } from './workbench-catalog'

export type Lane = 'api' | 'open_weight_fast' | 'subscription'
export const LANE_LABELS: Record<Lane, string> = { subscription: 'Subscription · acpx', open_weight_fast: 'Open-Weight · fast', api: 'API' }
export const LANE_TITLES: Record<Lane, string> = {
  subscription: 'A subscription harness (Claude Max, Codex or Gemini) run by an acpx worker: no key, cost 0',
  open_weight_fast: 'An open-weight model on a fast inference provider or a local server: high tokens a second',
  api: 'A provider\'s metered API',
}

/** A provider's lane: loop-engine's when it says, else what its kind makes it. */
export function laneOf(p: Pick<WbProvider, 'kind'> & { lane?: Lane }): Lane {
  if (p.kind === 'acpx_harness') return 'subscription'
  return p.lane === 'open_weight_fast' ? 'open_weight_fast' : 'api'
}

/** The measured speed, as a badge's second half: "820 ms · 412 tok/s", or null when nothing was measured. */
export function speedText(s: { latency_ms?: number | null; tokens_per_sec?: number | null }): string | null {
  const parts: string[] = []
  if (typeof s.latency_ms === 'number') parts.push(`${s.latency_ms.toLocaleString('en-US')} ms`)
  if (typeof s.tokens_per_sec === 'number') parts.push(`${s.tokens_per_sec >= 100 ? Math.round(s.tokens_per_sec) : s.tokens_per_sec.toFixed(1)} tok/s`)
  return parts.length ? parts.join(' · ') : null
}

/** A model's lane, through its provider; null when the provider is not saved. */
export function modelLane(m: Pick<WbModel, 'provider_id'> | null, providers: readonly WbProvider[] | null): Lane | null {
  if (!m || !providers) return null
  const p = providers.find((x) => x.provider_id === m.provider_id)
  return p ? laneOf(p) : null
}

export interface OpenWeightModel { model_id: string; display_name: string; context_window: number | null }
export interface OpenWeightPreset {
  provider_id: string; display_name: string; kind: ProviderKind; base_url: string
  /** Whether it takes a key (kept in the vault); a local server takes none. */
  keyed: boolean
  hint: string
  models: OpenWeightModel[]
}

const m = (model_id: string, display_name: string, context_window: number | null = null): OpenWeightModel => ({ model_id, display_name, context_window })

// The model ids are each provider's own names for open-weight models; a deployment adds or removes them on the Models tab.
export const OPEN_WEIGHT_PRESETS: OpenWeightPreset[] = [
  {
    provider_id: 'omniroute-open', display_name: 'OmniRoute Open-Weight Proxy', kind: 'openai_compatible', base_url: 'https://omniroute.example.com/v1', keyed: true,
    hint: 'OmniRoute\'s open-weight route; replace the example endpoint with your gateway',
    models: [m('open/llama-3.3-70b', 'Llama 3.3 70B (OmniRoute)', 131072), m('open/qwen3-coder-480b', 'Qwen3 Coder 480B (OmniRoute)', 262144)],
  },
  {
    provider_id: 'groq', display_name: 'Groq Open-Weight', kind: 'openai_compatible', base_url: 'https://api.groq.com/openai/v1', keyed: true,
    hint: 'LPU inference, hundreds of tokens a second',
    models: [m('llama-3.3-70b-versatile', 'Llama 3.3 70B Versatile', 131072), m('openai/gpt-oss-120b', 'gpt-oss 120B', 131072)],
  },
  {
    provider_id: 'cerebras', display_name: 'Cerebras Open-Weight', kind: 'openai_compatible', base_url: 'https://api.cerebras.ai/v1', keyed: true,
    hint: 'Wafer-scale inference, the fastest lane',
    models: [m('llama-3.3-70b', 'Llama 3.3 70B', 131072), m('gpt-oss-120b', 'gpt-oss 120B', 131072)],
  },
  {
    provider_id: 'together', display_name: 'Together Open-Weight', kind: 'openai_compatible', base_url: 'https://api.together.xyz/v1', keyed: true,
    hint: 'Turbo endpoints for open-weight models',
    models: [m('meta-llama/Llama-3.3-70B-Instruct-Turbo', 'Llama 3.3 70B Instruct Turbo', 131072), m('Qwen/Qwen2.5-Coder-32B-Instruct', 'Qwen2.5 Coder 32B', 32768)],
  },
  {
    provider_id: 'local-vllm', display_name: 'Local vLLM', kind: 'openai_compatible', base_url: 'http://127.0.0.1:8000/v1', keyed: false,
    hint: 'Self-hosted vLLM on loopback or a cluster Service, no key',
    models: [m('qwen2.5-coder-32b-instruct', 'Qwen2.5 Coder 32B (vLLM)', 32768)],
  },
  {
    provider_id: 'local-ollama', display_name: 'Local Ollama', kind: 'ollama', base_url: 'http://127.0.0.1:11434', keyed: false,
    hint: 'Self-hosted Ollama, no key',
    models: [m('llama3.3:70b', 'Llama 3.3 70B (Ollama)', 131072), m('qwen2.5-coder:32b', 'Qwen2.5 Coder 32B (Ollama)', 32768)],
  },
  {
    provider_id: 'local-llamacpp', display_name: 'Local llama.cpp (Qwen GPU)', kind: 'openai_compatible', base_url: 'http://127.0.0.1:8080/v1', keyed: true,
    hint: 'Self-hosted llama.cpp OpenAI-compatible server on loopback or HTTPS cluster Service',
    models: [
      m('qwen4-35b-a3b', 'Qwen 4 35B-A3B (llama.cpp)', 32768),
      m('qwen4-35b-a3b-uncensored', 'Qwen 4 35B-A3B Uncensored (llama.cpp)', 32768),
      m('inkling-2-mini', 'Inkling 2 Mini 26B Looped MoE (llama.cpp)', 32768),
      m('qwen3.5-9b', 'Qwen 3.5 9B (llama.cpp)', 32768),
      m('qwen3-embedding-0.6b', 'Qwen 3 Embedding 0.6B', 32768),
    ],
  },
]

/** The body that adds a preset's model to its saved provider (POST /api/v1/workbench/models). */
export function presetModelBody(p: OpenWeightPreset, model: OpenWeightModel): Record<string, unknown> {
  return { model_id: model.model_id, provider_id: p.provider_id, display_name: model.display_name, ...(model.context_window ? { context_window: model.context_window } : {}), capabilities: ['open-weight', 'fast'] }
}

/** A preset's models not yet in the workbench. */
export const missingModels = (p: OpenWeightPreset, models: readonly Pick<WbModel, 'model_id'>[]) => p.models.filter((x) => !models.some((y) => y.model_id === x.model_id))
