// The Central Hub design spec (`design-spec.json`, fnv1a-7e19f85e) and the Design Speedrun compiler that produced it.
// A speedrun pack (`central-hub-speedrun-pack/v1`) is a list of rounds: ten A/B/C/D rounds, then six Y/N rounds. Each
// option carries a `specPatch`; compiling deep-merges the picked patches in round order into one spec object. Pure and
// server-safe: no 'use client', no DOM, so pages, the Studio client and tests share it.
import designSpecJson from './design-spec.json'

export const DESIGN_SPEC_SCHEMA = 'central-hub-design-spec/v1'
export const SPEEDRUN_PACK_SCHEMA = 'central-hub-speedrun-pack/v1'

export type SpeedrunKind = 'abcd' | 'yn'
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
export type JsonObject = { [key: string]: JsonValue }

export interface SpeedrunOption {
  key: string
  label: string
  inspiration?: string
  tags?: string[]
  specPatch: JsonObject
  /** A self-contained wireframe; rendered only inside a sandboxed iframe, never into the page's DOM. */
  wireframeHtml: string
}

export interface SpeedrunRound {
  id: string
  n: number
  category: string
  kind: SpeedrunKind
  prompt: string
  why?: string
  options: SpeedrunOption[]
}

export interface SpeedrunPack {
  schema: typeof SPEEDRUN_PACK_SCHEMA
  packId: string
  packName: string
  version: number
  description?: string
  compile?: { mode: string; codeFormat: string }
  rounds: SpeedrunRound[]
}

export interface DesignDecision {
  n: number
  round: string
  category: string
  kind: SpeedrunKind
  key: string
  label: string
  inspiration: string
}

export interface DesignSpecTheme {
  name: string
  bg: string
  surface: string
  border: string
  text: string
  muted: string
  accent: string
  live: string
  radius: number
}

export interface DesignSpecBody {
  shell: { nav: string; pinned: string[]; drawers: string[] }
  topbar: { style: string; heightPx: number; commandPalette: boolean }
  customization: { model: string }
  theme: DesignSpecTheme
  studio: { speedrunEngine: boolean; packFormat: string }
  [section: string]: JsonValue | object
}

export interface DesignSpec {
  schema: typeof DESIGN_SPEC_SCHEMA
  pack: { id: string; name: string; version: number; schema: typeof SPEEDRUN_PACK_SCHEMA }
  speedrunCode: string
  answers: string
  complete: boolean
  decisions: DesignDecision[]
  spec: DesignSpecBody
  specHash: string
}

/** The committed design spec. Its `specHash` is the spec's recorded identity (fnv1a-7e19f85e). */
export const DESIGN_SPEC = designSpecJson as DesignSpec

export const designSpecHash = (): string => DESIGN_SPEC.specHash
export const designShell = () => DESIGN_SPEC.spec.shell
export const designTopbar = () => DESIGN_SPEC.spec.topbar
export const designTheme = () => DESIGN_SPEC.spec.theme
export const designCustomization = () => DESIGN_SPEC.spec.customization
export const designStudio = () => DESIGN_SPEC.spec.studio
export const designDecision = (n: number): DesignDecision | undefined => DESIGN_SPEC.decisions.find((d) => d.n === n)

/** 32-bit FNV-1a over the string's UTF-16 code units, as 8 lowercase hex digits. */
export function fnv1a32(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** JSON with every object's keys sorted, so equal specs hash equal whatever order their patches were merged in. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** The deterministic hash of a compiled spec body: `fnv1a-` and FNV-1a of its canonical JSON. */
export function specHashOf(spec: unknown): string {
  return `fnv1a-${fnv1a32(canonicalJson(spec))}`
}

const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v)

/** Pure deep merge: objects merge key by key, anything else (arrays included) is replaced by the patch. */
export function deepMerge(base: JsonObject, patch: JsonObject): JsonObject {
  const out: JsonObject = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    const cur = out[k]
    out[k] = isObject(cur) && isObject(v) ? deepMerge(cur, v) : v
  }
  return out
}

/** One answer per round, `null` while unanswered; keys are upper case (`A`..`D`, `Y`, `N`). */
export type SpeedrunAnswers = (string | null)[]

/** `1A-2A-...-10A | 11Y-...`: the A/B/C/D group, then ` | `, then the Y/N group; unanswered rounds are left out. */
export function speedrunCode(pack: SpeedrunPack, answers: SpeedrunAnswers): string {
  const part = (kind: SpeedrunKind) =>
    pack.rounds
      .map((r, i) => (r.kind === kind && answers[i] ? `${r.n}${answers[i]}` : null))
      .filter((x): x is string => x !== null)
      .join('-')
  return [part('abcd'), part('yn')].filter(Boolean).join(' | ')
}

