'use client'

// One avatar for an agent, the same on the /agents roster and the profile page. The default is the role emblem; the
// Customize tab can swap it for a preset mark or an uploaded image. Choices are kept in this browser only.
import { useEffect, useState } from 'react'
import { PRESET_IDS, type PresetId } from '@/lib/profile-prefs'
import { PresetMark } from '../AvatarFace'
import { RolePictogram, roleOf, type AgentRole } from '../RolePictogram'

export type AgentAvatarChoice =
  | { kind: 'role'; role: AgentRole }
  | { kind: 'preset'; id: PresetId }
  | { kind: 'image'; dataUrl: string }

export const COVER_ACCENTS = ['emerald', 'cyan', 'slate', 'amber', 'violet'] as const
export type CoverAccent = (typeof COVER_ACCENTS)[number]
export const EFFORTS = ['low', 'medium', 'high'] as const

export interface AgentCustomizePrefs {
  avatar?: AgentAvatarChoice
  coverAccent?: CoverAccent
  displayName?: string
  bio?: string
  tagline?: string
  defaultEffort?: (typeof EFFORTS)[number]
}

const CHANGE_EVENT = 'hub:agent-prefs-change'
const ROLES: readonly AgentRole[] = ['builder', 'planner', 'reviewer', 'agent']
const IMAGE_URL = /^data:image\/(png|jpeg|webp|svg\+xml)[;,]/
const storageKey = (agentId: string) => `hub.agentPrefs.v1.${agentId}`

function validAvatar(v: unknown): AgentAvatarChoice | undefined {
  const a = v as Partial<{ kind: string; role: AgentRole; id: PresetId; dataUrl: string }> | null | undefined
  if (a?.kind === 'role' && a.role && ROLES.includes(a.role)) return { kind: 'role', role: a.role }
  if (a?.kind === 'preset' && a.id && (PRESET_IDS as readonly string[]).includes(a.id)) return { kind: 'preset', id: a.id }
  if (a?.kind === 'image' && typeof a.dataUrl === 'string' && IMAGE_URL.test(a.dataUrl)) return { kind: 'image', dataUrl: a.dataUrl }
  return undefined
}

/** Stored values are read defensively: anything unrecognised is dropped. */
export function loadAgentPrefs(agentId: string): AgentCustomizePrefs {
  if (typeof window === 'undefined') return {}
  try {
    const raw = JSON.parse(window.localStorage.getItem(storageKey(agentId)) ?? '{}') ?? {}
    const prefs: AgentCustomizePrefs = {}
    const avatar = validAvatar(raw.avatar)
    if (avatar) prefs.avatar = avatar
    if (COVER_ACCENTS.includes(raw.coverAccent)) prefs.coverAccent = raw.coverAccent
    if (EFFORTS.includes(raw.defaultEffort)) prefs.defaultEffort = raw.defaultEffort
    for (const key of ['displayName', 'bio', 'tagline'] as const) {
      if (typeof raw[key] === 'string') prefs[key] = raw[key]
    }
    return prefs
  } catch {
    return {}
  }
}

function announce(agentId: string) {
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: { agentId } }))
}

/** Merges `patch`; a key set to undefined is removed. False when the browser refused to store it. */
export function saveAgentPrefs(agentId: string, patch: Partial<AgentCustomizePrefs>): boolean {
  try {
    window.localStorage.setItem(storageKey(agentId), JSON.stringify({ ...loadAgentPrefs(agentId), ...patch }))
  } catch {
    return false
  }
  announce(agentId)
  return true
}

export function resetAgentPrefs(agentId: string) {
  try {
    window.localStorage.removeItem(storageKey(agentId))
  } catch {
    return
  }
  announce(agentId)
}

/** Empty on the server and first paint, then the stored choices; follows changes in this tab and others. */
export function useAgentPrefs(agentId: string): AgentCustomizePrefs {
  const [prefs, setPrefs] = useState<AgentCustomizePrefs>({})
  useEffect(() => {
    const read = () => setPrefs(loadAgentPrefs(agentId))
    const onChange = (e: Event) => {
      if ((e as CustomEvent<{ agentId: string }>).detail?.agentId === agentId) read()
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === storageKey(agentId)) read()
    }
    read()
    window.addEventListener(CHANGE_EVENT, onChange)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(CHANGE_EVENT, onChange)
      window.removeEventListener('storage', onStorage)
    }
  }, [agentId])
  return prefs
}

export function AgentAvatar({
  agentId,
  name,
  size,
  defaultRole,
  choiceOverride,
}: {
  agentId: string
  name: string
  size: number
  defaultRole?: AgentRole
  choiceOverride?: AgentAvatarChoice
}) {
  const prefs = useAgentPrefs(agentId)
  const choice: AgentAvatarChoice = choiceOverride ?? prefs.avatar ?? { kind: 'role', role: defaultRole ?? roleOf(agentId, name) }
  if (choice.kind === 'role') return <RolePictogram role={choice.role} size={size} />
  const circle = { width: size, height: size, borderRadius: '50%', flex: 'none' } as const
  if (choice.kind === 'image') return <img src={choice.dataUrl} alt="" width={size} height={size} style={{ ...circle, objectFit: 'cover' }} />
  return (
    <span
      aria-hidden="true"
      style={{ ...circle, display: 'inline-flex', padding: Math.round(size * 0.18), boxSizing: 'border-box', background: 'var(--surface-subtle)' }}
    >
      <PresetMark id={choice.id} />
    </span>
  )
}
