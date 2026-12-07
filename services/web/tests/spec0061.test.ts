// Spec 0061: the brand marks added for the drawings, and the plain-JSON export a diagram builder reads.
import { describe, expect, it } from 'vitest'
import { BRAND_LICENCES, BRAND_MARKS, brandMarksJson, providerSlug } from '@/lib/brand-icons'

const ADDED = ['discord', 'caddy', 'traefik', 'ansible', 'podman', 'cilium', 'homeassistant'] as const

describe('spec 0061 brand marks', () => {
  it('adds seven Simple Icons marks (CC0-1.0) and an in-house Antigravity glyph, each with its own drawing', () => {
    for (const slug of ADDED) {
      const m = BRAND_MARKS[slug]
      expect(m.source, slug).toBe('simple-icons')
      expect(m.accent, slug).toBe(false)
      expect(m.d, slug).toMatch(/^[Mm]/)
    }
    expect(BRAND_MARKS.traefik.upstream).toBe('traefikproxy')
    expect(BRAND_MARKS.antigravity).toMatchObject({ source: 'in-house', stroke: true, accent: false })
    expect(new Set(Object.values(BRAND_MARKS).map((m) => m.d)).size).toBe(Object.keys(BRAND_MARKS).length - 1) // chatgpt shares openai's
  })

  it('exports every mark as plain JSON with its licence, in slug order, and only the slugs asked for', () => {
    const { marks } = brandMarksJson()
    expect(Object.keys(marks)).toEqual(Object.keys(BRAND_MARKS).sort())
    expect(marks.caddy).toEqual({ title: 'Caddy', source: 'simple-icons', licence: 'CC0-1.0', upstream: 'caddy', d: BRAND_MARKS.caddy.d })
    expect(marks.codex).toMatchObject({ licence: 'MIT', evenodd: true })
    expect(marks.antigravity).toMatchObject({ licence: BRAND_LICENCES['in-house'], stroke: true })
    expect(Object.keys(brandMarksJson(['podman', 'cilium']).marks)).toEqual(['cilium', 'podman'])
    expect(JSON.parse(JSON.stringify(brandMarksJson()))).toEqual(brandMarksJson())
  })

  it('leaves provider resolution as it was', () => {
    expect(providerSlug({ provider_id: 'local-podman', kind: 'openai_compatible', base_url: 'http://localhost:8000/v1' })).toBe('podman')
    expect(providerSlug({ provider_id: 'anthropic-main', kind: 'anthropic' })).toBe('anthropic')
  })
})
