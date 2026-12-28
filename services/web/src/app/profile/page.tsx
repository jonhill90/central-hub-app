import { UserRound } from 'lucide-react'
import { readViewer } from '@/lib/viewer'
import { ProfileClient } from '@/components/ProfileClient'
import { parseProfileTab } from '@/lib/calibration'

export const dynamic = 'force-dynamic'

// Spec 0029: who is signed in, the identity provider's account page for the password, 2FA and sessions, and this
// browser's display choices. The app keeps no password: the display choices stay in the browser. SPEC-0128: the operator
// rules are loop-engine's, read and changed through /api/v1/profile/rules. SPEC-0131: `?tab=` picks one of four tabs.
export default async function Profile({ searchParams }: { searchParams?: Promise<{ tab?: string }> } = {}) {
  const viewer = await readViewer()
  const tab = parseProfileTab((await searchParams)?.tab)
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><UserRound size={24} aria-hidden="true" /> Operator profile &amp; preferences</h1>
        <p className="muted">Set how your agents talk to you, try it, and sync it to your harnesses.</p>
      </div>
      <ProfileClient viewer={viewer} initialTab={tab} />
    </div>
  )
}
