import { UserRound } from 'lucide-react'
import { readViewer } from '@/lib/viewer'
import { ProfileClient } from '@/components/ProfileClient'

export const dynamic = 'force-dynamic'

// Spec 0029: who is signed in, the identity provider's account page for the password, 2FA and sessions, and this
// browser's display choices. The app keeps no password: the display choices stay in the browser. SPEC-0128: the operator
// rules above them are loop-engine's, read and changed through /api/v1/profile/rules.
export default async function Profile() {
  const viewer = await readViewer()
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><UserRound size={24} aria-hidden="true" /> Operator profile &amp; preferences</h1>
        <p className="muted">The rules you export to your coding agents, your session, and this browser&apos;s display choices.</p>
      </div>
      <ProfileClient viewer={viewer} />
    </div>
  )
}
