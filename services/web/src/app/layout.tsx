import type { ReactNode } from 'react'
import '@/styles/app.css'
import { hub } from '@/lib/hub'
import { buildNav } from '@/lib/nav'
import { readPendingAsks, readViewer } from '@/lib/viewer'
import { Shell } from '@/components/Shell'

// No icon file: an empty one keeps the browser from asking for /favicon.ico, which the app does not serve.
export const metadata = { title: 'Central Hub', description: 'A map of the Central Hub lab, built from catalog files', icons: { icon: 'data:,' } }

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
