// The avatar's face, the same in the top bar and on /profile (spec 0029): a checked image, one of eight drawn presets,
// the initials, or a plain person mark when nobody is signed in. Colours come from the theme's tokens only. Pure.
import type { ReactNode } from 'react'
import { User } from 'lucide-react'
import { initials, type AvatarChoice, type PresetId } from '@/lib/profile-prefs'

const f = (token: string) => ({ fill: `var(--${token})` })
const s = (token: string, w = 2.5) => ({ fill: 'none', stroke: `var(--${token})`, strokeWidth: w, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const })

/** Eight geometric marks on a 32 by 32 grid, each in two or three theme colours. */
export const PRESETS: Record<PresetId, { label: string; draw: ReactNode }> = {
  summit: { label: 'Summit', draw: <><path d="M3 26 13 10l6 9 3-4 7 11Z" style={f('logo-dark')} /><path d="M9 26 17 13l9 13Z" style={f('logo-light')} /></> },
  ridge: { label: 'Ridge', draw: <><path d="M6 21l10-8 10 8" style={s('info')} /><path d="M6 15l10-8 10 8" style={s('muted')} /><path d="M6 27l10-8 10 8" style={s('text')} /></> },
  orbit: { label: 'Orbit', draw: <><circle cx="16" cy="16" r="5" style={f('warn')} /><ellipse cx="16" cy="16" rx="12" ry="5" transform="rotate(-30 16 16)" style={s('muted', 2)} /></> },
  grid: { label: 'Grid', draw: <><rect x="6" y="6" width="9" height="9" rx="2" style={f('info')} /><rect x="17" y="6" width="9" height="9" rx="2" style={f('muted')} /><rect x="6" y="17" width="9" height="9" rx="2" style={f('logo-dark')} /><rect x="17" y="17" width="9" height="9" rx="2" style={f('warn')} /></> },
  wave: { label: 'Wave', draw: <><path d="M4 12c4-4 8 4 12 0s8 4 12 0" style={s('info')} /><path d="M4 18c4-4 8 4 12 0s8 4 12 0" style={s('text')} /><path d="M4 24c4-4 8 4 12 0s8 4 12 0" style={s('muted')} /></> },
  prism: { label: 'Prism', draw: <><path d="M16 5 28 26H4Z" style={f('logo-light')} /><path d="M16 5v21H4Z" style={f('danger')} /></> },
  delta: { label: 'Delta', draw: <><path d="M16 4 28 16 16 28 4 16Z" style={f('logo-dark')} /><path d="M16 10l6 6-6 6-6-6Z" style={f('warn')} /></> },
  tide: { label: 'Tide', draw: <><path d="M5 26a11 11 0 0 1 22 0" style={s('info')} /><path d="M10 26a6 6 0 0 1 12 0" style={s('text')} /><circle cx="16" cy="9" r="3" style={f('warn')} /></> },
}

export function PresetMark({ id }: { id: PresetId }) {
  return <svg viewBox="0 0 32 32" width="100%" height="100%" aria-hidden="true" focusable="false">{PRESETS[id].draw}</svg>
}

/** The face itself; the wrapper (.avatar) gives it its circle and size. */
export function AvatarFace({ choice, name, signedIn }: { choice: AvatarChoice; name: string | null; signedIn: boolean }) {
  if (choice.kind === 'image') return <img src={choice.dataUrl} alt="" width={128} height={128} />
  if (choice.kind === 'preset') return <PresetMark id={choice.id} />
  const letters = signedIn ? initials(name) : ''
  return letters ? <span className="initials">{letters}</span> : <User size={18} aria-hidden="true" />
}
