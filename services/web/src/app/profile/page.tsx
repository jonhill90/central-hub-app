import { UserRound } from 'lucide-react'
import { readViewer } from '@/lib/viewer'
import { ProfileClient } from '@/components/ProfileClient'

export const dynamic = 'force-dynamic'

// Spec 0029: who is signed in, the identity provider's account page for the password, 2FA and sessions, and this
// browser's display choices. The app keeps no password and no profile of its own: the choices stay in the browser.
export default async function Profile() {
  const viewer = await readViewer()
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><UserRound size={24} aria-hidden="true" /> Preferences</h1>
        <p className="muted">Who is signed in, your profile photo, and this browser&apos;s display choices. Open it from the avatar menu, top right.</p>
      </div>
      <ProfileClient viewer={viewer} />
    </div>
  )
}
