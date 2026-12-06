// Spec 0053: the night-shift grid as it looks before anything runs: nine ghost job tiles, a 0/9 counter and an honest
// "idle, ready" line, so an empty run board or task board shows what will fill it instead of "No run yet.". Every tile
// is a placeholder (aria-hidden); the caption says so. No hook.
import Link from 'next/link'

export function NightShiftPreview({ caption, action = null }: { caption: string; action?: { href: string; label: string } | null }) {
  return (
    <div className="nsp" data-night-shift="idle">
      <div className="nsp-top">
        <span className="nsp-count"><strong>0</strong>/9</span>
        <span className="pill">idle · ready</span>
      </div>
      <div className="nsp-grid" aria-hidden="true">
        {Array.from({ length: 9 }, (_, i) => (
          <span key={i} className="nsp-tile"><i className="nsp-bar" style={{ width: `${30 + ((i * 37) % 55)}%` }} /><i className="nsp-bar short" /></span>
        ))}
      </div>
      <p className="muted small nsp-cap">{caption}{action && <> <Link href={action.href}>{action.label}</Link></>}</p>
    </div>
  )
}
