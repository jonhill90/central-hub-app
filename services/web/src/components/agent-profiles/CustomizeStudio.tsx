'use client'

import { useState, type ChangeEvent, type ReactNode } from 'react'
import { FileText, Upload } from 'lucide-react'
import { PRESET_IDS } from '@/lib/profile-prefs'
import { PRESETS, PresetMark } from '../AvatarFace'
import { RolePictogram, roleOf, type AgentRole } from '../RolePictogram'
import {
  AgentAvatar,
  COVER_ACCENTS,
  EFFORTS,
  saveAgentPrefs,
  useAgentPrefs,
  type AgentCustomizePrefs,
} from './AgentAvatar'
import type { NormalizedAgentProfile } from './AgentProfileData'

const ROLE_CHOICES: { role: AgentRole; label: string }[] = [
  { role: 'builder', label: 'Builder' },
  { role: 'planner', label: 'Planner' },
  { role: 'reviewer', label: 'Reviewer' },
  { role: 'agent', label: 'Agent' },
]
const SVG_MAX = 200 * 1024
const RASTER_MAX_PX = 192

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/** A square crop at most 192px wide, so a photo fits in localStorage. SVG is kept as it is. */
async function avatarDataUrl(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) {
    throw new Error('Use a PNG, JPG, WebP or SVG file.')
  }
  if (file.type === 'image/svg+xml') {
    if (file.size > SVG_MAX) throw new Error('That SVG is over 200 KB.')
    return readDataUrl(file)
  }
  const img = new Image()
  img.src = await readDataUrl(file)
  await img.decode()
  const side = Math.min(img.naturalWidth, img.naturalHeight)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = Math.min(RASTER_MAX_PX, side)
  canvas
    .getContext('2d')
    ?.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/webp', 0.9)
}

function Panel({ title, meta, extra, children }: { title: string; meta?: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <article className="apg-panel is-static">
      <header className="apg-panel-head">
        <div className="apg-panel-titles">
          <h2 className="apg-panel-title">{title}</h2>
          {meta && <span className="apg-panel-meta">{meta}</span>}
        </div>
        {extra}
      </header>
      <div className="apg-studio-body">{children}</div>
    </article>
  )
}

export function CustomizeStudio({
  profile,
  onOpenInstruction,
  onOpenSheet,
}: {
  profile: NormalizedAgentProfile
  onOpenInstruction: (fileId: string) => void
  onOpenSheet?: () => void
}) {
  const prefs = useAgentPrefs(profile.id)
  const [error, setError] = useState('')
  const defaultRole = roleOf(profile.id, profile.name)
  const avatar = prefs.avatar ?? { kind: 'role' as const, role: defaultRole }

  function save(patch: Partial<AgentCustomizePrefs>) {
    setError(saveAgentPrefs(profile.id, patch) ? '' : 'This browser would not store the change.')
  }

  async function upload(e: ChangeEvent<HTMLInputElement>) {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    try {
      save({ avatar: { kind: 'image', dataUrl: await avatarDataUrl(file) } })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That image could not be read.')
    }
    input.value = ''
  }

  const effort = prefs.defaultEffort ?? 'medium'

  return (
    <div className="apg-studio">
      <div className="apg-studio-col">
        <Panel
          title="Avatar"
          meta="saved in this browser"
          extra={
            <button type="button" className="apg-filter" onClick={() => save({ avatar: undefined })}>
              Reset to Role Default
            </button>
          }
        >
          <div className="apg-studio-avatar">
            <AgentAvatar agentId={profile.id} name={profile.name} size={64} defaultRole={defaultRole} choiceOverride={avatar} />
            <div className="apg-min0">
              <div className="apg-studio-label">Role Emblems</div>
              <div className="apg-swatch-row">
                {ROLE_CHOICES.map((r) => (
                  <button
                    key={r.role}
                    type="button"
                    className="apg-pick"
                    aria-pressed={avatar.kind === 'role' && avatar.role === r.role}
                    onClick={() => save({ avatar: { kind: 'role', role: r.role } })}
                  >
                    <RolePictogram role={r.role} size={32} />
                    <span>{r.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="apg-studio-label">Geometric Presets</div>
          <div className="apg-preset-grid">
            {PRESET_IDS.map((id) => (
              <button
                key={id}
                type="button"
                className="apg-pick"
                aria-pressed={avatar.kind === 'preset' && avatar.id === id}
                onClick={() => save({ avatar: { kind: 'preset', id } })}
              >
                <span className="apg-preset-mark">
                  <PresetMark id={id} />
                </span>
                <span>{PRESETS[id].label}</span>
              </button>
            ))}
          </div>
          <label className="apg-upload">
            <Upload size={13} aria-hidden="true" />
            <span>Upload Custom Image</span>
            <input type="file" accept="image/*" onChange={upload} />
          </label>
          {error && (
            <p role="alert" className="apg-bad">
              {error}
            </p>
          )}
        </Panel>

        <Panel title="Cover Banner Accent">
          <div className="apg-swatch-row">
            {COVER_ACCENTS.map((accent) => (
              <button
                key={accent}
                type="button"
                className="apg-pick"
                aria-pressed={(prefs.coverAccent ?? 'emerald') === accent}
                onClick={() => save({ coverAccent: accent })}
              >
                <span className="apg-accent-swatch" data-accent={accent} />
                <span>{accent.charAt(0).toUpperCase() + accent.slice(1)}</span>
              </button>
            ))}
          </div>
        </Panel>
      </div>

      <div className="apg-studio-col">
        <Panel
          title="Identity & About"
          meta="saves as you type"
          extra={
            <button
              type="button"
              className="apg-filter"
              onClick={() => save({ displayName: undefined, tagline: undefined, bio: undefined })}
            >
              Reset
            </button>
          }
        >
          <label className="apg-field">
            <span>Display Name</span>
            <input value={prefs.displayName ?? profile.name} maxLength={48} onChange={(e) => save({ displayName: e.target.value })} />
          </label>
          <label className="apg-field">
            <span>Role Tagline</span>
            <input value={prefs.tagline ?? profile.headline} maxLength={120} onChange={(e) => save({ tagline: e.target.value })} />
          </label>
          <label className="apg-field">
            <span>About Bio</span>
            <textarea rows={3} maxLength={400} value={prefs.bio ?? profile.context.prompts.summary} onChange={(e) => save({ bio: e.target.value })} />
          </label>
        </Panel>

        <Panel title="Instruction Files & Defaults">
          <div className="apg-file-row">
            {profile.context.instructionFiles.map((f) => (
              <button key={f.id} type="button" className="apg-file-chip" onClick={() => onOpenInstruction(f.id)}>
                <FileText size={12} aria-hidden="true" />
                {f.name}
              </button>
            ))}
          </div>
          <div className="apg-studio-line">
            <span className="apg-muted">Default reasoning effort</span>
            <div className="apg-seg-toggle">
              {EFFORTS.map((level) => (
                <button
                  key={level}
                  type="button"
                  className="apg-seg-btn"
                  aria-pressed={effort === level}
                  onClick={() => save({ defaultEffort: level })}
                >
                  {level.charAt(0).toUpperCase() + level.slice(1)}
                </button>
              ))}
            </div>
          </div>
          {onOpenSheet && (
            <button type="button" className="apg-btn apg-btn-sm" onClick={onOpenSheet}>
              Open raw Sheet
            </button>
          )}
        </Panel>
      </div>
    </div>
  )
}