/** Compiles answers into a design spec document shaped like `design-spec.json`. */
export function compileDesignSpec(pack: SpeedrunPack, answers: SpeedrunAnswers): DesignSpec {
  let spec: JsonObject = {}
  const decisions: DesignDecision[] = []
  pack.rounds.forEach((round, i) => {
    const option = round.options.find((o) => o.key === answers[i])
    if (!option) return
    spec = deepMerge(spec, option.specPatch)
    decisions.push({
      n: round.n,
      round: round.id,
      category: round.category,
      kind: round.kind,
      key: option.key,
      label: option.label,
      inspiration: option.inspiration ?? '',
    })
  })
  return {
    schema: DESIGN_SPEC_SCHEMA,
    pack: { id: pack.packId, name: pack.packName, version: pack.version, schema: SPEEDRUN_PACK_SCHEMA },
    speedrunCode: speedrunCode(pack, answers),
    answers: pack.rounds.map((_, i) => (answers[i] ?? '').toLowerCase()).join(','),
    complete: pack.rounds.every((_, i) => Boolean(answers[i])),
    decisions,
    spec: spec as unknown as DesignSpecBody,
    specHash: specHashOf(spec),
  }
}

/** Where a speedrun stands: one answer per round and the round on screen (`rounds.length` once every round is answered). */
export interface SpeedrunState {
  answers: SpeedrunAnswers
  index: number
}

export const startSpeedrun = (pack: SpeedrunPack): SpeedrunState => ({ answers: pack.rounds.map(() => null), index: 0 })

/**
 * The engine's keyboard, pure: an option key the current round offers (`A`..`D`, or `Y`/`N`) answers it and moves on;
 * `Backspace` steps back one round and clears that answer; `R` restarts. Anything else returns `state` unchanged.
 */
export function speedrunStep(pack: SpeedrunPack, state: SpeedrunState, key: string): SpeedrunState {
  if (key === 'Backspace') {
    const prev = Math.max(0, state.index - 1)
    return { answers: state.answers.map((a, i) => (i === prev ? null : a)), index: prev }
  }
  const k = key.toUpperCase()
  if (k === 'R') return startSpeedrun(pack)
  const round = pack.rounds[state.index]
  if (!round || k.length !== 1 || !round.options.some((o) => o.key === k)) return state
  return { answers: state.answers.map((a, i) => (i === state.index ? k : a)), index: Math.min(state.index + 1, pack.rounds.length) }
}

/** Reads a stored `answers` string (`a,a,...,y`) back into one upper-case key per round. */
export function parseAnswers(pack: SpeedrunPack, raw: string): SpeedrunAnswers {
  const parts = raw.split(',').map((s) => s.trim().toUpperCase())
  return pack.rounds.map((r, i) => (r.options.some((o) => o.key === parts[i]) ? parts[i] : null))
}

const ABCD = ['A', 'B', 'C', 'D']
const YN = ['N', 'Y']

/** Checks an unknown value (an uploaded file's JSON) against `central-hub-speedrun-pack/v1`. */
export function validateSpeedrunPack(input: unknown): { ok: true; pack: SpeedrunPack } | { ok: false; errors: string[] } {
  const errors: string[] = []
  if (!isObject(input)) return { ok: false, errors: ['The file is not a JSON object.'] }
  if (input.schema !== SPEEDRUN_PACK_SCHEMA) errors.push(`schema must be "${SPEEDRUN_PACK_SCHEMA}".`)
  if (typeof input.packId !== 'string' || !input.packId) errors.push('packId must be a non-empty string.')
  if (typeof input.packName !== 'string' || !input.packName) errors.push('packName must be a non-empty string.')
  if (typeof input.version !== 'number') errors.push('version must be a number.')
  const rounds = input.rounds
  if (!Array.isArray(rounds) || rounds.length === 0) {
    errors.push('rounds must be a non-empty array.')
    return { ok: false, errors }
  }
  const ids = new Set<string>()
  rounds.forEach((r, i) => {
    const at = `rounds[${i}]`
    if (!isObject(r)) {
      errors.push(`${at} must be an object.`)
      return
    }
    if (typeof r.id !== 'string' || !r.id) errors.push(`${at}.id must be a non-empty string.`)
    else if (ids.has(r.id)) errors.push(`${at}.id "${r.id}" is repeated.`)
    else ids.add(r.id)
    if (typeof r.n !== 'number') errors.push(`${at}.n must be a number.`)
    if (typeof r.category !== 'string') errors.push(`${at}.category must be a string.`)
    if (typeof r.prompt !== 'string') errors.push(`${at}.prompt must be a string.`)
    if (r.kind !== 'abcd' && r.kind !== 'yn') {
      errors.push(`${at}.kind must be "abcd" or "yn".`)
      return
    }
    const want = r.kind === 'abcd' ? ABCD : YN
    if (!Array.isArray(r.options)) {
      errors.push(`${at}.options must be an array.`)
      return
    }
    const keys = r.options.map((o) => (isObject(o) ? o.key : null))
    if (keys.length !== want.length || ![...keys].sort().every((k, j) => k === want[j])) {
      errors.push(`${at}.options must have exactly the keys ${want.join(', ')}.`)
    }
    r.options.forEach((o, j) => {
      const ot = `${at}.options[${j}]`
      if (!isObject(o)) return
      if (typeof o.label !== 'string') errors.push(`${ot}.label must be a string.`)
      if (!isObject(o.specPatch)) errors.push(`${ot}.specPatch must be an object.`)
      if (typeof o.wireframeHtml !== 'string') errors.push(`${ot}.wireframeHtml must be a string.`)
    })
  })
  return errors.length ? { ok: false, errors } : { ok: true, pack: input as unknown as SpeedrunPack }
}
