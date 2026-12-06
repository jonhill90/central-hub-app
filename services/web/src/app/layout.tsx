import type { ReactNode } from 'react'
import '@/styles/app.css'
// Spec 0054: the shared motion vocabulary and the X-research interaction components' styles, after app.css.
import '@/styles/motion.css'
import { hub } from '@/lib/hub'
import { buildNav } from '@/lib/nav'
import { readPendingAsks, readViewer } from '@/lib/viewer'
import { Shell } from '@/components/Shell'

// The tab icon is src/app/icon.svg, the H1 mark (spec 0034); Next links it from every page.
export const metadata = { title: 'Central Hub', description: 'A map of the Central Hub lab, built from catalog files' }

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Spec 0029: who is signed in and which runs wait on a question, read here on the server for the top bar.
  const [catalog, viewer, asks] = await Promise.all([hub().getCatalog(), readViewer(), readPendingAsks()])
  return (
    <html lang="en">
      <body>
        <Shell nav={buildNav(catalog)} viewer={viewer} asks={asks}>{children}</Shell>
      </body>
    </html>
  )
}
