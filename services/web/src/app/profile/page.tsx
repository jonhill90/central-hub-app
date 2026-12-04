import Link from 'next/link'
import { UserRound } from 'lucide-react'
import { readViewer } from '@/lib/viewer'
import { ProfileClient } from '@/components/ProfileClient'

export const dynamic = 'force-dynamic'

// Spec 0029: who is signed in, the identity provider's account page for the password, 2FA and sessions, and this
// browser's display choices. The app keeps no password and no profile of its own: the choices stay in the browser.
export default async function Profile() {
  const viewer = await readViewer()
  return (
    <>
      <p><Link href="/">Hub</Link></p>
      <h1><UserRound size={24} aria-hidden="true" /> Profile &amp; preferences</h1>
      <ProfileClient viewer={viewer} />
    </>
  )
}
