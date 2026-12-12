export type TutorialSurface = 'studio' | 'chat'

export const TUTORIAL_STORAGE_KEY = 'hub_tutorial_progress_v1'
export const TUTORIAL_CUSTOM_EVENT = 'hub-tutorial'

export interface TutorialStep {
  id: string
  event: string
  /** Actionable prompt (<= 14 words). */
  prompt: string
}

export type TutorialProgress = Record<TutorialSurface, string[]>

export const TUTORIAL_STEPS: Record<TutorialSurface, TutorialStep[]> = {
  studio: [
    {
      id: 'studio-palette-drop',
      event: 'studio.palette-dropped',
      prompt: 'Drag a block card from the left palette onto the canvas.',
    },
    {
      id: 'studio-block-move',
      event: 'studio.block-moved',
      prompt: 'Drag any canvas block handle to reorder it on the page.',
    },
    {
      id: 'studio-columns-drop',
      event: 'studio.columns-dropped',
      prompt: 'Drop a block directly inside any Columns slot on the canvas.',
    },
    {
      id: 'studio-nav-move',
      event: 'studio.nav-moved',
      prompt: 'Open the Nav tab and drag an item across groups or positions.',
    },
  ],
  chat: [
    {
      id: 'chat-project-switch',
      event: 'chat.project-switched',
      prompt: 'Switch active project context using the project selector in the left rail.',
    },
    {
      id: 'chat-room-create',
      event: 'chat.room-created',
      prompt: 'Create a multi-agent topic room inside the active project workspace.',
    },
    {
      id: 'chat-mention-insert',
      event: 'chat.mention-inserted',
      prompt: 'Insert an @agent mention in the composer to route your turn.',
    },
    {
      id: 'chat-message-send',
      event: 'chat.message-sent',
      prompt: 'Send your message into the active room or direct session.',
    },
  ],
}

export function emptyTutorialProgress(): Record<TutorialSurface, string[]> {
  return { studio: [], chat: [] }
}

function sanitizeSurfaceIds(raw: unknown, surface: TutorialSurface): string[] {
  if (!Array.isArray(raw)) return []
  const valid = new Set(TUTORIAL_STEPS[surface].map((s) => s.id))
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry === 'string' && valid.has(entry) && !seen.has(entry)) {
      seen.add(entry)
      out.push(entry)
    }
  }
  return out
}

export function emitTutorialEvent(event: string): void {
  if (!event || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  try {
    window.dispatchEvent(new CustomEvent(TUTORIAL_CUSTOM_EVENT, { detail: { event } }))
  } catch {
    /* ignore environments without CustomEvent constructor */
  }
}

export function readTutorialProgress(): Record<TutorialSurface, string[]> {
  if (typeof window === 'undefined') return emptyTutorialProgress()
  try {
    const store = window.localStorage
    if (!store || typeof store.getItem !== 'function') return emptyTutorialProgress()
    const raw = store.getItem(TUTORIAL_STORAGE_KEY)
    if (!raw) return emptyTutorialProgress()
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyTutorialProgress()
    const rec = parsed as Record<string, unknown>
    return {
      studio: sanitizeSurfaceIds(rec.studio, 'studio'),
      chat: sanitizeSurfaceIds(rec.chat, 'chat'),
    }
  } catch {
    return emptyTutorialProgress()
  }
}

export function writeTutorialProgress(progress: Record<TutorialSurface, string[]>): void {
  if (typeof window === 'undefined') return
  try {
    const store = window.localStorage
    if (!store || typeof store.setItem !== 'function') return
    const clean: Record<TutorialSurface, string[]> = {
      studio: sanitizeSurfaceIds(progress.studio, 'studio'),
      chat: sanitizeSurfaceIds(progress.chat, 'chat'),
    }
    store.setItem(TUTORIAL_STORAGE_KEY, JSON.stringify(clean))
  } catch {
    /* ignore storage quota / privacy mode failures */
  }
}

export function applyTutorialEvent(
  progress: Record<TutorialSurface, string[]>,
  surface: TutorialSurface,
  event: string,
): Record<TutorialSurface, string[]> {
  const steps = TUTORIAL_STEPS[surface]
  if (!steps || !event) return progress
  const completed = sanitizeSurfaceIds(progress?.[surface], surface)
  const doneSet = new Set(completed)
  const currentStep = steps.find((step) => !doneSet.has(step.id))
  if (!currentStep || currentStep.event !== event) return progress
  return {
    studio: surface === 'studio' ? [...completed, currentStep.id] : sanitizeSurfaceIds(progress?.studio, 'studio'),
    chat: surface === 'chat' ? [...completed, currentStep.id] : sanitizeSurfaceIds(progress?.chat, 'chat'),
  }
}
