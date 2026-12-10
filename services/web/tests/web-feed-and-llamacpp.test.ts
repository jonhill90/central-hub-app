// Web Feeds (RSS/Atom/JSON) connector kind and Local llama.cpp (Qwen GPU) open-weight preset.
import { describe, expect, it } from 'vitest'
import { BRAND_MARKS, connectorSlug, isLocalProvider, providerSlug } from '@/lib/brand-icons'
import { c1EgressStatus } from '@/lib/c1-egress'
import { aiPillar } from '@/lib/connector-pillars'
import { OPEN_WEIGHT_PRESETS, presetModelBody } from '@/lib/open-weight'
import { CONNECTOR_KIND_CHOICES, CONNECTOR_KIND_LABELS, CONNECTOR_TEMPLATES, type WbProvider, type WorkbenchView } from '@/lib/workbench-catalog'
import { CONNECTOR_KINDS, checkConnector, checkProvider } from '@/lib/workbench-control'

describe('web_feed connector kind in /connect catalog', () => {
  it('is registered in both restated kind lists with label, template, brand mark and c1 egress', () => {
    expect([...CONNECTOR_KINDS]).toEqual([...CONNECTOR_KIND_CHOICES])
    expect(CONNECTOR_KINDS[CONNECTOR_KINDS.length - 1]).toBe('web_feed')
    expect(CONNECTOR_KIND_LABELS.web_feed).toBe('Web Feeds · RSS / Atom / JSON')

    const tpl = CONNECTOR_TEMPLATES.find((t) => t.kind === 'web_feed')!
    expect(tpl).toMatchObject({
      id: 'web-feeds',
      name: 'Web Feeds · RSS / Atom / JSON',
      summary: 'Watch GitHub Releases (.atom), arXiv, blogs, or self-hosted RSSHub/Miniflux X feeds',
      access_mode: 'read_only',
      secret_ref: '',
    })
    // Passes checkConnector both keyless and with optional vault secret_ref
    expect(checkConnector({ id: tpl.id, name: tpl.name, kind: tpl.kind, endpoint_url: tpl.endpoint, access_mode: tpl.access_mode, secret_ref: null }, null))
      .toMatchObject({ kind: 'web_feed', access_mode: 'read_only' })
    expect(checkConnector({ id: 'rsshub', name: 'RSSHub', kind: 'web_feed', endpoint_url: 'https://rss.example.com', access_mode: 'read_only', secret_ref: 'vault:connectors/rsshub' }, null))
      .toMatchObject({ kind: 'web_feed', secret_ref: 'vault:connectors/rsshub' })

    expect(connectorSlug('web_feed')).toBe('web-feed')
    expect(BRAND_MARKS['web-feed']).toMatchObject({ title: 'Web Feeds', source: 'in-house', stroke: true, accent: false })

    expect(c1EgressStatus('web_feed', tpl.endpoint, {}).status).toBe('reachable')
    expect(c1EgressStatus('web_feed', 'https://rss.example.lan/feed.xml', {}).status).toBe('unreachable_from_c1')
    expect(c1EgressStatus('web_feed', 'https://rss.example.com:8443/feed.xml', {}).status).toBe('unreachable_from_c1')
  })
})

describe('local-llamacpp Qwen GPU preset', () => {
  const T = '2026-12-10T00:00:00.000000Z'

  it('defines the neutral loopback llama.cpp preset with Qwen models and vault key', () => {
    const preset = OPEN_WEIGHT_PRESETS.find((p) => p.provider_id === 'local-llamacpp')!
    expect(preset).toBeDefined()
    expect(preset).toMatchObject({
      provider_id: 'local-llamacpp',
      display_name: 'Local llama.cpp (Qwen GPU)',
      kind: 'openai_compatible',
      base_url: 'http://127.0.0.1:8080/v1',
      keyed: true,
      hint: 'Self-hosted llama.cpp OpenAI-compatible server on loopback or HTTPS cluster Service',
    })
    expect(preset.models).toEqual([
      { model_id: 'qwen4-35b-a3b', display_name: 'Qwen 4 35B-A3B (llama.cpp)', context_window: 32768 },
      { model_id: 'qwen4-35b-a3b-uncensored', display_name: 'Qwen 4 35B-A3B Uncensored (llama.cpp)', context_window: 32768 },
      { model_id: 'inkling-2-mini', display_name: 'Inkling 2 Mini 26B Looped MoE (llama.cpp)', context_window: 32768 },
      { model_id: 'qwen3.5-9b', display_name: 'Qwen 3.5 9B (llama.cpp)', context_window: 32768 },
      { model_id: 'qwen3-embedding-0.6b', display_name: 'Qwen 3 Embedding 0.6B', context_window: 32768 },
    ])

    // Passes Spec 0040 checkProvider + checkKeyEndpoint on loopback with key and on HTTPS cluster Service with key
    expect(checkProvider({
      provider_id: preset.provider_id,
      display_name: preset.display_name,
      kind: preset.kind,
      base_url: preset.base_url,
      secret_ref: 'vault:providers/local-llamacpp',
      lane: 'open_weight_fast',
    }, null)).toMatchObject({ provider_id: 'local-llamacpp', kind: 'openai_compatible', lane: 'open_weight_fast' })
    expect(checkProvider({
      provider_id: preset.provider_id,
      display_name: preset.display_name,
      kind: preset.kind,
      base_url: 'https://llm.example.svc.cluster.local:8443/v1',
      secret_ref: 'vault:providers/local-llamacpp',
      lane: 'open_weight_fast',
    }, null)).toMatchObject({ provider_id: 'local-llamacpp', kind: 'openai_compatible', lane: 'open_weight_fast' })
    expect(() => checkProvider({
      provider_id: preset.provider_id,
      display_name: preset.display_name,
      kind: preset.kind,
      base_url: 'http://llm.example.svc.cluster.local:8080/v1',
      secret_ref: 'vault:providers/local-llamacpp',
      lane: 'open_weight_fast',
    }, null)).toThrow()

    expect(isLocalProvider(preset)).toBe(true)
    expect(providerSlug(preset)).toBe('llamacpp')
    expect(BRAND_MARKS.llamacpp).toMatchObject({ title: 'llama.cpp', source: 'in-house', stroke: true, accent: false })
    expect(presetModelBody(preset, preset.models[0])).toEqual({
      model_id: 'qwen4-35b-a3b',
      provider_id: 'local-llamacpp',
      display_name: 'Qwen 4 35B-A3B (llama.cpp)',
      context_window: 32768,
      capabilities: ['open-weight', 'fast'],
    })
  })

  it('surfaces a saved local-llamacpp provider under the Local open-weight pillar entry', () => {
    const prov: WbProvider = {
      provider_id: 'local-llamacpp', display_name: 'Local llama.cpp (Qwen GPU)', kind: 'openai_compatible',
      base_url: 'http://127.0.0.1:8080/v1', secret_ref: 'vault:providers/local-llamacpp',
      key_hint: null, enabled: true, status: 'connected', latency_ms: 22, last_checked_at: T, has_secret_ref: true,
      created_at: T, updated_at: T, lane: 'open_weight_fast',
    }
    const view: WorkbenchView = { state: 'on', canWrite: true, agents: [], providers: [prov], models: [], usage: null, connectors: [], notes: {} }
    const local = aiPillar(view, { state: 'off', workers: null, note: null })[0].entries.find((e) => e.id === 'local')!
    expect(local).toMatchObject({ state: 'live', status: 'Connected' })
  })
})
