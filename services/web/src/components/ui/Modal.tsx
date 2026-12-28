'use client'
// Spec 0098: shared accessible centered <Modal> replacing right-side config pop-out drawers.
// Supports Escape-to-close, backdrop click-to-close, focus management (restore on close),
// size variants, and respects prefers-reduced-motion via CSS variables only (zero hex literals).
import { useEffect, useId, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl'

export interface ModalProps {
  /** Controls visibility when rendered conditionally or via boolean prop; defaults to true. */
  open?: boolean
  onClose: () => void
  title: ReactNode
  subtitle?: ReactNode
  icon?: ReactNode
  /** Optional explicit aria-labelledby target ID; auto-generated when omitted. */
  titleId?: string
  /** Optional test ID on the modal dialog panel. */
  testId?: string
  /** Width preset: sm (440px), md (560px), lg (680px), xl (860px). Defaults to md. */
  size?: ModalSize
  /** Extra class name on the dialog panel. */
  className?: string
  /** Extra class name on the scrollable modal body. */
  bodyClassName?: string
  /** Label for the close button. */
  closeLabel?: string
  /** When true, clicking the backdrop will not close the modal. */
  disableBackdropClose?: boolean
  children: ReactNode
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

type ModalKey = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault' | 'stopPropagation'>

/** The modal's keyboard contract (SPEC-0130 tests it directly): Escape closes, Tab and Shift+Tab stay inside the panel. */
export function handleModalKeyDown(e: ModalKey, panel: HTMLElement | null, onClose: () => void): void {
  if (e.key === 'Escape') {
    e.stopPropagation()
    onClose()
    return
  }
  if (!(e.key === 'Tab' && panel)) return
  const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE))
  if (focusable.length === 0) return
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (e.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
    e.preventDefault()
    first.focus()
  }
}

export function Modal({
  open = true,
  onClose,
  title,
  subtitle,
  icon,
  titleId,
  testId,
  size = 'md',
  className,
  bodyClassName,
  closeLabel = 'Close',
  disableBackdropClose = false,
  children,
}: ModalProps) {
  const autoId = useId()
  const labelId = titleId ?? `ui-modal-title-${autoId}`
  const closeRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const lastFocusedRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    lastFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKeyDown = (e: KeyboardEvent) => handleModalKeyDown(e, panelRef.current, () => onCloseRef.current())
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      lastFocusedRef.current?.focus?.()
    }
  }, [open])

  if (!open) return null

  return (
    <div
      className="ui-modal-scrim"
      data-modal-backdrop="true"
      onMouseDown={(e) => {
        if (!disableBackdropClose && e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        className={`ui-modal-panel ui-modal-${size}${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        data-testid={testId}
        data-modal-centered="true"
      >
        <header className="wb-sh ui-modal-head">
          {icon ? <span className="icon-box" aria-hidden="true">{icon}</span> : null}
          <div>
            <h2 id={labelId}>{title}</h2>
            {subtitle ? <small className="muted">{subtitle}</small> : null}
          </div>
          <button
            ref={closeRef}
            type="button"
            className="wb-ibtn ui-modal-close"
            aria-label={closeLabel}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className={`wb-sb ui-modal-body${bodyClassName ? ` ${bodyClassName}` : ''}`}>
          {children}
        </div>
      </div>
    </div>
  )
}
