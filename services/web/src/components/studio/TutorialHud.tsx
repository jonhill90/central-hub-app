'use client'
import { useEffect, useState } from 'react'
import { CheckCircle2, Compass, RotateCcw, X } from 'lucide-react'
import {
  TUTORIAL_CUSTOM_EVENT,
  TUTORIAL_STEPS,
  applyTutorialEvent,
  emptyTutorialProgress,
  readTutorialProgress,
  writeTutorialProgress,
  type TutorialSurface,
} from '@/lib/tutorial-progress'

export function TutorialHud({ surface }: { surface: TutorialSurface }) {
  const steps = TUTORIAL_STEPS[surface]
  const [open, setOpen] = useState(false)
  const [progress, setProgress] = useState<Record<TutorialSurface, string[]>>(() => emptyTutorialProgress())

  useEffect(() => {
    setProgress(readTutorialProgress())
  }, [])

  useEffect(() => {
    const onTutorialEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ event?: string } | string>).detail
      const eventName = typeof detail === 'string' ? detail : detail?.event
      if (!eventName) return
      setProgress((prev) => {
        const next = applyTutorialEvent(prev, surface, eventName)
        if (next !== prev) {
          writeTutorialProgress(next)
        }
        return next
      })
    }
    window.addEventListener(TUTORIAL_CUSTOM_EVENT, onTutorialEvent)
    return () => window.removeEventListener(TUTORIAL_CUSTOM_EVENT, onTutorialEvent)
  }, [surface])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  const completedIds = progress[surface] ?? []
  const doneSet = new Set(completedIds)
  const completedCount = steps.filter((s) => doneSet.has(s.id)).length
  const currentStep = steps.find((s) => !doneSet.has(s.id)) ?? null
  const panelId = `hub-tutorial-panel-${surface}`

  const resetSurface = () => {
    setProgress((prev) => {
      const next = { ...prev, [surface]: [] }
      writeTutorialProgress(next)
      return next
    })
  }

  return (
    <div className="relative inline-flex items-center" data-testid={`tutorial-hud-${surface}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`Interactive guide (${completedCount} of ${steps.length} complete)`}
        onClick={() => setOpen((v) => !v)}
        className={`hub-chip-btn focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
          open ? 'active' : ''
        }`}
      >
        {completedCount === steps.length ? (
          <CheckCircle2 size={12} className="text-[var(--accent)]" />
        ) : (
          <Compass size={12} className="text-[var(--accent)]" />
        )}
        <span>{`Guide · ${completedCount}/${steps.length}`}</span>
      </button>

      {open && (
        <div
          id={panelId}
          role="region"
          aria-live="polite"
          aria-label={`${surface === 'studio' ? 'Studio' : 'Chat'} interactive checkpoints`}
          data-tutorial-step={currentStep?.id ?? 'complete'}
          style={{ boxShadow: 'var(--shadow-sm)' }}
          className="absolute right-0 top-full z-50 mt-1.5 w-72 rounded-lg border border-[var(--border-strong)] bg-[var(--raised)] p-3 text-left text-xs text-[var(--text)]"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-mono text-[10.5px] font-semibold uppercase tracking-wider text-[var(--accent)]">
              {currentStep
                ? `Step ${completedCount + 1} of ${steps.length}`
                : `All ${steps.length} checkpoints complete`}
            </span>
            <div className="flex items-center gap-1">
              {completedCount > 0 && (
                <button
                  type="button"
                  title="Reset checkpoints"
                  aria-label="Reset guide progress"
                  onClick={resetSurface}
                  className="hub-icon-btn focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                >
                  <RotateCcw size={11} />
                </button>
              )}
              <button
                type="button"
                title="Dismiss guide (Esc)"
                aria-label="Dismiss guide"
                onClick={() => setOpen(false)}
                className="hub-icon-btn focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              >
                <X size={12} />
              </button>
            </div>
          </div>

          <p className="m-0 text-xs leading-snug text-[var(--text)]">
            {currentStep ? currentStep.prompt : 'Checkpoints complete. Reset anytime to replay.'}
          </p>

          <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
            {steps.map((step) => {
              const isDone = doneSet.has(step.id)
              const isCurrent = currentStep?.id === step.id
              return (
                <span
                  key={step.id}
                  className={`h-1.5 flex-1 rounded-full transition-colors ${
                    isDone
                      ? 'bg-[var(--accent)]'
                      : isCurrent
                        ? 'border border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'bg-[var(--border)]'
                  }`}
                />
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
