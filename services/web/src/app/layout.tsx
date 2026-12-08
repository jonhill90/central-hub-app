import type { ReactNode } from 'react'
import '@/styles/app.css'
// Spec 0054: the shared motion vocabulary and the X-research interaction components' styles, after app.css.
import '@/styles/motion.css'
// Spec 0076: the loop graph explorer's and the studio builder's own sheets, after the shared ones.
import '@/styles/loops.css'
import '@/styles/studio.css'
// Spec 0077: the workspace v2 styles (/chat, /systems' command center, /connect's pillars and auth matrix), last.
import '@/styles/workspace-v2.css'
// Spec 0079: the live agent sprite's sheet.
import '@/styles/sprites.css'
import { hub } from '@/lib/hub'
import { buildNav } from '@/lib/nav'
import { readPendingAsks, readViewer } from '@/lib/viewer'
import { Shell } from '@/components/Shell'
import { controlAllowed } from './runs/control'

// The tab icon is src/app/icon.svg, the H1 mark (spec 0034); Next links it from every page.
export const metadata = { title: 'Central Hub', description: 'A map of the Central Hub lab, built from catalog files' }

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Spec 0029: who is signed in and which runs wait on a question, read here on the server for the top bar.
  // Spec 0067: and whether this viewer may create a /work task, for the Pin drawer's Send to /work.
  const [catalog, viewer, asks, canSendTasks] = await Promise.all([hub().getCatalog(), readViewer(), readPendingAsks(), controlAllowed().catch(() => false)])
  return (
    <html lang="en">
      <body>
        <Shell nav={buildNav(catalog)} viewer={viewer} asks={asks} canSendTasks={canSendTasks}>{children}</Shell>
      </body>
    </html>
  )
}
